import XCTest

/// A cat's HTML widget shows on the phone as on the desktop: its page runs (a button changes the page's own words), the
/// box opens at the asked height and a page past 720 folds with 「展开完整内容」; the page is read when it is shown. A page
/// whose height follows the box's keeps the height it has, with the desktop's note, and a page that gets shorter takes
/// its box with it.
final class PhoneWidgetUITests: XCTestCase {
    private let app = XCUIApplication()
    private var mock: MockGateway!
    private var env: [String: String] { ProcessInfo.processInfo.environment }

    private func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    private func pageText(_ words: String) -> XCUIElement {
        app.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    private func wait(_ e: XCUIElement, seconds: TimeInterval = 15, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(e.waitForExistence(timeout: seconds), "Expected \(e)", file: file, line: line)
    }

    /// Scrolls the conversation until `e` sits between the top bar and the composer. On screen is not enough: the top
    /// bar and its strips float over the top of the list and the composer over its bottom, a tap there lands on them,
    /// and an element in a widget's page reports itself hittable under them too. The drag starts at the right edge,
    /// beside the widgets, so the list takes it, and goes the way the element lies: a row not built yet is earlier.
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

    /// The number a page wrote after `word`.
    private func number(after word: String, in text: String) -> Double {
        let tail = text.components(separatedBy: word).last ?? ""
        return Double(String(tail.prefix(while: { $0.isNumber || $0 == "." }))) ?? -1
    }

    private func shot(_ label: String) throws {
        guard let directory = env["CATCAFE_SCREENSHOT_DIR"] else { return }
        let file = URL(fileURLWithPath: directory).appendingPathComponent(label + ".png")
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: file)
    }

    private func requestedPaths() -> [String] {
        let answer = mock.call("GET", "dev/requests?since=0") as? [String: Any]
        return (answer?["requests"] as? [[String: Any]] ?? []).compactMap { $0["path"] as? String }
    }

    /// Seeds widgets, launches paired with the DevMock and opens the conversation they are in.
    private func open(_ conversation: String, seeding body: [String: Any]) throws -> [String: String] {
        guard let link = env["CATCAFE_PAIR_LINK"] else { throw XCTSkip("Requires the local DevMock") }
        mock = try XCTUnwrap(MockGateway(link: link))
        mock.call("POST", "dev/inbox-arrival", body: ["reset": true])
        let seeded = try XCTUnwrap(mock.call("POST", "dev/widgets", body: body) as? [String: String])
        app.launchArguments = ["-AppleLanguages", "(zh-Hans,en)", "-AppleLocale", "zh_CN"]
        app.launchEnvironment["CATCAFE_UI_LANGUAGE"] = "zh"
        app.launch()
        if element("pairLinkField").waitForExistence(timeout: 3) {
            app.open(try XCTUnwrap(URL(string: link)))
            if app.buttons["pairConnect"].waitForExistence(timeout: 4) { app.buttons["pairConnect"].tap() }
        }
        wait(element("star-\(conversation)"), seconds: 20)
        element("star-\(conversation)").tap()
        return seeded
    }

    func testWidgetsRunAndFoldAsTheDesktopShowsThem() throws {
        continueAfterFailure = false
        let seeded = try open("thread_demo_main", seeding: [:])
        let short = try XCTUnwrap(seeded["short"]), tall = try XCTUnwrap(seeded["tall"])

        // The tall page folds at 720 with the desktop's words.
        wait(element("widget-widget_tall"))
        let expand = element("widgetExpand-widget_tall")
        wait(expand)
        XCTAssertEqual(expand.label, "展开完整内容")
        reveal(expand)
        try shot("widgets-folded")

        // The short page's own script runs: its button changes its words.
        let more = app.webViews.buttons["示例：再读一篇"]
        wait(more)
        reveal(more)
        XCTAssertTrue(pageText("示例：今天读了 3 篇").exists)
        more.tap()
        wait(pageText("示例：今天读了 4 篇"), seconds: 5)
        try shot("widgets-open")

        // Each page was read when its widget showed, by message and block.
        let paths = requestedPaths()
        XCTAssertTrue(paths.contains("/v1/conversations/thread_demo_main/messages/\(short)/widgets/widget_reading"), "\(paths.suffix(8))")
        XCTAssertTrue(paths.contains("/v1/conversations/thread_demo_main/messages/\(tall)/widgets/widget_tall"), "\(paths.suffix(8))")

        // Opened in full, the fold says so and offers to close.
        reveal(expand)
        expand.tap()
        wait(element("widgetExpand-widget_tall"))
        XCTAssertEqual(element("widgetExpand-widget_tall").label, "收起完整内容")
        reveal(pageText("示例：最底下"))
        try shot("widgets-expanded")
    }

    /// The desktop's `viewport-feedback`: a page at least as tall as its box would grow the box for ever. The box stops
    /// at the first height, under the 720 fold, says why; the page is laid out in exactly the box, never at 980 first.
    func testAPageAsTallAsItsBoxStopsTheBox() throws {
        continueAfterFailure = false
        _ = try open("thread_demo_garden", seeding: ["conversationId": "thread_demo_garden", "set": "height"])
        let note = element("widgetHeightNote-widget_screen")
        wait(note)
        XCTAssertEqual(note.label, "内容高度依赖视口，无法确认完整内容可达。")
        let screen = element("widgetPage-widget_screen")
        let settled = screen.frame.height
        sleep(2)
        let says = pageText("示例：铺满一屏的页面，视口").label
        print("widget heights: screen \(settled), 2 s later \(screen.frame.height), \(screen.frame.width) wide; the page says \(says)")
        XCTAssertEqual(screen.frame.height, settled, "the box keeps the height it has")
        XCTAssertLessThan(settled, 300, "the first height: the 200 asked and the page's margins")
        XCTAssertEqual(number(after: "视口 ", in: says), Double(settled), accuracy: 1.5, "the page's viewport is the box")
        XCTAssertEqual(number(after: "起始宽 ", in: says), Double(screen.frame.width), accuracy: 1.5,
                       "the page was first laid out at the box's width")
        XCTAssertFalse(element("widgetExpand-widget_screen").exists)
        try shot("widgets-screen")
    }

    /// A page that gets shorter in its box takes the box down with it.
    func testAPageThatGetsShorterTakesItsBoxDown() throws {
        continueAfterFailure = false
        _ = try open("thread_demo_garden", seeding: ["conversationId": "thread_demo_garden", "set": "height"])
        let hide = app.webViews.buttons["示例：收起这一段"]
        wait(hide)
        reveal(hide)
        let page = element("widgetPage-widget_shrink")
        let before = page.frame.height
        XCTAssertGreaterThan(before, 400)
        hide.tap()
        let deadline = Date().addingTimeInterval(5)
        while page.frame.height > before - 300, Date() < deadline { usleep(200_000) }
        print("widget heights: shrink \(before) -> \(page.frame.height)")
        XCTAssertLessThan(page.frame.height, before - 300, "from \(before)")
        try shot("widgets-shrunk")
    }
}
