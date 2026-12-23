import CatCafeKit
import SwiftUI

/// Reads of matter write receipts for one conversation, shared by the folded line (its name) and the opened card
/// (its rows), so a write is read once, as the web's `useMemoryRead` cache does.
@MainActor
@Observable
final class MatterWriteReads {
    enum State: Equatable {
        case loading
        case loaded(MatterWriteSnapshot)
        case failed
    }

    private(set) var states: [String: State] = [:]
    /// Reads in flight, owned here rather than by the view that asked: a line scrolled away while its read is on the
    /// way must not turn that read into a failure (the web cache keeps its fetch when a component unmounts).
    @ObservationIgnored private var inFlight: [String: Task<Void, Never>] = [:]

    static func key(_ matterId: String, _ ref: MemoryReceipts.MatterWriteRef) -> String {
        "\(matterId)\u{1F}\(ref.actorKey)\u{1F}\(ref.requestId)"
    }

    func state(_ matterId: String, _ ref: MemoryReceipts.MatterWriteRef) -> State? { states[Self.key(matterId, ref)] }

    /// Reads once; `again` reads even after an answer (the card's 「重新读取」). A caller that arrives while the same write
    /// is being read waits for that read instead of starting another.
    func load(_ client: GatewayClient?, matterId: String, ref: MemoryReceipts.MatterWriteRef, again: Bool = false) async {
        let key = Self.key(matterId, ref)
        if let running = inFlight[key] {
            await running.value
            return
        }
        if !again, states[key] != nil { return }
        guard let client else {
            states[key] = .failed
            return
        }
        states[key] = .loading
        let read = Task { [weak self] in
            let next: State
            do {
                let snapshot = try await client.matterWriteReceipt(matterId: matterId, actorKey: ref.actorKey, requestId: ref.requestId)
                // The receipt is the write it names, or it cannot be shown (web MemoryGroupMatterWrite).
                let matches = snapshot.matter.matterId == matterId && snapshot.matter.revision == ref.revision
                    && snapshot.operation == ref.operation
                next = matches ? .loaded(snapshot) : .failed
            } catch {
                next = .failed
            }
            self?.states[key] = next
            self?.inFlight[key] = nil
        }
        inFlight[key] = read
        await read.value
    }
}

/// The owner's 11-27 choice (option A), as the web's `MemoryReceiptFoldView`: one quiet line for the memory a turn wrote, folded by
/// default. Counts come from the receipts themselves; the first write that reads names the line; any failure left on a
/// receipt shows a red dot. Opening it shows each receipt's card (only then are the cards drawn and read).
struct MemoryReceiptFoldView: View {
    @Environment(AppModel.self) private var app
    let receipts: [Message]
    let reads: MatterWriteReads
    /// Shown when the line stands alone (no reply to sit under), so it still says whose memory it is.
    var catLabel: String?
    @State private var open = false

    var body: some View {
        let summary = MemoryReceipts.summarize(receipts)
        VStack(alignment: .leading, spacing: 8) {
            Button { withAnimation(.easeOut(duration: 0.15)) { open.toggle() } } label: { line(summary) }
                .buttonStyle(.plain)
                .accessibilityLabel(lineLabel(summary))
                .accessibilityHint(app.todo.t("memoryGroupCopy.foldLabel"))
                .accessibilityAddTraits(open ? [.isSelected] : [])
                .accessibilityIdentifier("memoryFold-\(receipts.first?.id ?? "")")
            if open {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(receipts) { receipt in
                        if let card = MemoryReceipts.card(of: receipt) {
                            MemoryGroupCardView(card: card, reads: reads)
                        }
                    }
                }
            }
        }
        .task(id: summary.nameCandidates) { await readName(summary.nameCandidates) }
    }

    private func line(_ summary: MemoryReceipts.Summary) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "brain").font(.system(size: 12)).accessibilityHidden(true)
            if let catLabel { Text(catLabel).fontWeight(.medium).layoutPriority(2) }
            if summary.written > 0 { Text(app.todo.t("memoryGroupCopy.foldWritten", args: [.int(summary.written)])).layoutPriority(2) }
            if let name = name(summary.nameCandidates) { Text("· \(name)").lineLimit(1).truncationMode(.tail) }
            if summary.pages.count > 1 {
                Text(app.todo.t("memoryGroupCopy.foldMorePages", args: [.int(summary.pages.count - 1)])).layoutPriority(2)
            }
            if summary.failed > 0 {
                HStack(spacing: 4) {
                    Circle().fill(Palette.critical).frame(width: 6, height: 6)
                    Text(failedText(summary))
                }
                .foregroundStyle(Palette.criticalText)
                .layoutPriority(2)
            }
        }
        .font(.system(size: 12.5))
        .foregroundStyle(Palette.muted)
        .padding(.horizontal, 4)
        .padding(.vertical, 3)
        .contentShape(Rectangle())
    }

    private func failedText(_ summary: MemoryReceipts.Summary) -> String {
        app.todo.t(summary.written > 0 ? "memoryGroupCopy.foldFailed" : "memoryGroupCopy.foldFailedOnly", args: [.int(summary.failed)])
    }

    private func lineLabel(_ summary: MemoryReceipts.Summary) -> String {
        var parts: [String] = []
        if let catLabel { parts.append(catLabel) }
        if summary.written > 0 { parts.append(app.todo.t("memoryGroupCopy.foldWritten", args: [.int(summary.written)])) }
        if let name = name(summary.nameCandidates) { parts.append(name) }
        if summary.pages.count > 1 { parts.append(app.todo.t("memoryGroupCopy.foldMorePages", args: [.int(summary.pages.count - 1)])) }
        if summary.failed > 0 { parts.append(failedText(summary)) }
        return parts.joined(separator: " · ")
    }

    /// The first candidate that has read names the line; one that cannot be read yields the next. Only matter writes
    /// with a write receipt are readable from the phone.
    private func name(_ candidates: [MemoryReceipts.Row]) -> String? {
        for row in candidates {
            guard row.target == "matter", let matterId = row.resultRef, let ref = row.matterWriteRef else { continue }
            switch reads.state(matterId, ref) {
            case .loaded(let snapshot)?: if !snapshot.matter.title.isEmpty, snapshot.withheld?.title != true { return snapshot.matter.title }
            case .loading?, nil: return nil
            case .failed?: continue
            }
        }
        return nil
    }

    private func readName(_ candidates: [MemoryReceipts.Row]) async {
        for row in candidates {
            guard row.target == "matter", let matterId = row.resultRef, let ref = row.matterWriteRef else { continue }
            await reads.load(app.client, matterId: matterId, ref: ref)
            if case .loaded(let snapshot)? = reads.state(matterId, ref), !snapshot.matter.title.isEmpty { return }
        }
    }
}

/// One receipt's card, as the web's `MemoryGroupCard`: its title and count, then each row.
struct MemoryGroupCardView: View {
    @Environment(AppModel.self) private var app
    let card: MessageBlock.Card
    let reads: MatterWriteReads

    var body: some View {
        if let group = MemoryReceipts.group(of: card) {
            if !group.rows.isEmpty {
                VStack(alignment: .leading, spacing: 12) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(app.todo.t("memoryGroupCopy.title")).font(.system(size: 14, weight: .medium)).foregroundStyle(Palette.ink)
                        Spacer(minLength: 8)
                        Text(app.todo.t("memoryGroupCopy.count", args: [.int(group.rows.count)])).font(.system(size: 12)).foregroundStyle(Palette.muted)
                    }
                    ForEach(group.rows, id: \.itemId) { row in
                        MemoryGroupRowView(row: row, reads: reads)
                    }
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Palette.canvas, in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Palette.hairline))
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("memoryGroup-\(group.groupId)")
            }
        } else {
            Text(app.todo.t("memoryGroupCopy.invalid")).font(.system(size: 13.5)).foregroundStyle(Palette.muted)
        }
    }
}

/// One row, as the web's `MemoryGroupRow`. A matter write with its receipt shows what was written; the rows the phone
/// cannot read yet (an older matter receipt without a write record, a person revision) and every other row show
/// their kind and status in the web's words.
struct MemoryGroupRowView: View {
    @Environment(AppModel.self) private var app
    let row: MemoryReceipts.Row
    let reads: MatterWriteReads

    private static let statuses: [String: String] = [
        "saved": "saved", "updated": "saved", "written": "saved", "applied": "saved", "deferred": "deferred",
        "joined": "joined", "deduped": "joined", "unavailable": "unavailable", "not_available": "unavailable",
        "refused": "refused", "stale_ignored": "refused",
    ]

    var body: some View {
        if row.target == "matter", MemoryReceipts.written(row), let matterId = row.resultRef, let ref = row.matterWriteRef {
            MatterWriteView(matterId: matterId, writeRef: ref, reads: reads)
        } else {
            VStack(alignment: .leading, spacing: 3) {
                Text(app.todo.t("memoryGroupCopy.kinds.\(row.target)")).font(.system(size: 12)).foregroundStyle(Palette.muted)
                Text(statusText).font(.system(size: 14)).foregroundStyle(Palette.ink)
                if let error = row.error { Text(error).font(.system(size: 13)).foregroundStyle(Palette.muted) }
            }
            .accessibilityElement(children: .combine)
        }
    }

    private var statusText: String {
        if MemoryReceipts.isProposal(row) { return app.todo.t("memoryGroupCopy.submitted") }
        if (row.statusCode ?? 0) >= 400 || row.error != nil { return app.todo.t("memoryGroupCopy.refused") }
        if row.target == "person_abstain" || row.status == "abstained" { return app.todo.t("memoryGroupCopy.abstained") }
        if let key = row.status.flatMap({ Self.statuses[$0] }) { return app.todo.t("memoryGroupCopy.\(key)") }
        return app.todo.t(MemoryReceipts.written(row) ? "memoryGroupCopy.completed" : "memoryGroupCopy.notWritten")
    }
}
