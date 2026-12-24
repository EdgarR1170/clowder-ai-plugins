import Foundation
import XCTest
@testable import CatCafeKit

/// Lets the receipt fixtures below write row fields as the host JSON reads: `"status": "applied"`.
extension JSONValue: ExpressibleByStringLiteral {
    public init(stringLiteral value: String) { self = .string(value) }
}

/// Ported from the host web's `lib/__tests__/memory-receipt-fold.test.ts` (the owner's 11-27 choice, option A): a memory receipt
/// no one has to approve folds into the reply of its turn; with no reply to sit under it folds in place.
/// All ids and words are made up.
final class MemoryReceiptsTests: XCTestCase {
    private func user(_ id: String) -> Message {
        Message(id: id, conversationId: "thread_demo_main", author: .owner, text: "问一句", at: 1)
    }

    private func reply(_ id: String, _ turn: String, cat: String = "opus55", response: Bool = true, canHost: Bool = true) -> Message {
        Message(id: id, conversationId: "thread_demo_main", author: Author(kind: .cat, catId: cat), text: "回你的话", at: 2,
                replyTurn: ReplyTurn(invocationId: turn, response: response, canHostMemory: canHost))
    }

    private func receipt(_ id: String, _ rows: [JSONValue], turn: String? = nil, cat: String = "opus55",
                         group: [String: JSONValue]? = nil) -> Message {
        var memoryGroup: [String: JSONValue] = ["v": .int(1), "groupId": .string("remember_\(id)"), "rows": .array(rows)]
        if let turn { memoryGroup["turnInvocationId"] = .string(turn) }
        let card = MessageBlock.Card(title: "这次记忆提交结果", meta: .object([
            "kind": .string("memory_group"), "memoryGroup": .object(group ?? memoryGroup),
        ]))
        return Message(id: id, conversationId: "thread_demo_main", author: Author(kind: .cat, catId: cat),
                       text: "这次提交的 \(rows.count) 项记忆", at: 3, blocks: [.card(card)])
    }

    private func row(_ fields: [String: JSONValue]) -> JSONValue { .object(fields) }
    private var written: [JSONValue] {
        [row(["itemId": "one", "target": "matter", "statusCode": .int(200), "resultRef": "matter_1", "status": "applied"])]
    }
    private var failed: [JSONValue] { [row(["itemId": "one", "target": "matter", "statusCode": .int(404), "error": "not_available"])] }
    private var awaiting: [JSONValue] {
        [row(["itemId": "one", "target": "taste", "statusCode": .int(200), "proposalId": "taste-1", "status": "pending"])]
    }

    private func ids(_ messages: [Message]) -> [String] { messages.map(\.id) }
    private func folded(_ layout: MemoryReceipts.Layout, _ host: String) -> [String]? { layout.folds[host].map { ids($0.receipts) } }

    func testEmptyReceiptsDisappear() {
        XCTAssertEqual(ids(MemoryReceipts.fold([reply("r", "turn-1"), receipt("resolved", [], turn: "turn-1")]).rows), ["r"])
        for state: [String: JSONValue] in [["empty": .bool(true)], ["rows": .object([:])]] {
            let closed = receipt("closed", [], group: ["v": .int(1), "groupId": "closed"].merging(state) { $1 })
            let layout = MemoryReceipts.fold([reply("r", "turn-1"), closed])
            XCTAssertEqual(ids(layout.rows), ["r"])
            XCTAssertTrue(layout.folds.isEmpty)
        }
    }

    func testUnsupportedHistoryStaysVisible() {
        for group: [String: JSONValue] in [
            ["v": .int(1), "groupId": "invalid", "rows": .object(["unexpected": .bool(true)])],
            ["v": .int(2), "groupId": "future", "rows": .object([:])],
        ] {
            XCTAssertEqual(ids(MemoryReceipts.fold([receipt("invalid", [], group: group)]).rows), ["invalid"])
        }
    }

    func testEveryReceiptOfATurnMovesIntoItsReplyEvenAcrossAnotherCat() {
        let layout = MemoryReceipts.fold([
            user("u"), reply("r", "turn-1"), receipt("m1", failed, turn: "turn-1"),
            reply("sol", "turn-sol", cat: "codex61-sol"), receipt("m2", written, turn: "turn-1"), receipt("m3", written, turn: "turn-1"),
        ])
        XCTAssertEqual(ids(layout.rows), ["u", "r", "sol"])
        XCTAssertEqual(folded(layout, "r"), ["m1", "m2", "m3"])
        XCTAssertEqual(layout.folds["r"]?.inPlace, false)
    }

    func testAReceiptWaitingForAPersonStaysWhereItIs() {
        let layout = MemoryReceipts.fold([reply("r", "turn-1"), receipt("ask", awaiting, turn: "turn-1")])
        XCTAssertEqual(ids(layout.rows), ["r", "ask"])
        XCTAssertTrue(layout.folds.isEmpty)
    }

    func testReceiptsWithoutAReplyFoldInPlaceMergingOneCatsConsecutiveOnes() {
        let layout = MemoryReceipts.fold([
            user("u"), receipt("old1", written), receipt("old2", written), reply("sol", "turn-sol", cat: "codex61-sol"),
            receipt("old3", written), receipt("stopped", written, turn: "turn-gone"),
        ])
        XCTAssertEqual(ids(layout.rows), ["u", "old1", "sol", "old3"])
        XCTAssertEqual(folded(layout, "old1"), ["old1", "old2"])
        XCTAssertEqual(folded(layout, "old3"), ["old3", "stopped"])
        XCTAssertEqual(layout.folds["old1"]?.inPlace, true)
    }

    func testStandaloneReceiptsOfDifferentCatsDoNotMerge() {
        XCTAssertEqual(ids(MemoryReceipts.fold([receipt("a", written), receipt("b", written, cat: "codex61-sol")]).rows), ["a", "b"])
    }

    func testReceiptsWaitInPlaceUntilTheReplyHasSomethingToShow() {
        let steps = [user("u"), reply("r", "turn-1"), receipt("m1", written, turn: "turn-1"), receipt("m2", written, turn: "turn-1")]
        let early = MemoryReceipts.fold(steps) { $0.id != "r" }
        XCTAssertEqual(ids(early.rows), ["u", "r", "m1"])
        XCTAssertEqual(folded(early, "m1"), ["m1", "m2"])
        let later = MemoryReceipts.fold(steps) { _ in true }
        XCTAssertEqual(ids(later.rows), ["u", "r"])
        XCTAssertEqual(folded(later, "r"), ["m1", "m2"])
    }

    func testWaitsForTheResponseEvenWhenTheCatSaidSomethingMidTurn() {
        let midTurn = reply("post", "turn-1", response: false)
        let layout = MemoryReceipts.fold([midTurn, reply("r", "turn-1"), receipt("m", written, turn: "turn-1")]) { $0.id != "r" }
        XCTAssertEqual(ids(layout.rows), ["post", "r", "m"])
        XCTAssertEqual(Array(layout.folds.keys), ["m"])
    }

    func testWithoutAResponseJoinsTheTurnsLastMessage() {
        let layout = MemoryReceipts.fold([reply("first", "turn-1", response: false), reply("second", "turn-1", response: false),
                                          receipt("m", written, turn: "turn-1")])
        XCTAssertEqual(Array(layout.folds.keys), ["second"])
    }

    func testAttachesToTheResponseRatherThanAMidTurnPost() {
        let layout = MemoryReceipts.fold([reply("post", "turn-1", response: false), reply("r", "turn-1"), receipt("m", written, turn: "turn-1")])
        XCTAssertEqual(Array(layout.folds.keys), ["r"])
    }

    func testByDefaultOnlyAReplyTheGatewayMarksCanHostTakesTheFold() {
        let carded = reply("r", "turn-1", canHost: false)
        let layout = MemoryReceipts.fold([carded, receipt("m", written, turn: "turn-1")])
        XCTAssertEqual(ids(layout.rows), ["r", "m"])
        XCTAssertEqual(folded(layout, "m"), ["m"])
    }

    func testAsksWhetherAReplyCanHostOnlyForTurnsThatWroteAReceipt() {
        var asked: [String] = []
        _ = MemoryReceipts.fold([reply("r1", "turn-1"), reply("r2", "turn-2"), receipt("m", written, turn: "turn-2")]) {
            asked.append($0.id)
            return true
        }
        XCTAssertEqual(asked, ["r2"])
    }

    // MARK: Summary (the folded line)

    func testCountsWritesByBusinessResult() {
        let summary = MemoryReceipts.summarize([
            receipt("a", written + [
                row(["itemId": "two", "target": "matter", "statusCode": .int(200), "resultRef": "matter_1", "status": "replayed"]),
                row(["itemId": "three", "target": "matter", "statusCode": .int(200), "resultRef": "matter_2"]),
            ]),
            receipt("b", [
                row(["itemId": "one", "target": "person_revision", "statusCode": .int(200), "status": "not_available"]),
                row(["itemId": "two", "target": "person_revision", "statusCode": .int(200), "status": "conflict"]),
                row(["itemId": "three", "target": "person_revision", "statusCode": .int(200), "status": "applied", "personId": "p1", "resultRef": "c1"]),
            ]),
            receipt("c", failed),
        ])
        XCTAssertEqual(summary.written, 4)
        XCTAssertEqual(summary.failed, 3)
        XCTAssertEqual(summary.pages, ["matter_1", "matter_2", "p1"])
        XCTAssertEqual(summary.nameCandidates.map(MemoryReceipts.page), ["matter_1", "matter_2", "p1"])
        XCTAssertEqual(summary.nameCandidates.first?.itemId, "one")
    }

    func testTwoWritesToOnePageAreOnePageButTwoNameCandidates() {
        func write(_ item: String, _ request: String) -> JSONValue {
            row(["itemId": .string(item), "target": "matter", "statusCode": .int(200), "status": "applied", "resultRef": "matter_1",
                 "matterWriteRef": .object(["actorKey": "cat:opus55", "requestId": .string(request), "operation": "append", "revision": .int(1)])])
        }
        let summary = MemoryReceipts.summarize([receipt("a", [write("one", "r1"), write("two", "r2")])])
        XCTAssertEqual(summary.pages, ["matter_1"])
        XCTAssertEqual(summary.nameCandidates.map(\.itemId), ["one", "two"])
    }

    func testOnlyFailuresHaveNoPage() {
        XCTAssertEqual(MemoryReceipts.summarize([receipt("c", failed)]), MemoryReceipts.Summary(written: 0, failed: 1, pages: [], nameCandidates: []))
    }

    // MARK: The card's rows (web readMemoryGroup)

    func testTheCardReadsAValidGroupAndRefusesAMalformedOne() throws {
        let ref: JSONValue = .object(["actorKey": "agent:opus55", "requestId": "req_1", "operation": "append", "revision": .int(3)])
        let good = receipt("g", [row(["itemId": "one", "target": "matter", "statusCode": .int(200), "status": "applied",
                                      "resultRef": "matter_1", "matterWriteRef": ref, "turnInvocationId": "turn-1"])])
        let group = try XCTUnwrap(MemoryReceipts.card(of: good).flatMap(MemoryReceipts.group(of:)))
        XCTAssertEqual(group.rows.first?.matterWriteRef, MemoryReceipts.MatterWriteRef(actorKey: "agent:opus55", requestId: "req_1", operation: "append", revision: 3))
        let badRef: JSONValue = .object(["actorKey": "a", "requestId": "b", "operation": "append", "revision": .int(1), "extra": .bool(true)])
        for rows: [JSONValue] in [
            [row(["itemId": "", "target": "matter", "statusCode": .int(200)])],
            [row(["itemId": "one", "target": "unknown", "statusCode": .int(200)])],
            [row(["itemId": "one", "target": "matter", "statusCode": .number(200.5)])],
            [row(["itemId": "one", "target": "matter", "statusCode": .int(200), "error": .int(1)])],
            [row(["itemId": "one", "target": "matter", "statusCode": .int(200), "matterWriteRef": badRef])],
            Array(repeating: written[0], count: 5),
        ] {
            XCTAssertNil(MemoryReceipts.card(of: receipt("x", rows)).flatMap(MemoryReceipts.group(of:)), "\(rows)")
        }
        XCTAssertEqual(MemoryReceipts.card(of: receipt("e", [], group: ["v": .int(1), "groupId": "e", "empty": .bool(true)])).flatMap(MemoryReceipts.group(of:))?.rows, [])
    }

    func testWrittenFollowsTheSharedOutcomes() {
        func r(_ code: Int?, status: String? = nil, error: String? = nil) -> MemoryReceipts.Row {
            MemoryReceipts.Row(itemId: "i", target: "matter", statusCode: code, status: status, error: error)
        }
        XCTAssertTrue(MemoryReceipts.written(r(200)))
        XCTAssertTrue(MemoryReceipts.written(r(201, status: "applied")))
        XCTAssertFalse(MemoryReceipts.written(r(200, status: "stale_ignored")))
        XCTAssertFalse(MemoryReceipts.written(r(409, error: "conflict")))
        XCTAssertFalse(MemoryReceipts.written(r(200, error: "x")))
        XCTAssertFalse(MemoryReceipts.written(r(nil)))
    }

    // MARK: Matter write helpers

    func testDiffKeepsOnlyTheChangedLines() {
        let d = MatterWrite.diff(before: "a\nb\nc\nd", after: "a\nB\nC\nd")
        XCTAssertEqual(d.removed, "b\nc")
        XCTAssertEqual(d.added, "B\nC")
        XCTAssertEqual(MatterWrite.diff(before: "", after: "new").added, "new")
        XCTAssertEqual(MatterWrite.diff(before: "same", after: "same").removed, "")
    }

    func testAMultiSourceWriteSharesOneSummary() throws {
        let json = """
        {"operation":"append","matter":{"matterId":"m1","title":"示例事情页","revision":3},"recordedAt":1795960000000,
         "entries":[
          {"entryId":"e1","status":"active","source":{"threadId":"t1","messageId":"a","author":{"kind":"user","userId":"u"},"timestamp":1},"sourceStatus":"current","summary":"同一句","summaryAuthor":{"kind":"agent","catId":"opus55"},"recordedAt":5,"attribution":"author"},
          {"entryId":"e2","status":"active","source":{"kind":"thread","threadId":"t2","origin":"invocation"},"sourceStatus":"thread_only","summary":"同一句","summaryAuthor":{"kind":"agent","catId":"opus55"},"recordedAt":5,"attribution":"author"},
          {"entryId":"e3","status":"active","source":{"threadId":"t1","messageId":"b"},"sourceStatus":"current","summary":"另一句","recordedAt":5,"attribution":"author"}
         ],"futureField":true}
        """
        let snapshot = try JSONDecoder().decode(MatterWriteSnapshot.self, from: Data(json.utf8))
        XCTAssertEqual(snapshot.matter.title, "示例事情页")
        XCTAssertEqual(snapshot.entries[0].summaryAuthor, .agent(catId: "opus55"))
        XCTAssertEqual(snapshot.entries[1].source.kind, "thread")
        XCTAssertEqual(MatterWrite.groupEntries(snapshot.entries).map { $0.entries.map(\.entryId) }, [["e1", "e2"], ["e3"]])
    }

    func testTimesReadAsTheWebWritesThem() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "America/Los_Angeles")!
        let ms: EpochMs = 1797849000000   // 2026-12-21 02:30 in Los Angeles
        let sameYear = Date(timeIntervalSince1970: 1797849000)
        XCTAssertEqual(MatterWrite.time(ms, language: .zh, now: sameYear, calendar: calendar), "12 月 21 日 02:30")
        XCTAssertEqual(MatterWrite.time(ms, language: .zh, now: sameYear.addingTimeInterval(86400 * 400), calendar: calendar), "2026 年 12 月 21 日 02:30")
        XCTAssertTrue(MatterWrite.time(ms, language: .en, now: sameYear, calendar: calendar).hasPrefix("Dec 21, 2026"))
    }

    /// Every word the memory receipt views use is a desktop key the phone can read offline, in both languages.
    func testMemoryWordsResolveOfflineInBothLanguages() {
        let copy = ShellCopyStore()
        let group = ["abstained", "addedText", "beforeCorrection", "changedTitle", "collapseWriteText", "completed", "count",
                     "deferred", "expandWriteText", "foldFailed", "foldFailedOnly", "foldLabel", "foldMorePages", "foldWritten",
                     "hiddenSources", "invalid", "joined", "notWritten", "readingRecord", "recordUnreadable", "refused",
                     "removedText", "replacedByThisWrite", "reread", "residentOff", "residentOn", "saved", "sourceChanged",
                     "submitted", "title", "unavailable", "withheldChange", "withheldTitle", "writeRevision"]
            + MemoryReceipts.targets.map { "kinds." + $0 } + MemoryReceipts.matterOperations.map { "matterOperations." + $0 }
        let detail = ["by", "citation", "conversation", "external", "location", "message", "missing", "pointer", "quoted",
                      "replaced", "retiredEntry", "thread", "threadOnly", "unknownAuthor", "watcher", "you"]
        let keys = group.map { "memoryGroupCopy." + $0 } + detail.map { "memoryMatterDetailCopy." + $0 }
            + ["memoryNotesLabels.watcherSummary", "memoryNotesWords.sourceChanged"]
        for key in keys {
            XCTAssertTrue(copy.hasKey(key), key)
            for language in ShellLanguage.allCases {
                let text = copy.text(key, args: [.int(2)], language: language)
                XCTAssertFalse(text.isEmpty || text == key, "\(key) \(language)")
            }
        }
        XCTAssertEqual(copy.text("memoryGroupCopy.foldWritten", args: [.int(1)], language: .zh), "记了 1 条")
        XCTAssertEqual(copy.text("memoryGroupCopy.foldFailedOnly", args: [.int(2)], language: .zh), "2 次记忆未写入")
        XCTAssertEqual(copy.text("memoryMatterDetailCopy.by", args: [.string("宪宪")], language: .zh), "宪宪的归纳（非原话）")
        XCTAssertEqual(copy.text("memoryGroupCopy.foldWritten", args: [.int(3)], language: .en), "Saved 3")
    }

    func testAnOlderCacheWithoutTurnsOrMetaStillDecodes() throws {
        let json = #"{"id":"m","conversationId":"t","author":{"kind":"cat","catId":"opus55"},"text":"x","at":1,"blocks":[{"kind":"card","title":"卡"}]}"#
        let message = try JSONDecoder().decode(Message.self, from: Data(json.utf8))
        XCTAssertNil(message.replyTurn)
        guard case .card(let card) = message.blocks[0] else { return XCTFail("card") }
        XCTAssertNil(card.meta)
        let roundTrip = try JSONDecoder().decode(Message.self, from: JSONEncoder().encode(reply("r", "turn-1")))
        XCTAssertEqual(roundTrip.replyTurn, ReplyTurn(invocationId: "turn-1", response: true, canHostMemory: true))
    }
}
