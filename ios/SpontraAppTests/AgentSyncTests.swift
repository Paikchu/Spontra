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

    private func newsBriefing(id: String = "news_1", readAt: String? = nil) -> UserBriefingItemDTO {
        .init(briefingId: "brf_1", category: "market", severity: "watch", title: "已核实", summary: "公告",
              ticker: "DEMO", target: .threadItem(threadItemId: id), threadItemId: id,
              readAt: readAt, dismissedAt: nil, createdAt: "")
    }

    @Test func notificationAndBriefingIdentifyTheSameNewsMessage() throws {
        let push = try #require(MacroPushRoute(["kind": "portfolio_news", "accountTag": "tag",
                                                "threadItemId": "news_1", "briefingId": "brf_1"]))
        let route = BriefingAnalysisRoute(topic: push.topic, threadItemId: push.threadItemId,
                                          briefingId: push.briefingId, generation: 7, owner: "one")
        let briefing = newsBriefing()
        #expect(briefing.analysisTopic == push.topic)
        #expect(route.title == "持仓新闻分析")
        #expect(route.canMarkRead(nil))
        #expect(route.canMarkRead(briefing))
        #expect(!route.canMarkRead(newsBriefing(id: "news_2")))
        let read = newsBriefing(readAt: "time")
        #expect(read.analysisTopic == .portfolioNews)
        #expect(!route.canMarkRead(read))
        #expect(newsBriefing(id: "report_1").analysisTopic == nil)
        #expect(notice(1).analysisTopic == nil)
        #expect(route.isCurrent(activeID: route.id, sessionGeneration: 7, accountOwner: "one"))
        #expect(!route.isCurrent(activeID: route.id, sessionGeneration: 7, accountOwner: "two"))
        #expect(!route.isCurrent(activeID: route.id, sessionGeneration: 8, accountOwner: "one"))
        #expect(!route.isCurrent(activeID: UUID(), sessionGeneration: 7, accountOwner: "one"))
        #expect(!route.isCurrent(activeID: nil, sessionGeneration: 7, accountOwner: nil))
    }

    @Test func firstUnreadLocatesConversationEvenWhenTheBriefingHasAnAnalysis() throws {
        let news = newsBriefing()
        let jump = try #require(HomeUnread.shortcut(in: [news], items: [])?.request)
        #expect(jump.itemId == "news_1")
        #expect(jump.briefingId == news.id)
        #expect(jump.notification == nil)
        #expect(jump.stillAvailable(in: [news]))
        #expect(!jump.stillAvailable(in: [newsBriefing(id: "news_2")]))
        #expect(!jump.stillAvailable(in: [newsBriefing(readAt: "done")]))
        #expect(HomeUnread.shortcut(in: [newsBriefing(readAt: "done")], items: []) == nil)
        for (kind, id) in [("macro_signal", "m1"), ("technical_signal", "cmp_abc123")] {
            let item = UserBriefingItemDTO(briefingId: "brf", category: kind, severity: "watch",
                title: "更新", summary: "", ticker: nil, target: .threadItem(threadItemId: id),
                threadItemId: id, readAt: nil, dismissedAt: nil, createdAt: "")
            #expect(item.analysisTopic != nil)
            #expect(HomeUnread.shortcut(in: [item], items: [])?.request.itemId == id)
        }
    }

    @Test func notificationJumpUsesTheExactMessageOutsideRecentUnreadWindow() throws {
        let route = BriefingAnalysisRoute(topic: .portfolioNews, threadItemId: "news_1", briefingId: "brf_1",
                                          generation: 7, owner: "one")
        let request = try #require(ConversationJump(notification: route))
        #expect(request.itemId == route.threadItemId)
        #expect(request.briefingId == route.briefingId)
        #expect(request.notification?.id == route.id)
        #expect(request.stillAvailable(in: []))
        #expect(request.stillAvailable(in: [newsBriefing(readAt: "done")]))
        let items = HomeUnread.mergingItems([row(2, id: request.itemId)], local: [row(99), row(100)])
        let timeline = HomeChatTimeline(items: items)
        #expect(timeline.firstRowIDs[request.itemId] == "agent_news_1_0")
        for topic in [PushTopic.companionAlerts, .macroSignal] {
            let other = BriefingAnalysisRoute(topic: topic, threadItemId: "other", briefingId: "brf_1",
                                              generation: 7, owner: "one")
            #expect(ConversationJump(notification: other) == nil)
        }
    }

    @Test func newsDetailRequiresAnExactCompletedMessageIncludingSources() {
        let route = BriefingAnalysisRoute(topic: .portfolioNews, threadItemId: "news_1", briefingId: "brf_1",
                                          generation: 7, owner: "one")
        func item(_ id: String = "news_1", status: String = "completed", fact: String = "已核实",
                  impact: String = "可能影响", sources: String = "原文") -> UserThreadItemDTO {
            .init(seq: 2, itemId: id, clientMessageId: nil, role: "assistant", status: status,
                  bubbles: [.init(bubbleId: id + "_fact", text: fact, emphasis: nil),
                            .init(bubbleId: id + "_impact", text: impact, emphasis: nil),
                            .init(bubbleId: id + "_sources", text: sources, emphasis: nil)],
                  cards: [], attachments: [], createdAt: "")
        }
        #expect(route.matches(item()))
        #expect(route.matches(item(impact: "")))
        #expect(!route.matches(item(fact: " ")))
        #expect(!route.matches(row(1, id: "news_1")))
        #expect(!route.matches(item("news_2")))
        #expect(!route.matches(item(status: "failed")))
        #expect(!route.matches(item(sources: " ")))
        let macro = BriefingAnalysisRoute(topic: .macroSignal, threadItemId: "news_1", briefingId: "brf_1",
                                          generation: 7, owner: "one")
        #expect(macro.title == "宏观分析")
        #expect(!macro.matches(item()))
        #expect(!macro.canMarkRead(newsBriefing()))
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

    @Test func failedReadDoesNotUndoALaterReadOrAcceptAStaleSnapshot() {
        var edits = AgentBriefingChanges()
        let original = [notice(1), notice(2)]
        let revision = edits.revision
        let first = edits.enqueue(.init(id: "n1", time: "a"), current: original)
        #expect(first.filter(\.isUnread) == [notice(2)])
        #expect(edits.confirmed == original)
        _ = edits.enqueue(.init(id: "n2", time: "b"), current: first)
        let rolledBack = edits.finish(response: nil)
        #expect(rolledBack.filter(\.isUnread) == [notice(1)])
        #expect(edits.nextID == "n2")
        #expect(edits.finish(response: rolledBack) == rolledBack)
        #expect(!edits.acceptsSnapshot(startedAt: revision))
        #expect(edits.acceptsSnapshot(startedAt: edits.revision))
        #expect(edits.confirmed == nil)
    }
}

extension AgentSyncTests {
    @Test func privateResearchCardKeepsTheCorrectIDWithoutCachingTheFullReport() throws {
        let payload = """
        {"kind":"report_link","cardId":"pr_a","title":"研究","badge":"深度研究","summary":"已核对 2 处 SEC 原文",
         "target":{"kind":"private_research","reportId":"pr_a"}}
        """
        let decoder = JSONDecoder()
        let card = try decoder.decode(UserAgentCardDTO.self, from: Data(payload.utf8))
        guard case let .reportLink(link) = card else {
            Issue.record("私有深研入口应该是报告卡片")
            return
        }
        #expect(link.target == .privateResearch(reportId: "pr_a"))
        let saved = try JSONEncoder().encode(card)
        #expect(try decoder.decode(UserAgentCardDTO.self, from: saved) == card)
        #expect(!String(decoding: saved, as: UTF8.self).contains("findings"))
    }

    @Test func privateResearchSourceRejectsUnrelatedDocumentAndDomain() throws {
        func original(_ host: String, _ directory: String) throws -> URL? {
            let url = try #require(URL(string: "https://\(host)/Archives/edgar/data/12/\(directory)/report.htm"))
            return PrivateResearchReport.Source(id: 2, ticker: "TEST", form: "10-Q", filingDate: "2026-11-01",
                                               reportDate: "2026-09-30", accessionNumber: "0000000012-26-000001",
                                               url: url, text: "Source").original
        }
        #expect(try original("www.sec.gov", "000000001226000001") != nil)
        #expect(try original("www.sec.gov", "000000001226000002") == nil)
        #expect(try original("www.sec.gov.example.org", "000000001226000001") == nil)
    }

    @Test func companionPushRouteAndBriefingMatchCmpPrefix() throws {
        let push = try #require(MacroPushRoute(["kind": "companion_alerts", "accountTag": "tag",
                                                "threadItemId": "cmp_abc123", "briefingId": "brf_cmp1"]))
        #expect(push.topic == .companionAlerts)
        #expect(MacroPushRoute(["kind": "companion_alerts", "accountTag": "tag",
                                "threadItemId": "news_abc123", "briefingId": "brf_cmp1"]) == nil)
        #expect(MacroPushRoute(["kind": "macro_signal", "accountTag": "tag",
                                "threadItemId": "cmp_abc123", "briefingId": "brf_cmp1"]) == nil)
        let route = BriefingAnalysisRoute(topic: .companionAlerts, threadItemId: "cmp_abc123",
                                          briefingId: "brf_cmp1", generation: 1, owner: "one")
        #expect(route.title == "伴投提醒")
        let item = UserThreadItemDTO(
            seq: 5, itemId: "cmp_abc123", clientMessageId: nil, role: "assistant", status: "completed",
            bubbles: [.init(bubbleId: "cmp_abc123_1", text: "财报窗口提醒", emphasis: nil)],
            cards: [], attachments: [], createdAt: "2026-12-27T00:00:00Z"
        )
        #expect(route.matches(item))
        #expect(!route.matches(row(5, id: "msg_abc123")))
    }

    @Test func companionCardsAndUnsupportedFallbackDecodeSafely() throws {
        let decoder = JSONDecoder()
        let onboarding = """
        {"kind":"onboarding_choice","cardId":"onb_1","step":"style","title":"选择风格","subtitle":"定制提醒","multiSelect":false,
         "options":[{"value":"hybrid","label":"混合风格","subtitle":"兼顾基本面与技术面","badge":"推荐"}]}
        """
        let decodedOnboarding = try decoder.decode(UserAgentCardDTO.self, from: Data(onboarding.utf8))
        guard case .onboardingChoice(let choice) = decodedOnboarding else {
            Issue.record("expected onboardingChoice")
            return
        }
        #expect(choice.options.first?.value == "hybrid")

        let unknown = """
        {"kind":"future_card_v99","cardId":"fut_1","title":"请升级客户端查看"}
        """
        let decodedUnknown = try decoder.decode(UserAgentCardDTO.self, from: Data(unknown.utf8))
        guard case .unsupportedFallback(let id, let title) = decodedUnknown else {
            Issue.record("expected unsupportedFallback")
            return
        }
        #expect(id == "fut_1")
        #expect(title == "请升级客户端查看")
    }
}

extension AgentSyncTests {
    @Test func privateResearchReaderKnowsMarketSourcesAndLegacyReports() throws {
        let data = """
        {"id":"pr_demo","title":"研究","asOf":"2026-11-01","summary":"摘要","findings":[],
         "counterpoint":{"heading":"对照","analysis":"不确定","refs":[2]},"unknowns":"未知","watch":"新披露",
         "sources":[{"id":2,"ticker":"","form":"公开资料","filingDate":"","reportDate":"",
         "accessionNumber":"","url":"https://stats.example.org/index","text":"Sample",
         "kind":"web","title":"Price index","retrievedAt":"2026-11-01T10:17:11Z"}],"gaps":[]}
        """
        let report = try JSONDecoder().decode(PrivateResearchReport.self, from: Data(data.utf8))
        #expect(report.impact == nil && report.tests == nil)
        var source = try #require(report.sources.first)
        #expect(source.sourceLabel == "stats.example.org · 采集于 2026-11-01")
        #expect(source.original?.host == "stats.example.org")
        source.kind = "filing"
        #expect(source.original == nil)
        let invalid = data.replacingOccurrences(of: "https://stats.example.org", with: "http://stats.example.org")
        let other = try JSONDecoder().decode(PrivateResearchReport.self, from: Data(invalid.utf8))
        #expect(other.sources.first?.original == nil)
    }
}

extension AgentSyncTests {
    private func scheduledState(_ json: String?) throws -> UserAgentStateResponseDTO {
        let tasks = json.map { ", \"scheduledTasks\": \($0)" } ?? ""
        let payload = """
        {"hasPortfolioAccess":false, "lastSeq":12, "items":[], "briefings":[], "guardrails":[] \(tasks)}
        """
        return try JSONDecoder().decode(UserAgentStateResponseDTO.self, from: Data(payload.utf8))
    }

    private func scheduledItem(id: String, status: String = "active", next: String = "2026-12-31T01:00:00.000Z") -> String {
        """
        {"taskId":"\(id)","title":"示例股价低于 150 美元","status":"\(status)",
         "source":{"kind":"price","ticker":"TEST","operator":"lt","threshold":150},
         "schedule":{"kind":"interval","minutes":30},"timezone":"Asia/Shanghai",
         "notify":"on_change","stopAfterMatch":true,"until":null,
         "nextRunAt":\(status == "active" ? "\"\(next)\"" : "null"),
         "lastRunAt":"2026-12-29T01:00:00.000Z","lastOutcome":"notified",
         "lastNotifiedAt":"2026-12-29T01:00:00.000Z","failures":0}
        """
    }

    @Test func currentTasksAreOrderedAndUpdateWithoutNewMessages() async throws {
        let entries = [
            scheduledItem(id: "stopped", status: "cancelled"),
            scheduledItem(id: "paused", status: "paused"),
            scheduledItem(id: "later"),
            scheduledItem(id: "finished", status: "completed"),
            scheduledItem(id: "sooner", next: "2026-12-30T09:00:00.000Z"),
        ]
        let data = "[" + entries.joined(separator: ",") + "]"
        let window = try await AgentSyncWindow.read(after: 12, refresh: false) { _, _ in
            try scheduledState(data)
        }
        #expect(window.cursor == 12)
        #expect(window.items.isEmpty)
        let current = try #require(window.state.currentTasks)
        #expect(current.map(\.id) == ["sooner", "later", "paused"])
        #expect(current.last?.isPaused == true)
        #expect(current.first?.schedule.frequency == "每 30 分钟")
        #expect(current.first?.notificationRule == "仅有新进展时通知，首次命中后停止")
        #expect(current.first?.outcome == "已发送提醒")
        let cached = try JSONDecoder().decode(UserAgentStateResponseDTO.self, from: JSONEncoder().encode(window.state))
        #expect(cached.currentTasks == current)
    }

    @Test func missingAndMalformedTaskListsStillAllowChatToSync() throws {
        for raw in [nil, "null", "[{\"unexpected\":true}]"] {
            let state = try scheduledState(raw)
            #expect(state.lastSeq == 12)
            #expect(state.currentTasks == nil)
        }
        let empty = try scheduledState("[]")
        #expect(empty.currentTasks == [])
    }

    @Test func calendarCadenceRespectsWeekdayNumbersAndDoesNotAssumeTradingDays() throws {
        func frequency(_ days: [Int]?) -> String {
            UserScheduledTaskDTO.Schedule(kind: "calendar", minutes: nil, weekdays: days, time: "09:00", at: nil).frequency
        }
        #expect(frequency(nil) == "每天")
        #expect(frequency([7,6]) == "周末")
        #expect(frequency([1,2,3,4,5]) == "周一至周五")
        #expect(frequency([7,1,1,3]) == "每周一、三、日")
        #expect(frequency([0,8]) == "每周")
    }

    @Test func taskBriefingMatchesItsOwnVisibleReminderOnly() throws {
        let task = try #require(scheduledState("[\(scheduledItem(id: "tsk_123456789abc"))]").currentTasks?.first)
        var notice = UserBriefingItemDTO(
            briefingId: "b", eventKey: "scheduled-task:tsk_123456789abc_123", category: "market",
            severity: "info", title: "示例", summary: "达到条件", ticker: "TEST",
            target: .threadItem(threadItemId: "cmp_task_1"), threadItemId: "cmp_task_1",
            readAt: nil, dismissedAt: nil, createdAt: "2026-12-29T01:00:00.005Z"
        )
        #expect(notice.categoryLabel == "定时任务")
        #expect(task.latestBriefing(in: [notice]) == notice)
        notice.threadItemUnavailable = true
        #expect(task.latestBriefing(in: [notice]) == nil)
        notice.threadItemUnavailable = nil
        notice.eventKey = "scheduled-task:tsk_123456789abcd_123"
        #expect(task.latestBriefing(in: [notice]) == nil)
    }
}
