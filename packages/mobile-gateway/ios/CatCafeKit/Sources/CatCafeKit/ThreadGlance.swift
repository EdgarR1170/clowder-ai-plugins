import Foundation

/// What a conversation opened from an approved card is up to (`GET /v1/glance`): the last thing a cat said there and
/// the newest work it delivered, read from its last few messages only. Whether it is running or waiting for the owner
/// is not here; the slip reads that from home, which changes live (see `DispatchSlip`).
public struct ConversationGlance: Codable, Hashable, Sendable {
    public struct Line: Codable, Hashable, Sendable {
        public var cat: CatRef
        /// One line, as the host previews a message.
        public var text: String
        public var at: EpochMs
        public var messageId: String

        public init(cat: CatRef, text: String, at: EpochMs, messageId: String) {
            self.cat = cat
            self.text = text
            self.at = at
            self.messageId = messageId
        }
    }

    /// A saved work carries `block` and opens in the work viewer. A work the message itself carries (a picture, a
    /// file, an html block) has none and opens the conversation at `messageId`, where the phone shows it.
    public struct Work: Codable, Hashable, Sendable {
        public var title: String
        public var messageId: String
        public var at: EpochMs
        public var block: MessageBlock.Work?

        public init(title: String, messageId: String, at: EpochMs, block: MessageBlock.Work? = nil) {
            self.title = title
            self.messageId = messageId
            self.at = at
            self.block = block
        }
    }

    public var conversationId: String
    /// Nil when none of its last few messages is a cat speaking.
    public var line: Line?
    /// Nil when none of its last few messages delivers a work.
    public var work: Work?

    public init(conversationId: String, line: Line? = nil, work: Work? = nil) {
        self.conversationId = conversationId
        self.line = line
        self.work = work
    }
}

public struct GlanceResponse: Codable, Sendable {
    public var items: [ConversationGlance]
}

/// The slip under an approved open-thread card (F124 b+d②), judged as the desktop's `DispatchSlipLive` judges it.
/// Its state is only what home already says: running from `working`, waiting from `waiting` (not `stale`).
public enum DispatchSlip {
    /// The most conversations one glance read answers (the host's `THREAD_GLANCE_MAX_IDS`).
    public static let maxIdsPerRead = 24

    public enum Tone: String, Sendable, Equatable {
        case running, waiting, quiet
    }

    public struct Facts: Equatable, Sendable {
        public var tone: Tone
        /// The cat running there now, else the cat that last spoke there.
        public var cat: CatRef?
        /// When a cat last spoke there, among its last few messages.
        public var lineAt: EpochMs?
    }

    /// Waiting outranks running, as on home: a running conversation that also asks him is first one waiting for him.
    public static func facts(conversationId: String, working: [WorkingItem], waiting: [WaitingItem],
                             glance: ConversationGlance?) -> Facts {
        let run = working.first { $0.id == conversationId }
        let asks = waiting.contains { $0.conversationId == conversationId }
        let tone: Tone = asks ? .waiting : (run != nil ? .running : .quiet)
        return Facts(tone: tone, cat: run?.cat ?? glance?.line?.cat, lineAt: glance?.line?.at)
    }

    /// When home last saw anyone speak in the conversation: its own star's time, else its time as a moon of a star.
    /// Nil when home does not list it.
    public static func lastActiveAt(conversationId: String, stars: [HomeStar]) -> EpochMs? {
        if let star = stars.first(where: { $0.id == conversationId }) { return star.lastActiveAt }
        for star in stars {
            if let kid = star.kids.first(where: { $0.id == conversationId }) { return kid.lastActiveAt }
        }
        return nil
    }

    /// The state the slip's words were read at, as the desktop slip keys its read. Read again when it changes: a cat
    /// starts or stops there, another cat takes over, it starts or stops waiting for him, or someone spoke there.
    public static func readKey(conversationId: String, working: [WorkingItem], waiting: [WaitingItem],
                               lastActiveAt: EpochMs?) -> String {
        let run = working.first { $0.id == conversationId }
        let asks = waiting.contains { $0.conversationId == conversationId }
        return [run == nil ? "0" : "1", run?.cat?.id ?? "", asks ? "1" : "0", lastActiveAt.map(String.init) ?? ""]
            .joined(separator: "|")
    }
}

/// Which glance reads are wanted, sent and still count. One ask per conversation: the state it was asked for and its
/// own serial. Only the answer to a conversation's latest ask is kept: once a newer state is wanted, the answer to
/// the earlier ask no longer counts, even when it lands before the newer one is sent.
public struct GlanceAsks: Sendable {
    public struct Ask: Equatable, Sendable {
        public let key: String
        public let serial: Int
    }

    private var wanted: [String: String] = [:]
    private var asked: [String: Ask] = [:]
    private var serial = 0

    public init() {}

    /// `id` is wanted at `key`; false when that very state was already asked and nothing more is to send.
    public mutating func want(_ id: String, key: String) -> Bool {
        if wanted[id] == nil, asked[id]?.key == key { return false }
        if let earlier = asked[id], earlier.key != key { asked[id] = nil }
        wanted[id] = key
        return true
    }

    /// Everything wanted, now asked, in batches of at most `size`.
    public mutating func send(batchesOf size: Int) -> [[(id: String, ask: Ask)]] {
        let ids = wanted.keys.sorted()
        var out: [[(id: String, ask: Ask)]] = []
        for start in stride(from: 0, to: ids.count, by: max(1, size)) {
            out.append(ids[start..<min(start + max(1, size), ids.count)].map { id in
                serial += 1
                let ask = Ask(key: wanted[id] ?? "", serial: serial)
                asked[id] = ask
                return (id, ask)
            })
        }
        wanted = [:]
        return out
    }

    /// Whether the answer to `ask` is still the one to show for `id`.
    public func counts(_ id: String, _ ask: Ask) -> Bool {
        asked[id] == ask
    }

    /// The read failed: the next want asks again.
    public mutating func failed(_ id: String, _ ask: Ask) {
        if asked[id] == ask { asked[id] = nil }
    }
}
