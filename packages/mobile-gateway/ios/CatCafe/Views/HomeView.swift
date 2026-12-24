import CatCafeKit
import SwiftUI

/// v6 Screen 1 (首页): left drawer button, serif Cat Café title, right new-conversation button, then the
/// conversations in the host's order, the same one the desktop shows: what waits for him first, then the
/// running, the pinned, the rest. A row says itself that it needs him; there is no second list of those here.
/// Long-press a row to peek; pull down at the top to open the untouched star map.
struct HomeView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var lineControls = HomeLineControls()
    @State private var moreExpanded = false
    @State private var peek: Peek?
    @State private var pressed: String?
    @State private var skyOpen = false
    @State private var skyTheme = SkyTheme.paper
    @State private var pull: CGFloat = 0
    @State private var scrollPosition = ScrollPosition(edge: .top)
    @State private var scrolling = false
    /// Row order held while the owner's finger is on the list (`HeldOrder`).
    @State private var heldOrder: [String]?
    @State private var releaseTask: Task<Void, Never>?

    /// How far past the top the list must be pulled, then let go, to open the sky.
    private static let pullToSky: CGFloat = 110

    private struct FaceRefreshKey: Equatable {
        let client: ObjectIdentifier?
        let active: Bool
        let revision: Int
    }

    var body: some View {
        ZStack {
            list
            if skyOpen, let home = app.home {
                SkyView(home: lineControls.display(home), theme: skyTheme, peek: $peek, onOpen: open, onClose: closeSky)
                    .transition(reduceMotion ? .opacity : .move(edge: .top).combined(with: .opacity))
                    .zIndex(1)
            }
            if let peek {
                PeekOverlay(peek: peek, night: skyOpen && skyTheme.night, lowered: skyOpen && peek.starId != nil,
                            onClose: { self.peek = nil },
                            onAnswer: { item, answer in
                                self.peek = nil
                                Task { await app.answer(item, answer) }
                            },
                            onOpen: open,
                            onPin: { card, pinned in Task { await app.setHomePinned(card.conversationId, pinned) } },
                            onSetGeneral: { card in
                                let conv = app.knownConversation(card.conversationId) ?? Conversation(
                                    id: card.conversationId,
                                    title: card.conversationTitle,
                                    cat: card.cat,
                                    status: ConversationStatus(kind: .idle, text: "")
                                )
                                Task { await app.setGeneral(conv) }
                            })
                    .id(peek.id)
                    .zIndex(2)
            }
        }
        .sensoryFeedback(.impact(weight: .medium), trigger: peek?.id) { _, new in new != nil }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, skyOpen { skyTheme = SkyTheme.current() }
        }
        .task(id: skyOpen) {
            while skyOpen, !Task.isCancelled {
                try? await Task.sleep(for: .seconds(2))
                let now = SkyTheme.current()
                if now.night != skyTheme.night { withAnimation(.easeInOut(duration: 0.4)) { skyTheme = now } }
            }
        }
        .sheet(item: Bindable(lineControls).editor) { editor in
            switch editor {
            case .name(let star):
                HomeRenameSheet(star: star)
            case .face(let star):
                HomeFaceSheet(star: star, controls: lineControls)
            }
        }
        .task(id: FaceRefreshKey(client: app.client.map(ObjectIdentifier.init), active: scenePhase == .active,
                                 revision: app.homeFaceRevision)) {
            guard !Task.isCancelled else { return }
            let client = app.client
            lineControls.useClient(client)
            guard scenePhase == .active, let client else { return }
            await lineControls.refresh(on: client, app: app)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let notice = app.askNotice { AskNoticeBar(notice: notice) }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: app.askNotice)
        .toast(Bindable(app).toast)
    }

    private var list: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                HomeHeader()
                HomeHappeningNowView()
                if let home = app.home {
                    content(lineControls.display(home))
                } else if let error = app.homeError {
                    RetryNote(text: error) { Task { await app.refreshHome() } }
                } else {
                    VStack(spacing: 10) {
                        ProgressView()
                        Text("正在连家里…").font(.system(size: 14)).foregroundStyle(Palette.muted)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.top, 80)
                }
            }
            .padding(.bottom, 16)
        }
        .background(Palette.surface1.ignoresSafeArea())
        .overlay(alignment: .top) { pullHint }
        .onScrollGeometryChange(for: CGFloat.self) { geo in
            -(geo.contentOffset.y + geo.contentInsets.top)
        } action: { _, distance in
            pull = max(0, distance)
            settleIfStuck()
        }
        .onScrollPhaseChange { old, new in
            scrolling = new != .idle
            holdOrder(while: scrolling || pressed != nil)
            if old == .interacting, new != .interacting, pull > Self.pullToSky, app.home != nil { openSky() }
            settleIfStuck()
        }
        .scrollPosition($scrollPosition)
        .sensoryFeedback(.impact(weight: .light), trigger: pull > Self.pullToSky) { _, past in past }
        .safeAreaInset(edge: .top, spacing: 0) { OfflineBar() }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let removal = lineControls.removal {
                HomeRemovalNotice(controls: lineControls, removal: removal)
            }
        }
        .animation(.easeOut(duration: 0.2), value: app.connection)
        .accessibilityAction(named: "打开星图") { openSky() }
        .navigationTitle("Cat Café")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .navigationBar)
    }

    private var pullHint: some View {
        Text(pull > Self.pullToSky ? LocalizedStringKey("松手打开星图") : LocalizedStringKey("继续下拉，打开星图"))
            .font(.system(size: 13))
            .foregroundStyle(Palette.faint)
            .padding(.top, max(0, pull / 2 - 8))
            .opacity(Double(min(1, max(0, (pull - 20) / 50))))
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }

    @ViewBuilder private func content(_ home: HomeResponse) -> some View {
        if home.starsAsOf == nil && home.stars.isEmpty {
            note(app.todo.t("homeConstellationCopy.unavailableHome"), id: "homeNotReady")
        } else if home.stars.isEmpty {
            note(app.todo.t("homeConstellationCopy.emptyHomeTitle"), id: "homeEmpty")
        } else {
            let ordered = HeldOrder.apply(home.rows, shown: heldOrder ?? [])
            VStack(spacing: 0) {
                ForEach(ordered) { star in row(star, home: home) }
                if !home.more.isEmpty {
                    MoreStarsRow(count: home.more.count, expanded: moreExpanded) {
                        withAnimation(.easeOut(duration: 0.2)) { moreExpanded.toggle() }
                    }
                    if moreExpanded {
                        ForEach(home.more) { star in row(star, home: home) }
                    }
                }
            }
            .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: ordered.map(\.id))
        }
    }

    /// Tap opens the conversation; a long press peeks (the cat's @, or the status line).
    private func row(_ star: HomeStar, home: HomeResponse) -> some View {
        HStack(spacing: 0) {
            StarRow(star: star, nowMs: app.nowMs, waiting: home.waiting(in: star.id).first)
                .background(pressed == star.id ? Palette.surface3 : Color.clear)
                .onTapGesture { app.open(star.conversation) }
                .onLongPressGesture(minimumDuration: 0.38) {
                    pressed = nil
                    peek = Peek(star: star, home: home, nowMs: app.nowMs)
                } onPressingChanged: { pressing in
                    withAnimation(.easeOut(duration: 0.12)) { pressed = pressing ? star.id : nil }
                    holdOrder(while: pressing || scrolling)
                }
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isButton)
                .accessibilityAction { app.open(star.conversation) }
                .accessibilityAction(named: app.todo.t("homeConstellationCopy.peekAction")) { peek = Peek(star: star, home: home, nowMs: app.nowMs) }
                .accessibilityAction(named: app.todo.t(star.homePinned ? "homeConstellationCopy.unpin" : "homeConstellationCopy.pin")) {
                    Task { await app.setHomePinned(star.id, !star.homePinned) }
                }
                .accessibilityIdentifier("star-\(star.id)")
            HomeRowMenu(star: star, controls: lineControls)
        }
    }

    private func note(_ text: String, id: String) -> some View {
        Text(text)
            .font(.system(size: 15))
            .lineSpacing(4)
            .foregroundStyle(Palette.body)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 28)
            .padding(.top, 60)
            .accessibilityIdentifier(id)
    }

    // MARK: Actions

    private func holdOrder(while touching: Bool) {
        releaseTask?.cancel()
        if touching {
            if heldOrder == nil, let home = app.home {
                heldOrder = home.rows.map(\.id)
            }
            return
        }
        guard heldOrder != nil else { return }
        releaseTask = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(600))
            guard !Task.isCancelled else { return }
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { heldOrder = nil }
        }
    }

    private func settleIfStuck() {
        guard !scrolling, pull > 1, !skyOpen else { return }
        withAnimation(.easeOut(duration: 0.2)) { scrollPosition.scrollTo(edge: .top) }
    }

    private func open(_ card: Peek) {
        peek = nil
        // An approval is decided on its card in the conversation; one that was never posted there, on its To-do row.
        if let waiting = card.waiting, !waiting.isMention, waiting.messageId == nil {
            let parts = waiting.id.split(separator: ":", maxSplits: 2).map(String.init)
            if parts.count == 3, parts[0] == "approval",
               let row = app.todo.approvalItem(producerId: parts[1], proposalId: parts[2]) {
                app.inboxTarget = row.id
                app.showTodo = true
                return
            }
        }
        app.open(conversationId: card.conversationId, title: card.conversationTitle, focusMessageId: card.focusMessageId)
    }

    private func openSky() {
        skyTheme = SkyTheme.current()
        withAnimation(reduceMotion ? nil : .spring(response: 0.34, dampingFraction: 0.9)) { skyOpen = true }
    }

    private func closeSky() {
        peek = nil
        withAnimation(reduceMotion ? nil : .spring(response: 0.3, dampingFraction: 0.95)) { skyOpen = false }
    }
}
