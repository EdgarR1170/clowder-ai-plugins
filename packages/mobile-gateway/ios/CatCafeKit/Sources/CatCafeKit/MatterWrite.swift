import Foundation

/// Who wrote something on the host (shared `MessageFrom`), as far as the memory receipt names it.
public enum MemoryAuthor: Decodable, Hashable, Sendable {
    case user
    case agent(catId: String)
    case system(service: String)
    case other

    private enum CodingKeys: String, CodingKey { case kind, catId, service }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        switch try c.decodeIfPresent(String.self, forKey: .kind) {
        case "user": self = .user
        case "agent": self = (try? c.decode(String.self, forKey: .catId)).map { .agent(catId: $0) } ?? .other
        case "system": self = (try? c.decode(String.self, forKey: .service)).map { .system(service: $0) } ?? .other
        default: self = .other
        }
    }
}

/// Where a matter entry came from (shared `MatterSourceReference`): a message coordinate, or a pointer to a thread
/// or a message recorded without a verified quote.
public struct MatterSource: Decodable, Hashable, Sendable {
    public var threadId: String
    public var messageId: String?
    public var author: MemoryAuthor?
    public var timestamp: EpochMs?
    /// Pointer only: `thread` or `message`.
    public var kind: String?
    /// Pointer only: `explicit` or `invocation`.
    public var origin: String?
}

/// One entry of a matter page (shared `MatterEntryView`).
public struct MatterEntry: Decodable, Hashable, Sendable, Identifiable {
    public var entryId: String
    public var status: String
    public var source: MatterSource
    public var sourceStatus: String
    public var summary: String?
    public var summaryAuthor: MemoryAuthor?
    public var summaryAuthorRole: String?
    public var recordedAt: EpochMs?
    public var quote: String?
    public var attribution: String?
    public var verifiedQuotedAuthor: MemoryAuthor?

    public var id: String { entryId }
}

/// The fixed record of one matter write (shared `MatterWriteSnapshot`, `GET /v1/memory/matters/:id/write-receipt`).
public struct MatterWriteSnapshot: Decodable, Hashable, Sendable {
    public struct Matter: Decodable, Hashable, Sendable {
        public var matterId: String
        public var title: String
        public var revision: Int
    }

    public struct Change: Decodable, Hashable, Sendable {
        public var before: String
        public var after: String
    }

    public struct DescriptionChange: Decodable, Hashable, Sendable {
        public var before: String
        public var after: String
        public var author: MemoryAuthor?
        public var authorRole: String?
    }

    public struct ResidentChange: Decodable, Hashable, Sendable {
        public var before: Bool
        public var after: Bool
    }

    public struct Withheld: Decodable, Hashable, Sendable {
        public var title: Bool?
        public var titleChange: Bool?
        public var descriptionChange: Bool?
    }

    public var operation: String
    public var matter: Matter
    public var recordedAt: EpochMs
    public var writer: MemoryAuthor?
    public var writerRole: String?
    public var titleChange: Change?
    public var descriptionChange: DescriptionChange?
    public var residentChange: ResidentChange?
    public var entries: [MatterEntry]
    public var previousEntries: [MatterEntry]?
    public var sourcesChanged: Bool?
    public var withheld: Withheld?
}

/// The web's helpers for drawing a matter write (`matter-entry-groups.ts`, `matter-write-diff.ts`).
public enum MatterWrite {
    /// Adjacent entries of one multi-source write share their summary; the summary is drawn once over all their sources.
    public struct EntryGroup: Hashable, Sendable, Identifiable {
        public var primary: MatterEntry
        public var entries: [MatterEntry]

        public var id: String { primary.entryId }
    }

    public static func groupEntries(_ entries: [MatterEntry]) -> [EntryGroup] {
        var groups: [EntryGroup] = []
        for entry in entries {
            if let current = groups.last?.primary, canShareSummary(current, entry) {
                groups[groups.count - 1].entries.append(entry)
            } else {
                groups.append(EntryGroup(primary: entry, entries: [entry]))
            }
        }
        return groups
    }

    private static func canShareSummary(_ previous: MatterEntry, _ candidate: MatterEntry) -> Bool {
        guard let summary = previous.summary, !summary.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              summary == candidate.summary else { return false }
        return previous.status == candidate.status && previous.summaryAuthorRole == candidate.summaryAuthorRole
            && previous.summaryAuthor == candidate.summaryAuthor && previous.recordedAt == candidate.recordedAt
    }

    /// The changed lines of a description, without identical leading and trailing lines.
    public static func diff(before: String, after: String) -> (removed: String, added: String) {
        let old = before.components(separatedBy: "\n"), new = after.components(separatedBy: "\n")
        var start = 0, oldEnd = old.count, newEnd = new.count
        while start < oldEnd, start < newEnd, old[start] == new[start] { start += 1 }
        while oldEnd > start, newEnd > start, old[oldEnd - 1] == new[newEnd - 1] {
            oldEnd -= 1
            newEnd -= 1
        }
        return (old[start..<oldEnd].joined(separator: "\n"), new[start..<newEnd].joined(separator: "\n"))
    }

    /// Web `formatMemoryDate` for an instant: 「12 月 21 日 02:40」 (the year only when it is not this year) in Chinese,
    /// 「Dec 21, 2026, 2:40 AM」 in English, in the viewer's zone.
    public static func time(_ ms: EpochMs, language: ShellLanguage, now: Date = Date(), calendar: Calendar = .current) -> String {
        let date = Date(timeIntervalSince1970: TimeInterval(ms) / 1000)
        if language == .en {
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US")
            formatter.timeZone = calendar.timeZone
            formatter.dateStyle = .medium
            formatter.timeStyle = .short
            return formatter.string(from: date)
        }
        let parts = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: date)
        let year = parts.year == calendar.component(.year, from: now) ? "" : "\(parts.year ?? 0) 年 "
        return String(format: "%@%d 月 %d 日 %02d:%02d", year, parts.month ?? 0, parts.day ?? 0, parts.hour ?? 0, parts.minute ?? 0)
    }

    /// Web `isLongMatterText`, in UTF-16 units as JavaScript counts them.
    public static func isLong(_ text: String, maxChars: Int, maxLines: Int) -> Bool {
        text.utf16.count > maxChars || text.components(separatedBy: "\n").count > maxLines
    }
}
