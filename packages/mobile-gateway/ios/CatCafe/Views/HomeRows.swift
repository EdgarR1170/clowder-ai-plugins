import CatCafeKit
import SwiftUI

/// One conversation row on the v6 home list: lead cat avatar, pin icon when pinned,
/// title (bold when unread), running cat glyph, relative time, terracotta unread dot,
/// and 2-line summary (amber 「需要你」 and what he is asked, when something waits for him there).
struct StarRow: View {
    @Environment(AppModel.self) private var app
    let star: HomeStar
    let nowMs: EpochMs
    /// The first thing waiting for him here.
    var waiting: WaitingItem?

    private var running: Bool {
        if let count = star.homeFields?.ownRunningCount { return count > 0 }
        return star.conversation.running > 0 || star.conversation.status.kind.isActive
    }
    private var activityAt: EpochMs {
        if !star.folded, let lastOther = star.homeFields?.lastOtherAt, lastOther > 0 { return lastOther }
        return star.lastActiveAt
    }
    private var unread: Bool { star.conversation.unread > 0 }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            CatAvatarOrBlank(cat: star.conversation.cat, size: 40)
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .center, spacing: 5) {
                    if star.homePinned {
                        Image(systemName: "pin.fill")
                            .font(.system(size: 11))
                            .foregroundStyle(Palette.muted)
                            .accessibilityLabel(app.todo.t("homeConstellationCopy.pinned"))
                    }
                    Text(star.name)
                        .font(.system(size: 15, weight: (star.waiting != nil || star.conversation.status.kind == .error) ? .bold : .medium))
                        .foregroundStyle(Palette.ink)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    if running {
                        Text("ᓚᘏᗢ")
                            .font(.system(size: 13))
                            .foregroundStyle(Palette.info)
                            .accessibilityLabel(app.todo.t("threadSignalsCopy.working"))
                    }
                    Text(HomeWords.activityTime(activityAt, now: nowMs, copy: app.todo))
                        .font(.system(size: 13))
                        .foregroundStyle(Palette.faint)
                        .monospacedDigit()
                        .lineLimit(1)
                    if unread {
                        Circle()
                            .fill(Palette.primary)
                            .frame(width: 8, height: 8)
                            .accessibilityLabel(app.todo.t("threadSignalsCopy.unreadBadge"))
                    }
                }
                line
                    .font(.system(size: 13))
                    .lineSpacing(2)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.vertical, 10)
        .padding(.horizontal, 16)
        .contentShape(Rectangle())
    }

    private var line: Text {
        if star.waiting != nil {
            // What he is asked, as on the desktop; else where the conversation stands, else the cat's first line.
            let asked = waiting?.ask.flatMap { $0.isEmpty ? nil : $0 }
            let rest = asked ?? star.note?.text ?? waiting.map { MarkdownBlock.plainLine($0.line) }
            return Text("● ").foregroundColor(Palette.waitingDot)
                + Text(app.todo.t("homeConstellationCopy.needsYou")).foregroundColor(Palette.waitingLabel).fontWeight(.medium)
                + Text(rest.map { " · \($0)" } ?? "").foregroundColor(Palette.muted)
        }
        if let note = star.note?.text { return Text(note).foregroundColor(Palette.muted) }
        let status = star.conversation.status
        let name = star.conversation.displayCat.map { Text("\($0.name) · ").foregroundColor(Palette.body) } ?? Text("")
        return name + Text(status.displayText).foregroundColor(Palette.statusColor(status.kind))
    }
}

/// The row that folds stars past the first twelve.
struct MoreStarsRow: View {
    let count: Int
    let expanded: Bool
    var toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: 6) {
                Text(expanded ? LocalizedStringKey("收起") : LocalizedStringKey("更多 \(count) 条")).font(.system(size: 14, weight: .medium))
                Image(systemName: expanded ? "chevron.up" : "chevron.down").font(.system(size: 12, weight: .semibold))
                Spacer()
            }
            .foregroundStyle(Palette.muted)
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("moreStars")
    }
}
