import Foundation
import Testing
@testable import Spontra

@MainActor
struct HomeUnreadTests {
    private func briefing(
        _ id: String, at date: String = "2026-12-26T12:00:00Z",
        target: UserBriefingTargetDTO = .portfolio, read: Bool = false, dismissed: Bool = false
    ) -> UserBriefingItemDTO {
        UserBriefingItemDTO(
            briefingId: "brf_\(id)", category: "portfolio_risk", severity: "watch",
            title: id, summary: "", ticker: nil, target: target, threadItemId: id,
            readAt: read ? date : nil, dismissedAt: dismissed ? date : nil, createdAt: date
        )
    }

    private func message(_ id: String, seq: Int) -> UserThreadItemDTO {
        UserThreadItemDTO(
            seq: seq, itemId: id, clientMessageId: nil, role: "assistant", status: "completed",
            bubbles: [.init(bubbleId: id, text: id, emphasis: nil)], cards: [], attachments: [],
            createdAt: "2026-12-26T12:00:00Z"
        )
    }

    @Test func decodesLegacyCacheWithoutTopLevelThreadID() throws {
        let json = """
        {"briefingId":"b","category":"guardrail_breach","severity":"high","title":"test","summary":"",
         "target":{"kind":"thread_item","threadItemId":" old "},"createdAt":"2026-12-26T12:00:00Z"}
        """
        let old = try JSONDecoder().decode(UserBriefingItemDTO.self, from: Data(json.utf8))
        #expect(old.threadItemId == nil)
        #expect(old.conversationItemId == "old")
    }

    @Test func disconnectedBrokerIsNotAnUnreadRiskNotice() {
        var item = briefing("risk")
        for key in ["initial-broker-disabled:c", "broker-disabled:c:2026-12-26T10"] {
            item.eventKey = key
            #expect(item.isBrokerDisconnectionNotice)
        }
        item.eventKey = "initial-diagnosis:risk"
        #expect(!item.isBrokerDisconnectionNotice)
    }

    @Test func sidebarBrokerBadgeTracksConnectionsEvenWithoutAHoldingsSnapshot() {
        func badge(_ disabled: [Bool]) -> String? {
            PortfolioDashboardDTO(
                configured: true, retrievedAt: "", baseCurrency: "USD", fxNote: "", partialFailures: [],
                connections: disabled.enumerated().map { index, flag in
                    .init(connectionId: "\(index)", brokerageSlug: "broker", brokerageName: "Broker",
                          connectionType: "read", disabled: flag, accountsCount: 0)
                },
                accounts: [], snapshot: nil, recentOrders: [], transactions: [], diagnosis: nil, diagnosisHistory: [],
                marketContext: .init(macroRegime: nil, liquidityRegime: nil), cache: nil
            ).brokerDisconnectionLabel
        }
        #expect(badge([]) == nil)
        #expect(badge([true]) == "已断开")
        #expect(badge([false, true]) == "部分断开")
        #expect(badge([false, false]) == nil)
    }

    @Test func macroDetailRoutingWorksAfterReadingAndKeepsOtherAlertsInTheConversation() throws {
        func decode(_ category: String, _ key: String) throws -> UserBriefingItemDTO {
            let json = """
            {"briefingId":"brf_1","eventKey":"\(key)","category":"\(category)","severity":"high","title":"test","summary":"",
             "target":{"kind":"thread_item","threadItemId":"msg_1"},"createdAt":"2026-12-26T12:00:00Z",
             "readAt":"2026-12-26T12:01:00Z"}
            """
            return try JSONDecoder().decode(UserBriefingItemDTO.self, from: Data(json.utf8))
        }
        let read = try decode("macro_signal", "macro-owner-test:v1")
        #expect(!read.isUnread && read.isMacroBriefing && read.conversationItemId == "msg_1")
        #expect(try decode("guardrail_breach", "macro-guardrail:rate:1").isMacroBriefing)
        #expect(try !decode("guardrail_breach", "guardrail:margin").isMacroBriefing)
        #expect(try !decode("market", "news_1").isMacroBriefing)
    }

    @Test func stressSummaryPrecedesDataSourcesWithoutLosingThem() {
        let sections = MacroSignalCardDTO.portfolioSections("数据来源说明\n假设情景 · 组合净值变动约 -1%。\n持仓日期")
        #expect(sections.summary == "假设情景 · 组合净值变动约 -1%。")
        #expect(sections.details == "数据来源说明\n持仓日期")
        #expect(MacroSignalCardDTO.portfolioSections("仅有一行").summary == "仅有一行")
        #expect(MacroSignalCardDTO.portfolioSections("").details.isEmpty)
        let sparse = MacroSignalCardDTO.portfolioSections("  \n 实际持仓数据 \n \t\n")
        #expect(sparse.summary == "实际持仓数据")
        #expect(sparse.details.isEmpty)
    }

    @Test func prefersExplicitConversationAndTrimsIDs() {
        let target = UserBriefingTargetDTO.threadItem(threadItemId: " old ")
        #expect(briefing(" new\n", target: target).conversationItemId == "new")
        #expect(briefing(" \t", target: target).conversationItemId == "old")
        #expect(briefing(" \n").conversationItemId == nil)
        #expect(briefing("", target: .threadItem(threadItemId: " ")).conversationItemId == nil)
    }

    @Test func skipsReadDismissedAndUnlinkedBriefings() {
        let excluded = [briefing("read", read: true), briefing("hidden", dismissed: true), briefing(" ")]
        let unread = briefing("older", at: "2026-12-25T12:00:00Z")
        #expect(HomeUnread.shortcut(in: [], items: []) == nil)
        #expect(HomeUnread.shortcut(in: excluded, items: []) == nil)
        #expect(HomeUnread.shortcut(in: excluded + [unread], items: [])?.first == unread)
    }

    @Test func tappingAQuoteFindsTheOriginalWithoutReadingItsBriefing() throws {
        let source = message("news_original", seq: 1)
        let unread = briefing(source.itemId)
        let quote = try #require(source.replyReference)
        let jump = ConversationJump(quote: quote)
        #expect(jump.isQuote && jump.stillAvailable(in: []))
        #expect(jump.briefingToMarkRead(in: [unread]) == nil)
        let ordinary = ConversationJump(itemId: source.itemId)
        #expect(jump != ordinary)
        #expect(ordinary.briefingToMarkRead(in: [unread]) == unread)
        #expect(ConversationJump(itemId: source.itemId, briefingId: "other").briefingToMarkRead(in: [unread]) == nil)
    }

    @Test func earliestMayStillNeedLoadingOnLegacyServers() {
        let earlier = briefing("missing", at: "2026-12-26T20:00:00+08:00")
        let later = briefing("loaded", at: "2026-12-26T12:00:00.001Z")
        let candidates = [later, earlier, briefing("bad", at: "invalid")]
        #expect(HomeUnread.shortcut(in: candidates, items: [message("loaded", seq: 90)])?.first == earlier)
    }

    @Test func sameInstantUsesSmallestSequenceInEitherOrder() {
        let later = briefing("a", at: "2026-12-26T12:00:00.000Z")
        let earlier = briefing("b")
        let items = [message("a", seq: 19), message("b", seq: 18)]
        #expect(HomeUnread.shortcut(in: [earlier, later], items: items)?.first == earlier)
        #expect(HomeUnread.shortcut(in: [later, earlier], items: items)?.first == earlier)
    }

    @Test func serverSequenceFindsFirstMessageWithoutItsBodyAndSkipsUnavailableLinks() throws {
        var deleted = briefing("gone")
        deleted.threadItemUnavailable = true
        var first = briefing("old", at: "2026-12-26T12:01:00Z")
        first.threadSeq = 4
        var second = briefing("new")
        second.threadSeq = 8
        let shortcut = try #require(HomeUnread.shortcut(in: [second, deleted, first], items: []))
        #expect(shortcut.count == 2)
        #expect(shortcut.first == first)
        #expect(shortcut.request.itemId == "old")
        first.threadItemUnavailable = true
        #expect(!shortcut.request.stillAvailable(in: [first, second]))
    }

    @Test func readingOneMessageKeepsTheNextAndBackfilledMessagesReachable() throws {
        var first = briefing("first")
        first.threadSeq = 3
        var other = briefing("other")
        other.threadSeq = 22
        let initial = [other, first]
        let shortcut = try #require(HomeUnread.shortcut(in: initial, items: []))
        #expect(shortcut.count == 2)
        #expect(shortcut.request.briefingToMarkRead(in: initial) == first)
        let read = AgentBriefingChanges.Read(id: first.id, time: "seen").applying(to: initial)
        let next = try #require(HomeUnread.shortcut(in: read, items: []))
        #expect(next.count == 1 && next.first == other)
        var backfill = briefing("backfill")
        backfill.threadSeq = 2
        #expect(HomeUnread.shortcut(in: read + [backfill], items: [])?.first == backfill)
    }

    @Test func naturalReadingOnlyTargetsAvailableUnreadContentRows() {
        let items = [message("a", seq: 1), message("b", seq: 2), message("c", seq: 3)]
        let rows = HomeChatTimeline(items: items).firstRowIDs
        var hidden = briefing("c")
        hidden.threadItemUnavailable = true
        let targets = HomeUnread(
            briefings: [briefing("a"), briefing("b", read: true), hidden, briefing("missing")],
            items: items, firstRowIDs: rows
        ).targets
        #expect(targets.count == 1)
        #expect(targets[rows["a"] ?? ""] == ["brf_a"])
    }

    @Test func invalidDatesRemainReachableAfterValidOnes() {
        let invalid = briefing("invalid", at: "not-a-date")
        let valid = briefing("valid")
        #expect(HomeUnread.shortcut(in: [invalid, valid], items: [])?.first == valid)
        #expect(HomeUnread.shortcut(in: [invalid], items: [])?.first == invalid)
    }

    @Test func historyUsesEarlierPagesOnlyUntilTheRequestedItemIsFound() async throws {
        var requests: [Int] = []
        let history = try await HomeUnread.history(containing: "item-122") { after, before, limit in
            #expect(after == 0)
            requests.append(before ?? 0)
            let start = (before ?? 301) - limit
            return (start..<(start + limit)).map { message("item-\($0)", seq: $0) }
        }
        #expect(requests == [0, 201])
        #expect(history.contains { $0.itemId == "item-122" })
    }

    @Test func deletedMessageDoesNotImportAnUnrelatedHistoryWindow() async throws {
        var requests = 0
        let history = try await HomeUnread.history(containing: "deleted") { _, _, limit in
            requests += 1
            return (500..<(500 + limit)).map { message("item-\($0)", seq: $0) }
        }
        #expect(history.isEmpty)
        #expect(requests == 3)
    }

    @Test func backfillAndSendReceiptLeaveOnlyOneCopy() {
        func userItem(_ id: String, client: String, seq: Int) -> UserThreadItemDTO {
            UserThreadItemDTO(seq: seq, itemId: id, clientMessageId: client, role: "user", status: "completed",
                              bubbles: [], cards: [], attachments: [], createdAt: "2026-12-26T12:00:00Z")
        }
        let pending = userItem("pending_a", client: "a", seq: 4)
        let other = userItem("pending_b", client: "b", seq: 5)
        let receipt = userItem("a-ack", client: "a", seq: 4)
        let merged = HomeUnread.mergingItems([receipt, message("old", seq: 1), receipt], local: [pending, other])
        #expect(merged.map(\.itemId) == ["old", "a-ack", "pending_b"])
    }

    @Test func pendingReadsSurviveEarlierResponsesUntilConfirmed() {
        var changes = AgentBriefingChanges()
        let local = [briefing("first"), briefing("second"), briefing("third")]
        let first = changes.enqueue(.init(id: "brf_first", time: "a"), current: local)
        _ = changes.enqueue(.init(id: "brf_second", time: "b"), current: first)
        let afterRead = changes.finish(response: [briefing("first", read: true), briefing("second"), briefing("third")])
        #expect(afterRead.filter(\.isUnread) == [briefing("third")])
        let afterFailedRead = changes.finish(response: nil)
        #expect(afterFailedRead.filter(\.isUnread).map(\.id) == ["brf_second", "brf_third"])
    }
}

@MainActor
struct HomeChatTimelineTests {
    private func reply(
        _ id: String, seq: Int, text: [String], client: String? = nil, cards: [UserAgentCardDTO] = []
    ) -> UserThreadItemDTO {
        UserThreadItemDTO(
            seq: seq, itemId: id, clientMessageId: client, role: "assistant", status: "completed",
            bubbles: text.enumerated().map { index, value in
                UserAgentBubbleDTO(bubbleId: "saved_\(index)", text: value, emphasis: index == 0 ? "normal" : "muted")
            },
            cards: cards, attachments: [], createdAt: "2026-12-26T12:00:00Z"
        )
    }

    @Test func hidesOnlyTheOldStandaloneBrokerAlertIncludingItsTimestamp() {
        let card = UserAgentCardDTO.brokerageStatus(.init(
            cardId: "broker_1", status: "disconnected", title: "Broker", subtitle: "", actionLabel: "持仓",
            actionKind: "open_portfolio"
        ))
        func item(_ id: String, client: String? = nil, bubble: String = "b_1234") -> UserThreadItemDTO {
            .init(seq: 1, itemId: id, clientMessageId: client, role: "assistant", status: "completed",
                  bubbles: [.init(bubbleId: bubble, text: "连接已断开", emphasis: nil)],
                  cards: [card], attachments: [], createdAt: "2026-12-26T12:00:00Z")
        }
        let hidden = HomeChatTimeline(items: [item("legacy")])
        #expect(hidden.rows.isEmpty && hidden.firstRowIDs.isEmpty)
        #expect(hidden.arrivals(after: 0).isEmpty)
        let visible = HomeChatTimeline(items: [item("answer", client: "user-question"), item("risk", bubble: "pr_1")])
        #expect(visible.firstRowIDs["answer"] != nil && visible.firstRowIDs["risk"] != nil)
    }

    @Test func separatePushesAtTheSameInstantKeepTheirOwnBubblesAndScrollTargets() throws {
        let first = reply("a", seq: 1, text: ["**标题**", "说明"])
        let second = reply("b", seq: 2, text: ["第二条"])
        let timeline = HomeChatTimeline(items: [first, second])
        let messages = timeline.rows.filter(\.isAgentMessage)
        #expect(messages.count == 2)
        let row = try #require(messages.first)
        guard case let .agentMessage(_, paragraphs, reference) = row else { return }
        #expect(paragraphs == first.bubbles)
        #expect(reference?.itemId == first.itemId)
        #expect(reference?.text == "**标题**\n说明")
        #expect(timeline.firstRowIDs[first.id] == row.id)
        #expect(timeline.firstRowIDs[second.id] == messages.last?.id)
        #expect(timeline.firstRowIDs[first.id] != timeline.firstRowIDs[second.id])
    }

    @Test func streamingAndSavedParagraphsShareOneRowDespiteDifferentBubbleIds() throws {
        let live = ["第一段", "第二段"].map { UserAgentBubbleDTO(bubbleId: "live", text: $0, emphasis: nil) }
        let streaming = HomeChatTimeline(items: []).appendingTail(streamingKey: "turn", streamingBubbles: live)
        let saved = HomeChatTimeline(items: [reply("a", seq: 1, text: live.map(\.text), client: "turn")])
        let row = try #require(streaming.rows.first)
        #expect(streaming.rows.count == 1)
        #expect(row.isAgentMessage)
        #expect(row.id == saved.firstRowIDs["a"])
        guard case let .agentMessage(_, _, liveReference) = row,
              case let .agentMessage(_, _, savedReference) = saved.rows.last else {
            Issue.record("应当显示流式和最终回复")
            return
        }
        #expect(liveReference == nil)
        #expect(savedReference?.itemId == "a")
    }

    @Test func quotesDistinguishBothSidesOfOneTurnAfterBackfill() throws {
        let answer = reply("answer", seq: 2, text: ["第一段", "结论"], client: "same-turn")
        let question = UserThreadItemDTO(
            seq: 1, itemId: "question", clientMessageId: "same-turn", role: "user", status: "completed",
            bubbles: [.init(bubbleId: "q", text: "为什么？", emphasis: nil)],
            cards: [], attachments: [], createdAt: answer.createdAt
        )
        let promptJump = ConversationJump(quote: try #require(question.replyReference))
        let answerJump = ConversationJump(quote: try #require(answer.replyReference))
        let partial = HomeChatTimeline(items: [answer])
        #expect(partial.firstRowIDs[promptJump.itemId] == nil)
        let timeline = HomeChatTimeline(items: HomeUnread.mergingItems([question], local: [answer]))
        #expect(timeline.firstRowIDs[promptJump.itemId] == "user_same-turn")
        #expect(timeline.firstRowIDs[answerJump.itemId] == "agent_same-turn_0")
    }

    @Test func syncBeforeStreamCompletionDoesNotDuplicateBubblesOrCards() {
        let card = UserAgentCardDTO.reportLink(.init(
            cardId: "r", badge: "财报", title: "报告", summary: "", ticker: nil, publishedAt: nil, target: .portfolio
        ))
        let saved = reply("a", seq: 12, text: ["完整正文"], client: "turn", cards: [card])
        let history = HomeChatTimeline(items: [saved])
        let overlap = history.appendingTail(
            streamingKey: "turn", streamingBubbles: [.init(bubbleId: "live", text: "完整", emphasis: nil)],
            streamingCards: [card]
        )
        #expect(overlap.rows.map(\.id) == history.rows.map(\.id))
        #expect(overlap.firstRowIDs == history.firstRowIDs)
    }

    @Test func onlyNewProactiveMessagesCanMoveTheReadingPosition() {
        let items = [
            reply("backfill", seq: 1, text: ["历史"]),
            reply("first", seq: 10, text: ["新消息 1"]),
            reply("second", seq: 11, text: ["新消息 2"]),
            reply("chat", seq: 12, text: ["普通回答"], client: "turn")
        ]
        let history = HomeChatTimeline(items: items)
        #expect(history.arrivals(after: 9) == ["agent_first_0", "agent_second_0"])
        #expect(history.arrivals(after: 10).first == history.firstRowIDs["second"])
        #expect(history.arrivals(after: 11).isEmpty)
        #expect(history.arrivals(after: 12).isEmpty)
    }

    @Test func draftClearsOnlyAfterTheQueueAcceptsIt() throws {
        let draft = HomeChatDraft()
        let original = try #require(reply("original", seq: 1, text: ["原文"]).replyReference)
        draft.replyTo = original
        draft.text = "第一行\n第二行"
        draft.attachments = [.init(kind: "ticker", ticker: "EX", label: "示例")]
        let rejected = draft.submit { _, _, _ in false }
        #expect(!rejected)
        #expect(draft.replyTo == original)
        #expect(draft.text == "第一行\n第二行" && draft.attachments.count == 1)
        draft.text = String(repeating: "字", count: 6001)
        let invalid = draft.submit { _, _, _ in
            Issue.record("不应提交超限草稿")
            return true
        }
        #expect(!invalid && draft.validationError != nil)
        #expect(draft.text.count == 6001 && draft.attachments.count == 1)
        #expect(draft.replyTo == original)
    }

    @Test func quotingDoesNotSendAnEmptyQuestionOrReplaceTheDraft() throws {
        let draft = HomeChatDraft()
        let reference = try #require(reply("original", seq: 1, text: ["原文"]).replyReference)
        draft.replyTo = reference
        #expect(!draft.hasPayload)
        let empty = draft.submit { _, _, _ in
            Issue.record("单独的引用不能生成消息")
            return true
        }
        #expect(!empty && draft.replyTo == reference)
        draft.text = "  为什么？"
        draft.replyTo = nil
        #expect(draft.text == "  为什么？")
        draft.replyTo = reference
        let sent = draft.submit { question, _, quote in
            #expect(question == "为什么？")
            #expect(quote == reference)
            return true
        }
        #expect(sent && draft.replyTo == nil && !draft.hasPayload)
    }

    @Test func whitespaceHasNoBubbleAndCardsStayIndependent() {
        let card = UserAgentCardDTO.reportLink(.init(
            cardId: "r", badge: "财报", title: "报告", summary: "", ticker: nil, publishedAt: nil, target: .portfolio
        ))
        let timeline = HomeChatTimeline(items: [
            reply("empty", seq: 1, text: [" \n "]),
            reply("card", seq: 2, text: ["\t"], cards: [card]),
            reply("both", seq: 3, text: ["摘要"], cards: [card])
        ])
        #expect(timeline.firstRowIDs["empty"] == nil)
        #expect(timeline.rows.filter(\.isAgentMessage).count == 1)
        let cards = timeline.rows.filter { if case .agentCard = $0 { true } else { false } }
        #expect(cards.count == 2)
        #expect(timeline.firstRowIDs["card"] == cards.first?.id)
        #expect(timeline.firstRowIDs["both"] == timeline.rows.first(where: \.isAgentMessage)?.id)
        #expect(Set(timeline.rows.map(\.id)).count == timeline.rows.count)
    }
}

@MainActor
private final class PushTestAccount: PushAccount {
    var pushEmail: String? = "person@example.org"
    let suite = "push-test-\(UUID())"
    lazy var defaults = UserDefaults(suiteName: suite)!
    var allowed = true
    var legacyServer = false
    var fail = false
    var requests: [[PushTopic]] = []
    var installations: [String] = []
    var registrationCount = 0
    var unregisterCount = 0
    var revoked = false
    var cleared: [Set<PushTopic>] = []
    lazy var device = PushDevice(
        authorize: { [unowned self] in self.allowed },
        authorization: { [unowned self] in self.allowed ? .authorized : .denied },
        register: { [unowned self] in self.registrationCount += 1 },
        unregister: { [unowned self] in self.unregisterCount += 1 },
        clear: { [unowned self] _, topics in self.cleared.append(topics) }
    )
    lazy var settings = MacroPushSettings(defaults: defaults, device: device)

    func registerMacroPush(token: String, installationId: String, topics: [PushTopic]) async throws -> MacroPushReceipt {
        #expect(token == "01ab")
        requests.append(topics)
        installations.append(installationId)
        if fail { throw URLError(.notConnectedToInternet) }
        return MacroPushReceipt(ok: true, configured: true, accountTag: "owner", topics: legacyServer ? nil : topics)
    }

    func revokePush(installationId: String) async throws {
        if fail { throw URLError(.notConnectedToInternet) }
        revoked = true
    }

    func disableMacroPush() {
        settings.disable { [self] id in try await revokePush(installationId: id) }
    }

    func receiveToken() async {
        await settings.register(deviceToken: Data([1, 171]), account: self)?.value
    }
}

@MainActor
struct HomePushSettingsTests {
    @Test func offlineUnsubscribeRetriesAfterRelaunchForSameOwnerOnly() async {
        let account = PushTestAccount()
        defer { account.defaults.removePersistentDomain(forName: account.suite) }
        await account.settings.set(.macroSignal, enabled: true, account: account)
        await account.receiveToken()
        account.fail = true
        await account.settings.set(.macroSignal, enabled: false, account: account)
        await account.settings.refresh(account: account)
        #expect(!account.revoked && !account.settings.enabled && account.settings.error != nil)
        account.settings = MacroPushSettings(defaults: account.defaults, device: account.device)
        account.fail = false
        account.pushEmail = "another@example.org"
        await account.settings.refresh(account: account)
        #expect(!account.revoked)
        account.pushEmail = "person@example.org"
        await account.settings.refresh(account: account)
        #expect(account.revoked && !account.settings.enabled)
    }

    private func route(_ kind: String, _ thread: String, _ tag: String = "owner") -> MacroPushRoute? {
        MacroPushRoute(["kind": kind, "threadItemId": thread, "briefingId": "brf_1", "accountTag": tag])
    }

    @Test func routesAreBoundToTheirTopicAndRequireIdentifiers() throws {
        let news = try #require(route("portfolio_news", "news_a-1"))
        let macro = try #require(route("macro_signal", "msg_1"))
        #expect(news.isPortfolioNews && !macro.isPortfolioNews)
        #expect(route("portfolio_news", "msg_1") == nil)
        #expect(route("portfolio_news", "news_") == nil)
        #expect(route("portfolio_news", "news_../file") == nil)
        #expect(route("macro_signal", "news_a-1") == nil)
        #expect(route("other", "msg_1") == nil)
        #expect(route("portfolio_news", "news_1", " ") == nil)
    }

    @Test func oneDeviceKeepsIndependentPushTopicsAndRejectsUnrelatedRoutes() async throws {
        let account = PushTestAccount()
        defer { account.defaults.removePersistentDomain(forName: account.suite) }
        let settings = account.settings
        let news = try #require(route("portfolio_news", "news_1"))
        let macro = try #require(route("macro_signal", "msg_1"))
        let wrong = try #require(route("portfolio_news", "news_1", "different"))
        #expect(!settings.enabled)
        #expect(settings.status == nil)
        await settings.set(.portfolioNews, enabled: true, account: account)
        #expect(!settings.accepts(news, account: account))
        await account.receiveToken()
        #expect(settings.accepts(news, account: account))
        #expect(settings.status == nil)
        #expect(!settings.accepts(macro, account: account))
        #expect(!settings.accepts(wrong, account: account))
        await settings.set(.macroSignal, enabled: true, account: account)
        await settings.set(.portfolioNews, enabled: false, account: account)
        #expect(account.requests == [[.portfolioNews], [.macroSignal, .portfolioNews], [.macroSignal]])
        #expect(Set(account.installations).count == 1)
        #expect(account.registrationCount == 1 && account.unregisterCount == 0)
        #expect(account.cleared == [[.portfolioNews]])
        #expect(settings.enabled && settings.accepts(macro, account: account))
        #expect(!settings.accepts(news, account: account))
        account.pushEmail = "someone@example.org"
        #expect(!settings.accepts(macro, account: account))
        await settings.refresh(account: account)
        #expect(!settings.enabled && account.unregisterCount == 1)
    }

    @Test func existingMacroPreferenceStaysMacroOnlyAndRetainsItsInstallation() async throws {
        let account = PushTestAccount()
        defer { account.defaults.removePersistentDomain(forName: account.suite) }
        await account.settings.set(.macroSignal, enabled: true, account: account)
        await account.receiveToken()
        let key = "spontra.macroPush.subscription"
        let data = try #require(account.defaults.data(forKey: key))
        var legacy = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        legacy.removeValue(forKey: "topics")
        legacy.removeValue(forKey: "confirmed")
        account.defaults.set(try JSONSerialization.data(withJSONObject: legacy), forKey: key)
        account.settings = MacroPushSettings(defaults: account.defaults, device: account.device)
        #expect(account.settings.isEnabled(.macroSignal))
        #expect(!account.settings.isEnabled(.portfolioNews))
        account.legacyServer = true
        await account.settings.set(.portfolioNews, enabled: true, account: account)
        await account.receiveToken()
        #expect(account.settings.isEnabled(.macroSignal))
        #expect(!account.settings.isEnabled(.portfolioNews))
        #expect(account.settings.error != nil)
        #expect(account.installations.first == account.installations.last)
        #expect(account.unregisterCount == 0)
    }

    @Test func deniedPermissionAndRegistrationChangesDoNotRestoreAnUnselectedTopic() async throws {
        let account = PushTestAccount()
        defer { account.defaults.removePersistentDomain(forName: account.suite) }
        let settings = account.settings
        account.allowed = false
        await settings.set(.portfolioNews, enabled: true, account: account)
        #expect(settings.denied && !settings.enabled && account.registrationCount == 0)
        #expect(settings.status != nil)
        account.allowed = true
        await settings.set(.macroSignal, enabled: true, account: account)
        await settings.set(.portfolioNews, enabled: true, account: account)
        await settings.set(.macroSignal, enabled: false, account: account)
        account.fail = true
        await account.receiveToken()
        #expect(settings.error != nil && account.requests == [[.portfolioNews]])
        #expect(settings.status == settings.error)
        account.fail = false
        await settings.retry(account: account)
        #expect(settings.error == nil && account.requests == [[.portfolioNews], [.portfolioNews]])
        await settings.set(.portfolioNews, enabled: false, account: account)
        await account.receiveToken()
        #expect(account.requests.count == 2 && !settings.enabled && account.unregisterCount == 1)
        for _ in 0..<100 where !account.revoked { await Task.yield() }
        #expect(account.revoked)
    }
}
