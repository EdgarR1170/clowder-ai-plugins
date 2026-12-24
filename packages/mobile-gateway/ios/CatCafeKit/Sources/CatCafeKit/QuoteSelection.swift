import Foundation

/// Offsets throughout this file use the same UTF-16 units as UITextView and the
/// desktop's context attachment. A projection can hide whole earlier runs.
public struct ReplyPositions: Codable, Hashable, Sendable {
    public struct Span: Codable, Hashable, Sendable {
        public var start, end, source: Int
        public init(start: Int, end: Int, source: Int) {
            self.start = start
            self.end = end
            self.source = source
        }
    }
    public var final: [Span]
    public var earlier: [Int]
}

public struct QuoteSelection: Sendable {
    public let text: String
    public let range: NSRange?
    public var earlierIndex: Int?

    public init(text: String) {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        self.text = SendLimits.truncateQuoteUTF16(value)
        range = value.isEmpty ? nil : (text as NSString).range(of: self.text, options: .literal)
    }

    public init(text: String, range: NSRange?) {
        self.text = text
        self.range = range
    }

    public func inParent(_ parent: NSRange?) -> Self {
        guard let parent, let range, range.upperBound <= parent.length else { return Self(text: text, range: nil) }
        return Self(text: text, range: NSRange(location: parent.location + range.location, length: range.length))
    }

    public func inBody(_ spans: [ReplyPositions.Span]?) -> Self {
        guard let spans, let range else { return self }
        guard let first = spans.first(where: { $0.start <= range.location && range.location < $0.end }),
              let last = spans.last(where: { $0.start < range.upperBound && range.upperBound <= $0.end })
        else { return Self(text: text, range: nil) }
        let start = first.source + range.location - first.start
        let end = last.source + range.upperBound - last.start
        return Self(text: text, range: end > start ? NSRange(location: start, length: end - start) : nil)
    }

    /// Walk once in presentation order. Identical bubbles must never resolve
    /// to whichever one happened to occur first.
    public static func ranges(for parts: [String], in source: String) -> [NSRange?] {
        let ns = source as NSString
        var position = 0
        return parts.map { part in
            guard !part.isEmpty else { return nil }
            let found = ns.range(of: part, options: .literal, range: NSRange(location: position, length: ns.length - position))
            guard found.location != NSNotFound else { return nil }
            position = found.upperBound
            return found
        }
    }

    public static func select(_ range: NSRange, rendered: String, markdown: String) -> Self {
        let ns = rendered as NSString
        let selected = Self(text: ns.substring(with: range)).inParent(range)
        guard rendered != markdown, let match = selected.range else { return selected }
        // Inline Markdown hides formatting and destinations. Keep the user's
        // visible text, but refer to the corresponding span of the original.
        let source = Array(markdown.utf16)
        var i = 0
        var first: Int?
        for (j, unit) in rendered.utf16.enumerated() where j < match.upperBound {
            while i < source.count {
                if source[i] == 93, i + 1 < source.count, source[i + 1] == 40,
                   let close = source[(i + 2)...].firstIndex(of: 41) {
                    i = close + 1
                } else if source[i] == unit {
                    break
                } else {
                    i += 1
                }
            }
            guard i < source.count else { return Self(text: selected.text, range: nil) }
            if j == match.location { first = i }
            i += 1
        }
        return Self(text: selected.text, range: first.map { NSRange(location: $0, length: i - $0) })
    }
}
