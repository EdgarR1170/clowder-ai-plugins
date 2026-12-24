import Foundation

/// The words of the one line desktop says under a decided approval (`approval-result-line.ts`,
/// `approvalResultWordKeys`): what was decided, then what its record proves came of it. Shell copy keys, in order.
public enum ApprovalResultWords {
    /// Producers whose approval writes a record, so a failed effect is a failed write.
    static let writesRecords: Set<String> = ["F221", "F231", "F260", "F276", "F321"]

    public static func keys(
        resolution: String,
        closedReason: String? = nil,
        effectUnknown: Bool,
        sourceFeatureId: String,
        originalEffect: String?,
        materialization: ApprovalMaterialization?
    ) -> [String] {
        let effect = resolution == "accepted" ? originalEffect : nil
        let originalResult: String?
        if effect == "handoff-started" {
            originalResult = "originalApprovalCopy.handoffApproved"
        } else if effect == "profile-written" {
            originalResult = "originalApprovalCopy.approvedProfile"
        } else if resolution == "rejected" && sourceFeatureId == "F225" {
            originalResult = "originalApprovalCopy.handoffRejected"
        } else {
            originalResult = nil
        }
        var keys = [
            originalResult
                ?? closedReason.map { "approvalResultLineCopy.closedReasons.\($0)" }
                ?? "approvalResultLineCopy.resolutions.\(resolution)",
        ]
        if let effect, originalResult == nil {
            keys.append("approvalEffectCopy.effects.\(effect)")
        } else if effect == nil && resolution == "accepted" {
            if materialization?.state == "in_progress" {
                keys.append("approvalResultLineCopy.inProgress")
            } else if materialization?.state == "failed" {
                keys.append(writesRecords.contains(sourceFeatureId)
                    ? "approvalResultLineCopy.writeFailed"
                    : "approvalResultLineCopy.failed")
            } else if effectUnknown {
                keys.append("approvalResultLineCopy.effectUnknown")
            }
        }
        return keys
    }
}

/// A decided approval's line, from the host's own settled record of it (read by id, F124 item 20), as desktop
/// `settledTerminal` reads that record. A card in a conversation shows it once its row has left To-do.
///
/// It says only what the settled record proves (desktop `approvalRecordEffect`): an effect is named when the producer's
/// proof is the one the record names as canonical. Desktop may read a producer's own record when this proves nothing;
/// the phone does not, and then the line says only how far the work ran.
public struct ApprovalResultLine: Hashable, Sendable {
    public enum Tone: Hashable, Sendable { case accepted, rejected, closed }

    public let tone: Tone
    public let wordKeys: [String]
    /// When it was decided; nil when the record says that time is not known.
    public let decidedAt: Int64?
    /// True when the owner the record belongs to decided it (「你」); nil when it names no decider.
    public let decidedByOwner: Bool?

    public init?(settled item: SettledApprovalHubItem) {
        let resolution = item.resolution
        switch resolution {
        case "accepted": tone = .accepted
        case "rejected": tone = .rejected
        case "closed_without_decision": tone = .closed
        default: return nil
        }
        let closedReason = resolution == "closed_without_decision"
            && (item.closedReason == "expired" || item.closedReason == "withdrawn") ? item.closedReason : nil
        wordKeys = ApprovalResultWords.keys(
            resolution: resolution,
            closedReason: closedReason,
            effectUnknown: resolution == "accepted" && item.sourceFeatureId == "F260" && Self.domainEffect(item) == nil,
            sourceFeatureId: item.sourceFeatureId,
            originalEffect: Self.recordEffect(item),
            materialization: item.materialization
        )
        decidedAt = item.detail?["closureTimeUnknown"]?.boolValue == true ? nil : item.decidedAt
        let decider = item.decidedBy?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        decidedByOwner = decider.isEmpty ? nil : decider == item.ownerUserId
    }

    /// Desktop `canonicalDomainEffect`: an accepted record whose materialization succeeded with the exact proof its
    /// detail names.
    static func domainEffect(_ item: SettledApprovalHubItem) -> String? {
        guard item.resolution == "accepted",
              item.materialization?.state == "succeeded",
              let proof = item.materialization?.effectProofRef,
              !proof.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              proof == item.detail?["canonicalEffectProofRef"]?.stringValue
        else { return nil }
        if item.sourceFeatureId == "F260" { return "entity-written" }
        if item.sourceFeatureId == "F221" && proof.hasPrefix("taste-proposal:\(item.proposalId):vignette:") {
            return "taste-written"
        }
        return nil
    }

    /// Desktop `approvalRecordEffect`: what an accepted record proves came of it, each producer by its own proof format.
    static func recordEffect(_ item: SettledApprovalHubItem) -> String? {
        guard item.resolution == "accepted", namedEffectProducers.contains(item.sourceFeatureId) else { return nil }
        if let domain = domainEffect(item) { return domain }
        guard item.materialization?.state == "succeeded",
              let proof = item.materialization?.effectProofRef, !proof.isEmpty,
              proof == item.detail?["canonicalEffectProofRef"]?.stringValue
        else { return nil }
        let detail = { (key: String) in templateText(item.detail?[key]) }
        let id = item.proposalId
        switch item.sourceFeatureId {
        case "F128": return proof == "thread:\(detail("createdThreadId"))" ? "thread-opened" : nil
        case "F225": return proof.hasPrefix("session-handoff:\(id):continuation:") ? "handoff-started" : nil
        case "F231": return proof.hasPrefix("profile-update:\(id):provenance:") ? "profile-written" : nil
        case "F321":
            return proof == "event-memory:\(detail("eventId")):revision:\(detail("appliedRevision"))"
                ? "memory-corrected" : nil
        case "F266": return "repair-started"
        case "F139":
            let kind = detail("mutationKind")
            guard proof == "schedule-proposal:\(id):checkpoint:\(kind):\(detail("taskId"))" else { return nil }
            return ["create": "schedule-created", "delete": "schedule-deleted", "update": "schedule-updated"][kind]
        default: return nil
        }
    }

    static let namedEffectProducers: Set<String> = ["F128", "F225", "F231", "F221", "F260", "F321", "F139", "F266"]

    /// A detail value as a JavaScript template literal writes it, so a proof compares as desktop compares it.
    static func templateText(_ value: JSONValue?) -> String {
        switch value {
        case nil: return "undefined"
        case .null?: return "null"
        case .string(let text)?: return text
        case .bool(let flag)?: return flag ? "true" : "false"
        case .number(let number)?:
            return number == number.rounded() && abs(number) < 1e15 ? String(Int64(number)) : String(number)
        default: return "[object Object]"
        }
    }
}
