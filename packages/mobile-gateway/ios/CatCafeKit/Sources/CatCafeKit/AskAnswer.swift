import Foundation

/// What he can answer on a Home card: the mailbox's own actions, so an answer means the same in both places and on the
/// desktop. 「处理了」 and 「不用我做」 are for an @; an approval is decided on its own card.
public enum AskAnswer: Sendable, CaseIterable {
    case done, ignore, notNow, notForMe

    func request(for items: [OwnerAttentionItem]) -> OwnerAttentionActionRequest {
        let targets = items.map { OwnerAttentionActionTarget(id: $0.id, version: $0.version) }
        switch self {
        case .done: return OwnerAttentionActionRequest(action: "mark_done", items: targets)
        case .notNow: return OwnerAttentionActionRequest(action: "not_now", items: targets)
        case .notForMe: return OwnerAttentionActionRequest(action: "set_verdict", items: targets, needsOwner: false)
        case .ignore:
            return OwnerAttentionActionRequest(action: items.first?.kind == "decision" ? "ignore_decision" : "ignore", items: targets)
        }
    }

    /// Whether an item still open already stands as he answers it: put off, or read as not his to do.
    func alreadyStands(on item: OwnerAttentionItem, nowMs: EpochMs) -> Bool {
        switch self {
        case .notForMe: item.mention?.judgement?["needsOwner"]?.boolValue == false
        case .notNow: (item.mention?.snoozedUntil ?? item.snoozedUntil ?? 0) > nowMs
        case .done, .ignore: false
        }
    }

    /// What leaves Home with the answer to `shown`. 「先不看」 is about the conversation: everything waiting there. 「处理了」
    /// and 「忽略」 on an @ close the earlier ones of its conversation, as the mailbox shows them folded under it.
    public func leaving(_ shown: WaitingItem, from waiting: [WaitingItem]) -> [String] {
        let others = waiting.filter { $0.id != shown.id && $0.conversationId == shown.conversationId }
        switch self {
        case .notNow: return [shown.id] + others.map(\.id)
        case .done, .ignore:
            guard shown.isMention else { return [shown.id] }
            return [shown.id] + others.filter { $0.isMention && $0.at <= shown.at }.map(\.id)
        case .notForMe: return [shown.id]
        }
    }
}

/// How an answer came out.
public enum AskOutcome: Sendable, Equatable {
    /// It stands as he answered, by this press or already.
    case landed
    /// It no longer waits on him, for another reason than this answer.
    case gone
    /// It says something his card did not, so nothing was written.
    case changed
    /// Still waiting on him, and pressing again may do it.
    case open
    /// Nobody could be asked; the next press asks before it writes.
    case unknown

    /// It no longer belongs on Home.
    public var leavesHome: Bool { self == .landed || self == .gone }
}

public struct AskAnswered: Sendable, Equatable {
    public var outcome: AskOutcome
    /// The mailbox's own way back, where this answer has one.
    public var undo: OwnerAttentionActionRequest?
    /// The ask was closed by it. 「不用我做」 on an @ he had already read does that, and otherwise leaves it listed.
    public var closed = false
    /// Where the write stands among the homes; nil when nothing was written or the gateway did not say.
    public var write: HomeWrite?

    public init(_ outcome: AskOutcome, undo: OwnerAttentionActionRequest? = nil, closed: Bool = false, write: HomeWrite? = nil) {
        self.outcome = outcome
        self.undo = undo
        self.closed = closed
        self.write = write
    }
}

/// The mailbox, as an answer given on Home uses it.
@MainActor
public protocol AskMailbox {
    /// The item as the mailbox holds it, unless an earlier write on it has no answer yet: that one is read again first.
    func held(_ id: String) -> OwnerAttentionItem?
    /// A write on it may have landed without an answer.
    func unanswered(_ id: String) -> Bool
    /// The item read again from the host; nil when nobody could be asked.
    func read(_ id: String) async -> OwnerAttentionItemReadV1?
    /// Writes; nil when no answer came back.
    func act(_ request: OwnerAttentionActionRequest, on items: [OwnerAttentionItem]) async -> OwnerAttentionActionResponse?
}

/// What the host's read of an ask leaves to do: the item to write on, or how it already stands.
private enum Standing {
    case write(OwnerAttentionItem)
    case settled(AskOutcome)
}

/// Answers an ask through the mailbox's own action, for exactly the words on the card he pressed: the desktop's
/// `answerAskAsShown` (`answer-mailbox-ask.ts`), step for step. The version sent is of an item saying those words: one
/// the mailbox holds, or, when it holds none, holds others, or an earlier write on it is still unanswered, one read by
/// its id first. The version also moves when a cat talks on in the conversation, so an ask that moved and still says
/// the same is written once more.
///
/// `ids`: the ask his card draws first, then what 「先不看」 puts off with it, as they stand. One that no longer waits, or
/// is put off already, needs nothing; one that cannot be read holds the whole conversation, which is only said to be
/// put off when it is.
@MainActor
public func answerAskAsShown(_ mailbox: some AskMailbox, _ answer: AskAnswer, _ shown: WaitingItem, along: [String] = [],
                             nowMs: EpochMs) async -> AskAnswered {
    let ids = [shown.id] + along
    // Whether a write on any of these may have landed without an answer: only then is "not known" the true word.
    var mayHaveLanded = ids.contains(where: mailbox.unanswered)

    /// Whether the mailbox's item says what his card was drawn from: the whole of the cat's words, and an @'s ask line.
    func saysWhatHeSaw(_ item: OwnerAttentionItem) -> Bool {
        guard let sourceHash = shown.sourceHash else { return false }
        if item.kind == "mention" { return item.ask == shown.ask && item.mention?.sourceHash == sourceHash }
        return item.kind == "decision" && item.sourceHash == sourceHash
    }

    func judge(_ read: OwnerAttentionItemReadV1?, id: String) -> Standing {
        guard let read, read.state != "unknown" else { return .settled(.unknown) }
        if read.state != "open" || read.hiddenBy != nil {
            // Only the way he answers it now counts as his answer: one he replied to has ended, but not by 「处理了」.
            let mention = read.state == "settled" && read.settled?["kind"]?.stringValue == "mention"
            let closedAs = mention ? read.settled?["handledReason"]?.stringValue : nil
            let ignored = closedAs == "ignored" || (read.state == "open" && read.hiddenBy == "personal_ignore")
            return .settled((answer == .done && closedAs == "done") || (answer == .ignore && ignored) ? .landed : .gone)
        }
        guard let item = read.item else { return .settled(.open) }
        if answer.alreadyStands(on: item, nowMs: nowMs) { return .settled(.landed) }
        return id != shown.id || saysWhatHeSaw(item) ? .write(item) : .settled(.changed)
    }

    /// One outcome for all he answered: what stands in the way, else how it already stands; nil when some is to be written.
    func outcome(of standings: [Standing]) -> AskOutcome? {
        let settled = standings.compactMap { if case .settled(let outcome) = $0 { outcome } else { nil } }
        for inTheWay in [AskOutcome.changed, .unknown, .open] where settled.contains(inTheWay) { return inTheWay }
        guard settled.count == standings.count else { return nil }
        return settled.contains(.landed) ? .landed : .gone
    }

    func say(_ outcome: AskOutcome) -> AskAnswered {
        AskAnswered(outcome == .unknown && !mayHaveLanded ? .open : outcome)
    }

    var standings: [Standing] = []
    for id in ids {
        // One the list already shows as he answers it is read by its id: written again, its three days would start over.
        if let item = mailbox.held(id), !answer.alreadyStands(on: item, nowMs: nowMs), id != shown.id || saysWhatHeSaw(item) {
            standings.append(.write(item))
        } else {
            standings.append(judge(await mailbox.read(id), id: id))
        }
    }
    var writes = 1
    while true {
        if let outcome = outcome(of: standings) { return say(outcome) }
        let items = standings.compactMap { if case .write(let item) = $0 { item } else { nil } }
        let request = answer.request(for: items)
        let result = await mailbox.act(request, on: items)
        if let result, result.isDone {
            let written = items.contains { $0.id == shown.id }
            return AskAnswered(.landed, undo: written ? result.undo(of: request) : nil,
                               closed: result.items?.contains { $0.id == shown.id && $0.state == "settled" } ?? false,
                               write: result.home)
        }
        let refused = result?.outcome == "not_done" ? result : nil
        if refused == nil { mayHaveLanded = true }
        // A refusal carries the read it was made on. A lost answer is read again; then he presses again himself.
        var reads = refused?.items ?? []
        if refused == nil {
            for item in items { if let read = await mailbox.read(item.id) { reads.append(read) } }
        }
        for index in standings.indices {
            guard case .write(let item) = standings[index] else { continue }
            let read = reads.first { $0.id == item.id }
            // Refused, so not written: one the host could not read just now is still the one he answers.
            if refused != nil, read == nil || read?.state == "unknown" { continue }
            standings[index] = judge(read, id: item.id)
        }
        let again = refused?.reason == "changed" || refused?.reason == "read_failed"
        if outcome(of: standings) == nil, !again || writes == 2 { return AskAnswered(.open) }
        writes += 1
    }
}
