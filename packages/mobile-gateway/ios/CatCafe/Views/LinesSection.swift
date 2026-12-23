import CatCafeKit
import SwiftUI

/// 设置 → 线路: which way the phone reaches a Mac behind a tunnel. Each line shows how long a request took on it
/// just now, or 「不通」; the checkmark is the owner's choice.
struct LinesSection: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("线路")
                .font(Fonts.section)
                .foregroundStyle(Palette.muted)
                .padding(.horizontal, 4)
            VStack(spacing: 0) {
                row(.auto, title: "自动", detail: autoDetail)
                Divider().padding(.leading, 14)
                row(.relay, title: app.relayName, detail: app.hasRelay ? reading(.relay) : "Mac 上没开")
                    .disabled(!app.hasRelay && app.lineChoice != .relay)
                Divider().padding(.leading, 14)
                row(.tunnel, title: "Cloudflare", detail: reading(.tunnel))
            }
            .background(Palette.canvas, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Palette.hairline))
        }
        .task { await app.refreshLines() }
    }

    private var autoDetail: String {
        switch app.lineFaster {
        case .relay: "现在走\(app.relayName)"
        case .tunnel: "现在走 Cloudflare"
        default: "哪条快走哪条"
        }
    }

    private func reading(_ line: Line) -> String {
        switch app.lineReadings[line] {
        case .measuring: "在测…"
        case .ms(let ms): "\(ms) ms"
        case .down: "不通"
        case nil: ""
        }
    }

    private func row(_ line: Line, title: String, detail: String) -> some View {
        Button {
            app.chooseLine(line)
        } label: {
            HStack(spacing: 10) {
                Text(title)
                    .font(.system(size: 15))
                    .foregroundStyle(Palette.ink)
                    .lineLimit(1)
                Spacer()
                Text(detail)
                    .font(.system(size: 13).monospacedDigit())
                    .foregroundStyle(detail == "不通" ? Palette.warningText : Palette.faint)
                    .lineLimit(1)
                Image(systemName: "checkmark")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Palette.primaryActive)
                    .opacity(app.lineChoice == line ? 1 : 0)
                    .accessibilityHidden(app.lineChoice != line)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("line.\(line.rawValue)")
        .accessibilityAddTraits(app.lineChoice == line ? .isSelected : [])
    }
}
