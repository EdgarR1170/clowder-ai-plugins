import Foundation

public struct ListeningDocument: Decodable, Sendable {
    public struct Identity: Codable, Hashable, Sendable {
        public var projectPath, relativePath, contentDigest: String
    }
    public struct Sentence: Decodable, Sendable {
        public var anchor, text: String
    }
    public struct Position: Codable, Sendable {
        public var anchor: String?
        public var offsetSeconds: Double
        public init(anchor: String?, offsetSeconds: Double) {
            self.anchor = anchor
            self.offsetSeconds = offsetSeconds
        }
    }
    public var identity: Identity
    public var sentences: [Sentence]
    public var position: Position?
    public var playbackRate: Double?
    /// Only a fresh read of a different version can authorize replacing it.
    /// Keep the original value across retries. Never infer it from a failed save.
    public var replacesDigest: String?
    public var startIndex: Int {
        sentences.firstIndex { $0.anchor == position?.anchor } ?? 0
    }
}

struct SpeechPackets {
    enum Packet: Equatable {
        case bytes(Data)
        case asset(String)
    }
    private struct Event: Decodable {
        var type: String
        var audioBase64: Data?
        var assetId: String?
        var chunkIndex, pcmChunkCount: Int?
    }
    private var received = 0
    private(set) var completed = 0
    var settled: Bool { received == 0 && completed > 0 }

    mutating func accept(_ line: String) throws -> Packet? {
        guard line.hasPrefix("data:") else { return nil }
        let event = try JSONDecoder().decode(Event.self, from: Data(line.dropFirst(5).utf8))
        switch event.type {
        case "chunk":
            guard let audio = event.audioBase64, !audio.isEmpty, event.chunkIndex == received else {
                throw GatewayError.decoding("Incomplete audio stream")
            }
            received += 1
            return .bytes(audio)
        case "asset":
            defer { received = 0; completed += 1 }
            if received > 0 {
                guard event.pcmChunkCount == received else { throw GatewayError.decoding("Interrupted audio") }
                return nil
            }
            guard let id = event.assetId, !id.contains("/"), id.hasSuffix(".wav") || id.hasSuffix(".mp3") else {
                throw GatewayError.decoding("Invalid audio asset")
            }
            return .asset(id)
        case "error": throw GatewayError.decoding("Speech unavailable")
        default: return nil
        }
    }
}

extension GatewayClient {
    public func listeningDocument(threadId: String, contentRef: String, revision: Int) async throws -> ListeningDocument {
        struct Work: Encodable { var threadId, contentRef: String; var revision: Int }
        let body = try encoder.encode(Work(threadId: threadId, contentRef: contentRef, revision: revision))
        let (data, _) = try await perform("POST", path: ["v1", "speech", "prepare"], body: body, timeout: 30)
        return try decode(ListeningDocument.self, data)
    }

    public func saveProgress(_ document: ListeningDocument, at position: ListeningDocument.Position,
                             updatedAt: Int64, includeAnchors: Bool) async throws {
        struct Update: Encodable {
            var identity: ListeningDocument.Identity
            var position: ListeningDocument.Position
            var updatedAt: Int64
            var anchorOrder: [String]?
            var replacesDigest: String?
            let progressOnly = true
        }
        let body = try encoder.encode(Update(identity: document.identity, position: position, updatedAt: updatedAt,
                                              anchorOrder: includeAnchors ? document.sentences.map(\.anchor) : nil,
                                              replacesDigest: includeAnchors ? document.replacesDigest : nil))
        _ = try await perform("PUT", path: ["v1", "speech", "document"], body: body)
    }

    public func speech(text: String, catId: String?) -> AsyncThrowingStream<Data, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    var body = ["text": text]
                    body["catId"] = catId
                    let stream = try await openSpeech(encoder.encode(body))
                    var packets = SpeechPackets()
                    for try await line in stream.lines {
                        try Task.checkCancellation()
                        switch try packets.accept(line) {
                        case .bytes(let audio): continuation.yield(audio)
                        case .asset(let id):
                            let (audio, _) = try await perform("GET", path: ["v1", "speech", "audio", id], timeout: 30)
                            continuation.yield(audio)
                        case nil: continue
                        }
                    }
                    guard packets.settled else { throw GatewayError.decoding("Incomplete speech") }
                    continuation.finish()
                } catch { continuation.finish(throwing: error) }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
