import Foundation

extension MemoryReceipts {
    /// The receipts one row carries: under a reply (`inPlace == false`), or as a receipt line of its own.
    public struct Fold: Hashable, Sendable {
        public var receipts: [Message]
        public var inPlace: Bool
    }

    /// The conversation's rows with receipts folded away, and per carrying row id the receipts it carries, in order.
    public struct Layout: Hashable, Sendable {
        public var rows: [Message]
        public var folds: [String: Fold]

        public static let empty = Layout(rows: [], folds: [:])
    }

    /// A receipt the chat folds (web `foldable`): `nil` for any other message, including a receipt that waits for a
    /// person's decision (it stays where it is) or one the web cannot read as rows (kept visible).
    static func foldable(_ message: Message) -> (turn: String?, empty: Bool)? {
        guard let card = card(of: message), let group = memoryGroup(card) else { return nil }
        if isEmptyGroup(group) { return (nil, true) }
        guard let rows = group["rows"]?.arrayValue else { return nil }
        let waitsForAPerson = rows.contains { row in
            !(row["proposalId"]?.stringValue ?? "").isEmpty && decidedByAPerson.contains(row["target"]?.stringValue ?? "")
        }
        if waitsForAPerson { return nil }
        return (group["turnInvocationId"]?.stringValue, rows.isEmpty)
    }

    /// Web `foldMemoryReceipts`. A turn's receipts go under its response; with no response, under the turn's last reply;
    /// only a reply that can carry them (`canHost`, by default the gateway's `replyTurn.canHostMemory`) takes them,
    /// otherwise they wait in place rather than visit an earlier message. In-place receipts of one cat in a row share
    /// one line. Empty receipts disappear.
    public static func fold(_ messages: [Message], canHost: (Message) -> Bool = { $0.replyTurn?.canHostMemory == true }) -> Layout {
        let receipts = messages.map { foldable($0) }
        // Only a turn that wrote a receipt needs a host.
        let receiptTurns = Set(receipts.compactMap { receipt -> String? in
            guard let receipt, !receipt.empty else { return nil }
            return receipt.turn
        })
        guard receipts.contains(where: { $0 != nil }) else { return Layout(rows: messages, folds: [:]) }
        var responseOf: [String: Message] = [:]
        var lastOf: [String: Message] = [:]
        for (message, receipt) in zip(messages, receipts) where receipt == nil {
            guard let turn = message.replyTurn, receiptTurns.contains(turn.invocationId) else { continue }
            if turn.response { responseOf[turn.invocationId] = message } else { lastOf[turn.invocationId] = message }
        }
        var replyOfTurn: [String: String] = [:]
        for (turn, message) in lastOf where responseOf[turn] == nil && canHost(message) { replyOfTurn[turn] = message.id }
        for (turn, message) in responseOf where canHost(message) { replyOfTurn[turn] = message.id }

        var folds: [String: Fold] = [:]
        var kept: [Message] = []
        for (message, receipt) in zip(messages, receipts) {
            guard let receipt else {
                kept.append(message)
                continue
            }
            if receipt.empty { continue }
            if let turn = receipt.turn, let host = replyOfTurn[turn] {
                folds[host, default: Fold(receipts: [], inPlace: false)].receipts.append(message)
                continue
            }
            if let previous = kept.last, previous.author.catId == message.author.catId,
               let fold = folds[previous.id], fold.inPlace {
                folds[previous.id]?.receipts.append(message)
                continue
            }
            kept.append(message)
            folds[message.id] = Fold(receipts: [message], inPlace: true)
        }
        return Layout(rows: kept, folds: folds)
    }

    /// What a folded line says, counted from the receipts themselves (web `summarizeMemoryReceipts`).
    public struct Summary: Hashable, Sendable {
        public var written: Int
        /// Every failure still on a receipt: a retried request rewrites its own receipt, so one left was never recovered.
        public var failed: Int
        /// Distinct pages the written rows landed on, in order.
        public var pages: [String]
        /// Every written row with its own read (a page, or one write receipt of it), in order: the first that reads
        /// names the line.
        public var nameCandidates: [Row]
    }

    public static func summarize(_ receipts: [Message]) -> Summary {
        let rows = receipts.flatMap(rows(of:))
        let writtenRows = rows.filter(written)
        var seenReads = Set<String>()
        var candidates: [Row] = []
        for row in writtenRows {
            let write = row.matterWriteRef.map { "\($0.actorKey):\($0.requestId)" } ?? ""
            if seenReads.insert("\(row.target):\(page(row)):\(write)").inserted { candidates.append(row) }
        }
        var seenPages = Set<String>()
        let pages = writtenRows.map(page).filter { seenPages.insert($0).inserted }
        return Summary(written: writtenRows.count, failed: rows.count - writtenRows.count, pages: pages, nameCandidates: candidates)
    }
}
