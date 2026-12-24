import Foundation
import XCTest
@testable import CatCafeKit

/// The reader's rules for a text work. The frontmatter cases follow the desktop's
/// `packages/web/src/lib/__tests__/markdown-frontmatter.test.ts` and the controls in
/// `docs/evidence/2026-10-28-f309-markdown-frontmatter`.
final class TextDocumentTests: XCTestCase {
    private func lineEndings(_ text: String) -> [Int] {
        Array(text.utf16).enumerated().filter { $0.element == 0x0A || $0.element == 0x0D }.map(\.offset)
    }

    private func assertHidden(_ source: String, body: String, file: StaticString = #filePath, line: UInt = #line) {
        let masked = TextDocument.maskLeadingFrontmatter(source)
        XCTAssertEqual(masked.trimmingCharacters(in: .whitespacesAndNewlines), body, file: file, line: line)
        XCTAssertEqual(masked.utf16.count, source.utf16.count, "same length", file: file, line: line)
        XCTAssertEqual(lineEndings(masked), lineEndings(source), "same lines", file: file, line: line)
        XCTAssertEqual(TextDocument.maskLeadingFrontmatter(masked), masked, "masking twice changes nothing", file: file, line: line)
    }

    func testHidesClosedLeadingBlockAndKeepsPositions() {
        assertHidden("--- \t\ntitle: metadata\n---\n# Body", body: "# Body")
        assertHidden("---\ntitle: metadata\n--- \t\n# Body", body: "# Body")
        assertHidden("---\ntitle: metadata\n---", body: "")
        assertHidden("---\r\ntitle: metadata\r\n---\r\n# Body\r\n", body: "# Body")
        assertHidden("\u{FEFF}---\ntitle: metadata\n---\n# Body", body: "# Body")
        // One UTF-16 unit per space: a Chinese character is one, an emoji is two.
        assertHidden("---\ndescription: \"主题五 🐾\"\ntopics: [rsi, 听读]\n---\n\n# 和三只猫一起听", body: "# 和三只猫一起听")
    }

    func testKeepsTheWholeBodyIncludingLaterRules() {
        let body = "# Body\n\nFirst paragraph.\n\n---\n\nLast paragraph."
        let source = "---\ntitle: metadata\n---\n" + body
        let masked = TextDocument.maskLeadingFrontmatter(source)
        let offset = source.utf16.count - body.utf16.count
        XCTAssertEqual(String(decoding: Array(masked.utf16)[offset...], as: UTF16.self), body)
        XCTAssertTrue(masked.utf16.prefix(offset).allSatisfy { $0 == 0x20 || $0 == 0x0A })
        XCTAssertEqual(masked.utf16.count, source.utf16.count)
    }

    func testLeavesEverythingElseAsWritten() {
        for source in [
            "---\ntitle: never closed\n\n# Body",            // unclosed
            "# Body\n\n---\ntitle: not leading\n---\n",      // a rule further down
            " ---\ntitle: indented\n---\n# Body",            // not at the very start
            "\n---\ntitle: after a blank line\n---\n# Body",
            "----\ntitle: four dashes\n----\n# Body",        // a longer fence is not a fence
            "---\n---\n# Body",                               // nothing between the fences
            "--- yaml\ntitle: words after the fence\n---\n# Body",
            "---\ntitle: closing has words\n--- end\n# Body",
            "",
            "plain words",
        ] {
            XCTAssertEqual(TextDocument.maskLeadingFrontmatter(source), source, source)
        }
    }

    /// What the reader shows: without the mask the parser sees a rule and the metadata as
    /// prose; with it the document starts at its heading.
    func testReaderStartsAtTheHeading() {
        let source = "---\ndoc_kind: study\ncreated: 2026-12-20\ntopics: [rsi, f311]\n---\n\n# 和三只猫一起听\n\n正文第一段。"
        XCTAssertEqual(MarkdownBlock.parse(source).first, .rule)
        XCTAssertEqual(MarkdownBlock.parse(TextDocument.maskLeadingFrontmatter(source)), [
            .heading(level: 1, text: "和三只猫一起听"),
            .paragraph("正文第一段。"),
        ])
        // Metadata only: nothing to show, not the metadata as prose.
        XCTAssertEqual(MarkdownBlock.parse(TextDocument.maskLeadingFrontmatter("---\ntitle: only metadata\n---\n")), [])
    }

    func testPresentationByNameAndType() {
        // Markdown by extension or by type.
        XCTAssertEqual(TextDocument.presentation(name: "阅读计划.md", mime: nil), .markdown)
        XCTAssertEqual(TextDocument.presentation(name: "docs/Plan.MARKDOWN", mime: "text/plain"), .markdown)
        XCTAssertEqual(TextDocument.presentation(name: "page.mdx", mime: "application/octet-stream"), .markdown)
        XCTAssertEqual(TextDocument.presentation(name: "和三只猫一起听", mime: "Text/Markdown; charset=utf-8"), .markdown)
        XCTAssertEqual(TextDocument.presentation(name: "notes.txt", mime: "text/markdown"), .markdown)
        // A `.txt` file reads as written.
        XCTAssertEqual(TextDocument.presentation(name: "notes.txt", mime: "text/plain; charset=utf-8"), .plainText)
        XCTAssertEqual(TextDocument.presentation(name: "dir\\NOTES.TXT", mime: nil), .plainText)
        // Everything else is source: never rendered as Markdown, so `#` comments stay comments.
        XCTAssertEqual(TextDocument.presentation(name: "config.yaml", mime: "text/yaml"), .source)
        XCTAssertEqual(TextDocument.presentation(name: "run.py", mime: "text/x-python"), .source)
        XCTAssertEqual(TextDocument.presentation(name: "table.csv", mime: "text/csv"), .source)
        XCTAssertEqual(TextDocument.presentation(name: "README", mime: "text/plain"), .source)
        XCTAssertEqual(TextDocument.presentation(name: ".md", mime: nil), .source)
        XCTAssertEqual(TextDocument.presentation(name: "md", mime: ""), .source)
    }
}
