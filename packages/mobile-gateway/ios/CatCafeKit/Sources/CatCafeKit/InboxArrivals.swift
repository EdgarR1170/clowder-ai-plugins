/// Tracks item identities, not count changes. Restoring a row, revising it, or filling
/// a gap in a partial snapshot must not announce the same request twice.
public struct InboxArrivals: Sendable {
    private var seen = Set<String>()
    private var seeded = false

    public init() {}

    public mutating func accept(_ items: [OwnerAttentionItem], complete: Bool = true) -> [String] {
        let arrivals = items.filter { item in
            guard seen.insert(item.id).inserted, seeded else { return false }
            return (item.kind == "mention" && item.group == .mentions) ||
                (item.kind == "decision" && item.group == .decisions)
        }
        seeded = seeded || complete
        return arrivals.map(\.id)
    }
}
