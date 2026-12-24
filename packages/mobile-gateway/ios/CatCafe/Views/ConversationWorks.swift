import CatCafeKit
import SwiftUI

/// Reuse the desktop catalogue order and count. Present the viewer only after
/// the list has dismissed, so the conversation and composer stay mounted.
struct ConversationWorks: View {
    @Environment(AppModel.self) private var app
    let store: ConversationStore
    @State private var page: WorksPage?
    @State private var showing = false
    @State private var selection: WorkSummary?
    @State private var scope = ""

    var body: some View {
        let count = scope == store.id ? (page?.total ?? page?.works.count ?? 0) : 0
        ZStack {
            if count > 0 {
                Button { showing = true } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "square.stack")
                        Text("\(app.todo.t("headerCountsCopy.works")) \(count)")
                        Image(systemName: "chevron.right").font(.caption.weight(.semibold))
                    }
                    .font(.system(size: 13.5))
                    .foregroundStyle(Palette.muted)
                    .lineLimit(1).fixedSize()
                    .padding(.horizontal, 16).padding(.vertical, 9)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("conversationWorks")
            }
        }
        .task(id: [store.id, store.messages.last?.id ?? ""]) {
            // Collapse navigation followed by initial history delivery into one read.
            try? await Task.sleep(for: .milliseconds(350))
            let id = store.id
            guard !Task.isCancelled, let client = app.client else { return }
            do {
                let result = try await client.works(threadId: id)
                guard !Task.isCancelled, app.isCurrent(client), store.id == id,
                      result.works.allSatisfy({ $0.threadId == id }) else { return }
                scope = id
                page = result
            } catch {
                if !Task.isCancelled && app.isCurrent(client) { app.handle(error) }
            }
        }
        .sheet(isPresented: $showing, onDismiss: {
            if let selection, selection.threadId == store.id { app.openWork(selection) }
            selection = nil
        }) {
            NavigationStack {
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(page?.works ?? []) { item in
                            WorkListRow(work: item, nowMs: app.nowMs) {
                                selection = item
                                showing = false
                            }
                            Divider()
                        }
                    }
                }
                .navigationTitle(app.todo.t("worksPanelCopy.title"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(app.todo.t("worksPanelCopy.close")) { showing = false }
                    }
                }
            }.presentationDragIndicator(.visible)
        }
    }
}
