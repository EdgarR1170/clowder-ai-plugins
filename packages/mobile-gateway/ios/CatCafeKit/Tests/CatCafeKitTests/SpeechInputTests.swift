import Foundation
import XCTest
@testable import CatCafeKit

private final class SpeechInputStubProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var handler: ((URLRequest, Data) throws -> (Int, Data))?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let handler = Self.handler else {
            client?.urlProtocol(self, didFailWithError: URLError(.unknown))
            return
        }
        do {
            let (status, body) = try handler(request, Self.body(of: request))
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1",
                                           headerFields: ["Content-Type": "application/json"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: body)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}

    private static func body(of request: URLRequest) -> Data {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let read = stream.read(&buffer, maxLength: buffer.count)
            if read <= 0 { break }
            data.append(buffer, count: read)
        }
        return data
    }
}

final class SpeechInputTests: XCTestCase {
    override func tearDown() {
        SpeechInputStubProtocol.handler = nil
        super.tearDown()
    }

    private func makeClient() -> GatewayClient {
        let endpoint = GatewayEndpoint(host: nil, ip: "127.0.0.1", port: 8443, fingerprint: "aa:bb")
        return GatewayClient(endpoint: endpoint, deviceKey: "demo-key", protocolClasses: [SpeechInputStubProtocol.self])
    }

    func testClientReadsStatusStartsTheSwitchAndSendsOnlyTheNewSamplesOfAWindow() async throws {
        let client = makeClient()
        var seen: [String] = []
        var sent: (query: String?, type: String?, body: Data)?
        SpeechInputStubProtocol.handler = { request, body in
            let route = "\(request.httpMethod ?? "") \(request.url?.path ?? "")"
            seen.append(route)
            switch route {
            case "GET /v1/speech/input":
                return (200, Data(#"{"installed":true,"ready":false,"starting":true}"#.utf8))
            case "POST /v1/speech/input/start":
                return (200, Data(#"{"ok":true}"#.utf8))
            case "POST /v1/speech/input/transcribe":
                sent = (request.url?.query, request.value(forHTTPHeaderField: "Content-Type"), body)
                return (200, Data(#"{"text":"A draft"}"#.utf8))
            default:
                return (404, Data(#"{"code":"not_found","message":"no"}"#.utf8))
            }
        }

        let status = try await client.speechInputStatus()
        XCTAssertEqual(status, SpeechInputStatus(installed: true, ready: false, starting: true))
        try await client.startSpeechInput()
        let pcm = Data([1, 0, 2, 0])
        let text = try await client.transcribe(window: "ab12cd34-2", seq: 5, from: 3200, pcm: pcm)
        XCTAssertEqual(text, "A draft")
        XCTAssertEqual(sent?.query, "window=ab12cd34-2&seq=5&from=3200")
        XCTAssertEqual(sent?.type, "application/octet-stream")
        XCTAssertEqual(sent?.body, pcm, "raw PCM, not base64 in JSON")
        XCTAssertEqual(seen, ["GET /v1/speech/input", "POST /v1/speech/input/start", "POST /v1/speech/input/transcribe"])
    }

    func testAnUnavailableRecognizerSurfacesItsCodeSoThePhoneCanOfferToTurnItOn() async {
        let client = makeClient()
        SpeechInputStubProtocol.handler = { _, _ in
            (503, Data(#"{"code":"speech_unavailable","message":"Speech recognition on the Mac is not available"}"#.utf8))
        }
        do {
            _ = try await client.transcribe(window: "w-1", seq: 1, from: 0, pcm: Data([0, 0]))
            XCTFail("expected an error")
        } catch {
            XCTAssertEqual((error as? GatewayError)?.code, "speech_unavailable")
        }
    }

    func testEachSampleCrossesTheLinkOnceAndTheFinalCarriesOnlyTheTail() throws {
        var capture = SpeechWindow()
        capture.append([Int16](repeating: 5050, count: 10_400))
        let partial = try XCTUnwrap(capture.take(finishing: false))
        XCTAssertFalse(partial.committed)
        XCTAssertEqual(partial.window, 1)
        XCTAssertEqual(partial.from, 0)
        XCTAssertEqual(partial.pcm.count, 2 * 10_400)
        XCTAssertEqual(Array(partial.pcm.prefix(2)), [0xBA, 0x13], "16-bit little-endian")
        XCTAssertNil(capture.take(finishing: false))
        capture.confirm(partial)

        capture.append([Int16](repeating: 4100, count: 42_000))
        capture.append([Int16](repeating: 0, count: 4800))
        let sealed = try XCTUnwrap(capture.take(finishing: false))
        XCTAssertTrue(sealed.committed)
        XCTAssertEqual(sealed.from, 10_400, "only what the gateway does not hold yet")
        XCTAssertEqual(sealed.pcm.count, 2 * (57_200 - 10_400))
        XCTAssertEqual(sealed.full.count, 57_200, "the whole window stays for a resend")
        XCTAssertEqual(sealed.fromStart().pcm.count, 2 * 57_200)
        capture.confirm(sealed)

        capture.append([Int16](repeating: 5200, count: 6000))
        let final = try XCTUnwrap(capture.take(finishing: true))
        XCTAssertTrue(final.committed)
        XCTAssertEqual(final.window, 2, "a sealed window is followed by a new one")
        XCTAssertEqual(final.from, 0)
        XCTAssertEqual(final.pcm.count, 12_000)
        XCTAssertNil(capture.take(finishing: true))
    }

    func testAPreviewThatNeverArrivedIsCoveredByTheNextPacket() throws {
        var capture = SpeechWindow()
        capture.append([Int16](repeating: 3000, count: 9_600))
        let first = try XCTUnwrap(capture.take(finishing: false))
        capture.confirm(first)
        capture.append([Int16](repeating: 3000, count: 9_600))
        // Sent, then cancelled when dictation stopped: never confirmed.
        _ = try XCTUnwrap(capture.take(finishing: false))
        capture.append([Int16](repeating: 3000, count: 1_000))
        let final = try XCTUnwrap(capture.take(finishing: true))
        XCTAssertEqual(final.from, 9_600, "starts at the last confirmed sample")
        XCTAssertEqual(final.end, 20_200)
    }

    /// On the LAN the client tries the IP, then the `.local` name, with the same request. When the gateway took the
    /// packet but its answer was lost, the second address gets `window_stale` for the same number; the packet goes
    /// once more under a new number instead of ending the dictation.
    func testAPacketTakenWhoseAnswerWasLostIsSentOnceMoreUnderANewNumber() async throws {
        final class Seen: @unchecked Sendable {
            var taken: Set<String> = []
            var attempts: [String] = []
        }
        let seen = Seen()
        SpeechInputStubProtocol.handler = { request, _ in
            let items = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
            let seq = items.first { $0.name == "seq" }?.value ?? ""
            let from = items.first { $0.name == "from" }?.value ?? ""
            seen.attempts.append("\(request.url!.host() ?? "")#\(seq)@\(from)")
            if request.url!.host() == "192.168.1.20" {
                seen.taken.insert(seq) // reached the gateway; the answer never came back
                throw URLError(.timedOut)
            }
            if seen.taken.contains(seq) { return (409, Data(#"{"code":"window_stale","message":"late"}"#.utf8)) }
            seen.taken.insert(seq)
            return (200, Data(#"{"text":"示例"}"#.utf8))
        }
        let endpoint = GatewayEndpoint(host: "home-mac.local", ip: "192.168.1.20", port: 8443, fingerprint: "aa:bb")
        let client = GatewayClient(endpoint: endpoint, deviceKey: "demo-key", protocolClasses: [SpeechInputStubProtocol.self])
        var capture = SpeechWindow()
        capture.append([Int16](repeating: 3000, count: 9_600))
        let packet = try XCTUnwrap(capture.take(finishing: false))
        var lost: Error?
        do { _ = try await client.transcribe(window: "d-1", seq: 1, from: packet.from, pcm: packet.pcm) } catch { lost = error }
        let error = try XCTUnwrap(lost)
        XCTAssertEqual((error as? GatewayError)?.code, "window_stale")
        let again = try XCTUnwrap(packet.resend(after: error, again: false))
        XCTAssertEqual(again.from, packet.from, "the same samples, not the whole window")
        let text = try await client.transcribe(window: "d-1", seq: 2, from: again.from, pcm: again.pcm)
        XCTAssertEqual(text, "示例")
        // The second try starts at the address that answered last.
        XCTAssertEqual(seen.attempts, ["192.168.1.20#1@0", "home-mac.local#1@0", "home-mac.local#2@0"])
        XCTAssertNil(again.resend(after: error, again: true), "only once")
        XCTAssertEqual(packet.resend(after: GatewayError.http(status: 409, code: "window_restart", message: nil), again: false)?.from, 0)
        XCTAssertNil(packet.resend(after: GatewayError.http(status: 503, code: "speech_unavailable", message: nil), again: false))
    }

    func testLongRecordingAlwaysMakesProgressInSmallWindows() {
        var capture = SpeechWindow()
        capture.append([Int16](repeating: 2222, count: 16_000 * 29))
        var sizes: [Int] = []
        while let packet = capture.take(finishing: true) {
            XCTAssertEqual(packet.from, 0)
            sizes.append(packet.pcm.count)
        }
        XCTAssertEqual(sizes.reduce(0, +), 29 * 32_000)
        XCTAssertTrue(sizes.allSatisfy { $0 <= 6 * 32_000 })
    }
}
