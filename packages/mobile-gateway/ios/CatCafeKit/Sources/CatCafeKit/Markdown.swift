import Foundation

/// Links inside message Markdown that open something in the app instead of the browser:
/// `/thread/<conversationId>?message=<messageId>`, `/thread/<conversationId>`, `/group/<groupId>`.
public enum InAppLink: Hashable, Sendable {
    case conversation(id: String, messageId: String?)
    case group(id: String)

    public init?(_ url: URL) {
        // Relative links ("/thread/…") have no scheme; absolute http(s) links open in the browser.
        guard url.scheme == nil || url.scheme == "catcafe" else { return nil }
        let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        var path = components?.percentEncodedPath ?? url.path
        if url.scheme == "catcafe", let host = url.host() { path = "/" + host + path }
        let parts = path.split(separator: "/", omittingEmptySubsequences: true).map { $0.removingPercentEncoding ?? String($0) }
        guard parts.count == 2, !parts[1].isEmpty else { return nil }
        switch parts[0] {
        case "thread":
            let message = components?.queryItems?.first(where: { $0.name == "message" })?.value
            self = .conversation(id: parts[1], messageId: message.flatMap { $0.isEmpty ? nil : $0 })
        case "group":
            self = .group(id: parts[1])
        default:
            return nil
        }
    }

    public init?(_ link: MessageBlock.Link) {
        if let id = link.conversationId {
            self = .conversation(id: id, messageId: link.messageId)
        } else if let id = link.groupId {
            self = .group(id: id)
        } else {
            return nil
        }
    }
}

/// Block structure of a message's Markdown. Inline syntax (bold, italic, inline code,
/// links) stays inside each block's text and is rendered by the app with AttributedString.
public enum MarkdownBlock: Hashable, Sendable {
    case paragraph(String)
    case heading(level: Int, text: String)
    /// `number` is nil for a bullet; `depth` is the nesting level from indentation.
    case listItem(number: Int?, depth: Int, text: String)
    case code(language: String?, text: String)
    case quote(String)
    case table(MarkdownTable)
    case rule

    public static func parse(_ markdown: String) -> [MarkdownBlock] {
        located(markdown).map(\.block)
    }

    /// Each run points from the block's inline Markdown to the original message,
    /// in UTF-16. A new run starts after each removed prefix or line ending.
    public struct Located: Sendable {
        public let block: MarkdownBlock
        public let spans: [ReplyPositions.Span]
    }

    public static func located(_ markdown: String) -> [Located] {
        var blocks: [Located] = []
        var spans: [ReplyPositions.Span] = []

        func record(_ text: String, at source: Int) {
            let start = (spans.last?.end ?? -1) + 1
            spans.append(.init(start: start, end: start + text.utf16.count, source: source))
        }

        func emit(_ block: MarkdownBlock) {
            blocks.append(Located(block: block, spans: spans))
            spans = []
        }

        var paragraph: [String] = []
        var quote: [String] = []
        var fence: (marker: String, language: String?, lines: [String])?
        var previousBlank = false

        func flushParagraph() {
            if !paragraph.isEmpty { emit(.paragraph(paragraph.joined(separator: "\n"))) }
            paragraph = []
        }
        func flushQuote() {
            if !quote.isEmpty { emit(.quote(quote.joined(separator: "\n"))) }
            quote = []
        }

        let lines = markdown.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline)
        var previousStart = markdown.startIndex
        var offset = 0
        var index = 0
        while index < lines.count {
            let raw = lines[index]
            // Count the actual separators (including CRLF) and any skipped table rows.
            offset += markdown[previousStart..<raw.startIndex].utf16.count
            previousStart = raw.startIndex
            index += 1
            let line = String(raw)
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if var open = fence {
                if trimmed.hasPrefix(open.marker), trimmed.drop(while: { String($0) == String(open.marker.first!) }).trimmingCharacters(in: .whitespaces).isEmpty {
                    emit(.code(language: open.language, text: open.lines.joined(separator: "\n")))
                    fence = nil
                } else {
                    open.lines.append(line)
                    fence = open
                }
                continue
            }

            if let marker = fenceMarker(trimmed) {
                flushParagraph(); flushQuote()
                let language = trimmed.dropFirst(marker.count).trimmingCharacters(in: .whitespaces)
                fence = (marker, language.isEmpty ? nil : language, [])
                continue
            }

            if trimmed.isEmpty {
                flushParagraph(); flushQuote()
                previousBlank = true
                continue
            }
            defer { previousBlank = false }

            if let quoted = quoteLine(line) {
                flushParagraph()
                record(quoted, at: offset + line.utf16.count - quoted.utf16.count)
                quote.append(quoted)
                continue
            }
            flushQuote()

            if let table = MarkdownTable.read(lines, at: index - 1) {
                flushParagraph()
                emit(.table(table))
                index += 1 + table.rows.count
                continue
            }
            let contentStart = offset + line.prefix(while: \.isWhitespace).utf16.count
            if case .heading(let level, let text) = headingLine(trimmed) {
                flushParagraph()
                let spaces = trimmed.dropFirst(level).prefix(while: \.isWhitespace)
                record(text, at: contentStart + level + spaces.utf16.count)
                emit(.heading(level: level, text: text))
                continue
            }
            if isRule(trimmed) {
                flushParagraph()
                emit(.rule)
                continue
            }
            if case .listItem(let number, let depth, let text) = listItemLine(line) {
                flushParagraph()
                record(text, at: contentStart + trimmed.utf16.count - text.utf16.count)
                emit(.listItem(number: number, depth: depth, text: text))
                continue
            }
            // A line right after a list item (no blank line between) continues that item.
            if paragraph.isEmpty, !previousBlank, case .listItem(let number, let depth, let text) = blocks.last?.block {
                spans = blocks.removeLast().spans
                record(trimmed, at: contentStart)
                emit(.listItem(number: number, depth: depth, text: text + "\n" + trimmed))
                continue
            }
            record(line, at: offset)
            paragraph.append(line)
        }
        if let open = fence {
            // An unclosed fence (a reply still streaming) shows what has arrived so far.
            emit(.code(language: open.language, text: open.lines.joined(separator: "\n")))
        }
        flushParagraph(); flushQuote()
        return blocks
    }

    /// One line of plain words from Markdown, for one-line previews of a cat's words: inline marks
    /// taken out (bold, code; a link keeps its label), line breaks turned into spaces.
    public static func plainLine(_ markdown: String) -> String {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        let plain = (try? AttributedString(markdown: markdown, options: options)).map { String($0.characters) } ?? markdown
        return plain.split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
            .joined(separator: " ")
    }

    /// While a reply is still streaming, inline syntax can be half-written. This hides the
    /// unfinished part so the words read normally: `[label](/thread/th` shows `label`,
    /// an unclosed `**` or `` ` `` is dropped.
    public static func trimDanglingInline(_ text: String) -> String {
        var out = text
        if let range = out.range(of: #"\[([^\]\n]*)\]\([^)\n]*$"#, options: .regularExpression) {
            let piece = String(out[range])
            let label = piece.dropFirst().prefix(while: { $0 != "]" })
            out.replaceSubrange(range, with: label)
        } else if let open = out.range(of: "[", options: .backwards), !out[open.upperBound...].contains("]") {
            out.removeSubrange(open)
        }
        for marker in ["**", "`"] where out.components(separatedBy: marker).count % 2 == 0 {
            if let last = out.range(of: marker, options: .backwards) { out.removeSubrange(last) }
        }
        return out
    }

    private static func fenceMarker(_ trimmed: String) -> String? {
        for char in ["`", "~"] where trimmed.hasPrefix(String(repeating: char, count: 3)) {
            let count = trimmed.prefix(while: { String($0) == char }).count
            return String(repeating: char, count: count)
        }
        return nil
    }

    private static func quoteLine(_ line: String) -> String? {
        let leading = line.prefix(while: { $0 == " " }).count
        guard leading <= 3 else { return nil }
        let rest = line.dropFirst(leading)
        guard rest.first == ">" else { return nil }
        let body = rest.dropFirst()
        return String(body.first == " " ? body.dropFirst() : body)
    }

    private static func headingLine(_ trimmed: String) -> MarkdownBlock? {
        let hashes = trimmed.prefix(while: { $0 == "#" }).count
        guard (1...6).contains(hashes) else { return nil }
        let rest = trimmed.dropFirst(hashes)
        guard rest.isEmpty || rest.first == " " else { return nil }
        var text = rest.trimmingCharacters(in: .whitespaces)
        while text.hasSuffix("#") { text.removeLast() }
        return .heading(level: hashes, text: text.trimmingCharacters(in: .whitespaces))
    }

    private static func isRule(_ trimmed: String) -> Bool {
        let compact = trimmed.filter { $0 != " " }
        guard compact.count >= 3, let first = compact.first, "-*_".contains(first) else { return false }
        return compact.allSatisfy { $0 == first }
    }

    private static func listItemLine(_ line: String) -> MarkdownBlock? {
        let indent = line.prefix(while: { $0 == " " || $0 == "\t" }).reduce(0) { $0 + ($1 == "\t" ? 4 : 1) }
        let rest = line.drop(while: { $0 == " " || $0 == "\t" })
        let depth = min(indent / 2, 3)
        if let first = rest.first, "-*+•".contains(first), rest.dropFirst().first == " " {
            return .listItem(number: nil, depth: depth, text: rest.dropFirst(2).trimmingCharacters(in: .whitespaces))
        }
        let digits = rest.prefix(while: { $0.isASCII && $0.isNumber })
        if (1...9).contains(digits.count), let number = Int(digits) {
            let after = rest.dropFirst(digits.count)
            if let mark = after.first, mark == "." || mark == ")", after.dropFirst().first == " " {
                return .listItem(number: number, depth: depth, text: after.dropFirst(2).trimmingCharacters(in: .whitespaces))
            }
        }
        return nil
    }
}
