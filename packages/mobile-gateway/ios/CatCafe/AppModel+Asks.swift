import CatCafeKit
import Foundation

/// How his answer on a Home card came out, on one line at the bottom, with the way back when there is one.
struct AskNotice: Equatable, Identifiable {
    enum Way: Equatable {
        case undo(OwnerAttentionActionRequest)
        /// What was edited may lie past what the card shows, so the message itself is one tap away.
        case original(conversationId: String, title: String, messageId: String?)
    }

    let id = UUID()
    let text: String
    var way: Way?
    var seconds: Double = 3.2
}

/// The mailbox as Home answers through it: the same list, the same write, the same lock while an answer is missing.
struct HomeAskMailbox: AskMailbox {
    let todo: TodoStore
    let client: GatewayClient

    func held(_ id: String) -> OwnerAttentionItem? {
        unanswered(id) ? nil : todo.snapshot?.items.first { $0.id == id }
    }

    func unanswered(_ id: String) -> Bool { todo.receiptsByItemId[id]?.isUnconfirmed == true }

    func read(_ id: String) async -> OwnerAttentionItemReadV1? {
        // One whose answer is missing is read through the mailbox, which unlocks its row when the read says so.
        guard unanswered(id) else { return try? await client.fetchTodoItem(id: id) }
        return await todo.rereadItem(id, client: client)
    }

    func act(_ request: OwnerAttentionActionRequest, on items: [OwnerAttentionItem]) async -> OwnerAttentionActionResponse? {
        await todo.performAttentionAction(request.action, items: items, needsOwner: request.needsOwner, client: client)
    }
}

/// The answers on a Home card: each is the mailbox's own action on the ask his card shows, as his card shows it, so it
/// means the same here, in the mailbox and on the desktop (`use-mailbox-asks.ts`).
extension AppModel {
    func answer(_ shown: WaitingItem, _ answer: AskAnswer) async {
        guard let home, !answering.contains(shown.id) else { return }
        answering.insert(shown.id)
        defer { answering.remove(shown.id) }
        let leaving = answer.leaving(shown, from: home.waiting)
        let answered = await settleAsks(leaving) { client in
            await answerAskAsShown(HomeAskMailbox(todo: todo, client: client), answer, shown,
                                   along: answer == .notNow ? Array(leaving.dropFirst()) : [], nowMs: nowMs)
        }
        guard let answered else { return }
        // A row he answered from Home does not wait in the mailbox to say so again.
        if !showTodo && !showWorkInbox { todo.onPanelClose() }
        askNotice = notice(answered, answer, shown)
    }

    func takeBackAnswer(_ undo: OwnerAttentionActionRequest) async {
        askNotice = nil
        let failure = await todo.takeBack(undo, client: client)
        if failure != nil { askNotice = AskNotice(text: todo.t("homeConstellationCopy.peek.undoFailedToast"), seconds: 6) }
        await refreshHome()
    }

    private func notice(_ answered: AskAnswered, _ answer: AskAnswer, _ shown: WaitingItem) -> AskNotice {
        func say(_ key: String, _ args: [JSONValue?] = []) -> String { todo.t("homeConstellationCopy.peek.\(key)", args: args) }
        switch answered.outcome {
        case .landed:
            let text = switch answer {
            case .done: say("doneToast")
            case .ignore: say("ignoredToast")
            case .notNow: say("snoozedToast", [.string(shown.cat?.name ?? "")])
            case .notForMe: say(answered.closed ? "notNeededClosedToast" : "notNeededToast")
            }
            return AskNotice(text: text, way: answered.undo.map(AskNotice.Way.undo), seconds: answered.undo == nil ? 3.2 : 6)
        case .gone: return AskNotice(text: say("goneToast"))
        case .changed:
            let way = AskNotice.Way.original(conversationId: shown.conversationId, title: shown.conversationName, messageId: shown.messageId)
            return AskNotice(text: say("doneChangedToast"), way: way, seconds: 10)
        case .open:
            let key = switch answer {
            case .done: "doneFailedToast"
            case .ignore: "ignoreFailedToast"
            case .notNow: "snoozeFailedToast"
            case .notForMe: "notNeededFailedToast"
            }
            return AskNotice(text: say(key))
        case .unknown: return AskNotice(text: say("doneUnknownToast"))
        }
    }
}
