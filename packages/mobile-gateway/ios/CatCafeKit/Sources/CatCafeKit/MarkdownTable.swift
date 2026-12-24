import Foundation

public struct MarkdownTable: Hashable, Sendable {
    public enum Alignment: Sendable, Hashable { case leading, center, trailing }
    public let headers: [String]
    public let alignments: [Alignment]
    public let rows: [[String]]

    /// A delimiter belongs to the preceding header. Fences and quotes are handled by the block parser.
    static func read(_ lines: [Substring], at start: Int) -> MarkdownTable? {
        guard start + 1 < lines.count, lines[start].contains("|"), lines[start + 1].contains("-") else { return nil }
        let headers = cells(lines[start])
        let delimiters = cells(lines[start + 1])
        guard headers.count == delimiters.count, !headers.isEmpty, headers.contains(where: { !$0.isEmpty }) else { return nil }
        var alignments: [Alignment] = []
        for delimiter in delimiters {
            let left = delimiter.hasPrefix(":")
            let right = delimiter.hasSuffix(":")
            let core = delimiter.dropFirst(left ? 1 : 0).dropLast(right ? 1 : 0)
            guard !core.isEmpty, core.allSatisfy({ $0 == "-" }) else { return nil }
            alignments.append(right ? (left ? .center : .trailing) : .leading)
        }

        var rows: [[String]] = []
        for line in lines.dropFirst(start + 2) {
            let trimmed = line.drop(while: { $0.isWhitespace })
            guard trimmed.contains("|"), !trimmed.hasPrefix("```"), !trimmed.hasPrefix("~~~"),
                  !trimmed.hasPrefix(">"), !trimmed.hasPrefix("# ") else { break }
            let row = cells(trimmed)
            rows.append(Array(row.prefix(headers.count)) + Array(repeating: "", count: max(0, headers.count - row.count)))
        }
        return MarkdownTable(headers: headers, alignments: alignments, rows: rows)
    }

    private static func cells(_ line: Substring) -> [String] {
        let source = line.trimmingCharacters(in: .whitespaces)
        var result: [String] = []
        var field = ""
        var escaped = false
        var ended = false
        for (i, c) in source.enumerated() {
            ended = false
            if escaped {
                if c != "|" { field.append("\\") }
                field.append(c)
                escaped = false
            } else if c == "\\" {
                escaped = true
            } else if c == "|" {
                if i > 0 { result.append(field.trimmingCharacters(in: .whitespaces)) }
                field = ""
                ended = true
            } else {
                field.append(c)
            }
        }
        if escaped { field.append("\\") }
        if !ended { result.append(field.trimmingCharacters(in: .whitespaces)) }
        return result
    }
}
