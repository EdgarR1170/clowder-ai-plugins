import Foundation
import XCTest
@testable import CatCafeKit

/// A decided approval's line from the host's settled record, as desktop `approval-result-line.ts` (`settledTerminal`,
/// `approvalResultWordKeys`) and `approval-record-effect.ts` say it. All ids are made up.
final class ApprovalResultLineTests: XCTestCase {
    private func settled(
        _ producer: String,
        _ resolution: String,
        id: String = "p-1",
        decidedBy: String? = "owner-1",
        closedReason: String? = nil,
        materialization: [String: Any]? = nil,
        detail: [String: Any] = [:]
    ) throws -> SettledApprovalHubItem {
        var row: [String: Any] = [
            "proposalId": id, "sourceFeatureId": producer, "ownerUserId": "owner-1", "summary": "s",
            "resolution": resolution, "decidedAt": 1_798_000_000_000, "detail": detail,
        ]
        if let decidedBy { row["decidedBy"] = decidedBy }
        if let closedReason { row["closedReason"] = closedReason }
        if let materialization { row["materialization"] = materialization }
        return try JSONDecoder().decode(SettledApprovalHubItem.self, from: JSONSerialization.data(withJSONObject: row))
    }

    private func proven(_ proof: String, _ detail: [String: Any] = [:]) -> (materialization: [String: Any], detail: [String: Any]) {
        (["state": "succeeded", "effectProofRef": proof], detail.merging(["canonicalEffectProofRef": proof]) { a, _ in a })
    }

    func testScheduleCreatedWhenTheRecordNamesItsOwnProof() throws {
        let p = proven("schedule-proposal:p-1:checkpoint:create:t-9", ["mutationKind": "create", "taskId": "t-9"])
        let line = try XCTUnwrap(ApprovalResultLine(settled: settled("F139", "accepted", materialization: p.materialization, detail: p.detail)))
        XCTAssertEqual(line.tone, .accepted)
        XCTAssertEqual(line.wordKeys, ["approvalResultLineCopy.resolutions.accepted", "approvalEffectCopy.effects.schedule-created"])
        XCTAssertEqual(line.decidedAt, 1_798_000_000_000)
        XCTAssertEqual(line.decidedByOwner, true)
    }

    func testNoEffectIsNamedWithoutTheCanonicalProof() throws {
        let item = try settled(
            "F139", "accepted",
            materialization: ["state": "succeeded", "effectProofRef": "schedule-proposal:p-1:checkpoint:create:t-9"],
            detail: ["mutationKind": "create", "taskId": "t-9"]
        )
        XCTAssertEqual(ApprovalResultLine(settled: item)?.wordKeys, ["approvalResultLineCopy.resolutions.accepted"])
    }

    func testHandoffSaysItsOwnWords() throws {
        let p = proven("session-handoff:p-1:continuation:c-2")
        XCTAssertEqual(
            ApprovalResultLine(settled: try settled("F225", "accepted", materialization: p.materialization, detail: p.detail))?.wordKeys,
            ["originalApprovalCopy.handoffApproved"]
        )
        XCTAssertEqual(ApprovalResultLine(settled: try settled("F225", "rejected"))?.wordKeys, ["originalApprovalCopy.handoffRejected"])
        XCTAssertEqual(ApprovalResultLine(settled: try settled("F225", "rejected"))?.tone, .rejected)
    }

    func testClosedSaysWhyOnlyForAReasonItKnows() throws {
        let expired = try XCTUnwrap(ApprovalResultLine(settled: settled(
            "F231", "closed_without_decision", decidedBy: nil, closedReason: "expired", detail: ["closureTimeUnknown": true]
        )))
        XCTAssertEqual(expired.tone, .closed)
        XCTAssertEqual(expired.wordKeys, ["approvalResultLineCopy.closedReasons.expired"])
        XCTAssertNil(expired.decidedAt)
        XCTAssertNil(expired.decidedByOwner)
        let other = try settled("F231", "closed_without_decision", closedReason: "superseded")
        XCTAssertEqual(ApprovalResultLine(settled: other)?.wordKeys, ["approvalResultLineCopy.resolutions.closed_without_decision"])
    }

    func testAnEntityWithoutItsWriteProofIsNotClaimedWritten() throws {
        XCTAssertEqual(
            ApprovalResultLine(settled: try settled("F260", "accepted"))?.wordKeys,
            ["approvalResultLineCopy.resolutions.accepted", "approvalResultLineCopy.effectUnknown"]
        )
        let p = proven("entity:e-1:revision:2")
        XCTAssertEqual(
            ApprovalResultLine(settled: try settled("F260", "accepted", materialization: p.materialization, detail: p.detail))?.wordKeys,
            ["approvalResultLineCopy.resolutions.accepted", "approvalEffectCopy.effects.entity-written"]
        )
    }

    func testHowFarTheWorkRanWhenNothingIsProven() throws {
        XCTAssertEqual(
            ApprovalResultLine(settled: try settled("F221", "accepted", materialization: ["state": "failed"]))?.wordKeys,
            ["approvalResultLineCopy.resolutions.accepted", "approvalResultLineCopy.writeFailed"]
        )
        XCTAssertEqual(
            ApprovalResultLine(settled: try settled("F139", "accepted", materialization: ["state": "failed"]))?.wordKeys,
            ["approvalResultLineCopy.resolutions.accepted", "approvalResultLineCopy.failed"]
        )
        XCTAssertEqual(
            ApprovalResultLine(settled: try settled("F139", "accepted", materialization: ["state": "in_progress"]))?.wordKeys,
            ["approvalResultLineCopy.resolutions.accepted", "approvalResultLineCopy.inProgress"]
        )
    }

    func testANumberInTheProofComparesAsDesktopWritesIt() throws {
        let p = proven("event-memory:ev-3:revision:4", ["eventId": "ev-3", "appliedRevision": 4])
        XCTAssertEqual(
            ApprovalResultLine(settled: try settled("F321", "accepted", materialization: p.materialization, detail: p.detail))?.wordKeys,
            ["approvalResultLineCopy.resolutions.accepted", "approvalEffectCopy.effects.memory-corrected"]
        )
    }

    func testDeciderAndResolutionItCannotRead() throws {
        XCTAssertEqual(ApprovalResultLine(settled: try settled("F139", "rejected", decidedBy: "someone-else"))?.decidedByOwner, false)
        XCTAssertNil(ApprovalResultLine(settled: try settled("F139", "pending")))
    }
}
