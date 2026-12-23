import CatCafeKit
import SwiftUI

/// How his last answer on a Home card came out: one line at the bottom, 「撤销」 or 「看原文」 beside it.
struct AskNoticeBar: View {
    @Environment(AppModel.self) private var app
    let notice: AskNotice

    var body: some View {
        HStack(spacing: 12) {
            Text(notice.text)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("askNotice")
            Spacer(minLength: 0)
            switch notice.way {
            case .undo(let undo):
                Button(app.todo.t("homeConstellationCopy.peek.undo")) { Task { await app.takeBackAnswer(undo) } }
                    .accessibilityIdentifier("askUndo")
            case .original(let conversationId, let title, let messageId):
                Button(app.todo.t("homeConstellationCopy.peek.seeOriginal")) {
                    app.askNotice = nil
                    app.open(conversationId: conversationId, title: title, focusMessageId: messageId)
                }
                .accessibilityIdentifier("askOriginal")
            case nil: EmptyView()
            }
        }
        .font(.footnote)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.surface2)
        .transition(.move(edge: .bottom).combined(with: .opacity))
        .task(id: notice.id) {
            try? await Task.sleep(for: .seconds(notice.seconds))
            if !Task.isCancelled, app.askNotice?.id == notice.id { app.askNotice = nil }
        }
    }
}
