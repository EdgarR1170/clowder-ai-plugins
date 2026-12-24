#if os(iOS) || os(macOS)
import AVFoundation
import XCTest
@testable import CatCafeKit

/// Read-aloud on one audio engine. When the engine stops under it (a route change: AirPods in or out, a call),
/// the player node drops what it had queued and reports it as played; that audio must still be heard, and the
/// position must not jump past it. These play silence on this computer's output.
@MainActor
final class StreamingVoiceTests: XCTestCase {
    /// `seconds` of silence as the Mac sends it: mono 16-bit PCM WAV at 24 kHz.
    private static func wav(seconds: Double) -> Data {
        let count = Int(seconds * 24_000)
        var data = Data()
        func text(_ s: String) { data.append(contentsOf: s.utf8) }
        func le32(_ v: Int) { withUnsafeBytes(of: UInt32(v).littleEndian) { data.append(contentsOf: $0) } }
        func le16(_ v: Int) { withUnsafeBytes(of: UInt16(v).littleEndian) { data.append(contentsOf: $0) } }
        text("RIFF"); le32(36 + count * 2); text("WAVE")
        text("fmt "); le32(16); le16(1); le16(1); le32(24_000); le32(48_000); le16(2); le16(16)
        text("data"); le32(count * 2); data.append(Data(count: count * 2))
        return data
    }

    private func start(seconds: Int) throws -> StreamingVoice {
        let voice = StreamingVoice()
        voice.begin(skipping: 0)
        for _ in 0..<seconds { try voice.append(Self.wav(seconds: 1)) }
        voice.end()
        do { try voice.resume() } catch { throw XCTSkip("no audio output on this machine: \(error)") }
        return voice
    }

    private func until(_ seconds: Double, _ condition: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(seconds)
        while !condition(), Date() < deadline { try await Task.sleep(for: .milliseconds(20)) }
    }

    func testWhatAStoppedEngineDroppedIsNotCountedAsHeardAndPlaysWhenItStartsAgain() async throws {
        let voice = try start(seconds: 4)
        defer { voice.shutdown() }
        try await until(3) { voice.position >= 1 }
        let heard = voice.position
        XCTAssertGreaterThanOrEqual(heard, 1)
        voice.routeChanged(notify: false)
        try await Task.sleep(for: .milliseconds(500)) // the node reports its dropped queue as played meanwhile
        XCTAssertEqual(voice.position, heard, accuracy: 0.001, "dropped audio is not heard audio")
        XCTAssertFalse(voice.finished)
        voice.routeChanged(notify: true)
        let restarted = Date()
        try await until(8) { voice.finished }
        XCTAssertTrue(voice.finished)
        XCTAssertEqual(voice.position, 4, accuracy: 0.001)
        XCTAssertGreaterThan(Date().timeIntervalSince(restarted), (4 - heard) * 0.8, "the rest was played, not skipped")
    }

    func testReportsOfTheDroppedQueueArrivingAfterARestartAreIgnored() async throws {
        let voice = try start(seconds: 3)
        defer { voice.shutdown() }
        try await until(3) { voice.position >= 1 }
        let heard = voice.position
        voice.routeChanged(notify: true) // restarted at once: the dropped queue is reported while it runs again
        let restarted = Date()
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(voice.position, heard, accuracy: 0.001)
        try await until(8) { voice.finished }
        XCTAssertEqual(voice.position, 3, accuracy: 0.001)
        XCTAssertGreaterThan(Date().timeIntervalSince(restarted), (3 - heard) * 0.8)
    }

    /// One route change can be announced two or three times within ~100 ms. A later notice finds the engine
    /// already playing again; it must not throw away what is queued, or the sentence never finishes.
    func testARepeatedNoticeOfTheSameChangeLeavesTheRestartedQueueAlone() async throws {
        let voice = try start(seconds: 3)
        defer { voice.shutdown() }
        try await until(3) { voice.position >= 1 }
        voice.routeChanged(notify: true)
        try await Task.sleep(for: .milliseconds(300))
        voice.routeChanged(stop: false, notify: true)
        try await until(8) { voice.finished }
        XCTAssertTrue(voice.finished)
        XCTAssertEqual(voice.position, 3, accuracy: 0.001)
    }
}
#endif
