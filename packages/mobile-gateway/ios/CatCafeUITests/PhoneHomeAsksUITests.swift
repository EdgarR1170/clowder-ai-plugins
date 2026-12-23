import XCTest

/// What waits for him on Home (F124): its rows come first, as on the desktop, and a long press answers there with the
/// mailbox's own actions. An answer that fails, crosses an older home or finds the words edited says so on one line.
///
///   python3 DevMock/mock_gateway.py
///   TEST_RUNNER_CATCAFE_PAIR_LINK='catcafe://pair?...' xcodebuild test -only-testing:CatCafeUITests/PhoneHomeAsksUITests ...
final class PhoneHomeAsksUITests: XCTestCase {
    private let app = XCUIApplication()
    private var mock: MockGateway!
    private var env: [String: String] { ProcessInfo.processInfo.environment }
    /// In the fixture: a cat's @ asks in one line, an approval waits, and a pinned line has an @ with no ask line.
    private let launchCheck = "thread_demo_launch_check", learning = "thread_demo_learning", main = "thread_demo_main"

    // MARK: Journeys

    func testHomeOrderAndTheAnswersOnTheCard() throws {
        try launch("zh")
        // The host's order, no second list above it: the three that wait for him, then the running, then the pinned.
        for id in [main, learning, launchCheck] { asks(id, true) }
        XCTAssertTrue(row(launchCheck).label.contains("需要你 · 回一句「发」或「先不发」"), "what he is asked: \(row(launchCheck).label)")
        let tops = [main, learning, launchCheck, "thread_demo_lead_inference", "thread_demo_lead_old", "thread_demo_garden"].map { row($0).frame.minY }
        XCTAssertEqual(tops, tops.sorted(), "waiting, running, pinned, the rest")
        try shot("home-order")

        // An @: the ask first, the cat's words under it, when it asked and what came after; four ways out.
        peek(launchCheck)
        label(element("peekBody"), contains: "回一句「发」或「先不发」")
        label(element("peekBody"), contains: "1 天前")
        label(element("peekAfter"), contains: "之后：4 条新消息 · 最近 1 小时前")
        for id in ["peekNotNow", "peekIgnore", "peekDone", "peekOpen", "peekNotForMe"] { XCTAssertTrue(app.buttons[id].isHittable, id) }
        try shot("peek-mention-zh")
        app.buttons["peekDone"].tap()
        says("处理了 · 不再提醒")
        asks(launchCheck, false)
        try shot("done-undo-notice")
        app.buttons["askUndo"].tap()
        asks(launchCheck, true)
        XCTAssertEqual(actions(), ["mark_done wait_demo_launch", "undo_ignore wait_demo_launch"])

        // An approval is decided on its own card: here it can only be put off or ignored, and that comes back too.
        peek(learning)
        label(element("peekAfter"), contains: "之后：没有新消息")
        XCTAssertFalse(app.buttons["peekDone"].exists)
        XCTAssertFalse(app.buttons["peekNotForMe"].exists)
        try shot("peek-approval-zh")
        app.buttons["peekIgnore"].tap()
        says("已忽略 · 不再提醒")
        asks(learning, false)
        app.buttons["askUndo"].tap()
        asks(learning, true)
        XCTAssertEqual(actions(), ["ignore_decision wait_demo_ledger", "restore_decision wait_demo_ledger"])

        // 先不看 is about the conversation: a swipe puts off everything that waits there, in one write.
        mock.call("POST", "dev/many-waiting", body: ["count": 2, "conversationId": main])
        peek(main)
        label(element("peekBody"), contains: "这里还有 2 件在等你")
        element("peekCard").swipeLeft(velocity: .fast)
        says("三天后再来")
        asks(main, false)
        XCTAssertFalse(app.buttons["askUndo"].exists, "back in three days by itself")
        XCTAssertEqual(actions(), ["not_now wait_demo_rank wait_demo_bulk_0000 wait_demo_bulk_0001"])

        // 不用我做 corrects the cat's reading of its @.
        peek(launchCheck)
        app.buttons["peekNotForMe"].tap()
        says("已移到「猫说不用你做的」")
        asks(launchCheck, false)
        XCTAssertEqual(actions(), ["set_verdict wait_demo_launch"])

        // Two @s in one conversation: the card shows the first, and answering it leaves the later one waiting.
        mock.call("POST", "dev/reset-home")
        mock.call("POST", "dev/many-waiting", body: ["count": 1, "conversationId": launchCheck])
        asks(launchCheck, true)
        peek(launchCheck)
        app.buttons["peekIgnore"].tap()
        says("已忽略 · 不再提醒")
        label(row(launchCheck), contains: "需要你")
        peek(launchCheck)
        label(element("peekBody"), contains: "示例：第 1 件等你看")
        app.buttons["peekOpen"].tap()
        wait(element("composerField"))
        XCTAssertFalse(mock.requests(since: since).contains { $0.method == "POST" && $0.path.hasSuffix("/messages") }, "no cat was woken")
    }

    /// 「打开」 lands on the message that asked, however much was said after it; a tap on the row opens at the newest.
    func testTheCardOpensTheMessageThatAsked() throws {
        try launch("zh")
        for n in 1...8 {
            let later = "示例：之后的第 \(n) 条\n" + (1...6).map { "- 第 \($0) 行" }.joined(separator: "\n")
            mock.call("POST", "dev/new-message", body: ["conversationId": launchCheck, "text": later])
        }
        let ask = text("名单在下面，一共 8 个人"), newest = text("示例：之后的第 8 条")
        peek(launchCheck)
        app.buttons["peekOpen"].tap()
        wait(element("composerField"))
        wait(ask)
        sleep(1)
        XCTAssertTrue(ask.isHittable, "at the message that asked")
        XCTAssertFalse(newest.exists && newest.isHittable, "not at the newest")
        try shot("opened-at-the-ask")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        wait(row(launchCheck))
        row(launchCheck).tap()
        wait(newest)
        sleep(1)
        XCTAssertTrue(newest.isHittable, "a tap on the row opens at the newest")
    }

    func testAnswersThatGoWrong() throws {
        try launch("zh")
        // Slow: a home sent meanwhile still lists it, and the row does not ask again.
        mock.call("POST", "dev/ask-delay", body: ["ms": 3000])
        peek(learning)
        element("peekCard").swipeLeft(velocity: .fast)
        sleep(2) // the mock has pushed its in-between home by now
        asks(learning, false)
        says("三天后再来")
        asks(learning, false)

        // Refused after such a home: back on screen, and in the cache for a cold start without the Mac.
        mock.call("POST", "dev/reset-home")
        asks(learning, true)
        mock.call("POST", "dev/ask-delay", body: ["ms": 3000])
        mock.call("POST", "dev/ask-fail", body: ["how": "refused"])
        peek(learning)
        element("peekCard").swipeLeft(velocity: .fast)
        asks(learning, false)
        says("暂时没法延后提醒")
        asks(learning, true)
        mock.call("POST", "dev/offline", body: ["seconds": 20])
        app.terminate()
        app.launch()
        wait(element("offlineBar"), seconds: 20)
        asks(learning, true)

        // Nobody can be asked: nothing was written, so it is only said not to have worked.
        peek(launchCheck)
        app.buttons["peekDone"].tap()
        says("暂时没能记下")
        asks(launchCheck, true)
        try shot("offline-answer")
        gone(element("offlineBar"), seconds: 60)

        // The answer to the write was lost, but it had landed: the phone reads the ask again and says so.
        mock.call("POST", "dev/ask-fail", body: ["how": "landed"])
        peek(launchCheck)
        app.buttons["peekDone"].tap()
        says("处理了 · 不再提醒")
        asks(launchCheck, false)

        // The cat edited its words: nothing is written on words he has not read; the row then shows the new ones.
        mock.call("POST", "dev/reset-home")
        asks(launchCheck, true)
        mark()
        mock.call("POST", "dev/ask-edit", body: ["id": "wait_demo_launch", "text": "示例：先发 5 个人行不行？"])
        peek(launchCheck)
        app.buttons["peekDone"].tap()
        says("猫刚改过这句话")
        try shot("edited-meanwhile")
        XCTAssertEqual(actions(), [], "not written")
        label(row(launchCheck), contains: "需要你")
        app.buttons["askOriginal"].tap()
        wait(element("composerField"))
    }

    /// Three ways an older home could bring back what he answered; the newest one he was sent wins each time.
    func testAnOlderHomeDoesNotBringItBack() throws {
        try launch("zh")
        // The app starts on its cached home, its first read held 6 s with the home as it was then.
        mock.call("POST", "dev/home-delay", body: ["ms": 6000])
        restart()
        peek(launchCheck)
        element("peekCard").swipeLeft(velocity: .fast)
        asks(launchCheck, false)
        sleep(7) // the held read has answered by now
        asks(launchCheck, false)
        restart()
        asks(launchCheck, false)

        // The gateway starts again while the app is closed (a new run, counting from 1), and it was put off on the
        // desktop meanwhile. The cached home's version is higher; the new run's first home still replaces it.
        mock.call("POST", "dev/reset-home")
        asks(launchCheck, true)
        sleep(1) // the cache is written
        app.terminate()
        mock.call("POST", "dev/restart", body: ["putOff": ["wait_demo_launch"]])
        app.launch()
        asks(launchCheck, false)

        // A read held with run R+1's home answers after run R+2's first home: the older run's is not used.
        mock.call("POST", "dev/reset-home")
        asks(launchCheck, true)
        sleep(1)
        app.terminate()
        mock.call("POST", "dev/restart")
        mock.call("POST", "dev/home-delay", body: ["ms": 8000])
        app.launch()
        wait(row(main), seconds: 20)
        sleep(2) // the read is held and the event stream is connected
        mock.call("POST", "dev/restart", body: ["putOff": ["wait_demo_launch"], "push": true])
        asks(launchCheck, false)
        sleep(8)
        asks(launchCheck, false)
    }

    /// The longest words the card holds, on its narrowest: every answer in English on one line each.
    func testTheCardInEnglish() throws {
        try launch("en")
        label(row(launchCheck), contains: "Needs you")
        try shot("home-order-en")
        peek(launchCheck)
        let answers = ["peekNotNow", "peekIgnore", "peekDone", "peekOpen"].map { app.buttons[$0] }
        for button in answers { XCTAssertTrue(button.isHittable, button.identifier) }
        XCTAssertEqual(Set(answers.map { Int($0.frame.height.rounded()) }).count, 1, "one line each: \(answers.map(\.frame))")
        XCTAssertEqual(answers.map(\.label), ["← Not now", "Ignore", "Done", "Open →"])
        try shot("peek-mention-en")
        app.buttons["peekDone"].tap()
        says("Done · will not ask again")
        try shot("done-undo-notice-en")
    }

    // MARK: Helpers

    private var since = 0

    private func launch(_ language: String) throws {
        continueAfterFailure = false
        guard let link = env["CATCAFE_PAIR_LINK"], !link.isEmpty else { throw XCTSkip("Requires the local DevMock") }
        mock = try XCTUnwrap(MockGateway(link: link))
        mock.call("POST", "dev/reset-home")
        app.launchArguments = ["-AppleLanguages", language == "zh" ? "(zh-Hans,en)" : "(en)", "-AppleLocale", language == "zh" ? "zh_CN" : "en_US"]
        app.launchEnvironment["CATCAFE_UI_LANGUAGE"] = language
        app.launch()
        let field = element("pairLinkField")
        if field.waitForExistence(timeout: 4) {
            field.tap()
            field.typeText(link)
            app.buttons["pairConnect"].tap()
        }
        wait(row(main), seconds: 20)
        sleep(2) // the event stream settles
        mark()
    }

    private func restart() {
        app.terminate()
        app.launch()
        wait(row(main), seconds: 20)
    }

    private func mark() { since = mock.lastSeq() }

    /// What the mailbox was asked to write since the last look: "action id id…".
    private func actions() -> [String] {
        let sent = mock.requests(since: since).filter { $0.method == "POST" && $0.path == "/v1/todo/actions" }
        mark()
        return sent.map { request in
            let ids = (request.body?["items"] as? [[String: Any]] ?? []).compactMap { $0["id"] as? String }
            return ([request.body?["action"] as? String ?? "?"] + ids).joined(separator: " ")
        }
    }

    private func row(_ conversationId: String) -> XCUIElement { element("star-" + conversationId) }

    /// A long press on its row opens the card.
    private func peek(_ conversationId: String, file: StaticString = #filePath, line: UInt = #line) {
        wait(row(conversationId), file: file, line: line)
        row(conversationId).press(forDuration: 0.8)
        wait(element("peekCard"), seconds: 5, file: file, line: line)
        sleep(1) // the card has settled
    }

    /// Whether its row says it needs him.
    private func asks(_ conversationId: String, _ asking: Bool, file: StaticString = #filePath, line: UInt = #line) {
        let predicate = NSPredicate(format: asking ? "label CONTAINS %@" : "exists == true AND NOT (label CONTAINS %@)", "需要你")
        let settled = expectation(for: predicate, evaluatedWith: row(conversationId))
        XCTAssertEqual(XCTWaiter().wait(for: [settled], timeout: 10), .completed,
                       "\(asking ? "should" : "should not") ask: \(row(conversationId).label)", file: file, line: line)
    }

    /// The one line at the bottom.
    private func says(_ words: String, file: StaticString = #filePath, line: UInt = #line) {
        label(element("askNotice"), contains: words, file: file, line: line)
    }

    private func label(_ e: XCUIElement, contains words: String, file: StaticString = #filePath, line: UInt = #line) {
        let found = expectation(for: NSPredicate(format: "label CONTAINS %@", words), evaluatedWith: e)
        XCTAssertEqual(XCTWaiter().wait(for: [found], timeout: 12), .completed, "\(e.exists ? e.label : "nothing") lacks \(words)", file: file, line: line)
    }

    private func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    private func text(_ words: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    private func wait(_ e: XCUIElement, seconds: TimeInterval = 12, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(e.waitForExistence(timeout: seconds), "Expected \(e)", file: file, line: line)
    }

    private func gone(_ e: XCUIElement, seconds: TimeInterval, file: StaticString = #filePath, line: UInt = #line) {
        let left = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: e)
        XCTAssertEqual(XCTWaiter().wait(for: [left], timeout: seconds), .completed, "still there: \(e)", file: file, line: line)
    }

    private func shot(_ label: String) throws {
        guard let directory = env["CATCAFE_SCREENSHOT_DIR"] else { return }
        let file = URL(fileURLWithPath: directory).appendingPathComponent(label + ".png")
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: file)
    }
}
