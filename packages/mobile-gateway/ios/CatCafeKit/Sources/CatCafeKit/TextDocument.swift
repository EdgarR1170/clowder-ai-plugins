import Foundation

/// How a text work opened to read is shown (as distinct from a chat message). The rules are
/// the desktop's: `fileContentKind` in the host's `packages/shared/src/content-file.ts`, its
/// plain-text reader for `.txt`, its code viewer for other text, and
/// `maskLeadingMarkdownFrontmatter` in `packages/shared/src/mask-leading-markdown.ts`.
public enum TextDocument {
    public enum Presentation: Sendable, Equatable {
        /// Rendered Markdown, opening at the first heading: closed leading frontmatter hidden.
        case markdown
        /// A `.txt` file: reading type, as written.
        case plainText
        /// Any other text (source code, CSV, JSON, YAML): monospaced, as written.
        case source
    }

    /// Markdown by extension (`md`, `markdown`, `mdx`) or by its `text/markdown` type; plain
    /// reading text by the `txt` extension; everything else is source.
    public static func presentation(name: String, mime: String?) -> Presentation {
        let ext = fileExtension(name)
        if ext == "md" || ext == "markdown" || ext == "mdx" { return .markdown }
        let type = (mime ?? "").split(separator: ";", maxSplits: 1, omittingEmptySubsequences: false).first
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() } ?? ""
        if type == "text/markdown" { return .markdown }
        return ext == "txt" ? .plainText : .source
    }

    /// The lowercased extension of the last path component; empty for none and for a dotfile.
    private static func fileExtension(_ name: String) -> String {
        let base = name.split(omittingEmptySubsequences: false, whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? ""
        guard let dot = base.lastIndex(of: "."), dot != base.startIndex else { return "" }
        return base[base.index(after: dot)...].lowercased()
    }

    /// Hides closed, leading YAML frontmatter without changing source positions: every UTF-16
    /// unit of the block except line endings becomes a space, so the text keeps its length and
    /// its lines, and the reader starts at the document's first heading.
    ///
    /// Only a block at the very start counts (after an optional byte-order mark): a `---` line,
    /// then the first later `---` line, each allowing trailing spaces or tabs, with LF or CRLF.
    /// An unclosed block and a `---` further down stay as written.
    public static func maskLeadingFrontmatter(_ markdown: String) -> String {
        var units = Array(markdown.utf16)
        guard let end = leadingFrontmatterEnd(units) else { return markdown }
        for index in 0..<end where units[index] != cr && units[index] != lf {
            units[index] = space
        }
        return String(decoding: units, as: UTF16.self)
    }

    private static let cr: UInt16 = 0x0D
    private static let lf: UInt16 = 0x0A
    private static let space: UInt16 = 0x20
    private static let tab: UInt16 = 0x09
    private static let dash: UInt16 = 0x2D
    private static let byteOrderMark: UInt16 = 0xFEFF

    /// The offset just past the closing fence's line, or nil when the text has no such block.
    /// Same language as the desktop's `^(?:\uFEFF)?---[\t ]*\r?\n[\s\S]*?\r?\n---[\t ]*(?:\r?\n|$)`.
    private static func leadingFrontmatterEnd(_ units: [UInt16]) -> Int? {
        let count = units.count

        /// `---[\t ]*` at `start`: the offset after the trailing spaces and tabs.
        func fence(at start: Int) -> Int? {
            guard start + 3 <= count, units[start] == dash, units[start + 1] == dash, units[start + 2] == dash else { return nil }
            var index = start + 3
            while index < count, units[index] == space || units[index] == tab { index += 1 }
            return index
        }

        /// `\r?\n` at `index`: the offset after it.
        func lineEnding(at index: Int) -> Int? {
            if index < count, units[index] == lf { return index + 1 }
            if index + 1 < count, units[index] == cr, units[index + 1] == lf { return index + 2 }
            return nil
        }

        let start = units.first == byteOrderMark ? 1 : 0
        guard let afterOpening = fence(at: start), let body = lineEnding(at: afterOpening) else { return nil }

        // The closing fence follows a line ending inside the block: an opening fence directly
        // followed by `---` is not a block.
        var index = body
        while index < count {
            if units[index] == lf, let afterClosing = fence(at: index + 1) {
                if afterClosing == count { return count }
                if let end = lineEnding(at: afterClosing) { return end }
            }
            index += 1
        }
        return nil
    }
}
