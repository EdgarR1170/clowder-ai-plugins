import XCTest

/// Phone dictation through the Mac recognizer (F124 1372): when the recognizer is off the composer says
/// so and offers the Settings switch; turned on, the words appear in the draft while dictating, sending
/// is held until the owner stops, and the final text stays an editable draft — nothing is sent.
/// `CATCAFE_TEST_PCM=1` feeds a fixed sample instead of the simulator microphone.
final class PhoneDictationUITests: XCTestCase {
    private var app: XCUIApplication!
    private var mock: MockGateway!
    private var screenshotDir: String?

    func testDictationOffersTheMacSwitchAndLeavesAnEditableDraft() throws {
        let env = ProcessInfo.processInfo.environment
        guard let link = env["CATCAFE_PAIR_LINK"], !link.isEmpty else {
            throw XCTSkip("Start DevMock/mock_gateway.py and pass TEST_RUNNER_CATCAFE_PAIR_LINK.")
        }
        screenshotDir = env["CATCAFE_SCREENSHOT_DIR"]
        continueAfterFailure = false
        mock = try XCTUnwrap(MockGateway(link: link))
        mock.call("POST", "dev/speech-input", body: ["ready": false])
        app = XCUIApplication()
        app.launchEnvironment["CATCAFE_TEST_PCM"] = "1"
        app.launchEnvironment["CATCAFE_UI_LANGUAGE"] = "zh"
        app.launch()
        if element("pairLinkField").waitForExistence(timeout: 5) { pair(with: link) }
        must(element("star-thread_demo_main"), 20, tag: "home")
        element("star-thread_demo_main").tap()

        let mic = app.buttons["macDictation"]
        must(mic, 10, tag: "mic")
        let field = element("composerField")
        must(field, 10, tag: "composerField")
        let draftBefore = (field.value as? String) ?? ""
        let seq = mock.lastSeq()
        mic.tap()
        must(app.buttons["enableSpeechService"], 10, tag: "enable")
        XCTAssertTrue(app.staticTexts["家里的语音识别没开"].exists)
        shot("dictation-01-off")

        app.buttons["enableSpeechService"].tap()
        waitForPreview(in: field, replacing: draftBefore)
        XCTAssertFalse(app.buttons["composerSend"].isEnabled, "sending waits until dictation stops")
        shot("dictation-02-preview")

        mic.tap()
        let editable = NSPredicate(format: "enabled == true")
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: editable, object: field)], timeout: 8), .completed)
        // Stopping hands the draft back with the keyboard up and the caret after the dictated words:
        // the owner keeps typing without tapping the field first.
        must(app.keyboards.firstMatch, 5, tag: "keyboard")
        field.typeText(" when ready")
        XCTAssertTrue((field.value as? String)?.contains("Review the reading plan when ready") == true)
        shot("dictation-03-edit")

        let posts = mock.requests(since: seq).filter { $0.method == "POST" }
        XCTAssertFalse(posts.contains { $0.path.hasSuffix("/messages") }, "dictation never sends a message")
        XCTAssertEqual(posts.filter { $0.path.hasSuffix("/speech/input/start") }.count, 1)
        XCTAssertTrue(posts.contains { $0.path.hasSuffix("/speech/input/transcribe") })
    }

    /// Reading a work aloud waits for its document from the Mac. Dictation started meanwhile pauses it:
    /// when the document arrives during dictation it stays paused and leaves the audio session alone,
    /// and after dictation the owner resumes it explicitly.
    func testDictationKeepsAWorkStillLoadingForReadingPaused() throws {
        let env = ProcessInfo.processInfo.environment
        guard let link = env["CATCAFE_PAIR_LINK"], !link.isEmpty else {
            throw XCTSkip("Start DevMock/mock_gateway.py and pass TEST_RUNNER_CATCAFE_PAIR_LINK.")
        }
        screenshotDir = env["CATCAFE_SCREENSHOT_DIR"]
        continueAfterFailure = false
        mock = try XCTUnwrap(MockGateway(link: link))
        mock.call("POST", "dev/learning", body: ["interruptWorks": false])
        mock.call("POST", "dev/speech-input", body: ["ready": true])
        mock.call("POST", "dev/speech-prepare", body: ["hold": true])
        defer { mock.call("POST", "dev/speech-prepare", body: ["hold": false]) }
        app = XCUIApplication()
        app.launchEnvironment["CATCAFE_TEST_PCM"] = "1"
        app.launchEnvironment["CATCAFE_UI_LANGUAGE"] = "zh"
        app.launch()
        if element("pairLinkField").waitForExistence(timeout: 5) { pair(with: link) }
        must(element("star-thread_demo_main"), 20, tag: "home")
        element("star-thread_demo_main").tap()

        let works = app.buttons["conversationWorks"]
        must(works, 10, tag: "works")
        works.tap()
        let document = element("workRow-entry:" + String(repeating: "dd44", count: 16))
        must(document, 10, tag: "document")
        document.tap()
        must(app.buttons["listenWork"], 10, tag: "listenWork")
        app.buttons["listenWork"].tap()
        app.buttons["workViewerClose"].tap()
        must(element("listenBar"), 10, tag: "listenBar")
        // The bar counts sentences ("1/8") only once the document has arrived.
        let counted = app.staticTexts.matching(NSPredicate(format: "label ENDSWITH %@", "/8")).firstMatch
        XCTAssertFalse(counted.exists, "the document is still held by the Mac")

        let mic = app.buttons["macDictation"]
        must(mic, 10, tag: "mic")
        let field = element("composerField")
        must(field, 10, tag: "composerField")
        let draftBefore = (field.value as? String) ?? ""
        mic.tap()
        waitForPreview(in: field, replacing: draftBefore)

        mock.call("POST", "dev/speech-prepare", body: ["hold": false])
        must(counted, 10, tag: "document-arrived")
        let play = app.buttons["listen-play"]
        must(play, 5, tag: "still-paused")
        XCTAssertFalse(app.buttons["listen-pause"].exists, "the document arrived during dictation and stays paused")
        XCTAssertEqual(play.value as? String, "audio-session-idle", "playback does not take the audio session back")
        shot("dictation-04-reading-held")

        mic.tap()
        let editable = NSPredicate(format: "enabled == true")
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: editable, object: field)], timeout: 8), .completed)
        XCTAssertTrue(play.exists, "stopping dictation does not resume reading by itself")
        XCTAssertEqual(play.value as? String, "audio-session-idle")

        play.tap()
        let pause = app.buttons["listen-pause"]
        must(pause, 10, tag: "resumed")
        XCTAssertEqual(pause.value as? String, "audio-session-playback")
        shot("dictation-05-reading-resumed")
    }

    /// Dictation is live: the field is locked and shows new words. Compared with the draft before the tap, so a
    /// draft an earlier test left behind cannot satisfy the wait before the microphone is recording.
    private func waitForPreview(in field: XCUIElement, replacing draftBefore: String) {
        let preview = NSPredicate(format: "enabled == false AND value CONTAINS %@ AND value != %@", "Review the reading plan", draftBefore)
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: preview, object: field)], timeout: 10), .completed)
    }

    private func pair(with link: String) {
        if let url = URL(string: link) {
            app.open(url)
            let connect = app.buttons["pairConnect"]
            let deadline = Date().addingTimeInterval(6)
            while Date() < deadline {
                if element("star-thread_demo_main").exists { return }
                if connect.exists && connect.isEnabled {
                    connect.tap()
                    return
                }
                usleep(200_000)
            }
            if element("star-thread_demo_main").exists { return }
        }
        let field = element("pairLinkField")
        must(field, 5, tag: "pairLinkField")
        field.tap()
        field.typeText(link)
        let connect = app.buttons["pairConnect"]
        must(connect, 5, tag: "pairConnect")
        connect.tap()
    }

    private func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id]
    }

    private func must(_ el: XCUIElement, _ timeout: TimeInterval, tag: String? = nil, file: StaticString = #filePath, line: UInt = #line) {
        if !el.waitForExistence(timeout: timeout) {
            shot("fail-missing-\(tag ?? el.identifier)")
            XCTFail("missing element: \(el)", file: file, line: line)
        }
    }

    private func shot(_ name: String) {
        guard let dir = screenshotDir, !dir.isEmpty else { return }
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let url = URL(fileURLWithPath: dir).appendingPathComponent("\(name).png")
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: url)
    }
}
