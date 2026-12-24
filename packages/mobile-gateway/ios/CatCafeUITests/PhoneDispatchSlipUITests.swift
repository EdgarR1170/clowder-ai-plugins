import XCTest

/// The slip under an approved open-thread card, as on the desktop (F124 b+d②): who is on the conversation it opened,
/// whether it runs or waits for him, the last thing a cat said there and the work it delivered. Its state is home's;
/// its words are one `GET /v1/glance` for the slips on screen.
///
///   python3 DevMock/mock_gateway.py
///   TEST_RUNNER_CATCAFE_PAIR_LINK='catcafe://pair?...' xcodebuild test -only-testing:CatCafeUITests/PhoneDispatchSlipUITests ...
final class PhoneDispatchSlipUITests: XCTestCase {
    private let app = XCUIApplication()
    private var mock: MockGateway!
    private var env: [String: String] { ProcessInfo.processInfo.environment }
    private let running = "thread_demo_slip_run", waiting = "thread_demo_slip_wait", quiet = "thread_demo_slip_quiet"

    private func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    private func wait(_ e: XCUIElement, seconds: TimeInterval = 12, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(e.waitForExistence(timeout: seconds), "Expected \(e)", file: file, line: line)
    }

    private func waitForLabel(_ e: XCUIElement, containing words: String, file: StaticString = #filePath, line: UInt = #line) {
        let found = expectation(for: NSPredicate(format: "label CONTAINS %@", words), evaluatedWith: e)
        XCTAssertEqual(XCTWaiter().wait(for: [found], timeout: 12), .completed, "\(e.label) lacks \(words)", file: file, line: line)
    }

    private func shot(_ label: String) throws {
        guard let directory = env["CATCAFE_SCREENSHOT_DIR"] else { return }
        let file = URL(fileURLWithPath: directory).appendingPathComponent(label + ".png")
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: file)
    }

    /// Scrolls the conversation until `e` sits between the top bar and the composer, as `PhoneWidgetUITests` does. On
    /// screen is not enough: the composer floats over the bottom of the list, a slip under it reports itself hittable,
    /// and a tap there lands on the composer. The drag goes the way the slip lies; a row not built yet is earlier.
    private func reveal(_ e: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        let composer = element("composerField")
        func inView() -> Bool {
            guard e.exists, e.isHittable else { return false }
            let bottom = composer.exists ? composer.frame.minY - 20 : app.frame.maxY
            return e.frame.minY >= 200 && e.frame.maxY <= bottom
        }
        var tries = 0
        while tries < 14, !inView() { // stop as soon as it is in view
            tries += 1
            guard e.exists else {
                app.swipeDown() // earlier messages
                continue
            }
            // A slow drag, so the list stops where the finger does: up when it sits too low, down when too high, and
            // further while it is off the screen.
            let bottom = composer.exists ? composer.frame.minY - 20 : app.frame.maxY
            let far = e.frame.minY > app.frame.maxY || e.frame.maxY < 0
            let dy: CGFloat = (e.frame.maxY > bottom ? -1 : 1) * (far ? 0.35 : 0.2)
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5))
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: dy * app.frame.height)),
                        withVelocity: .slow, thenHoldForDuration: 0.3)
        }
        XCTAssertTrue(inView(), "Could not bring \(e) between the top bar and the composer", file: file, line: line)
    }

    private func launch() throws {
        continueAfterFailure = false
        guard let link = env["CATCAFE_PAIR_LINK"] else { throw XCTSkip("Requires the local DevMock") }
        mock = try XCTUnwrap(MockGateway(link: link))
        mock.call("POST", "dev/inbox-arrival", body: ["reset": true])
        _ = try XCTUnwrap(mock.call("POST", "dev/dispatch-slip", body: [:]) as? [String: Any])
        app.launchArguments = ["-AppleLanguages", "(zh-Hans,en)", "-AppleLocale", "zh_CN"]
        app.launchEnvironment["CATCAFE_UI_LANGUAGE"] = "zh"
        app.launch()
        if element("pairLinkField").waitForExistence(timeout: 3) {
            app.open(try XCTUnwrap(URL(string: link)))
            if app.buttons["pairConnect"].waitForExistence(timeout: 4) { app.buttons["pairConnect"].tap() }
        }
        wait(element("star-thread_demo_main"), seconds: 20)
        // Home drawn from an earlier pairing's copy is not this mock's: it must have been read from here.
        XCTAssertTrue(mock.requests().contains { $0.method == "GET" && $0.path == "/v1/home" }, "the app is paired with another gateway")
    }

    func testEachApprovedCardCarriesItsConversationsSlip() throws {
        try launch()
        let since = mock.lastSeq()
        element("star-thread_demo_main").tap()

        // Working: the cat on it now, and its words read on screen.
        let runningSlip = element("dispatchSlip-" + running)
        reveal(runningSlip)
        waitForLabel(element("dispatchSlipTitle-" + running), containing: "示例：派活条子施工")
        waitForLabel(element("dispatchSlipStatus-" + running), containing: "在做")
        waitForLabel(element("dispatchSlipLatest-" + running), containing: "条子接上了")
        waitForLabel(element("dispatchSlipWork-" + running), containing: "示例：派活条子稿")
        // Waiting outranks everything else, as on home.
        waitForLabel(element("dispatchSlipStatus-" + waiting), containing: "等你")
        XCTAssertFalse(element("dispatchSlipWork-" + waiting).exists, "no work among its last messages, no chip")
        // Quiet: how long ago a cat last spoke there; named by the card's result, as home does not know it.
        waitForLabel(element("dispatchSlipStatus-" + quiet), containing: "小时前")
        waitForLabel(element("dispatchSlipTitle-" + quiet), containing: "示例：大窗收尾")
        try shot("dispatch-slips")

        // The slips on screen were read together, not one read each.
        let reads = mock.requests(since: since).filter { $0.method == "GET" && $0.path == "/v1/glance" }
        XCTAssertFalse(reads.isEmpty)
        XCTAssertLessThanOrEqual(reads.count, 2, "\(reads.map(\.path))")

        // The same cat goes on working there and says something new: only home's time for it moves, and the slip
        // reads its words again.
        let beforeMore = mock.lastSeq()
        mock.call("POST", "dev/dispatch-slip-says", body: ["conversationId": running, "text": "示例：第二句也接上了。"])
        waitForLabel(element("dispatchSlipLatest-" + running), containing: "第二句也接上了")
        waitForLabel(element("dispatchSlipStatus-" + running), containing: "在做")
        XCTAssertTrue(mock.requests(since: beforeMore).contains { $0.method == "GET" && $0.path == "/v1/glance" })
        try shot("dispatch-slip-same-cat-again")

        // A saved work opens in the work viewer.
        reveal(element("dispatchSlipWork-" + running))
        element("dispatchSlipWork-" + running).tap()
        wait(element("workViewer"))
        try shot("dispatch-slip-work")
        element("workViewerClose").tap()

        // The title opens the conversation it names.
        reveal(element("dispatchSlipTitle-" + waiting))
        let beforeOpen = mock.lastSeq()
        element("dispatchSlipTitle-" + waiting).tap()
        waitForLabel(element("conversationHeader"), containing: "奶盖")
        let opened = expectation(for: NSPredicate { _, _ in
            self.mock.requests(since: beforeOpen).contains { $0.method == "GET" && $0.path == "/v1/conversations/" + self.waiting }
        }, evaluatedWith: nil)
        XCTAssertEqual(XCTWaiter().wait(for: [opened], timeout: 12), .completed, "the title opens the conversation it names")
        try shot("dispatch-slip-opened")
    }
}
