import CatCafeKit
import SwiftUI

/// What one matter write recorded, as the web's `MemoryGroupMatterWrite`: the operation, revision and time, the page
/// title, a title or description change, and the entries with their sources. Folded to its first entry (four lines)
/// until 「展开本条全文」. The phone has no memory page yet, so the web's 「查看当前页面」 is not offered; a source
/// opens its conversation.
struct MatterWriteView: View {
    @Environment(AppModel.self) private var app
    let matterId: String
    let writeRef: MemoryReceipts.MatterWriteRef
    let reads: MatterWriteReads
    @State private var expanded = false

    private static let previewChars = 220
    private static let previewLines = 4
    private static let collapsedSources = 4

    var body: some View {
        Group {
            switch reads.state(matterId, writeRef) {
            case .loaded(let saved)?: content(saved)
            case .failed?:
                VStack(alignment: .leading, spacing: 6) {
                    Text(t("memoryGroupCopy.recordUnreadable")).font(.system(size: 14)).foregroundStyle(Palette.muted)
                    reread
                }
            case .loading?, nil:
                Text(t("memoryGroupCopy.readingRecord")).font(.system(size: 14)).foregroundStyle(Palette.muted)
            }
        }
        .task { await reads.load(app.client, matterId: matterId, ref: writeRef) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("matterWrite-\(matterId)")
    }

    private func t(_ key: String, _ args: [JSONValue?] = []) -> String { app.todo.t(key, args: args) }

    private var reread: some View {
        Button(t("memoryGroupCopy.reread")) { Task { await reads.load(app.client, matterId: matterId, ref: writeRef, again: true) } }
            .font(.system(size: 13))
            .foregroundStyle(Palette.primary)
    }

    @ViewBuilder private func content(_ saved: MatterWriteSnapshot) -> some View {
        let description = saved.descriptionChange
        let showDescription = description.map { change in
            !(saved.operation == "create" && saved.entries.contains { $0.summary == change.after })
        } ?? false
        let diff = description.map { MatterWrite.diff(before: $0.before, after: $0.after) }
        let groups = MatterWrite.groupEntries(saved.entries)
        let visible = expanded ? groups : Array(groups.prefix(1))
        let shownSources = visible.reduce(0) { sum, group in
            sum + (!expanded && group.primary.summary != nil ? min(group.entries.count, Self.collapsedSources) : group.entries.count)
        }
        let hiddenSources = expanded ? 0 : max(0, saved.entries.count - shownSources)
        let structuralFold = groups.count > 1 || saved.entries.count > Self.collapsedSources || groups.contains { group in
            group.primary.summary != nil && group.entries.contains { $0.sourceStatus != "changed" && $0.quote != nil }
        }
        let longText = (showDescription && diff.map { isLong($0.removed) || isLong($0.added) } == true)
            || groups.contains { isLong($0.primary.summary) || ($0.primary.summary == nil && $0.entries.contains { isLong($0.quote) }) }
        let previous = saved.previousEntries.map(MatterWrite.groupEntries) ?? []
        let hasInlineAuthor = (showDescription && diff != nil) || groups.contains { $0.primary.summary != nil }
        let lineLimit: Int? = expanded ? nil : Self.previewLines

        VStack(alignment: .leading, spacing: 9) {
            Text(headline(saved, watcher: hasInlineAuthor ? nil : watcherName(saved)))
                .font(.system(size: 12)).foregroundStyle(Palette.muted)
            Text(saved.withheld?.title == true ? t("memoryGroupCopy.withheldTitle") : saved.matter.title)
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(saved.withheld?.title == true ? Palette.muted : Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
            if saved.withheld?.titleChange == true || saved.withheld?.descriptionChange == true { note(t("memoryGroupCopy.withheldChange")) }
            if saved.sourcesChanged == true { note(t("memoryGroupCopy.sourceChanged")) }
            if let resident = saved.residentChange { note(t(resident.after ? "memoryGroupCopy.residentOn" : "memoryGroupCopy.residentOff")) }
            if let change = saved.titleChange {
                VStack(alignment: .leading, spacing: 2) {
                    note(t("memoryGroupCopy.changedTitle"))
                    Text(change.before).strikethrough().foregroundStyle(Palette.muted)
                    Text(change.after).foregroundStyle(Palette.ink)
                }
                .font(.system(size: 14))
            }
            if showDescription, let description, let diff {
                VStack(alignment: .leading, spacing: 4) {
                    note(MemoryAuthorText.summary(description.author, role: description.authorRole, app: app))
                    if !diff.removed.isEmpty {
                        note(t("memoryGroupCopy.removedText"))
                        Text(diff.removed).strikethrough().foregroundStyle(Palette.muted).lineLimit(lineLimit)
                    }
                    if !diff.added.isEmpty {
                        note(t("memoryGroupCopy.addedText"))
                        Text(diff.added).foregroundStyle(Palette.ink).lineLimit(lineLimit)
                    }
                }
                .font(.system(size: 14))
            }
            ForEach(visible) { group in
                MatterEntryGroupView(group: group, compact: !expanded, lineLimit: lineLimit, collapsedSources: Self.collapsedSources)
            }
            if hiddenSources > 0 { note(t("memoryGroupCopy.hiddenSources", [.int(hiddenSources)])) }
            if !previous.isEmpty {
                DisclosureGroup {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(previous) { MatterEntryGroupView(group: $0, compact: false, lineLimit: nil, collapsedSources: Self.collapsedSources) }
                    }
                    .padding(.top, 6)
                } label: {
                    note(t(saved.operation == "append" ? "memoryGroupCopy.replacedByThisWrite" : "memoryGroupCopy.beforeCorrection"))
                }
                .tint(Palette.muted)
            }
            if saved.entries.isEmpty, saved.titleChange == nil, !showDescription, saved.operation == "append" {
                Text(t("memoryGroupCopy.joined")).font(.system(size: 14)).foregroundStyle(Palette.ink)
            }
            HStack(spacing: 18) {
                if expanded || structuralFold || longText {
                    Button(t(expanded ? "memoryGroupCopy.collapseWriteText" : "memoryGroupCopy.expandWriteText")) {
                        withAnimation(.easeOut(duration: 0.15)) { expanded.toggle() }
                    }
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(Palette.primary)
                    .accessibilityIdentifier("matterWriteExpand-\(matterId)")
                }
                reread
            }
        }
    }

    private func headline(_ saved: MatterWriteSnapshot, watcher: String?) -> String {
        var parts = [t("memoryGroupCopy.matterOperations.\(saved.operation)"), t("memoryGroupCopy.writeRevision", [.int(saved.matter.revision)]),
                     MatterWrite.time(saved.recordedAt, language: app.todo.language)]
        if let watcher { parts.append(watcher) }
        return parts.joined(separator: " · ")
    }

    /// The writer, named only when the write was the watcher cat's and no line below names an author (web `watcherCat`).
    private func watcherName(_ saved: MatterWriteSnapshot) -> String? {
        guard saved.writerRole == "watcher", case .agent(let catId)? = saved.writer else { return nil }
        let cat = app.mentionCats.first { $0.id == catId }
        return cat?.nickname ?? cat?.displayName ?? catId
    }

    private func isLong(_ text: String?) -> Bool {
        text.map { MatterWrite.isLong($0, maxChars: Self.previewChars, maxLines: Self.previewLines) } ?? false
    }

    private func note(_ text: String) -> some View {
        Text(text).font(.system(size: 12)).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
    }
}

/// One summary over its sources, as the web's `MatterEntryGroupContent`.
struct MatterEntryGroupView: View {
    @Environment(AppModel.self) private var app
    let group: MatterWrite.EntryGroup
    let compact: Bool
    let lineLimit: Int?
    let collapsedSources: Int

    var body: some View {
        let summary = group.primary.summary
        VStack(alignment: .leading, spacing: 6) {
            if let summary {
                Text(MemoryAuthorText.summary(group.primary.summaryAuthor, role: group.primary.summaryAuthorRole, app: app))
                    .font(.system(size: 12)).foregroundStyle(Palette.muted)
                Text(summary).font(.system(size: 14)).foregroundStyle(Palette.ink).lineSpacing(3).lineLimit(lineLimit)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if compact, summary != nil {
                ForEach(group.entries.prefix(collapsedSources)) { MatterSourceView(entry: $0, chip: true, lineLimit: lineLimit) }
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(group.entries) { MatterSourceView(entry: $0, chip: false, lineLimit: compact ? lineLimit : nil) }
                }
                .padding(.leading, group.entries.count > 1 ? 10 : 0)
                .overlay(alignment: .leading) {
                    if group.entries.count > 1 { Rectangle().fill(Palette.hairline).frame(width: 1) }
                }
            }
        }
    }
}

/// One source of an entry, as the web's `MatterEntrySourceItem`: who said it and when, the words, and a link to them.
struct MatterSourceView: View {
    @Environment(AppModel.self) private var app
    let entry: MatterEntry
    let chip: Bool
    let lineLimit: Int?

    var body: some View {
        if chip, entry.sourceStatus != "changed" {
            HStack(spacing: 8) {
                Text(label).font(.system(size: 12)).foregroundStyle(Palette.muted)
                link
            }
        } else {
            VStack(alignment: .leading, spacing: 4) {
                Text(label).font(.system(size: 12)).foregroundStyle(Palette.muted)
                if entry.sourceStatus == "changed" {
                    Text(app.todo.t("memoryNotesWords.sourceChanged")).font(.system(size: 13.5)).foregroundStyle(Palette.muted)
                } else if let quote = entry.quote {
                    Text(quote).font(.system(size: 14)).foregroundStyle(Palette.body).lineLimit(lineLimit)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.leading, 10)
                        .overlay(alignment: .leading) { Rectangle().fill(Palette.hairlineStrong).frame(width: 2) }
                } else if let kind = entry.source.kind {
                    let where_ = app.todo.t(entry.source.origin == "invocation" ? "memoryMatterDetailCopy.location" : "memoryMatterDetailCopy.pointer")
                    let thread = kind == "thread" ? " " + app.todo.t("memoryMatterDetailCopy.threadOnly") : ""
                    Text(where_ + thread).font(.system(size: 12)).foregroundStyle(Palette.muted)
                }
                link
            }
        }
    }

    private var label: String {
        let speaker: (MemoryAuthor) -> String = { MemoryAuthorText.speaker($0, app: app) }
        let author = entry.source.author
        let base: String
        if entry.attribution == "quoted_in_message" {
            if let quoted = entry.verifiedQuotedAuthor { base = app.todo.t("memoryMatterDetailCopy.quoted", args: [.string(speaker(quoted))]) }
            else if let author { base = app.todo.t("memoryMatterDetailCopy.citation", args: [.string(speaker(author))]) }
            else { base = app.todo.t("memoryMatterDetailCopy.missing") }
        } else {
            base = author.map(speaker) ?? app.todo.t("memoryMatterDetailCopy.thread")
        }
        let time = entry.source.timestamp.map { " · " + MatterWrite.time($0, language: app.todo.language) } ?? ""
        let status = entry.status == "active" ? ""
            : " · " + app.todo.t(entry.status == "superseded" ? "memoryMatterDetailCopy.replaced" : "memoryMatterDetailCopy.retiredEntry")
        return base + time + status
    }

    private var link: some View {
        let messageId = entry.source.messageId
        return Button(app.todo.t(messageId != nil ? "memoryMatterDetailCopy.message" : "memoryMatterDetailCopy.conversation")) {
            app.open(InAppLink.conversation(id: entry.source.threadId, messageId: messageId))
        }
        .font(.system(size: 13))
        .foregroundStyle(Palette.primary)
    }
}

/// The web's author words for memory (`MatterSummaryAuthor` and the source speaker).
@MainActor
enum MemoryAuthorText {
    static func summary(_ author: MemoryAuthor?, role: String?, app: AppModel) -> String {
        if case .agent(let catId)? = author, role == "watcher" {
            let cat = app.mentionCats.first { $0.id == catId }
            return (cat?.nickname ?? cat?.displayName ?? catId) + app.todo.t("memoryMatterDetailCopy.watcher")
        }
        if role == "watcher" || author == .system(service: "watcher-panel") { return app.todo.t("memoryNotesLabels.watcherSummary") }
        switch author {
        case .agent(let catId)?:
            let name = app.mentionCats.first { $0.id == catId }?.displayName ?? catId
            return app.todo.t("memoryMatterDetailCopy.by", args: [.string(name)])
        case .user?: return app.todo.t("memoryMatterDetailCopy.by", args: [.string(app.todo.t("memoryMatterDetailCopy.you"))])
        default: return app.todo.t("memoryMatterDetailCopy.unknownAuthor")
        }
    }

    static func speaker(_ author: MemoryAuthor, app: AppModel) -> String {
        switch author {
        case .user: app.todo.t("memoryMatterDetailCopy.you")
        case .agent(let catId): app.mentionCats.first { $0.id == catId }?.displayName ?? catId
        default: app.todo.t("memoryMatterDetailCopy.external")
        }
    }
}
