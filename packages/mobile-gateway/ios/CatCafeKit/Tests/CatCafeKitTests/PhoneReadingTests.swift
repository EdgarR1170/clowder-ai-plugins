import Foundation
import XCTest
@testable import CatCafeKit

final class PhoneReadingTests: XCTestCase {
    func testLaterPageUpgradesTheDeliveredWorkWithoutDroppingItsMessageOrTime() throws {
        let old = WorkSummary(contentRef: "work:a", ownerRevision: 1, currentOwnerRevision: 2,
                              title: "Old", kind: .html, threadId: "delivered", threadTitle: "Review",
                              updatedAt: 300, sourceMessageId: "delivery")
        let latest = WorkSummary(contentRef: "work:a", ownerRevision: 2,
                                 title: "Updated", kind: .html, threadId: "saved", threadTitle: "Saved",
                                 updatedAt: 200, coverSrc: "cover-2")
        let middle = WorkSummary(contentRef: "work:b", ownerRevision: 1,
                                 title: "Middle", kind: .image, threadId: "other", threadTitle: "Other", updatedAt: 250)
        for order in [[old, latest], [latest, old]] {
            var rows = [order[0], middle]
            WorksPage(works: [order[1], old]).merge(into: &rows)
            XCTAssertEqual(rows.map(\.contentRef), ["work:a", "work:b"])
            let first = try XCTUnwrap(rows.first)
            XCTAssertEqual(first.ownerRevision, 2)
            XCTAssertEqual(first.title, "Updated")
            XCTAssertEqual(first.coverSrc, "cover-2")
            XCTAssertEqual(first.updatedAt, 300)
            XCTAssertEqual(first.sourceMessageId, "delivery")
            XCTAssertEqual(first.threadId, "delivered")
            var hint = old
            hint.currentOwnerRevision = 3
            WorksPage(works: [hint]).merge(into: &rows)
            XCTAssertEqual(rows.first?.ownerRevision, 2)
            XCTAssertEqual(rows.first?.currentOwnerRevision, 3)
        }
    }

    func testOnlyAnAtFromTheConversationInViewIsLeftOut() throws {
        func row(_ kind: String, _ group: String, thread: String) throws -> OwnerAttentionItem {
            let json = #"{"id":"\#(kind)-\#(thread)","kind":"\#(kind)","group":"\#(group)","version":"v1","threadId":"\#(thread)"}"#
            return try JSONDecoder().decode(OwnerAttentionItem.self, from: Data(json.utf8))
        }
        XCTAssertTrue(try row("mention", "mentions", thread: "a").isMention(in: "a"))
        XCTAssertTrue(try row("mention", "stale_mentions", thread: "a").isMention(in: "a"))
        XCTAssertFalse(try row("mention", "mentions", thread: "b").isMention(in: "a"), "another conversation's @ stays")
        XCTAssertFalse(try row("mention", "mentions", thread: "a").isMention(in: nil), "nothing in view: everything stays")
        for kind in ["decision", "draft", "reminder"] {
            XCTAssertFalse(try row(kind, "decisions", thread: "a").isMention(in: "a"), "\(kind) stays")
        }
    }

    func testAttentionOnlyAnnouncesNewAsksAndPendingDecisionsOnce() throws {
        func row(_ id: String, _ group: String = "mentions", kind: String = "mention") throws -> OwnerAttentionItem {
            let json = #"{"id":"\#(id)","kind":"\#(kind)","group":"\#(group)","version":"v1","ask":"Open this"}"#
            return try JSONDecoder().decode(OwnerAttentionItem.self, from: Data(json.utf8))
        }
        var arrivals = InboxArrivals()
        let old = try row("first")
        let new = try row("second")
        let pending = try row("decision", "decisions", kind: "decision")
        XCTAssertEqual(arrivals.accept([old]), [])
        XCTAssertEqual(try arrivals.accept([new, old, pending, row("later", "stale_mentions"), row("draft", "drafts", kind: "draft")]), ["second", "decision"])
        XCTAssertEqual(arrivals.accept([pending, new]), [])
        XCTAssertEqual(arrivals.accept([]), [])
        XCTAssertEqual(arrivals.accept([old, pending]), [])
        arrivals = InboxArrivals()
        XCTAssertEqual(arrivals.accept([pending]), [])
    }

    func testReadingPlanTableRowsAreStructuredWhileOtherMarkdownKeepsItsShape() {
        let source = """
        ### Topics
        | Question | Index | Context |
        |:---|---:|:---:|
        | Why? | 1, 4 | **A** and [B](https://example.org) |
        | Cost | 2 | x\\|y |
        Next paragraph.
        > quote
        - first
          - nested

        ```
        a|b
        ---|---
        ```
        """
        let blocks = MarkdownBlock.parse(source)
        XCTAssertEqual(blocks.count, 7)
        guard blocks.count == 7, case .table(let table) = blocks[1] else { return XCTFail("Expected a table") }
        XCTAssertEqual(table.headers, ["Question", "Index", "Context"])
        XCTAssertEqual(table.alignments, [.leading, .trailing, .center])
        XCTAssertEqual(table.rows, [["Why?", "1, 4", "**A** and [B](https://example.org)"], ["Cost", "2", "x|y"]])
        XCTAssertEqual(blocks[2], .paragraph("Next paragraph."))
        XCTAssertEqual(blocks[3], .quote("quote"))
        XCTAssertEqual(blocks[4], .listItem(number: nil, depth: 0, text: "first"))
        XCTAssertEqual(blocks[5], .listItem(number: nil, depth: 1, text: "nested"))
        XCTAssertEqual(blocks[6], .code(language: nil, text: "a|b\n---|---"))
    }

    func testTableWithoutEdgePipesAndIncompleteInput() {
        let input = "topic | value\r\n--- | ---\r\n1 | `a\\|b`\r\n2 | "
        guard case .table(let t) = MarkdownBlock.parse(input).first else { return XCTFail() }
        XCTAssertEqual(t.rows, [["1", "`a|b`"], ["2", ""]])
        XCTAssertEqual(MarkdownBlock.parse("a | b\n--- | not a separator"), [.paragraph("a | b\n--- | not a separator")])
    }
}
