import XCTest
@testable import CatCafeKit

/// The order a web view follows with the plain-http rule: nothing before the rule, the latest page once it is on,
/// and a failed rule tried again by the same web view instead of leaving it empty for good.
@MainActor
final class RuledPageLoaderTests: XCTestCase {
    /// Makes the rule when the test says so, or fails it.
    @MainActor
    private final class Maker {
        var calls = 0
        private var pending: [@MainActor (String?) -> Void] = []
        private(set) lazy var rule = SharedOnce<String> { [unowned self] done in
            self.calls += 1
            self.pending.append(done)
        }

        func answer(_ made: String?) {
            pending.removeFirst()(made)
        }
    }

    /// What one web view had put on and loaded.
    @MainActor
    private final class View {
        var installed: [String] = []
        var loaded: [String] = []
        private(set) var pages: RuledPageLoader<String>!

        init(_ maker: Maker) {
            pages = RuledPageLoader(
                rule: maker.rule,
                install: { [unowned self] in self.installed.append($0) },
                load: { [unowned self] in self.loaded.append($0) }
            )
        }
    }

    func testNothingLoadsBeforeTheRuleThenTheLatestPageOnce() {
        let maker = Maker()
        let view = View(maker)
        view.pages.show("a")
        view.pages.show("b")
        XCTAssertEqual(view.loaded, [])
        XCTAssertEqual(maker.calls, 1)
        maker.answer("rule")
        XCTAssertEqual(view.installed, ["rule"])
        XCTAssertEqual(view.loaded, ["b"])
    }

    func testAfterAFailedRuleTheSameViewShowingANewPageTriesAgain() {
        let maker = Maker()
        let view = View(maker)
        view.pages.show("a")
        maker.answer(nil)
        XCTAssertEqual(view.loaded, [])
        view.pages.show("b")
        XCTAssertEqual(maker.calls, 2, "a new page on the same web view tries the rule again")
        maker.answer("rule")
        XCTAssertEqual(view.installed, ["rule"])
        XCTAssertEqual(view.loaded, ["b"])
    }

    func testAfterAFailedRuleAnUpdateWithoutANewPageTriesAgain() {
        let maker = Maker()
        let view = View(maker)
        view.pages.show("a")
        maker.answer(nil)
        view.pages.retry()
        XCTAssertEqual(maker.calls, 2)
        maker.answer("rule")
        XCTAssertEqual(view.loaded, ["a"])
    }

    func testTryingAgainWhileTheRuleIsBeingMadeMakesItOnce() {
        let maker = Maker()
        let view = View(maker)
        view.pages.show("a")
        view.pages.retry()
        view.pages.show("b")
        XCTAssertEqual(maker.calls, 1)
        maker.answer("rule")
        XCTAssertEqual(view.installed, ["rule"])
        XCTAssertEqual(view.loaded, ["b"])
    }

    func testOneRuleForEveryView() {
        let maker = Maker()
        let first = View(maker)
        let second = View(maker)
        first.pages.show("a")
        second.pages.show("b")
        XCTAssertEqual(maker.calls, 1)
        maker.answer("rule")
        XCTAssertEqual(first.loaded, ["a"])
        XCTAssertEqual(second.loaded, ["b"])
        XCTAssertEqual(first.installed, ["rule"])
        XCTAssertEqual(second.installed, ["rule"])
    }

    func testOnceTheRuleIsOnPagesLoadAtOnce() {
        let maker = Maker()
        let view = View(maker)
        view.pages.show("a")
        maker.answer("rule")
        view.pages.show("b")
        view.pages.retry()
        XCTAssertEqual(view.loaded, ["a", "b"])
        XCTAssertEqual(view.installed, ["rule"])
        XCTAssertEqual(maker.calls, 1)
        XCTAssertTrue(view.pages.isRuled)
    }
}
