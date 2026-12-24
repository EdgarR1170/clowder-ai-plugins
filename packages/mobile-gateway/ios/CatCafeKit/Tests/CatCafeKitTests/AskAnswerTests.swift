import XCTest
@testable import CatCafeKit

/// What he answers on a Home card goes through the mailbox's action, for exactly the words on the card (the desktop's
/// `answer-mailbox-ask.ts`): written when the mailbox says the same, read again when it does not, never written twice
/// over a lost answer.
@MainActor
final class AskAnswerTests: XCTestCase {
    private let now: EpochMs = 1_000_000
    private let shown = WaitingItem(id: "ask", kind: "mention", conversationId: "thread_demo", conversationName: "示例", cat: nil,
                                    line: "要不要发", text: "要不要发？", messageId: "msg", at: 500, ask: "回一句「发」", sourceHash: "words")

    private final class Mailbox: AskMailbox {
        var items: [String: OwnerAttentionItem] = [:]
        var lost: Set<String> = []
        var reads: [String: [OwnerAttentionItemReadV1?]] = [:]
        var answers: [OwnerAttentionActionResponse?] = []
        private(set) var asked: [String] = []
        private(set) var written: [OwnerAttentionActionRequest] = []

        func held(_ id: String) -> OwnerAttentionItem? { lost.contains(id) ? nil : items[id] }
        func unanswered(_ id: String) -> Bool { lost.contains(id) }
        func read(_ id: String) async -> OwnerAttentionItemReadV1? {
            asked.append(id)
            guard var queue = reads[id], !queue.isEmpty else { return nil }
            defer { reads[id] = queue }
            return queue.count == 1 ? queue[0] : queue.removeFirst()
        }
        func act(_ request: OwnerAttentionActionRequest, on items: [OwnerAttentionItem]) async -> OwnerAttentionActionResponse? {
            written.append(request)
            return answers.isEmpty ? nil : answers.removeFirst()
        }
    }

    private func decode<T: Decodable>(_ json: [String: Any]) -> T {
        try! JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: json))
    }

    private func item(_ id: String = "ask", version: String = "v1", ask: String? = "回一句「发」", words: String = "words",
                      needsOwner: Bool? = nil, snoozedUntil: EpochMs? = nil) -> [String: Any] {
        var mention: [String: Any] = ["messageId": "msg", "content": "要不要发？", "sourceHash": words]
        if let needsOwner { mention["judgement"] = ["needsOwner": needsOwner] }
        if let snoozedUntil { mention["snoozedUntil"] = snoozedUntil }
        var out: [String: Any] = ["id": id, "version": version, "group": "mentions", "threadId": "thread_demo", "kind": "mention", "mention": mention]
        if let ask { out["ask"] = ask }
        return out
    }

    private func approval(_ version: String = "v1", words: String = "words", snoozedUntil: EpochMs? = nil) -> [String: Any] {
        var out: [String: Any] = ["id": "ask", "version": version, "group": "decisions", "threadId": "thread_demo", "kind": "decision",
                                  "sourceHash": words, "decision": ["kind": "approval", "decisionRef": "approval:F128:p"]]
        if let snoozedUntil { out["snoozedUntil"] = snoozedUntil }
        return out
    }

    private func read(_ state: String, _ more: [String: Any] = [:], id: String = "ask") -> [String: Any] {
        ["v": 1, "ownerUserId": "owner", "id": id, "readAt": 1, "state": state].merging(more) { $1 }
    }

    private func open(_ item: [String: Any]) -> [String: Any] { read("open", ["item": item], id: item["id"] as! String) }
    private func handled(_ reason: String?) -> [String: Any] {
        read("settled", ["settled": ["kind": "mention", "handledReason": reason ?? NSNull()] as [String: Any]])
    }
    private func done(_ items: [[String: Any]] = [], undoId: String? = nil) -> OwnerAttentionActionResponse {
        var json: [String: Any] = ["outcome": "done", "items": items]
        if let undoId { json["undoId"] = undoId }
        var response: OwnerAttentionActionResponse = decode(json)
        response.home = HomeWrite(run: 2, version: 9)
        return response
    }
    private func refused(_ reason: String, _ items: [[String: Any]] = []) -> OwnerAttentionActionResponse {
        decode(["outcome": "not_done", "reason": reason, "items": items])
    }

    private func mailbox(_ listed: [[String: Any]], reads: [String: [[String: Any]?]] = [:], answers: [OwnerAttentionActionResponse?] = []) -> Mailbox {
        let box = Mailbox()
        for json in listed { box.items[json["id"] as! String] = decode(json) }
        box.reads = reads.mapValues { $0.map { $0.map { decode($0) } } }
        box.answers = answers
        return box
    }

    private func answer(_ box: Mailbox, _ answer: AskAnswer, _ item: WaitingItem? = nil, along: [String] = []) async -> AskAnswered {
        await answerAskAsShown(box, answer, item ?? shown, along: along, nowMs: now)
    }

    // MARK: Written for the words on the card

    func testEachAnswerIsTheMailboxsOwnActionOnTheVersionTheMailboxHolds() async {
        let answers: [(AskAnswer, String, Bool?)] = [(.done, "mark_done", nil), (.ignore, "ignore", nil), (.notNow, "not_now", nil), (.notForMe, "set_verdict", false)]
        for (given, action, needsOwner) in answers {
            let box = mailbox([item(version: "v7")], answers: [done(undoId: "undo")])
            let result = await answer(box, given)
            XCTAssertEqual(result.outcome, .landed, action)
            XCTAssertEqual(result.write, HomeWrite(run: 2, version: 9))
            XCTAssertEqual(box.written, [OwnerAttentionActionRequest(action: action, items: [.init(id: "ask", version: "v7")], needsOwner: needsOwner)])
            XCTAssertEqual(box.asked, [], "held and saying the same: nothing to read")
            let undoable = given == .done || given == .ignore
            XCTAssertEqual(result.undo, undoable ? OwnerAttentionActionRequest(action: "undo_ignore", items: [.init(id: "ask", version: "v7")], undoId: "undo") : nil)
        }
    }

    func testAnApprovalIsIgnoredInHisOwnListAndBroughtBackThere() async {
        let card = WaitingItem(id: "ask", kind: "approval", conversationId: "thread_demo", conversationName: "示例", cat: nil,
                               line: "开一条线", text: "开一条线", messageId: nil, at: 500, sourceHash: "words")
        let box = mailbox([approval()], answers: [done()])
        let result = await answer(box, .ignore, card)
        XCTAssertEqual(box.written.map(\.action), ["ignore_decision"])
        XCTAssertEqual(result.undo, OwnerAttentionActionRequest(action: "restore_decision", items: [.init(id: "ask", version: "v1")]))

        let edited = mailbox([approval(words: "another summary")], reads: ["ask": [open(approval(words: "another summary"))]])
        let changed = await answer(edited, .ignore, card)
        XCTAssertEqual(changed.outcome, .changed)
        XCTAssertEqual(edited.written, [])
    }

    func testWordsHisCardDidNotShowAreNotAnswered() async {
        for other in [item(words: "edited"), item(ask: "先看看再说"), item(ask: nil)] {
            let box = mailbox([other], reads: ["ask": [open(other)]])
            let result = await answer(box, .done)
            XCTAssertEqual(result.outcome, .changed)
            XCTAssertEqual(box.written, [], "nothing is written")
        }
        // A card from a host that does not name its words cannot say they are the same.
        var old = shown
        old.sourceHash = nil
        let box = mailbox([item()], reads: ["ask": [open(item())]])
        let result = await answer(box, .done, old)
        XCTAssertEqual(result.outcome, .changed)
        XCTAssertEqual(box.written, [])
    }

    func testOneTheMailboxDoesNotHoldIsReadByItsIdFirst() async {
        let box = mailbox([], reads: ["ask": [open(item(version: "v3"))]], answers: [done()])
        let result = await answer(box, .done)
        XCTAssertEqual(result.outcome, .landed)
        XCTAssertEqual(box.asked, ["ask"])
        XCTAssertEqual(box.written.first?.items, [.init(id: "ask", version: "v3")])
    }

    // MARK: Already answered, or no longer waiting

    func testOneThatEndedAnotherWayIsSaidToBeGone() async {
        let cases: [(AskAnswer, [String: Any], AskOutcome)] = [
            (.done, handled("done"), .landed), (.done, handled("replied"), .gone), (.done, handled(nil), .gone),
            (.ignore, handled("ignored"), .landed), (.ignore, handled("done"), .gone),
            (.ignore, read("open", ["item": item(), "hiddenBy": "personal_ignore"]), .landed),
            (.done, read("open", ["item": item(), "hiddenBy": "personal_ignore"]), .gone),
            (.notNow, read("gone", ["reason": "withdrawn"]), .gone),
        ]
        for (given, state, expected) in cases {
            let box = mailbox([], reads: ["ask": [state]])
            let result = await answer(box, given)
            XCTAssertEqual(result, AskAnswered(expected), "\(given) \(state)")
            XCTAssertEqual(box.written, [])
        }
    }

    func testOneThatAlreadyStandsAsHeAnswersItIsNotWrittenAgain() async {
        for (given, state) in [(AskAnswer.notNow, item(snoozedUntil: now + 1)), (.notForMe, item(needsOwner: false))] {
            let box = mailbox([state], reads: ["ask": [open(state)]])
            let result = await answer(box, given)
            XCTAssertEqual(result.outcome, .landed)
            XCTAssertEqual(box.written, [], "written again, its three days would start over")
        }
        let over = mailbox([item(snoozedUntil: now - 1)], answers: [done()])
        _ = await answer(over, .notNow)
        XCTAssertEqual(over.written.count, 1, "its three days are over: put off anew")
    }

    func testNotForMeSaysWhetherItClosedTheAsk() async {
        let closed = await answer(mailbox([item()], answers: [done([handled("viewed")])]), .notForMe)
        XCTAssertTrue(closed.closed)
        let listed = await answer(mailbox([item()], answers: [done([open(item(needsOwner: false))])]), .notForMe)
        XCTAssertFalse(listed.closed)
    }

    // MARK: The host refuses, or does not answer

    func testOneThatMovedAndStillSaysTheSameIsWrittenOnceMore() async {
        let box = mailbox([item()], answers: [refused("changed", [open(item(version: "v2"))]), done()])
        let result = await answer(box, .done)
        XCTAssertEqual(result.outcome, .landed)
        XCTAssertEqual(box.written.map { $0.items[0].version }, ["v1", "v2"])

        let edited = mailbox([item()], answers: [refused("changed", [open(item(version: "v2", words: "edited"))])])
        let changed = await answer(edited, .done)
        XCTAssertEqual(changed.outcome, .changed)
        XCTAssertEqual(edited.written.count, 1)

        let moving = mailbox([item()], answers: [refused("changed", [open(item(version: "v2"))]), refused("changed", [open(item(version: "v3"))]), done()])
        let still = await answer(moving, .done)
        XCTAssertEqual(still.outcome, .open)
        XCTAssertEqual(moving.written.count, 2, "at most two writes for one press")
    }

    func testAWriteThatDidNotLandIsLeftForHimToPressAgain() async {
        let box = mailbox([item()], answers: [refused("not_landed", [open(item())]), done()])
        let result = await answer(box, .done)
        XCTAssertEqual(result.outcome, .open)
        XCTAssertEqual(box.written.count, 1)
    }

    func testALostAnswerIsReadAgainAndNeverWrittenAgain() async {
        let landed = mailbox([item()], reads: ["ask": [handled("done")]], answers: [nil])
        let after = await answer(landed, .done)
        XCTAssertEqual(after.outcome, .landed)
        XCTAssertNil(after.undo, "no receipt came back with it")

        let nobody = mailbox([item()], answers: [nil])
        let unknown = await answer(nobody, .done)
        XCTAssertEqual(unknown.outcome, .unknown)
        XCTAssertEqual(nobody.written.count, 1)

        let not = mailbox([item()], reads: ["ask": [open(item())]], answers: [nil])
        let open = await answer(not, .done)
        XCTAssertEqual(open.outcome, .open)
        XCTAssertEqual(not.written.count, 1)
    }

    func testAnEarlierWriteStillUnansweredIsReadBeforeAnything() async {
        let box = mailbox([item()], reads: ["ask": [handled("done")]])
        box.lost = ["ask"]
        let result = await answer(box, .done)
        XCTAssertEqual(result.outcome, .landed)
        XCTAssertEqual(box.written, [])

        let nobody = mailbox([item()])
        nobody.lost = ["ask"]
        let unknown = await answer(nobody, .done)
        XCTAssertEqual(unknown.outcome, .unknown, "it may have landed: said so")

        let never = await answer(mailbox([]), .done)
        XCTAssertEqual(never.outcome, .open, "nothing was ever sent, so nothing can have landed")
    }

    // MARK: 先不看 is about the conversation

    func testNotNowPutsOffEverythingWaitingInTheConversation() async {
        let box = mailbox([item(), item("second", words: "other words")], reads: ["ended": [read("gone", ["reason": "not_waiting"], id: "ended")]], answers: [done()])
        let result = await answer(box, .notNow, along: ["second", "ended"])
        XCTAssertEqual(result.outcome, .landed)
        XCTAssertEqual(box.written.map { $0.items.map(\.id) }, [["ask", "second"]], "the others as they stand; the one that ended needs nothing")

        let unread = mailbox([item()], answers: [done()])
        let held = await answer(unread, .notNow, along: ["second"])
        XCTAssertEqual(held.outcome, .open, "one that cannot be read holds the conversation")
        XCTAssertEqual(unread.written, [])
    }

    func testWhatLeavesHomeWithEachAnswer() {
        func waiting(_ id: String, _ kind: String = "mention", at: EpochMs, in conversation: String = "thread_demo") -> WaitingItem {
            WaitingItem(id: id, kind: kind, conversationId: conversation, conversationName: "", cat: nil, line: "", text: "", messageId: nil, at: at)
        }
        let all = [waiting("later", at: 900), shown, waiting("earlier", at: 100), waiting("card", "approval", at: 50), waiting("elsewhere", at: 10, in: "other")]
        XCTAssertEqual(AskAnswer.notNow.leaving(shown, from: all), ["ask", "later", "earlier", "card"])
        XCTAssertEqual(AskAnswer.done.leaving(shown, from: all), ["ask", "earlier"])
        XCTAssertEqual(AskAnswer.ignore.leaving(shown, from: all), ["ask", "earlier"])
        XCTAssertEqual(AskAnswer.notForMe.leaving(shown, from: all), ["ask"])
        XCTAssertEqual(AskAnswer.ignore.leaving(waiting("card", "approval", at: 950), from: all), ["card"])
    }
}
