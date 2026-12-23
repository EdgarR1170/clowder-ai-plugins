import Foundation

/// Memory receipts in a conversation, as the web chat shows them (the owner's 11-27 choice, option A): a memory write no one has
/// to approve is not its own message. Its receipt folds into the reply of the turn that wrote it, as one quiet line;
/// with no such reply on screen it folds in place, and a cat's consecutive in-place receipts share one line.
///
/// Ported from the host web: `lib/memory-receipt-fold.ts` (fold, rows, summary) and
/// `components/memory-groups/memory-group-source.ts` (`readMemoryGroup`). A receipt is a cat message whose one
/// block is a card with `meta.kind == "memory_group"`; its rows are `meta.memoryGroup.rows`.
public enum MemoryReceipts {
    /// Outcomes of a direct write that wrote (or replayed an identical earlier write): shared `REMEMBER_WRITTEN_OUTCOMES`.
    public static let writtenOutcomes: Set<String> = ["applied", "replayed", "forgotten", "saved", "updated", "written", "joined", "deduped"]
    /// Shared `REMEMBER_TARGETS`.
    public static let targets: Set<String> = [
        "profile", "taste", "person", "person_defer", "person_abstain", "person_revision", "entity", "event_correction", "matter",
    ]
    /// Rows whose original card asks a person to decide; such a receipt stays where it is, never folded.
    static let decidedByAPerson: Set<String> = ["profile", "taste", "person", "entity", "event_correction"]
    /// Producers of the original proposal cards (`memory-group-source.ts`).
    static let producers: [String: String] = [
        "profile": "F231", "taste": "F221", "person": "F276", "entity": "F260", "event_correction": "F321",
    ]
    static let matterOperations: Set<String> = ["create", "append", "edit", "correct", "retire_entry", "retire", "forget"]

    public struct MatterWriteRef: Hashable, Sendable {
        public var actorKey: String
        public var requestId: String
        public var operation: String
        public var revision: Int
    }

    /// One row of a receipt (shared `RememberGroupRow`).
    public struct Row: Hashable, Sendable {
        public var itemId: String
        public var target: String
        /// `nil` when the row carries none; such a row did not write.
        public var statusCode: Int?
        public var proposalId: String?
        public var messageId: String?
        public var resultRef: String?
        public var matterWriteRef: MatterWriteRef?
        public var personId: String?
        public var status: String?
        public var error: String?

        public init(itemId: String, target: String, statusCode: Int?, proposalId: String? = nil, messageId: String? = nil,
                    resultRef: String? = nil, matterWriteRef: MatterWriteRef? = nil, personId: String? = nil,
                    status: String? = nil, error: String? = nil) {
            self.itemId = itemId
            self.target = target
            self.statusCode = statusCode
            self.proposalId = proposalId
            self.messageId = messageId
            self.resultRef = resultRef
            self.matterWriteRef = matterWriteRef
            self.personId = personId
            self.status = status
            self.error = error
        }
    }

    /// A receipt's rows as the card draws them, validated as the web's `readMemoryGroup`.
    public struct Group: Hashable, Sendable {
        public var groupId: String
        public var rows: [Row]
    }

    // MARK: Reading a receipt

    static func memoryGroup(_ card: MessageBlock.Card) -> JSONValue? {
        guard card.meta?["kind"]?.stringValue == "memory_group" else { return nil }
        return card.meta?["memoryGroup"]
    }

    /// The receipt card of a message: a cat message whose only block is a `memory_group` card.
    public static func card(of message: Message) -> MessageBlock.Card? {
        guard message.author.kind == .cat, message.blocks.count == 1, case .card(let card) = message.blocks[0],
              memoryGroup(card) != nil else { return nil }
        return card
    }

    /// Shared `readEmptyRememberGroup`: a settled receipt with nothing left to show.
    static func isEmptyGroup(_ group: JSONValue) -> Bool {
        guard let object = group.objectValue, object["v"]?.intValue == 1, let id = object["groupId"]?.stringValue, !id.isEmpty else { return false }
        if object["empty"]?.boolValue == true { return true }
        if let rows = object["rows"]?.objectValue { return rows.isEmpty }
        return false
    }

    /// The card's group, validated like the web (`v: 1`, a group id, at most four well-formed rows); `nil` when the
    /// card cannot be shown (the web says 「这组记忆暂时无法显示。」). An empty receipt reads as a group without rows.
    public static func group(of card: MessageBlock.Card) -> Group? {
        guard let raw = memoryGroup(card), let object = raw.objectValue else { return nil }
        guard let groupId = object["groupId"]?.stringValue, !groupId.isEmpty else { return nil }
        if isEmptyGroup(raw) { return Group(groupId: groupId, rows: []) }
        guard object["v"]?.intValue == 1, let rows = object["rows"]?.arrayValue, rows.count <= 4 else { return nil }
        var parsed: [Row] = []
        for value in rows {
            guard let row = strictRow(value) else { return nil }
            parsed.append(row)
        }
        return Group(groupId: groupId, rows: parsed)
    }

    private static func optionalString(_ object: [String: JSONValue], _ key: String) -> (ok: Bool, value: String?) {
        guard let value = object[key] else { return (true, nil) }
        guard let string = value.stringValue else { return (false, nil) }
        return (true, string)
    }

    private static func strictRow(_ value: JSONValue) -> Row? {
        guard let o = value.objectValue, let itemId = o["itemId"]?.stringValue, !itemId.isEmpty,
              let target = o["target"]?.stringValue, targets.contains(target),
              let code = o["statusCode"]?.doubleValue, code == code.rounded() else { return nil }
        var strings: [String: String] = [:]
        for key in ["proposalId", "messageId", "resultRef", "personId", "status", "error"] {
            let read = optionalString(o, key)
            guard read.ok else { return nil }
            if let v = read.value { strings[key] = v }
        }
        var ref: MatterWriteRef?
        if let rawRef = o["matterWriteRef"] {
            guard let parsedRef = writeRef(rawRef) else { return nil }
            ref = parsedRef
        }
        return Row(itemId: itemId, target: target, statusCode: Int(code), proposalId: strings["proposalId"],
                   messageId: strings["messageId"], resultRef: strings["resultRef"], matterWriteRef: ref,
                   personId: strings["personId"], status: strings["status"], error: strings["error"])
    }

    /// Shared `matterWriteRefSchema` (strict: these four keys only).
    static func writeRef(_ value: JSONValue) -> MatterWriteRef? {
        guard let o = value.objectValue, Set(o.keys) == ["actorKey", "requestId", "operation", "revision"],
              let actorKey = o["actorKey"]?.stringValue, !actorKey.isEmpty,
              let requestId = o["requestId"]?.stringValue, !requestId.isEmpty,
              let operation = o["operation"]?.stringValue, matterOperations.contains(operation),
              let revision = o["revision"]?.intValue, revision >= 1 else { return nil }
        return MatterWriteRef(actorKey: actorKey, requestId: requestId, operation: operation, revision: revision)
    }

    /// The rows of a receipt message as written, without validation (web `memoryReceiptRows`): what the folded line counts.
    public static func rows(of message: Message) -> [Row] {
        guard let card = card(of: message), let rows = memoryGroup(card)?["rows"]?.arrayValue else { return [] }
        return rows.compactMap { value in
            guard let o = value.objectValue else { return nil }
            return Row(itemId: o["itemId"]?.stringValue ?? "", target: o["target"]?.stringValue ?? "",
                       statusCode: o["statusCode"]?.intValue, proposalId: o["proposalId"]?.stringValue,
                       messageId: o["messageId"]?.stringValue, resultRef: o["resultRef"]?.stringValue,
                       matterWriteRef: o["matterWriteRef"].flatMap(writeRef), personId: o["personId"]?.stringValue,
                       status: o["status"]?.stringValue, error: o["error"]?.stringValue)
        }
    }

    /// A row that wrote (or replayed an identical write) by its business result; a row with no outcome is an older
    /// receipt its card calls completed. Any other answer wrote nothing, whatever its HTTP status.
    public static func written(_ row: Row) -> Bool {
        guard let code = row.statusCode, code < 400, row.error == nil else { return false }
        return row.status.map(writtenOutcomes.contains) ?? true
    }

    /// The page a row landed on: a person revision's result is a claim or an event of that person's page.
    public static func page(_ row: Row) -> String {
        row.target == "person_revision" ? (row.personId ?? row.resultRef ?? row.itemId) : (row.resultRef ?? row.personId ?? row.itemId)
    }

    /// A proposal row whose original card stands elsewhere in the conversation (web `isMemoryGroupProposal`).
    public static func isProposal(_ row: Row) -> Bool {
        (row.statusCode ?? 400) < 400 && row.error == nil && !(row.proposalId ?? "").isEmpty && producers[row.target] != nil
    }
}
