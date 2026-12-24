import Foundation
import Security
import XCTest
@testable import CatCafeKit

private final class LinesStubProtocol: URLProtocol, @unchecked Sendable {
    /// Hosts that do not answer; every other request gets `routes` back.
    nonisolated(unsafe) static var down: Set<String> = []
    nonisolated(unsafe) static var routes = Data(#"{"relay":null}"#.utf8)
    nonisolated(unsafe) static var seen: [URL] = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let url = request.url!
        Self.seen.append(url)
        if Self.down.contains(url.host() ?? "") {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
            return
        }
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.routes)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

/// The relay line next to the tunnel (protocol "Relay line"): where it is, which certificate it must show, and
/// which line the phone uses. All addresses are documentation examples.
final class LinesTests: XCTestCase {
    private let fp = String(repeating: "ab", count: 32)
    private let relayFp = String(repeating: "cd", count: 32)
    private let tunnel = URL(string: "https://mobile.example.com")!
    private let relay = URL(string: "https://203.0.113.10:9443")!

    override func setUp() {
        LinesStubProtocol.down = []
        LinesStubProtocol.seen = []
        LinesStubProtocol.routes = Data(#"{"relay":{"host":"203.0.113.10","port":9443,"fingerprint":"\#(String(repeating: "cd", count: 32))","label":"示例云"}}"#.utf8)
    }

    func testTheOwnersChoiceDecidesAndAutoPutsTheFasterLineFirst() {
        func bases(_ choice: Line, _ faster: Line?, relay: URL?) -> [URL] {
            LinePlan(tunnel: tunnel, relay: relay, choice: choice, faster: faster).bases
        }
        XCTAssertEqual(bases(.tunnel, .relay, relay: relay), [tunnel])
        XCTAssertEqual(bases(.relay, .tunnel, relay: relay), [relay], "a chosen relay is used alone, even when slower")
        XCTAssertEqual(bases(.auto, nil, relay: relay), [tunnel, relay], "before any measurement: the tunnel, the relay behind it")
        XCTAssertEqual(bases(.auto, .relay, relay: relay), [relay, tunnel])
        XCTAssertEqual(bases(.auto, .tunnel, relay: relay), [tunnel, relay])
        for choice in Line.allCases {
            XCTAssertEqual(bases(choice, .relay, relay: nil), [tunnel], "no relay known: the tunnel, whatever the choice")
        }
        XCTAssertEqual(LinePlan.faster(tunnelMs: 180, relayMs: 50), .relay)
        XCTAssertEqual(LinePlan.faster(tunnelMs: 50, relayMs: 50), .tunnel, "a tie keeps the tunnel")
        XCTAssertEqual(LinePlan.faster(tunnelMs: nil, relayMs: 300), .relay)
        XCTAssertEqual(LinePlan.faster(tunnelMs: 300, relayMs: nil), .tunnel)
        XCTAssertNil(LinePlan.faster(tunnelMs: nil, relayMs: nil))
    }

    func testOnlyAPlainAddressPortAndWholeFingerprintAreDialled() {
        XCTAssertEqual(RelayRoute(host: "203.0.113.10", port: 9443, fingerprint: relayFp).baseURL, relay)
        XCTAssertEqual(RelayRoute(host: "Relay.Example.com", port: 9443, fingerprint: relayFp).baseURL?.absoluteString, "https://relay.example.com:9443")
        for bad in [
            RelayRoute(host: "203.0.113", port: 9443, fingerprint: relayFp),
            RelayRoute(host: "203.0.113.256", port: 9443, fingerprint: relayFp),
            RelayRoute(host: "203.0.113.010", port: 9443, fingerprint: relayFp),
            RelayRoute(host: "2001:db8::1", port: 9443, fingerprint: relayFp),
            RelayRoute(host: "relay", port: 9443, fingerprint: relayFp),
            RelayRoute(host: "203.0.113.10/x", port: 9443, fingerprint: relayFp),
            RelayRoute(host: "203.0.113.10", port: 0, fingerprint: relayFp),
            RelayRoute(host: "203.0.113.10", port: 9443, fingerprint: "abcd"),
        ] {
            XCTAssertNil(bad.baseURL, "\(bad)")
        }
    }

    func testAPairingKeepsItsRelayAndOneSavedBeforeRelaysStillReads() throws {
        let saved = #"{"publicHost":"mobile.example.com","port":48124,"fingerprint":"\#(fp)"}"#
        XCTAssertNil(try JSONDecoder().decode(GatewayEndpoint.self, from: Data(saved.utf8)).relay)
        let endpoint = GatewayEndpoint(host: nil, ip: nil, port: 48124, fingerprint: fp, publicHost: "mobile.example.com",
                                       relay: RelayRoute(host: "203.0.113.10", port: 9443, fingerprint: relayFp, label: "示例云"))
        XCTAssertEqual(try JSONDecoder().decode(GatewayEndpoint.self, from: JSONEncoder().encode(endpoint)), endpoint)
    }

    // MARK: The client

    private func client(relay: RelayRoute? = nil, publicHost: String? = "mobile.example.com") -> GatewayClient {
        let endpoint = GatewayEndpoint(host: "home-mac.local", ip: "192.168.1.20", port: 48124, fingerprint: fp, publicHost: publicHost, relay: relay)
        return GatewayClient(endpoint: endpoint, deviceKey: "mgk_demo_key", protocolClasses: [LinesStubProtocol.self])
    }

    func testTheRelayIsLearnedOverTheTunnelAndThenUsedAsChosen() async throws {
        let c = client()
        XCTAssertEqual(c.lineBases(), [tunnel], "nothing known about a relay yet")
        let route = try await c.routes().relay
        XCTAssertEqual(LinesStubProtocol.seen.map { $0.host() }, ["mobile.example.com"], "asked over the tunnel")
        XCTAssertEqual(route?.label, "示例云")
        c.useLines(relay: route, choice: .relay)
        XCTAssertEqual(c.lineBases(), [relay])
        _ = try await c.routes()
        XCTAssertEqual(LinesStubProtocol.seen.last?.host(), "203.0.113.10")
        c.useLines(relay: route, choice: .tunnel)
        XCTAssertEqual(c.lineBases(), [tunnel])
        c.useLines(relay: nil, choice: .relay)
        XCTAssertEqual(c.lineBases(), [tunnel], "the Mac switched its relay off")
    }

    func testOnAutoATunnelThatDoesNotAnswerFallsBackToTheRelay() async throws {
        let c = client(relay: RelayRoute(host: "203.0.113.10", port: 9443, fingerprint: relayFp))
        XCTAssertEqual(c.lineBases(), [tunnel, relay], "a saved relay is used from launch")
        LinesStubProtocol.down = ["mobile.example.com"]
        _ = try await c.routes()
        XCTAssertEqual(LinesStubProtocol.seen.map { $0.host() }, ["mobile.example.com", "203.0.113.10"])
    }

    func testEachLineIsTimedOnItsOwnAndOneThatDoesNotAnswerIsNil() async {
        let c = client(relay: RelayRoute(host: "203.0.113.10", port: 9443, fingerprint: relayFp))
        c.useLines(relay: c.relayRoute, choice: .tunnel)
        let relayMs = await c.measure(.relay)
        XCTAssertNotNil(relayMs, "timed even when it is not the chosen line")
        XCTAssertEqual(Set(LinesStubProtocol.seen.map { $0.host() }), ["203.0.113.10"])
        LinesStubProtocol.down = ["mobile.example.com"]
        let tunnelMs = await c.measure(.tunnel)
        XCTAssertNil(tunnelMs)
        c.useLines(relay: c.relayRoute, choice: .auto)
        c.setFaster(.relay)
        XCTAssertEqual(c.lineBases(), [relay, tunnel])
    }

    func testAGatewayOnTheLanIgnoresAnyRelay() {
        let c = client(relay: RelayRoute(host: "203.0.113.10", port: 9443, fingerprint: relayFp), publicHost: nil)
        c.useLines(relay: c.endpoint.relay, choice: .relay)
        XCTAssertNil(c.relayRoute)
        XCTAssertEqual(c.lineBases().map(\.absoluteString), ["https://192.168.1.20:48124", "https://home-mac.local:48124"])
    }

    // MARK: Trust

    /// A throwaway self-signed certificate (CN=pin-test), only for building server-trust challenges.
    private static let certificateDER = Data(base64Encoded: "MIIBfjCCASOgAwIBAgIUTzu8HuNcs5La8keGmJ2ci5+9QF8wCgYIKoZIzj0EAwIwEzERMA8GA1UEAwwIcGluLXRlc3QwIBcNMjYxMjE3MTYyNjM3WhgPMjEyNjExMjMxNjI2MzdaMBMxETAPBgNVBAMMCHBpbi10ZXN0MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE4X20jt2DXRPQh8s2KahjG7022Z0QR4odHGJtiEe3BlT6UUFeqot2mdF+KB92EWIljN4YxhbKuCECFBCVIGNQL6NTMFEwHQYDVR0OBBYEFPiyTmxg4DhUL22tjpgONs/6ynIyMB8GA1UdIwQYMBaAFPiyTmxg4DhUL22tjpgONs/6ynIyMA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZIzj0EAwIDSQAwRgIhAKMi+nVt43ip813w2SrsIbM1Rg99AsB3b5ArisdtvcyoAiEAwtJ7DTZlzZ7qoanacrTIpOtmseW63nmk8Td1IZgkc88=")!

    private final class Space: URLProtectionSpace, @unchecked Sendable {
        let trust: SecTrust
        init(host: String, port: Int, trust: SecTrust) {
            self.trust = trust
            super.init(host: host, port: port, protocol: "https", realm: nil, authenticationMethod: NSURLAuthenticationMethodServerTrust)
        }
        required init?(coder: NSCoder) { fatalError("unused") }
        override var serverTrust: SecTrust? { trust }
    }

    private final class NoSender: NSObject, URLAuthenticationChallengeSender {
        func use(_ credential: URLCredential, for challenge: URLAuthenticationChallenge) {}
        func continueWithoutCredential(for challenge: URLAuthenticationChallenge) {}
        func cancel(_ challenge: URLAuthenticationChallenge) {}
    }

    private func challenge(_ host: String, _ port: Int) throws -> URLAuthenticationChallenge {
        let certificate = try XCTUnwrap(SecCertificateCreateWithData(nil, Self.certificateDER as CFData))
        var trust: SecTrust?
        XCTAssertEqual(SecTrustCreateWithCertificates(certificate, SecPolicyCreateSSL(true, host as CFString), &trust), errSecSuccess)
        return URLAuthenticationChallenge(protectionSpace: Space(host: host, port: port, trust: try XCTUnwrap(trust)), proposedCredential: nil,
                                          previousFailureCount: 0, failureResponse: nil, error: nil, sender: NoSender())
    }

    func testTheRelayAddressMustShowTheRelayCertificateAndNothingElseIsLoosened() throws {
        let shown = CertificatePin.sha256Hex(Self.certificateDER)
        let delegate = PinnedTrustDelegate(expectedFingerprint: fp, systemTrustedHost: "mobile.example.com")
        XCTAssertEqual(delegate.evaluate(try challenge("203.0.113.10", 9443)).0, .cancelAuthenticationChallenge, "before the gateway has named it")
        delegate.pinRelay(RelayRoute(host: "203.0.113.10", port: 9443, fingerprint: shown))
        XCTAssertEqual(delegate.evaluate(try challenge("203.0.113.10", 9443)).0, .useCredential)
        XCTAssertEqual(delegate.evaluate(try challenge("203.0.113.10", 9444)).0, .cancelAuthenticationChallenge, "another port is not the relay")
        XCTAssertEqual(delegate.evaluate(try challenge("192.168.1.20", 48124)).0, .cancelAuthenticationChallenge, "the Mac's own pin is unchanged")
        XCTAssertEqual(delegate.evaluate(try challenge("mobile.example.com", 443)).0, .performDefaultHandling)
        delegate.pinRelay(RelayRoute(host: "203.0.113.10", port: 9443, fingerprint: relayFp))
        XCTAssertEqual(delegate.evaluate(try challenge("203.0.113.10", 9443)).0, .cancelAuthenticationChallenge, "a different certificate there is refused")
        XCTAssertTrue(delegate.lastHandshakeMismatched(host: "203.0.113.10"))
        delegate.pinRelay(nil)
        XCTAssertEqual(delegate.evaluate(try challenge("203.0.113.10", 9443)).0, .cancelAuthenticationChallenge)
    }
}
