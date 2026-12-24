import CatCafeKit
import SwiftUI

/// Choices answered from this phone, kept until the host's own block state (`disabled` + `selectedIds`) arrives, as the
/// web writes its store before the block-state save returns.
@MainActor
@Observable
final class ChoiceAnswers {
    private(set) var answered: [String: [String]] = [:]
    private(set) var sending: Set<String> = []

    static func key(_ messageId: String, _ blockId: String) -> String { "\(messageId)\u{1F}\(blockId)" }

    /// What the owner picked (the host's answer first), or nil while the choice is open.
    func picked(_ messageId: String, _ choice: MessageBlock.Choice) -> [String]? {
        if choice.disabled == true { return choice.selectedIds ?? answered[Self.key(messageId, choice.id)] ?? [] }
        return answered[Self.key(messageId, choice.id)]
    }

    func isSending(_ messageId: String, _ choice: MessageBlock.Choice) -> Bool { sending.contains(Self.key(messageId, choice.id)) }

    fileprivate func begin(_ keys: [String]) { sending.formUnion(keys) }
    fileprivate func end(_ keys: [String]) { sending.subtract(keys) }
    fileprivate func record(_ key: String, _ ids: [String]) { answered[key] = ids }
}

/// Sends an answer the way the web does (`dispatchInteractiveSend` → `ThreadChatSurface`, then `patchBlockState`): the
/// words go to the asking cat as a reply to its message, a whisper when its message was one; once the host has them,
/// each choice's state is saved in order (each save rewrites the message), retrying only a transient failure.
@MainActor
struct ChoiceAnswering {
    let app: AppModel
    let message: Message

    func send(_ answers: [(choice: MessageBlock.Choice, ids: [String])], words: String) async {
        let store = app.store(for: message.conversationId)
        guard let cat = message.author.catId else {
            store.toast = app.todo.t("conversationViewCopy.replyNotSentTitle") + "：" + app.todo.t("conversationViewCopy.replyNotSentMessage")
            return
        }
        let keys = answers.map { ChoiceAnswers.key(message.id, $0.choice.id) }
        store.choiceAnswers.begin(keys)
        defer { store.choiceAnswers.end(keys) }
        // The same answer always goes out under the same client id: a second tap joins the first send, and a tap after
        // one that was not confirmed retries that message instead of sending a second answer.
        let clientId = Timeline.normalizedClientId(
            Choices.answerClientId(messageId: message.id, picks: answers.map { ($0.choice.id, $0.ids) }, words: words))
        var outcome = await store.sendAndAwait(words, replyTo: message.id, mentions: [cat],
                                               whisperTo: message.whisperTo == nil ? nil : [cat], clientId: clientId)
        if case .unsettled = outcome {
            // Not confirmed yet: it stays in the outbox with 重试, which sends it again under the same client id (the
            // outbox does not resend by itself). The choice stays locked until it lands, by that retry or because the
            // host had it after all, then its state is saved as after a confirmed send; taken out of the outbox unsent,
            // the choice opens again.
            guard await Self.landed(clientId, in: store) else { return }
            outcome = .admitted
        }
        guard outcome == .admitted else {
            store.toast = app.todo.t("conversationViewCopy.replyNotSentTitle")
            return
        }
        for (answer, key) in zip(answers, keys) {
            store.choiceAnswers.record(key, answer.ids)
            await save(answer.choice, ids: answer.ids, store: store)
        }
    }

    /// Waits until the outbox's message `clientId` is confirmed (true) or taken out of the outbox unsent (false).
    private static func landed(_ clientId: String, in store: ConversationStore) async -> Bool {
        while !Task.isCancelled {
            if store.messages.contains(where: { $0.clientId.map(Timeline.normalizedClientId) == clientId }) { return true }
            guard let pending = store.pending.first(where: { $0.clientId == clientId }) else { return false }
            if pending.state == .accepted { return true }
            try? await Task.sleep(for: .seconds(1))
        }
        return false
    }

    private func save(_ choice: MessageBlock.Choice, ids: [String], store: ConversationStore) async {
        for attempt in 0..<3 {
            do {
                guard let client = app.client else { break }
                try await client.saveChoice(conversationId: message.conversationId, messageId: message.id, blockId: choice.id, selectedIds: ids)
                return
            } catch GatewayError.http(let status, _, _) where status < 500 {
                break
            } catch {
                if attempt < 2 { try? await Task.sleep(for: .milliseconds(200 * (attempt + 1))) }
            }
        }
        store.toast = String(localized: "选择状态保存失败：操作已提交，但选择状态未能保存。请勿重复提交。")
    }
}

/// A message's blocks as the web lays them out: adjacent or grouped choices answered together, the rest one by one.
struct MessageBlocksView: View {
    let message: Message
    var authorCat: CatRef?
    var onLink: (InAppLink) -> Void
    var choices: CardView.Choices? = nil

    var body: some View {
        ForEach(Array(Choices.layout(message.blocks).enumerated()), id: \.offset) { _, item in
            switch item {
            case .group(let id, let members):
                ChoiceGroupView(message: message, groupId: id, choices: members)
            case .block(_, .choice(let choice)):
                ChoiceBlockView(message: message, choice: choice)
            case .block(_, let block):
                BlockView(block: block, conversationId: message.conversationId, sourceMessageId: message.id,
                          authorCat: authorCat, onLink: onLink, choices: choices)
            }
        }
    }
}

/// Several choices answered with one 「全部提交」 (web `InteractiveBlockGroup`).
struct ChoiceGroupView: View {
    @Environment(AppModel.self) private var app
    let message: Message
    let groupId: String
    let choices: [MessageBlock.Choice]
    @State private var pending: [String: [String]] = [:]
    @State private var custom: [String: String] = [:]

    var body: some View {
        let answers = app.store(for: message.conversationId).choiceAnswers
        let done = Choices.groupAnswered(id: groupId, choices) { answers.picked(message.id, $0) != nil || Choices.isClosed($0) }
        let sending = choices.contains { answers.isSending(message.id, $0) }
        VStack(alignment: .leading, spacing: 10) {
            ForEach(choices, id: \.id) { choice in
                ChoiceBlockView(message: message, choice: choice, closed: done || sending,
                                onPending: { ids, text in
                                    pending[choice.id] = ids
                                    custom[choice.id] = text
                                })
            }
            if !done {
                Button { submit() } label: {
                    Label(String(localized: "全部提交"), systemImage: "checkmark")
                        .font(.system(size: 15, weight: .semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 10)
                }
                .buttonStyle(.plain)
                .foregroundStyle(ready && !sending ? Color.white : Palette.muted)
                .background(ready && !sending ? Palette.warning : Palette.surface2, in: Capsule())
                .disabled(!ready || sending)
                .accessibilityIdentifier("choiceGroupSubmit-\(groupId)")
            }
        }
    }

    /// Every choice answered, and a custom answer typed wherever one was picked (web `canSubmit`).
    private var ready: Bool {
        choices.allSatisfy { choice in
            guard let ids = pending[choice.id], !ids.isEmpty else { return false }
            let wantsText = choice.options.contains { ids.contains($0.id) && $0.customInput == true }
            return !wantsText || !(custom[choice.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
    }

    private func submit() {
        let texts = custom.mapValues { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        let words = Choices.groupMessage(choices, selections: pending, customTexts: texts)
        let answers = choices.compactMap { c in pending[c.id].map { (choice: c, ids: $0) } }
        Task { await ChoiceAnswering(app: app, message: message).send(answers, words: words) }
    }
}

/// One choice (web `InteractiveBlock`): select, multi-select, card grid or confirm. Alone it sends its own answer; in a
/// group (`onPending`) it reports its pick and the group sends.
struct ChoiceBlockView: View {
    @Environment(AppModel.self) private var app
    let message: Message
    let choice: MessageBlock.Choice
    var closed = false
    var onPending: (([String], String) -> Void)? = nil
    @State private var pending: [String] = []
    @State private var customText = ""
    @State private var shuffling: String?

    private typealias Option = MessageBlock.Choice.Option

    var body: some View {
        let answers = app.store(for: message.conversationId).choiceAnswers
        let picked = answers.picked(message.id, choice)
        let locked = closed || picked != nil || Choices.isClosed(choice) || answers.isSending(message.id, choice)
        let shown = picked ?? pending
        VStack(alignment: .leading, spacing: 8) {
            if let title = choice.title { Text(title).font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.body) }
            if let description = choice.description { Text(description).font(.system(size: 13)).foregroundStyle(Palette.muted) }
            switch choice.interactiveType {
            case .confirm: confirmRow(shown: shown, locked: locked)
            case .cardGrid: cardGrid(shown: shown, locked: locked)
            case .select, .multiSelect: optionList(shown: shown, locked: locked)
            }
            if !locked, let option = customOption {
                TextField(option.customInputPlaceholder ?? String(localized: "输入你的想法..."), text: $customText)
                    .font(.system(size: 14))
                    .padding(.horizontal, 12).padding(.vertical, 9)
                    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Palette.warning, lineWidth: 1.5))
                    .onChange(of: customText) { _, text in onPending?(pending, text) }
                    // Return sends a lone choice (web: Enter submits); in a group it only keeps the pick, as on the web.
                    .onSubmit { if onPending == nil, canSend { sendAlone() } }
                    .accessibilityIdentifier("choiceCustom-\(choice.id)")
            }
            if !locked, onPending == nil, choice.interactiveType != .confirm, !pending.isEmpty {
                sendButton
            }
            if choice.runtimeDecision == true {
                Text(String(localized: "这个选择要在电脑上回答")).font(.system(size: 12.5)).foregroundStyle(Palette.muted)
            }
        }
        .padding(14)
        .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(Palette.hairline, lineWidth: 1))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("choice-\(choice.id)")
    }

    /// The custom-input option the owner picked, if any (its text box shows under the options).
    private var customOption: Option? {
        choice.interactiveType == .confirm ? nil : choice.options.first { pending.contains($0.id) && $0.customInput == true }
    }

    private var canSend: Bool {
        !pending.isEmpty && (customOption == nil || !customText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    private var sendButton: some View {
        let label = choice.interactiveType == .multiSelect ? String(localized: "确认选择 (\(pending.count))") : String(localized: "确认选择")
        return Button { sendAlone() } label: {
            Label(label, systemImage: "checkmark")
                .font(.system(size: 15, weight: .semibold))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 10)
        }
        .buttonStyle(.plain)
        .foregroundStyle(canSend ? Color.white : Palette.muted)
        .background(canSend ? Palette.warning : Palette.surface2, in: Capsule())
        .disabled(!canSend)
        .accessibilityIdentifier("choiceSubmit-\(choice.id)")
    }

    private func pick(_ ids: [String]) {
        pending = ids
        if customOption == nil { customText = "" }
        onPending?(ids, customText)
    }

    private func sendAlone(_ ids: [String]? = nil) {
        let ids = ids ?? pending
        guard !ids.isEmpty, Choices.sends(choice, selectedIds: ids) else { return }
        let text = customOption == nil ? nil : customText.trimmingCharacters(in: .whitespacesAndNewlines)
        let words = Choices.selectionMessage(choice, selectedIds: ids, customText: text)
        Task { await ChoiceAnswering(app: app, message: message).send([(choice: choice, ids: ids)], words: words) }
    }

    // MARK: Select / multi-select

    private func optionList(shown: [String], locked: Bool) -> some View {
        VStack(spacing: 8) {
            ForEach(choice.options) { option in
                let on = shown.contains(option.id)
                Button {
                    if choice.interactiveType == .multiSelect {
                        if on { pick(pending.filter { $0 != option.id }) }
                        else if choice.maxSelect.map({ pending.count < $0 }) ?? true { pick(pending + [option.id]) }
                    } else {
                        pick([option.id])
                    }
                } label: {
                    HStack(spacing: 10) {
                        if choice.interactiveType == .multiSelect {
                            Image(systemName: on ? "checkmark.square.fill" : "square").foregroundStyle(on ? Palette.warning : Palette.muted)
                        }
                        optionText(option, on: on)
                        Spacer(minLength: 0)
                        if on, choice.interactiveType == .select { Image(systemName: "checkmark").foregroundStyle(Palette.warningText) }
                    }
                    .padding(.horizontal, 14).padding(.vertical, 11)
                    .background(on ? Palette.warningSoft : Color.clear, in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(on ? Palette.warning : Palette.hairline, lineWidth: 1.5))
                    .opacity(locked && !on ? 0.5 : 1)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(locked)
                .accessibilityAddTraits(on ? .isSelected : [])
                .accessibilityIdentifier("choiceOption-\(choice.id)-\(option.id)")
            }
        }
    }

    private func optionText(_ option: Option, on: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            if let emoji = option.emoji { Text(emoji) }
            VStack(alignment: .leading, spacing: 2) {
                Text(option.label).font(.system(size: 14.5, weight: on ? .semibold : .regular)).foregroundStyle(Palette.body)
                if let description = option.description {
                    Text(description).font(.system(size: 12.5)).foregroundStyle(Palette.muted)
                }
            }
        }
        .multilineTextAlignment(.leading)
    }

    // MARK: Card grid

    private func cardGrid(shown: [String], locked: Bool) -> some View {
        let groups = Dictionary(grouping: choice.options, by: { $0.group ?? "" })
        let order = choice.options.reduce(into: [String]()) { if !$0.contains($1.group ?? "") { $0.append($1.group ?? "") } }
        return VStack(alignment: .leading, spacing: 10) {
            ForEach(order, id: \.self) { group in
                if !group.isEmpty { Text(group).font(.system(size: 12.5, weight: .medium)).foregroundStyle(Palette.muted) }
                LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                    ForEach(groups[group] ?? []) { option in
                        let on = shuffling.map { $0 == option.id } ?? shown.contains(option.id)
                        Button { if shuffling == nil { pick([option.id]) } } label: {
                            VStack(spacing: 4) {
                                if let emoji = option.emoji { Text(emoji).font(.system(size: 24)) }
                                Text(option.label).font(.system(size: 14, weight: .medium)).foregroundStyle(Palette.body)
                                if let description = option.description {
                                    Text(description).font(.system(size: 12)).foregroundStyle(Palette.muted).lineLimit(2)
                                }
                            }
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity, minHeight: 64)
                            .padding(10)
                            .background(on ? Palette.warningSoft : Color.clear, in: RoundedRectangle(cornerRadius: 12))
                            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(on ? Palette.warning : Palette.hairline, lineWidth: 1.5))
                            .opacity(locked && !on ? 0.5 : 1)
                        }
                        .buttonStyle(.plain)
                        .disabled(locked)
                        .accessibilityAddTraits(on ? .isSelected : [])
                        .accessibilityIdentifier("choiceOption-\(choice.id)-\(option.id)")
                    }
                }
            }
            if !locked, choice.allowRandom == true {
                Button { shuffle() } label: {
                    Label(String(localized: "随机抽"), systemImage: "shuffle").font(.system(size: 14, weight: .medium))
                }
                .buttonStyle(.bordered)
                .disabled(shuffling != nil)
                .accessibilityIdentifier("choiceRandom-\(choice.id)")
            }
        }
    }

    /// Web `handleRandom`: twelve highlights slowing down, then a random card is picked (not sent).
    private func shuffle() {
        let options = choice.options
        guard !options.isEmpty, shuffling == nil else { return }
        Task {
            for step in 0..<12 {
                shuffling = options[step % options.count].id
                try? await Task.sleep(for: .milliseconds(50 + (step + 1) * 25))
            }
            let final = options[Int.random(in: 0..<options.count)].id
            shuffling = nil
            pick([final])
        }
    }

    // MARK: Confirm

    private func confirmRow(shown: [String], locked: Bool) -> some View {
        let confirm = choice.options.first { $0.id == "__confirm__" } ?? choice.options.first ?? Option(id: "__confirm__", label: "确认")
        let cancel = choice.options.first { $0.id == "__cancel__" } ?? choice.options.first { $0.id != confirm.id } ?? Option(id: "__cancel__", label: "取消")
        return HStack(spacing: 10) {
            confirmButton(cancel, primary: false, on: shown.contains(cancel.id), locked: locked)
            confirmButton(confirm, primary: true, on: shown.contains(confirm.id), locked: locked)
        }
    }

    private func confirmButton(_ option: Option, primary: Bool, on: Bool, locked: Bool) -> some View {
        Button {
            if onPending != nil { pick([option.id]) } else { sendAlone([option.id]) }
        } label: {
            Text(option.label)
                .font(.system(size: 15, weight: .semibold))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 10)
                .foregroundStyle(primary ? Color.white : Palette.body)
                .background(primary ? Palette.warning : Palette.surface2, in: Capsule())
                .overlay(Capsule().strokeBorder(on ? Palette.warningText : Color.clear, lineWidth: 2))
                .opacity(locked && !on ? 0.45 : 1)
        }
        .buttonStyle(.plain)
        .disabled(locked)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("choiceOption-\(choice.id)-\(option.id)")
    }
}
