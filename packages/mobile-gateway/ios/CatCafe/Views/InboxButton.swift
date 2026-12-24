import SwiftUI
import CatCafeKit

struct InboxButton: View {
    @Environment(AppModel.self) private var app
    var inWorkViewer = false

    private func open() {
        if inWorkViewer { app.showWorkInbox = true }
        else { app.showTodo = true }
    }

    var body: some View {
        Button {
            open()
        } label: {
            ZStack(alignment: .topTrailing) {
                Image(systemName: "tray")
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(Palette.ink)
                    .frame(width: 34, height: 34)
                    .background(Palette.surface2, in: Circle())
                    .overlay(Circle().strokeBorder(Palette.hairline, lineWidth: 1))
                    .padding(.top, 3)
                    .padding(.trailing, 4)
                if let count = app.todo.badgeCount, count > 0 {
                    Text(count > 99 ? "99+" : "\(count)")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundStyle(Color.white)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1.5)
                        .background(Palette.primary, in: Capsule())
                        .fixedSize()
                } else if app.todo.badgeHasUnknownItems {
                    Circle()
                        .fill(Palette.waitingDot)
                        .frame(width: 8, height: 8)
                        .padding(.trailing, 4)
                }
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(app.todo.t("mailboxV2Copy.title"))
        .accessibilityValue(app.todo.badgeCount.map { String($0) } ?? "")
        .accessibilityIdentifier("openTodoButton")
    }
}

/// Transient overlay. Only the foreground conversation consumes fresh arrivals.
/// Opening the sheet leaves NavigationStack, scroll position and the draft intact.
struct ConversationInboxBanner: View {
    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let conversationId: String
    @State private var queue: [String] = []

    private var current: OwnerAttentionItem? {
        guard let id = queue.first else { return nil }
        return app.todo.snapshot?.items.first(where: { $0.id == id })
    }

    var body: some View {
        ZStack {
            if let item = current, app.isForegroundVisible(conversationId) {
                let name = app.todo.catDisplayName(item.catId ?? item.decision?.approval?.requesterCatId, fallbackCats: app.mentionCats)
                let summary = item.ask ?? item.mention?.content ?? item.decision?.approval?.summary ?? ""
                Button {
                    queue.removeAll()
                    app.inboxTarget = item.id
                    app.showTodo = true
                } label: {
                    HStack(spacing: 7) {
                        Image(systemName: "tray.full").foregroundStyle(Palette.primary)
                        Text(verbatim: String(format: app.todo.mobileText("mobile.inbox.arrival"),
                                               name.isEmpty ? app.todo.t("mailboxV2Copy.title") : name,
                                               MessageText.firstSentence(summary)))
                            .font(.subheadline).foregroundStyle(Palette.ink).lineLimit(1)
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.right").font(.caption).foregroundStyle(Palette.muted)
                    }
                    .padding(.horizontal, 12).frame(minHeight: 44)
                    .background(Palette.canvas, in: RoundedRectangle(cornerRadius: 14))
                    .shadow(color: .black.opacity(0.13), radius: 6, y: 3)
                }
                .accessibilityIdentifier("inboxArrival-\(item.id)")
                .buttonStyle(.plain)
                .padding(.horizontal, 12).padding(.top, 4)
                .transition(reduceMotion ? .opacity : .move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(.easeOut(duration: 0.2), value: queue.first)
        .onChange(of: app.todo.snapshot?.snapshotVersion) { _, _ in
            guard app.isForegroundVisible(conversationId) else { queue = []; return }
            let items = app.todo.snapshot?.items ?? []
            let live = Set(items.map(\.id))
            // An @ from this very conversation is already in front of him: no banner for it.
            let here = Set(items.filter { $0.isMention(in: conversationId) }.map(\.id))
            queue = queue.filter(live.contains) + app.todo.arrivedIds.filter { !here.contains($0) }
        }
        .onChange(of: app.isForegroundVisible(conversationId)) { _, visible in
            if !visible { queue.removeAll() }
        }
        .task(id: queue.first) {
            guard let id = queue.first else { return }
            try? await Task.sleep(for: .seconds(5))
            if !Task.isCancelled && queue.first == id { queue.removeFirst() }
        }
    }
}
