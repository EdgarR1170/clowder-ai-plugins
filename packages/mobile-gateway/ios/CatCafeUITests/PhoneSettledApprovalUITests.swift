import XCTest

/// An approval card in a conversation, decided and gone from To-do, shows the line desktop draws under a decided
/// approval, from the host's settled record read by id: what was decided, what the record proves came of it, when, by
/// whom. All words and ids are made up.
final class PhoneSettledApprovalUITests: XCTestCase {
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

    private func shot(_ label: String) throws {
        guard let directory = env["CATCAFE_SCREENSHOT_DIR"] else { return }
        let file = URL(fileURLWithPath: directory).appendingPathComponent(label + ".png")
        try XCUIScreen.main.screenshot().pngRepresentation.write(to: file)
    }

    /// The by-id reads the app made (DevMock `GET /dev/requests`).
    private func itemReads() -> [String] {
        let answer = mock.call("GET", "dev/requests?since=0") as? [String: Any]
        let made = answer?["requests"] as? [[String: Any]] ?? []
        return made.compactMap { ($0["path"] as? String)?.removingPercentEncoding }
            .filter { $0.hasPrefix("/v1/todo/items/approval") }
    }

    func testADecidedCardShowsTheLineDesktopDraws() throws {
        continueAfterFailure = false
        guard let link = env["CATCAFE_PAIR_LINK"] else { throw XCTSkip("Requires the local DevMock") }
        mock = try XCTUnwrap(MockGateway(link: link))
        mock.call("POST", "dev/inbox-arrival", body: ["reset": true])
        mock.call("POST", "dev/settled-cards", body: [:])
        app.launchArguments = ["-AppleLanguages", "(zh-Hans,en)", "-AppleLocale", "zh_CN"]
        app.launchEnvironment["CATCAFE_UI_LANGUAGE"] = "zh"
        app.launch()
        if element("pairLinkField").waitForExistence(timeout: 3) {
            app.open(try XCTUnwrap(URL(string: link)))
            if app.buttons["pairConnect"].waitForExistence(timeout: 4) { app.buttons["pairConnect"].tap() }
        }
        wait(element("star-thread_demo_main"), seconds: 20)
        element("star-thread_demo_main").tap()
        wait(text("示例：每天早上提醒喝水"))
        sleep(2) // the by-id reads land
        try shot("settled-cards")

        // The schedule's record proves the task was created; the taste was rejected. Both were decided by the owner.
        let lines = app.descendants(matching: .any).matching(identifier: "cardSettledResult")
        let schedule = lines.matching(NSPredicate(format: "label BEGINSWITH %@", "已同意 · 定时任务已创建并注册 · ")).firstMatch
        let taste = lines.matching(NSPredicate(format: "label BEGINSWITH %@", "已拒绝 · ")).firstMatch
        wait(schedule)
        wait(taste)
        XCTAssertEqual(lines.count, 2)
        XCTAssertTrue(schedule.label.hasSuffix(" · 你"), schedule.label)
        XCTAssertTrue(taste.label.hasSuffix(" · 你"), taste.label)
        // Decided: no buttons, and nothing left to do on the desktop.
        XCTAssertFalse(app.buttons["批准并创建"].exists)
        XCTAssertFalse(app.buttons["拒绝"].exists)
        XCTAssertFalse(text("在电脑上处理").exists)
        XCTAssertEqual(Set(itemReads()), [
            "/v1/todo/items/approval:F139:schedule-proposal-demo-settled",
            "/v1/todo/items/approval:F221:taste-proposal-demo-settled",
        ])
    }
}
