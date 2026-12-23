import XCTest

/// Memory receipts fold as on the desktop (the owner's 11-27 choice, option A): under the reply of the turn that wrote them as one
/// quiet line, or in place with the cat's name when no reply is there to carry them. Opening the line shows each
/// receipt's card and what the matter write recorded.
final class PhoneMemoryReceiptUITests: XCTestCase {
    private let app = XCUIApplication()
    private var mock: MockGateway!
    private var env: [String: String] { ProcessInfo.processInfo.environment }

    private func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    /// Words drawn by SwiftUI `Text` (the fold line's card and write view).
    private func text(_ words: String) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    /// Words of a message body, which is a selectable text view.
    private func messageText(_ words: String) -> XCUIElement {
        app.textViews.matching(NSPredicate(format: "value CONTAINS %@", words)).firstMatch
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

    private func launch() throws -> [String: String] {
        continueAfterFailure = false
        guard let link = env["CATCAFE_PAIR_LINK"] else { throw XCTSkip("Requires the local DevMock") }
        mock = try XCTUnwrap(MockGateway(link: link))
        mock.call("POST", "dev/inbox-arrival", body: ["reset": true])
        let seeded = try XCTUnwrap(mock.call("POST", "dev/memory-receipts", body: [:]) as? [String: String])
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

    func testReceiptsFoldUnderTheirReplyAndOpenToWhatWasWritten() throws {
        let seeded = try launch()
        let written = try XCTUnwrap(seeded["written"]), alone = try XCTUnwrap(seeded["alone"])
        element("star-thread_demo_main").tap()
        wait(messageText("读书计划我改好了"))

        // Under the reply: the turn's two receipts as one line, named by the page that was written, the failure in red.
        let line = element("memoryFold-" + written)
        wait(line)
        waitForLabel(line, containing: "记了 1 条")
        waitForLabel(line, containing: "示例：十二月读书计划")
        waitForLabel(line, containing: "1 次未写入")
        // In place: the stopped turn's receipt, with the cat's name since no reply carries it.
        let standalone = element("memoryFold-" + alone)
        wait(standalone)
        waitForLabel(standalone, containing: "宪宪")
        waitForLabel(standalone, containing: "示例：听读稿的写法")
        // No receipt is drawn as a message of its own.
        XCTAssertFalse(messageText("这次提交的 1 项记忆").exists)
        XCTAssertFalse(text("这次提交的 1 项记忆").exists)
        XCTAssertFalse(text("这次记忆提交结果").exists)
        try shot("memory-fold")

        line.tap()
        wait(element("memoryGroup-remember_" + written))
        wait(text("这次记忆提交结果"))
        wait(text("追加 · 第 3 版"))
        wait(text("示例：读书计划改成每周两篇，周末复盘一次。"))
        wait(text("示例：这页刚被改过，没有写入"))
        try shot("memory-fold-open")

        let expand = element("matterWriteExpand-matter_demo_plan")
        wait(expand)
        expand.tap()
        wait(text("示例：一周两篇就够了，周末我们一起复盘。"))
        try shot("memory-write-expanded")
    }
}
