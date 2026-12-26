import Foundation
import Testing
@testable import Spontra

@MainActor
struct AgentSyncTests {
    private func row(_ seq: Int, id: String? = nil, bubbleId: String? = nil) -> UserThreadItemDTO {
        UserThreadItemDTO(
            seq: seq, itemId: id ?? "m\(seq)", clientMessageId: nil, role: "assistant", status: "completed",
            bubbles: [.init(bubbleId: bubbleId ?? "b\(seq)", text: "消息", emphasis: nil)],
            cards: [], attachments: [], createdAt: "2026-12-26T00:00:00Z"
        )
    }

    private func page(_ rows: [UserThreadItemDTO], lastSeq: Int) -> UserAgentStateResponseDTO {
        .init(hasPortfolioAccess: false, lastSeq: lastSeq, items: rows, briefings: [], guardrails: [])
    }

    private func notice(_ seq: Int) -> UserBriefingItemDTO {
        .init(briefingId: "n\(seq)", category: "portfolio_risk", severity: "high", title: "风险", summary: "事件",
              ticker: nil, target: .portfolio, threadItemId: "m\(seq)", readAt: nil, dismissedAt: nil, createdAt: "")
    }

    @Test func earlierPushBetweenSyncAndSendReceiptIsNotSkipped() async throws {
        let local = [row(100), row(102), row(103)]
        let window = try await AgentSyncWindow.read(after: 100, refresh: false) { after, _ in
            #expect(after == 100)
            return page([row(101), row(102), row(103)], lastSeq: 103)
        }
        #expect(window.cursor == 103)
        #expect(HomeUnread.mergingItems(window.items, local: local).map(\.seq) == [100, 101, 102, 103])
    }

    @Test func fullRefreshNeverSkipsAnOfflineBacklog() async throws {
        let rows = (101...461).map { row($0) }
        let window = try await AgentSyncWindow.read(after: 100, refresh: true) { after, limit in
            let chunk = after == 0 ? rows.suffix(limit) : rows.drop { $0.seq <= after }.prefix(limit)
            return page(Array(chunk), lastSeq: 461)
        }
        #expect(window.items == rows)
        #expect(window.cursor == 461)
    }

    @Test func pagedSyncCanContinueAtTheExactBoundary() async throws {
        let rows = (101...799).map { row($0) }
        func fetch(_ after: Int, _ limit: Int) async throws -> UserAgentStateResponseDTO {
            page(Array(rows.drop { $0.seq <= after }.prefix(limit)), lastSeq: 799)
        }
        let first = try await AgentSyncWindow.read(after: 100, refresh: false, fetch: fetch)
        let second = try await AgentSyncWindow.read(after: first.cursor, refresh: false, fetch: fetch)
        #expect(first.cursor == first.items.last?.seq)
        #expect(first.cursor < 799)
        #expect(first.items + second.items == rows)
        #expect(second.cursor == 799)
    }

    @Test func changingHighWaterMarkDoesNotAdvanceCursorPastReturnedItems() async throws {
        let partial = try await AgentSyncWindow.read(after: 12, refresh: false) { _, _ in
            page([row(13), row(14)], lastSeq: 15)
        }
        #expect(partial.cursor == 14)
        let empty = try await AgentSyncWindow.read(after: 14, refresh: false) { _, _ in
            page([], lastSeq: 15)
        }
        #expect(empty.cursor == 14)
    }

    @Test func refreshPreservesNewerReceiptsAndPendingMessages() async throws {
        let window = try await AgentSyncWindow.read(after: 2, refresh: true) { _, _ in
            page([row(1), row(2)], lastSeq: 2)
        }
        let pending = row(4, id: "pending_a")
        let local = [row(1), row(2), row(3), pending]
        #expect(HomeUnread.mergingItems(window.items, local: local) == local)
    }

    @Test func firstRowCanBeReachedAcrossMoreThanThreePagesAndSequenceGaps() async throws {
        let rows = (1...405).filter { $0 % 30 != 0 }.map { row($0) }
        var boundaries: [Int] = []
        let found = try await HomeUnread.history(containing: "m1") { after, before, limit in
            #expect(after == 0)
            if let before { boundaries.append(before) }
            return Array(rows.filter { $0.seq < (before ?? .max) }.suffix(limit))
        }
        #expect(boundaries.count == 3)
        #expect(Set(found.map(\.seq)) == Set(rows.map(\.seq)))
        #expect(found.count == rows.count)
    }

    @Test func backwardsPaginationIncludesFirstRowAtFormerOffByOneBoundary() async throws {
        let rows = (1...101).map { row($0) }
        let found = try await HomeUnread.history(containing: "m1") { _, before, limit in
            Array(rows.filter { $0.seq < (before ?? .max) }.suffix(limit))
        }
        #expect(found.contains(where: { $0.seq == 1 }))
    }

    @Test func olderAPIThatIgnoresBeforeSeqFallsBackToAfterSeq() async throws {
        let rows = (1...301).map { row($0) }
        var afters: [Int] = []
        let found = try await HomeUnread.history(containing: "m2") { after, _, limit in
            afters.append(after)
            return Array(after == 0 ? rows.suffix(limit) : rows.drop { $0.seq <= after }.prefix(limit))
        }
        #expect(afters == [0, 0, 101, 1])
        #expect(found.contains(where: { $0.seq == 2 }))
    }

    @Test func initialRiskCannotBeAcknowledgedFromGenericWelcome() {
        let risk = notice(1)
        #expect(risk.isUnrelatedWelcome(row(1, bubbleId: "welcome_1")))
        #expect(!risk.isUnrelatedWelcome(row(2, bubbleId: "welcome_1")))
        #expect(!risk.isUnrelatedWelcome(row(1, bubbleId: "real-risk")))
        #expect(!risk.isUnrelatedWelcome(nil))
    }

    @Test func failedReadAllDoesNotUndoLaterSuccessfulDismiss() {
        var edits = AgentBriefingChanges()
        let original = [notice(1), notice(2)]
        let revision = edits.revision
        let read = edits.enqueue(.readAll, current: original, at: "time")
        #expect(read.allSatisfy { !$0.isUnread })
        #expect(edits.confirmed == original)
        _ = edits.enqueue(.dismiss("n1"), current: read, at: "time")
        #expect(edits.finish(response: nil) == [notice(2)])
        #expect(edits.next == .dismiss("n1"))
        #expect(edits.finish(response: [notice(2)]) == [notice(2)])
        #expect(!edits.acceptsSnapshot(startedAt: revision))
        #expect(edits.acceptsSnapshot(startedAt: edits.revision))
        #expect(edits.confirmed == nil)
    }
}
