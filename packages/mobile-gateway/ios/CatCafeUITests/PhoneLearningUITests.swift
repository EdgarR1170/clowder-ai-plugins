import XCTest

final class PhoneLearningUITests: XCTestCase {
    private let app = XCUIApplication()
    private var mock: MockGateway!
    private var env: [String: String] { ProcessInfo.processInfo.environment }

    private func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    private func wait(_ e: XCUIElement, seconds: TimeInterval = 12, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(e.waitForExistence(timeout: seconds), "Expected \(e)", file: file, line: line)
    }

    private func shot(_ label: String) throws {
        guard let directory = env["CATCAFE_SCREENSHOT_DIR"] else { return }
        let file = URL(fileURLWithPath: directory).appendingPathComponent(label + ".png")
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: file)
    }

    private func launch(interruptWorks: Bool = false, plainText: Bool = false) throws {
        continueAfterFailure = false
        guard let link = env["CATCAFE_PAIR_LINK"] else { throw XCTSkip("Requires the local DevMock") }
        mock = try XCTUnwrap(MockGateway(link: link))
        mock.call("POST", "dev/inbox-arrival", body: ["reset": true])
        mock.call("POST", "dev/learning", body: ["interruptWorks": interruptWorks, "plainText": plainText])
        app.launchArguments = ["-AppleLanguages", "(zh-Hans,en)", "-AppleLocale", "zh_CN"]
        app.launchEnvironment["CATCAFE_UI_LANGUAGE"] = "zh"
        app.launch()
        if element("pairLinkField").waitForExistence(timeout: 3) {
            app.open(try XCTUnwrap(URL(string: link)))
            if app.buttons["pairConnect"].waitForExistence(timeout: 4) { app.buttons["pairConnect"].tap() }
        }
        wait(element("star-thread_demo_main"), seconds: 20)
    }

    private var html: String { "work:" + String(repeating: "aa11", count: 16) }
    private var picture: String { "work:" + String(repeating: "bb22", count: 16) }
    private var document: String { "entry:" + String(repeating: "dd44", count: 16) }

    private func openRow(_ ref: String) {
        let item = element("workRow-" + ref)
        wait(item)
        item.tap()
        wait(element("workViewerClose"))
    }

    func testWorksAndProgress() throws {
        try launch(interruptWorks: true)
        app.buttons["tabWorks"].tap()
        // A material-only page precedes the document. Two empty continuations
        // later a read fails once. Retry must preserve the document and advance.
        wait(element("workRow-" + document))
        let retry = app.buttons["重试"]
        wait(retry)
        XCTAssertTrue(element("workRow-" + document).exists)
        let htmlRows = app.buttons.matching(identifier: "workRow-" + html)
        wait(htmlRows.matching(NSPredicate(format: "label CONTAINS %@", "初稿")).firstMatch)
        try shot("works-retry")
        retry.tap()
        wait(htmlRows.matching(NSPredicate(format: "label CONTAINS %@", "最终稿")).firstMatch)
        XCTAssertEqual(htmlRows.count, 1)
        XCTAssertEqual(app.buttons.matching(identifier: "workRow-" + document).count, 1)
        try shot("works-recovered")
        openRow(document)
        wait(element("markdownTable"))
        wait(app.staticTexts["大问题"])
        // The document opens at its heading; its leading frontmatter is not shown as prose.
        wait(app.staticTexts["Reading plan"])
        XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "doc_kind")).firstMatch.exists)
        try shot("works-table")
        let beforeRead = mock.lastSeq()
        app.buttons["listenWork"].tap()
        wait(app.buttons["listen-pause"])
        XCTAssertEqual(app.buttons.matching(identifier: "listen-pause").count, 1)
        app.buttons["listen-pause"].tap()
        wait(app.buttons["listen-play"])
        app.buttons["listen-nextSentence"].tap()
        wait(app.staticTexts["Sentence 1"])
        try shot("listen-paused")
        let slider = app.sliders["listenProgress"]
        wait(slider)
        slider.adjust(toNormalizedSliderPosition: 1)
        wait(app.staticTexts["Sentence 7"])
        app.buttons["listen-closeListen"].tap()
        app.buttons["workViewerClose"].tap()
        openRow(document)
        app.buttons["listenWork"].tap()
        wait(app.staticTexts["Sentence 7"])
        let registration = try XCTUnwrap(mock.requests(since: beforeRead).first {
            $0.method == "PUT" && $0.path.hasSuffix("/speech/document")
        }?.body)
        XCTAssertEqual(registration["replacesDigest"] as? String, "previous-version")
        XCTAssertEqual(registration["anchorOrder"] as? [String], (0..<8).map { String($0) })
        app.buttons["listen-closeListen"].tap()
        app.buttons["workViewerClose"].tap()
        openRow(picture)
        wait(element("workImage"))
        try shot("works-image")
        app.buttons["workViewerClose"].tap()
        openRow(html)
        wait(app.webViews.firstMatch)
        wait(app.webViews.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "底栏保持三格")).firstMatch)
        try shot("works-html")
        app.buttons["workViewerClose"].tap()
    }

    /// A `.txt` work is not Markdown: its words show as written, first lines included.
    func testPlainTextWorkShowsAsWritten() throws {
        try launch(plainText: true)
        app.buttons["tabWorks"].tap()
        openRow(document)
        let written = element("workWrittenText")
        wait(written)
        XCTAssertTrue(written.label.hasPrefix("---\ndoc_kind: study"))
        XCTAssertTrue(written.label.contains("# Reading plan"))
        XCTAssertFalse(element("markdownTable").exists)
        try shot("works-plain-text")
        app.buttons["workViewerClose"].tap()
    }

    func testThreadShelfAndMessageWork() throws {
        try launch()
        element("star-thread_demo_main").tap()
        let works = app.buttons["conversationWorks"]
        wait(works)
        XCTAssertTrue(works.label.contains("2"))
        works.tap()
        wait(element("workRow-" + document))
        XCTAssertFalse(element("workRow-" + picture).exists)
        try shot("works-thread")
        openRow(html)
        wait(app.webViews.firstMatch)
        wait(app.webViews.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "底栏保持三格")).firstMatch)
        app.buttons["workViewerClose"].tap()
        wait(element("composerField"))
        mock.call("POST", "dev/new-message", body: ["workCard": true, "text": "Open the page"])
        let work = element("messageWork-" + html)
        wait(work)
        work.tap()
        wait(app.webViews.firstMatch)
        wait(app.webViews.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "底栏保持三格")).firstMatch)
        try shot("message-work")
        app.buttons["workViewerClose"].tap()
        wait(element("composerField"))

        // Move the card out of the viewport. Scroll the actual conversation
        // back to it, so the test exercises layout during native text sizing.
        let paragraphs = (1...19).map { "Follow-up paragraph \($0)" }
        _ = try insertMessage(paragraphs.joined(separator: "\n\n"))
        let end = app.textViews.matching(NSPredicate(format: "value == %@", "Follow-up paragraph 19")).firstMatch
        let cards = app.buttons.matching(identifier: "messageWork-" + html)
        let height = app.frame.height
        func visibleCard() -> XCUIElement? {
            cards.allElementsBoundByIndex.last {
                $0.isHittable && (height * 0.22 ... height * 0.81).contains($0.frame.midY)
            }
        }
        let upper = app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.30))
        let lower = app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.67))
        for _ in 0..<6 {
            if end.exists && end.isHittable && visibleCard() == nil { break }
            lower.press(forDuration: 0.05, thenDragTo: upper, withVelocity: .slow, thenHoldForDuration: 0.2)
        }
        wait(end)
        XCTAssertTrue(end.isHittable)
        XCTAssertNil(visibleCard())
        try shot("message-work-below")
        for _ in 0..<6 {
            upper.press(forDuration: 0.05, thenDragTo: lower, withVelocity: .slow, thenHoldForDuration: 0.2)
            if visibleCard() != nil { break }
        }
        let scrolled = try XCTUnwrap(visibleCard())
        try shot("message-work-scrolled")
        scrolled.tap()
        wait(app.webViews.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "底栏保持三格")).firstMatch)
        try shot("message-work-reopened")
    }

    func testBubbleAndSelectedQuote() throws {
        try launch()
        element("star-thread_demo_main").tap()
        wait(element("composerField"))
        let first = "Do not include this part. 🐈"
        let second = "Only quote this bubble"
        let bubbleID = try insertMessage(first + "\n\n" + second)
        let text = app.textViews.matching(NSPredicate(format: "value == %@", second)).firstMatch
        wait(text)
        mock.call("POST", "dev/learning", body: ["disconnectNextStream": true])
        text.press(forDuration: 1)
        let listen = app.buttons["听"]
        wait(listen)
        listen.tap()
        wait(app.staticTexts["家里的 Mac 没连上，现在听不了"])
        XCTAssertTrue(app.buttons["openTodoButton"].isHittable)
        try shot("message-listen-offline")
        let beforeListening = mock.lastSeq()
        app.buttons["listenRetry"].tap()
        wait(app.buttons["listen-pause"])
        XCTAssertEqual(app.buttons.matching(identifier: "listen-pause").count, 1)
        app.buttons["listen-pause"].tap()
        wait(app.buttons["listen-play"])
        let audio = try XCTUnwrap(mock.requests(since: beforeListening).first {
            $0.method == "POST" && $0.path.hasSuffix("/speech/stream")
        })
        XCTAssertEqual(audio.body?["catId"] as? String, "opus55")
        XCTAssertEqual(audio.body?["text"] as? String, first)
        XCTAssertTrue(app.buttons["openTodoButton"].isHittable)
        try shot("message-listen")
        app.buttons["listen-closeListen"].tap()
        text.press(forDuration: 1)
        let quote = app.buttons["引用回复"]
        wait(quote)
        quote.tap()
        wait(element("composerQuoteBar"))
        // A new simulator presents the keyboard's one-time slide-to-type sheet.
        // Clear it as a user would before exercising native selection.
        let tip = app.buttons["Continue"]
        if tip.waitForExistence(timeout: 2) { tip.tap() }
        try shot("quote-bubble")
        let sent = try sendQuote()
        XCTAssertEqual(sent["messageId"] as? String, bubbleID)
        XCTAssertEqual(sent["text"] as? String, second)
        XCTAssertEqual(sent["selectionStart"] as? Int, first.utf16.count + 2)
        XCTAssertEqual(sent["selectionEnd"] as? Int, first.utf16.count + 2 + second.utf16.count)
        // DevMock streams a reply to our send. Wait for its final bubble so it
        // cannot push the word away from the second tap.
        let reply = app.textViews.matching(NSPredicate(format: "value CONTAINS %@", "有不顺手的地方直接跟我说")).firstMatch
        wait(reply, seconds: 24)
        let line = "Select these words"
        let wordID = try insertMessage("> " + line + "\n> " + line)
        let visible = line + "\n" + line
        let selectable = app.textViews.matching(NSPredicate(format: "value == %@", visible)).firstMatch
        wait(selectable)
        XCTAssertTrue(selectable.isHittable)
        // XCUIElement.doubleTap() can choose the first glyph as its hit point.
        // Select the second line's middle word. The rendered quote omits two prefixes.
        selectable.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.75)).doubleTap()
        let selection = app.menuItems["引用回复"]
        if !selection.waitForExistence(timeout: 5) {
            try shot("selection-menu-missing")
            let diagnostic = XCTAttachment(string: app.debugDescription)
            diagnostic.name = "Text selection after double tap"
            add(diagnostic)
        }
        wait(selection)
        try shot("selection-handles")
        selection.tap()
        wait(element("composerQuoteBar"))
        wait(element("composerQuoteBar").staticTexts["these"])
        try shot("quote-selection")
        let selected = try sendQuote()
        XCTAssertEqual(selected["messageId"] as? String, wordID)
        XCTAssertEqual(selected["text"] as? String, "these")
        let start = ("> " + line + "\n> Select ").utf16.count
        XCTAssertEqual(selected["selectionStart"] as? Int, start)
        XCTAssertEqual(selected["selectionEnd"] as? Int, start + "these".utf16.count)
    }

    private func insertMessage(_ text: String) throws -> String {
        let result = mock.call("POST", "dev/new-message", body: ["text": text]) as? [String: String]
        return try XCTUnwrap(result?["id"])
    }

    private func sendQuote() throws -> [String: Any] {
        let seq = mock.lastSeq()
        let editor = element("composerField")
        editor.tap()
        editor.typeText(" Continue")
        let send = app.buttons["composerSend"]
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: send)], timeout: 8), .completed)
        send.tap()
        var sent: [String: Any]?
        let deadline = Date().addingTimeInterval(10)
        while sent == nil && Date() < deadline {
            sent = mock.requests(since: seq).first { $0.method == "POST" && $0.path.hasSuffix("/messages") }?.body?["quote"] as? [String: Any]
            if sent == nil { usleep(200_000) }
        }
        return try XCTUnwrap(sent)
    }

    func testIncomingMentionDuringDraft() throws {
        try launch()
        for tab in ["tabWorks", "tabGeneral", "tabHome"] {
            app.buttons[tab].tap()
            wait(app.buttons["openTodoButton"])
        }
        element("star-thread_demo_main").tap()
        let field = element("composerField")
        wait(field)
        field.tap()
        field.typeText("Keep this draft")
        let button = app.buttons["openTodoButton"]
        wait(button)
        XCTAssertEqual(button.value as? String, "0")
        mock.call("POST", "dev/inbox-arrival")
        let banner = app.buttons["inboxArrival-mention:msg_demo_live_mention"]
        wait(banner)
        XCTAssertEqual(button.value as? String, "1")
        try shot("inbox-live")
        banner.tap()
        let done = app.buttons["todoMentionDone-mention:msg_demo_live_mention"]
        wait(done)
        XCTAssertTrue(done.isHittable)
        done.tap()
        wait(element("todoMentionReceipt-mention:msg_demo_live_mention"))
        app.buttons["todoCloseButton"].tap()
        wait(field)
        XCTAssertTrue((field.value as? String)?.contains("Keep this draft") == true)
        XCTAssertEqual(button.value as? String, "0")
        try shot("inbox-return")
        mock.call("POST", "dev/inbox-arrival")
        XCTAssertFalse(banner.waitForExistence(timeout: 3), "A replay cannot announce the same row again")
    }

    /// The conversation he is looking at keeps its own @ out of the arrival banner, and other conversations' @ still
    /// arrive. The inbox lists it as it stands on the Mac, there and after he leaves.
    func testTheConversationOnScreenKeepsItsOwnMentionsOutOfTheBanner() throws {
        try launch()
        element("star-thread_demo_main").tap()
        wait(element("composerField"))
        mock.call("POST", "dev/inbox-arrival", body: ["id": "msg_demo_here", "threadId": "thread_demo_main", "threadTitle": "Here"])
        let here = "mention:msg_demo_here"
        XCTAssertFalse(app.buttons["inboxArrival-\(here)"].waitForExistence(timeout: 4), "no banner for this conversation's own @")
        mock.call("POST", "dev/inbox-arrival")
        let elsewhere = app.buttons["inboxArrival-mention:msg_demo_live_mention"]
        wait(elsewhere)
        try shot("inbox-quiet-here-banner-elsewhere")

        app.buttons["openTodoButton"].tap()
        wait(element("todoMentionToggle-mention:msg_demo_live_mention"))
        wait(element("todoMentionToggle-\(here)"))
        try shot("inbox-quiet-here-sheet")
        app.buttons["todoCloseButton"].tap()
        wait(element("composerField"))

        app.navigationBars.buttons.element(boundBy: 0).tap()
        wait(app.buttons["openTodoButton"])
        app.buttons["openTodoButton"].tap()
        wait(element("todoMentionToggle-\(here)"))
        try shot("inbox-quiet-left-listed")
    }
}
