/// A work may be delivered in a message on one page and saved as a newer
/// revision on another. Keep the newest proven presentation and the route
/// back to the delivery, as the desktop catalogue does.
public extension WorksPage {
    func merge(into rows: inout [WorkSummary]) {
        guard !works.isEmpty else { return }
        var indices = Dictionary(uniqueKeysWithValues: rows.indices.map { (rows[$0].contentRef, $0) })
        for item in works {
            if let index = indices[item.contentRef] {
                rows[index] = rows[index].combining(item)
            } else {
                indices[item.contentRef] = rows.count
                rows.append(item)
            }
        }
        rows.sort { $0.updatedAt > $1.updatedAt }
    }
}

private extension WorkSummary {
    func combining(_ other: Self) -> Self {
        let preferOther: Bool
        if other.ownerRevision != ownerRevision {
            preferOther = other.ownerRevision > ownerRevision
        } else if (sourceMessageId == nil) != (other.sourceMessageId == nil) {
            preferOther = other.sourceMessageId == nil
        } else {
            preferOther = other.updatedAt > updatedAt
        }
        var shown = preferOther ? other : self
        shown.currentOwnerRevision = max(currentOwnerRevision, other.currentOwnerRevision, shown.ownerRevision)
        if let delivery = [self, other].filter({ $0.sourceMessageId != nil }).max(by: { $0.updatedAt < $1.updatedAt }) {
            shown.sourceMessageId = delivery.sourceMessageId
            shown.threadId = delivery.threadId
            shown.threadTitle = delivery.threadTitle
            shown.updatedAt = max(updatedAt, other.updatedAt)
        }
        return shown
    }
}
