import Foundation
import XCTest
@testable import CatCafeKit

/// HTML widgets arrive without their HTML and are read by message; the page read is checked as the web's `parseBlock`
/// checks it. All ids and words are made up.
final class WidgetsTests: XCTestCase {
    func testWidgetBlocksDecodeAndFallBack() throws {
        let json = """
        [{"kind":"html_widget","id":"w1","title":"示例：进度","height":420,"futureField":1},
         {"kind":"html_widget","id":"w2"},
         {"kind":"html_widget","id":"","title":"示例：坏的"},
         {"kind":"html_widget","title":"示例：没有 id"}]
        """
        let blocks = try JSONDecoder().decode([MessageBlock].self, from: Data(json.utf8))
        XCTAssertEqual(blocks[0], .widget(.init(id: "w1", title: "示例：进度", height: 420)))
        XCTAssertEqual(blocks[1], .widget(.init(id: "w2")))
        XCTAssertEqual(blocks[2], .unsupported(title: "示例：坏的"))
        XCTAssertEqual(blocks[3], .unsupported(title: "示例：没有 id"))
        let again = try JSONDecoder().decode(MessageBlock.self, from: JSONEncoder().encode(blocks[0]))
        XCTAssertEqual(again, blocks[0])
    }

    func testPageIsReadOnlyWhenItIsThisWidget() {
        func page(_ body: [String: Any]) -> WidgetPage? {
            WidgetPage.parse(try! JSONSerialization.data(withJSONObject: body), messageId: "m1", blockId: "w1")
        }
        let block: [String: Any] = ["id": "w1", "kind": "html_widget", "v": 1, "html": "<p>示例</p>", "title": "示例：进度", "height": 420]
        XCTAssertEqual(page(["threadId": "t", "messageId": "m1", "block": block]),
                       WidgetPage(html: "<p>示例</p>", title: "示例：进度", height: 420))
        var plain = block
        plain["title"] = nil
        plain["height"] = nil
        XCTAssertEqual(page(["messageId": "m1", "block": plain]), WidgetPage(html: "<p>示例</p>"))
        XCTAssertNil(page(["messageId": "m2", "block": block]), "another message")
        for (key, value) in [("id", "w2"), ("kind", "card"), ("v", 2), ("html", 7)] as [(String, Any)] {
            var other = block
            other[key] = value
            XCTAssertNil(page(["messageId": "m1", "block": other]), key)
        }
        var noHTML = block
        noHTML["html"] = nil
        XCTAssertNil(page(["messageId": "m1", "block": noHTML]))
        XCTAssertNil(WidgetPage.parse(Data("not json".utf8), messageId: "m1", blockId: "w1"))
    }

    /// The box takes each height the page measures, from 300, ten times over, in a 370 wide box.
    private func settle(_ page: (Double) -> Double, from start: Double = 300) -> (WidgetHeight, [Double]) {
        var follow = WidgetHeight()
        var box = start, boxes: [Double] = []
        for _ in 0..<10 {
            follow.take(.init(content: page(box), viewportHeight: box, viewportWidth: 370))
            box = follow.height ?? box
            boxes.append(box)
        }
        return (follow, boxes)
    }

    func testBoxFollowsAPageOfItsOwnHeight() {
        let (line, lineBoxes) = settle { _ in 50 } // <p>hi</p>
        XCTAssertEqual(lineBoxes, Array(repeating: 50, count: 10))
        XCTAssertFalse(line.followsTheBox)
        let (tall, _) = settle { _ in 1236 }
        XCTAssertEqual(tall.height, 1236)
        XCTAssertFalse(tall.followsTheBox)
    }

    /// The pages a review measured in a web view: their height grows with the box, by the margin, every time.
    func testBoxStopsWhenThePageFollowsIt() {
        let (screen, screenBoxes) = settle { $0 + 32 } // body{min-height:100vh} with the default margins
        XCTAssertEqual(screenBoxes, Array(repeating: 332, count: 10))
        XCTAssertTrue(screen.followsTheBox)
        let (full, fullBoxes) = settle { $0 + 16 } // html,body{height:100%} with 8px padding
        XCTAssertEqual(fullBoxes.last, 316)
        XCTAssertTrue(full.followsTheBox)
        let (exact, _) = settle { $0 } // height:100vh, nothing around it: stays where it is
        XCTAssertEqual(exact.height, 300)
        XCTAssertFalse(exact.followsTheBox)
    }

    func testPageThatChangesInAStillBoxIsFollowedAgain() {
        var (follow, _) = settle { $0 + 32 }
        follow.take(.init(content: 1000, viewportHeight: 332, viewportWidth: 370)) // its button added a list
        XCTAssertEqual(follow.height, 1000)
        XCTAssertFalse(follow.followsTheBox)
        follow.take(.init(content: 1000, viewportHeight: 720, viewportWidth: 370)) // folded at 720
        XCTAssertEqual(follow.height, 1000)

        var shrinks = WidgetHeight()
        shrinks.take(.init(content: 500, viewportHeight: 500, viewportWidth: 370))
        shrinks.take(.init(content: 100, viewportHeight: 500, viewportWidth: 370)) // its button hid a part
        XCTAssertEqual(shrinks.height, 100)
        shrinks.take(.init(content: 100, viewportHeight: 100, viewportWidth: 370))
        XCTAssertEqual(shrinks.height, 100)
        XCTAssertFalse(shrinks.followsTheBox)
    }

    func testBoxNotLaidOutOrTurnedIsNotFeedback() {
        var follow = WidgetHeight()
        follow.take(.init(content: 16, viewportHeight: 0, viewportWidth: 0))
        XCTAssertNil(follow.height, "a web view not laid out yet")
        follow.take(.init(content: 332, viewportHeight: 300, viewportWidth: 370))
        follow.take(.init(content: 364, viewportHeight: 332, viewportWidth: 820)) // the phone turned
        XCTAssertEqual(follow.height, 364)
        XCTAssertFalse(follow.followsTheBox)
    }
}
