import Foundation

/// Whether the paired Mac's speech recognizer can take dictation now.
public struct SpeechInputStatus: Decodable, Sendable, Equatable {
    public var installed, ready, starting: Bool

    public init(installed: Bool, ready: Bool, starting: Bool) {
        self.installed = installed
        self.ready = ready
        self.starting = starting
    }
}

extension GatewayClient {
    public func speechInputStatus() async throws -> SpeechInputStatus {
        let (data, _) = try await perform("GET", path: ["v1", "speech", "input"], timeout: 10)
        return try decode(SpeechInputStatus.self, data)
    }

    /// Turns the recognizer on with the same switch as the desktop Settings page. The Mac may still be
    /// loading the model when this returns or times out; read `speechInputStatus()` until it is ready.
    public func startSpeechInput() async throws {
        struct Reply: Decodable { var ok: Bool }
        let (data, _) = try await perform("POST", path: ["v1", "speech", "input", "start"], body: Data("{}".utf8), timeout: 45)
        guard try decode(Reply.self, data).ok else { throw GatewayError.decoding("Cannot start speech recognition") }
    }

    /// The recognizer's text for one 16 kHz mono window, of which this request carries the samples from
    /// `from` on (16-bit little-endian PCM). The gateway holds what came before and rebuilds the window next
    /// to the recognizer, so each sample is uploaded once. `seq` grows with every request of a dictation.
    /// `window_restart` means the gateway lacks earlier samples: send the window again from 0.
    /// The text only returns here; nothing is sent to a conversation.
    public func transcribe(window: String, seq: Int, from: Int, pcm: Data) async throws -> String {
        struct Transcript: Decodable { var text: String }
        let query = [
            URLQueryItem(name: "window", value: window),
            URLQueryItem(name: "seq", value: String(seq)),
            URLQueryItem(name: "from", value: String(from)),
        ]
        let (data, _) = try await perform("POST", path: ["v1", "speech", "input", "transcribe"], query: query, body: pcm,
                                          headers: ["Content-Type": "application/octet-stream"], timeout: 12)
        return try decode(Transcript.self, data).text
    }
}
