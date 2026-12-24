import CatCafeKit
import SwiftUI

/// All rows share the same column widths. Only the table scrolls horizontally.
struct MarkdownTableView: View {
    let table: MarkdownTable
    let fontSize: CGFloat
    @ScaledMetric(relativeTo: .body) private var unit: CGFloat = 15

    var body: some View {
        let widths = table.headers.indices.map { column in
            let length = ([table.headers] + Array(table.rows.prefix(30))).map { row in
                row[column].unicodeScalars.reduce(0) { $0 + ($1.isASCII ? 1 : 2) }
            }.max() ?? 0
            return min(max(CGFloat(length) * unit * 0.54 + 20, 4.2 * unit), 12.5 * unit)
        }
        ScrollView(.horizontal, showsIndicators: true) {
            LazyVStack(alignment: .leading, spacing: 0) {
                row(table.headers, widths: widths, header: true)
                ForEach(table.rows.indices, id: \.self) { index in
                    Divider()
                    row(table.rows[index], widths: widths, header: false)
                }
            }
            .frame(width: widths.reduce(0, +))
        }
        .background(Palette.canvas, in: RoundedRectangle(cornerRadius: 10))
        .clipShape(RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Palette.hairline))
        .accessibilityIdentifier("markdownTable")
    }

    private func row(_ cells: [String], widths: [CGFloat], header: Bool) -> some View {
        HStack(alignment: .top, spacing: 0) {
            ForEach(cells.indices, id: \.self) { column in
                let alignment = table.alignments[column]
                Text(MessageText.inline(cells[column], cache: true))
                    .font(.system(size: max(fontSize - 1, unit), weight: header ? .semibold : .regular))
                    .foregroundStyle(Palette.ink)
                    .multilineTextAlignment(alignment == .center ? .center : alignment == .trailing ? .trailing : .leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 8)
                    .frame(width: widths[column], alignment: alignment == .center ? .center : alignment == .trailing ? .trailing : .leading)
            }
        }
        .background(header ? Palette.surface2 : Color.clear)
    }
}
