import XCTest

/// Choices a cat asks are answered on the phone as on the desktop: the web's words go to the asking cat as a reply to its
/// message (a whisper stays one), then the choice's answered state is saved; adjacent choices go together.
final class PhoneChoiceUITests: XCTestCase {
    private let app = XCUIApplication()
    private var mock: MockGateway!
    private var env: [String: String] { ProcessInfo.processInfo.environment }

    private func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    private func text(_ words: String) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    private func wait(_ e: XCUIElement, seconds: TimeInterval = 12, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(e.waitForExistence(timeout: seconds), "Expected \(e)", file: file, line: line)
    }

    /// Scrolls the conversation until `e` sits between the top bar and the composer: on screen is not enough, since the
    /// composer floats over the bottom of the list and a tap there lands on the composer.
    private func reveal(_ e: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        let composer = element("composerField")
        func inView() -> Bool {
            guard e.exists, e.isHittable else { return false }
            let bottom = composer.exists ? composer.frame.minY - 20 : app.frame.maxY
            return e.frame.minY >= 200 && e.frame.maxY <= bottom
        }
        var tries = 0
        while tries < 12, !inView() { // stop as soon as it is in view
            tries += 1
            guard e.exists, e.isHittable else {
                app.swipeDown() // earlier messages
                continue
            }
            // A slow drag, so the list stops where the finger does: up when it sits too low, down when too high.
            let bottom = composer.exists ? composer.frame.minY - 20 : app.frame.maxY
            let dy: CGFloat = e.frame.maxY > bottom ? -0.2 : 0.2
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5))
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: dy * app.frame.height)),
                        withVelocity: .slow, thenHoldForDuration: 0.3)
        }
        XCTAssertTrue(inView(), "Could not bring \(e) between the top bar and the composer", file: file, line: line)
    }

    private func shot(_ label: String) throws {
        guard let directory = env["CATCAFE_SCREENSHOT_DIR"] else { return }
        let file = URL(fileURLWithPath: directory).appendingPathComponent(label + ".png")
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: file)
    }

    /// The requests the app made after `since` (DevMock `GET /dev/requests`).
    private func requests(since: Int) -> [[String: Any]] {
        let answer = mock.call("GET", "dev/requests?since=\(since)") as? [String: Any]
        return answer?["requests"] as? [[String: Any]] ?? []
    }

    private func lastSeq() -> Int { requests(since: 0).last?["seq"] as? Int ?? 0 }

    /// Waits for the send and the block-state saves that answer `messageId`, and returns their bodies.
    private func answer(of messageId: String, since: Int, saves: Int, file: StaticString = #filePath, line: UInt = #line)
        -> (send: [String: Any], saves: [[String: Any]]) {
        var send: [String: Any] = [:]
        var patched: [[String: Any]] = []
        for _ in 0..<40 {
            let made = requests(since: since)
            send = made.last { ($0["method"] as? String) == "POST" && ($0["path"] as? String) == "/v1/conversations/thread_demo_main/messages" }?["body"] as? [String: Any] ?? [:]
            patched = made.filter { ($0["path"] as? String) == "/v1/conversations/thread_demo_main/messages/\(messageId)/block-state" }
                .compactMap { $0["body"] as? [String: Any] }
            if !send.isEmpty && patched.count >= saves { break }
            Thread.sleep(forTimeInterval: 0.3)
        }
        XCTAssertFalse(send.isEmpty, "no answer was sent", file: file, line: line)
        XCTAssertEqual(patched.count, saves, "block-state saves", file: file, line: line)
        return (send, patched)
    }

    private func launch() throws -> [String: String] {
        continueAfterFailure = false
        guard let link = env["CATCAFE_PAIR_LINK"] else { throw XCTSkip("Requires the local DevMock") }
        mock = try XCTUnwrap(MockGateway(link: link))
        mock.call("POST", "dev/inbox-arrival", body: ["reset": true])
        let seeded = try XCTUnwrap(mock.call("POST", "dev/choices", body: [:]) as? [String: String])
        app.launchArguments = ["-AppleLanguages", "(zh-Hans,en)", "-AppleLocale", "zh_CN"]
        app.launchEnvironment["CATCAFE_UI_LANGUAGE"] = "zh"
        app.launch()
        if element("pairLinkField").waitForExistence(timeout: 3) {
            app.open(try XCTUnwrap(URL(string: link)))
            if app.buttons["pairConnect"].waitForExistence(timeout: 4) { app.buttons["pairConnect"].tap() }
        }
        wait(element("star-thread_demo_main"), seconds: 20)
        return seeded
    }

    func testChoicesAreShownAndAnsweredOneAtATime() throws {
        #if targetEnvironment(simulator)
        // Seen only here so far: after an answer, the test's swipe back up froze the app in 9 of 9 runs. The same answers
        // and scrolls made from inside the app (no UI automation) did not freeze. Runs everywhere else, real phones too.
        let os = ProcessInfo.processInfo.operatingSystemVersion
        try XCTSkipIf(os.majorVersion == 26 && os.minorVersion == 3,
                      "iOS 26.3 simulator: swiping back up after an answer froze the app under UI automation (9 of 9 runs)")
        #endif
        let seeded = try launch()
        let whisper = try XCTUnwrap(seeded["whisper"]), alone = try XCTUnwrap(seeded["alone"])
        element("star-thread_demo_main").tap()

        // Bound to a runtime decision: shown, not answerable here.
        wait(element("choice-choice_runtime"))
        XCTAssertFalse(element("choiceOption-choice_runtime-keep").isEnabled)
        XCTAssertTrue(text("这个选择要在电脑上回答").exists)
        wait(element("choice-choice_cards"))
        XCTAssertTrue(element("choiceRandom-choice_cards").exists)
        try shot("choices-open")

        // A whisper's choice: the answer goes to its cat only, as a whisper replying to it; then its state is saved.
        var since = lastSeq()
        let secret = element("choiceOption-choice_secret-yes")
        reveal(secret)
        secret.tap()
        let secretSubmit = element("choiceSubmit-choice_secret")
        wait(secretSubmit, seconds: 5)
        reveal(secretSubmit)
        secretSubmit.tap()
        let whispered = answer(of: whisper, since: since, saves: 1)
        XCTAssertEqual(whispered.send["text"] as? String, "我选了：示例：好")
        XCTAssertEqual(whispered.send["replyTo"] as? String, whisper)
        XCTAssertEqual(whispered.send["mentions"] as? [String], ["opus55"])
        XCTAssertEqual(whispered.send["whisperTo"] as? [String], ["opus55"])
        XCTAssertEqual(whispered.saves.first?["blockId"] as? String, "choice_secret")
        XCTAssertEqual(whispered.saves.first?["selectedIds"] as? [String], ["yes"])
        let locked = expectation(for: NSPredicate(format: "isEnabled == false"), evaluatedWith: element("choiceOption-choice_secret-no"))
        wait(for: [locked], timeout: 10)

        // A custom answer: its words are the option's label and what the owner typed, with the choice's title.
        since = lastSeq()
        let other = element("choiceOption-choice_lunch-other")
        reveal(other)
        other.tap()
        let field = element("choiceCustom-choice_lunch")
        wait(field)
        reveal(field)
        XCTAssertFalse(element("choiceSubmit-choice_lunch").isEnabled, "nothing typed yet")
        field.tap()
        field.typeText("sushi")
        // The keyboard can cover the button; return sends the same words (web: Enter in the custom input submits).
        let submit = element("choiceSubmit-choice_lunch")
        if submit.isHittable { submit.tap() } else { field.typeText("\n") }
        let custom = answer(of: alone, since: since, saves: 1)
        XCTAssertEqual(custom.send["text"] as? String, "示例：别的：sushi（示例：午饭）")
        XCTAssertEqual(custom.saves.first?["selectedIds"] as? [String], ["other"])
        try shot("choices-answered")
    }

    func testSideBySideChoicesAreAnsweredTogether() throws {
        let seeded = try launch()
        let pair = try XCTUnwrap(seeded["pair"])
        element("star-thread_demo_main").tap()
        wait(element("choice-choice_runtime"))

        // Two choices side by side are answered together, in one message, each state saved.
        let since = lastSeq()
        let pen = element("choiceOption-choice_tools-pen")
        reveal(pen)
        pen.tap()
        for id in ["choiceOption-choice_tools-ruler", "choiceOption-choice_tools-glue", "choiceOption-choice_ship-__confirm__"] {
            // glue is over maxSelect 2: not taken.
            reveal(element(id))
            element(id).tap()
        }
        let groupSubmit = element("choiceGroupSubmit-__auto_choice_tools")
        reveal(groupSubmit)
        try shot("choices-pair-picked")
        groupSubmit.tap()
        let together = answer(of: pair, since: since, saves: 2)
        XCTAssertEqual(together.send["text"] as? String, "我选了：✏️ 示例：笔, 示例：尺（示例：用哪些工具）\n确认 — 示例：今天上线？")
        XCTAssertEqual(together.send["replyTo"] as? String, pair)
        XCTAssertNil(together.send["whisperTo"], "an ordinary message's answer is not a whisper")
        XCTAssertEqual(together.saves.map { $0["blockId"] as? String }, ["choice_tools", "choice_ship"])
        XCTAssertEqual(together.saves.first?["selectedIds"] as? [String], ["pen", "ruler"])
    }

    /// An answer the host did not confirm (DevMock answers words with 失败 in them 503 the first time, as when the
    /// network drops) stays in the outbox with 重试 and nothing is saved; 重试 sends the same message, not a second
    /// answer, and once the host has it the choice's state is saved. No swipe back up after the answer.
    func testAnAnswerNotConfirmedIsSentOnceAndSavedWhenItLands() throws {
        let seeded = try launch()
        let alone = try XCTUnwrap(seeded["alone"])
        element("star-thread_demo_main").tap()
        wait(element("choice-choice_runtime"))

        let since = lastSeq()
        let other = element("choiceOption-choice_lunch-other")
        reveal(other)
        other.tap()
        let field = element("choiceCustom-choice_lunch")
        wait(field)
        reveal(field)
        field.tap()
        field.typeText("失败")
        let submit = element("choiceSubmit-choice_lunch")
        if submit.isHittable { submit.tap() } else { field.typeText("\n") }

        let messages = "/v1/conversations/thread_demo_main/messages"
        func sends() -> [[String: Any]] {
            requests(since: since).filter { ($0["method"] as? String) == "POST" && ($0["path"] as? String) == messages }
                .compactMap { $0["body"] as? [String: Any] }
        }
        func saved() -> Int {
            requests(since: since).filter { ($0["path"] as? String) == "\(messages)/\(alone)/block-state" }.count
        }
        let retry = app.buttons["retryFailed"]
        wait(retry, seconds: 10)
        Thread.sleep(forTimeInterval: 3) // the choice is waiting on the outbox: nothing may be saved meanwhile
        XCTAssertEqual(sends().count, 1)
        XCTAssertEqual(saved(), 0, "no state saved while the answer is unconfirmed")

        if app.keyboards.count > 0 { // a tap at the edge, not a swipe: no scroll after the answer
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.3)).tap()
            Thread.sleep(forTimeInterval: 1)
        }
        retry.tap()
        let landed = answer(of: alone, since: since, saves: 1)
        let posted = sends()
        XCTAssertEqual(posted.count, 2, "sent, then retried: one answer")
        XCTAssertNil(posted.first?["retry"])
        XCTAssertEqual(posted.last?["retry"] as? Bool, true)
        XCTAssertEqual(posted.last?["clientId"] as? String, posted.first?["clientId"] as? String, "under the same id")
        XCTAssertEqual(landed.send["text"] as? String, "示例：别的：失败（示例：午饭）")
        XCTAssertEqual(landed.saves.first?["selectedIds"] as? [String], ["other"])
        XCTAssertEqual(saved(), 1, "saved once")
    }
}
