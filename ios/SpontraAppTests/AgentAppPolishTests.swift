import Foundation
import SwiftUI
import Testing
import UIKit
@testable import Spontra

@MainActor
struct AgentAppPolishTests {
    @Test func revokedPortfolioRemovesPrivateStateButPreservesIndependentDraft() {
        let store = SpontraStore()
        store.portfolioDashboard = PortfolioPreviewFixtures.populated
        store.portfolioETag = "stale"
        store.agentHasPortfolioAccess = true
        store.homeChatDraft.text = "保留"
        store.homeChatDraft.attachments = [.init(kind: "portfolio_snapshot", ticker: nil, label: "快照")]
        let quote = UserChatReplyDTO(itemId: "news_private", role: "assistant", text: "secret")
        store.homeChatDraft.replyTo = quote
        store.agentItems = ["news_private", "public"].enumerated().map { i, id in
            UserThreadItemDTO(seq: i, itemId: id, clientMessageId: nil, role: "assistant", status: "completed",
                              bubbles: [], cards: [], attachments: [], createdAt: "now", replyTo: quote)
        }
        let token = store.portfolioRequestToken
        store.revokePortfolioAccess()
        #expect(store.portfolioDenied && !store.agentHasPortfolioAccess)
        #expect(store.portfolioDashboard == nil && store.portfolioETag == nil)
        #expect(store.portfolioRequestToken != token)
        #expect(store.agentItems.map(\.itemId) == ["public"])
        #expect(store.agentItems.first?.replyTo == nil)
        #expect(store.homeChatDraft.text == "保留" && store.homeChatDraft.replyTo == nil)
        #expect(store.homeChatDraft.attachments.isEmpty)
    }

    @Test func incrementalHistoryMatchesFullProjection() {
        let items = (0..<100).map { index in
            UserThreadItemDTO(seq: index, itemId: "item_\(index)", clientMessageId: nil,
                              role: "assistant", status: "completed",
                              bubbles: [.init(bubbleId: "b", text: "消息", emphasis: nil)],
                              cards: [], attachments: [],
                              createdAt: index < 90 ? "2026-12-01T10:00:00Z" : "2026-12-01T11:00:00Z")
        }
        let full = HomeChatTimeline(items: items)
        let prefix = HomeChatTimeline(items: Array(items.prefix(89)))
        let incremental = HomeChatTimeline(items: Array(items.dropFirst(89)), extending: prefix)
        #expect(full.rows.map(\.id) == incremental.rows.map(\.id))
        #expect(full.firstRowIDs == incremental.firstRowIDs)
        #expect(full.arrivals(after: 85) == incremental.arrivals(after: 85))
    }

    @Test func progressFollowsTheForegroundMessageAndReturnsToBackgroundResearch() throws {
        let store = SpontraStore()
        #expect(store.agentActivity == nil)
        store.pendingResearchCount = 1
        #expect(store.agentActivity == .research(1))
        store.agentSendQueue.enqueue(.init(text: "分析持仓", attachments: [], createdAt: "now"))
        let next = store.agentSendQueue.startNext()
        let attempt = try #require(next)
        store.isAgentStreaming = true
        let guardEvent = Data(#"{"toolName":"financial_guard","label":"内部核验","status":"running"}"#.utf8)
        store.agentActivities[attempt.token] = try JSONDecoder().decode(UserToolStepDTO.self, from: guardEvent).activity
        #expect(store.agentActivity?.title == "Spontra")
        store.agentActivities[attempt.token] = UserToolStepDTO(toolName: "get_portfolio_snapshot", label: "", status: "running").activity
        store.agentActivities[UUID()] = .thinking
        #expect(store.agentActivity?.title == "核对持仓")
        #expect(HomeChatTimeline(items: []).appendingTail(streamingKey: "turn").rows.isEmpty)
        store.agentSendQueue.finish(attempt.token)
        #expect(store.agentActivity == .research(1))
        store.clearAgentState()
        #expect(store.agentActivity == nil)
    }

    @Test func draftCharacterCounterThresholdsAndAttachmentDeduplication() {
        let draft = HomeChatDraft()
        let nvda = UserChatAttachmentDTO(kind: "ticker", ticker: "NVDA", label: "NVDA")
        let macro = UserChatAttachmentDTO(kind: "macro_monitor", ticker: nil, label: "当前宏观市场状态")

        draft.append(nvda)
        draft.append(nvda)
        draft.append(macro)
        #expect(draft.attachments.count == 2)
        #expect(draft.hasPayload)
        #expect(!draft.hasText)
        draft.text = "  \n\t"
        #expect(!draft.hasText)
        draft.text = "  你好 "
        #expect(draft.hasText)

        draft.text = String(repeating: "a", count: 4_499)
        #expect(!draft.showsCharacterCounter)
        #expect(!draft.isOverCharacterLimit)

        draft.text = String(repeating: "a", count: 4_500)
        #expect(draft.showsCharacterCounter)
        #expect(!draft.isOverCharacterLimit)

        draft.text = String(repeating: "a", count: 6_001)
        #expect(draft.showsCharacterCounter)
        #expect(draft.isOverCharacterLimit)
    }

    @Test func suggestionsRespectDraftQuoteAndAttachments() throws {
        let draft = HomeChatDraft()
        let original = UserChatAttachmentDTO(kind: "ticker", ticker: "MSFT", label: "MSFT")
        let proposal = UserChatAttachmentDTO(kind: "ticker", ticker: "NVDA", label: "NVDA")
        draft.text = "原来的问题"
        draft.append(original)
        draft.replyTo = UserChatReplyDTO(itemId: "origin", role: "assistant", text: "原文")
        draft.suggest("新问题", attachments: [proposal])
        #expect(draft.text == "原来的问题" && draft.attachments == [original])
        #expect(draft.replyTo?.itemId == "origin")
        draft.replace(with: try #require(draft.pendingSuggestion))
        #expect(draft.text == "新问题" && draft.attachments == [proposal])
        #expect(draft.replyTo == nil && draft.pendingSuggestion == nil)
        draft.suggest("新问题", attachments: [proposal])
        #expect(draft.pendingSuggestion == nil)
    }

    @Test func askAgentRoutesSignedOutUsersToProfileAndClearsModals() {
        let store = SpontraStore()
        store.activeDestination = .portfolio
        store.isMenuOpen = true
        store.homeSheet = .scheduledTasks
        store.activeResearchPublicationId = "pub_1"

        store.askAgent(
            prompt: "解读当前美债利差",
            attachments: [.init(kind: "macro_monitor", ticker: nil, label: "当前宏观市场状态")]
        )

        #expect(store.activeDestination == .home)
        #expect(!store.isMenuOpen)
        #expect(store.homeSheet == nil)
        #expect(store.activeResearchPublicationId == nil)
        if !store.account.isSignedIn {
            #expect(store.companyLookupSheet == .profile)
        } else {
            #expect(store.homeChatDraft.text == "解读当前美债利差")
            #expect(store.homeChatDraft.attachments.count == 1)
            #expect(store.shouldFocusHomeComposer)
        }
    }

    @Test func macroAlertsRemainInChatWithoutAStandaloneWorkspacePage() throws {
        #expect(WorkspaceDestination(rawValue: "macro") == nil)
        let json = """
        {"briefingId":"alert","category":"macro_signal","severity":"high","title":"利差","summary":"利差变化",
         "target":{"kind":"macro_stage","seriesId":"curve","focusTab":"yield_curve","signalId":"signal"},
         "threadItemId":"msg_curve","createdAt":"2026-12-29T09:00:00Z"}
        """
        let alert = try JSONDecoder().decode(UserBriefingItemDTO.self, from: Data(json.utf8))
        #expect(!alert.target.hasDetailDestination)
        #expect(alert.analysisTopic == .macroSignal)
        #expect(alert.conversationItemId == "msg_curve")
        #expect(UserBriefingTargetDTO.portfolio.hasDetailDestination)
        #expect(UserBriefingTargetDTO.companyStream(ticker: "TEST").hasDetailDestination)
        let store = SpontraStore()
        store.openBriefingTarget(alert.target)
        #expect(store.activeDestination == .home)
        #expect(store.companyLookupSheet == nil)
        #expect(store.requestedConversationJump == nil)
    }

    @Test func clearAgentStateResetsPersistentDraftAndFocusFlag() {
        let store = SpontraStore()
        store.homeChatDraft.replyTo = .init(itemId: "old-message", role: "assistant", text: "原文")
        store.homeChatDraft.text = "未发送草稿"
        store.homeChatDraft.append(.init(kind: "ticker", ticker: "AAPL", label: "AAPL"))
        store.shouldFocusHomeComposer = true
        store.agentScheduledTasks = []
        store.agentTaskSyncFailed = true
        store.homeSheet = .scheduledTasks

        store.clearAgentState()

        #expect(store.homeChatDraft.replyTo == nil)
        #expect(store.homeChatDraft.text.isEmpty)
        #expect(store.homeChatDraft.attachments.isEmpty)
        #expect(!store.shouldFocusHomeComposer)
        #expect(store.homeSheet == nil)
        #expect(store.agentScheduledTasks == nil)
        #expect(!store.agentTaskSyncFailed)
    }

    @Test func jumpToBottomButtonOnlyAppearsWhenScrolledFarAboveBottom() {
        func geometry(gap: CGFloat) -> ScrollGeometry {
            let height: CGFloat = 600
            let content: CGFloat = 1400
            let topInset: CGFloat = 100
            let offset = (content - height) - topInset - gap
            return ScrollGeometry(
                contentOffset: CGPoint(x: 0, y: offset),
                contentSize: CGSize(width: 400, height: content),
                contentInsets: EdgeInsets(top: topInset, leading: 0, bottom: 0, trailing: 0),
                containerSize: CGSize(width: 400, height: height)
            )
        }

        let scroll = HomeChatScroll()
        #expect(!scroll.showsJumpToBottom)

        scroll.phaseChanged(from: .idle, to: .interacting, geometry: geometry(gap: 0))
        scroll.phaseChanged(from: .interacting, to: .idle, geometry: geometry(gap: 100))
        #expect(!scroll.showsJumpToBottom)

        scroll.phaseChanged(from: .idle, to: .interacting, geometry: geometry(gap: 100))
        scroll.phaseChanged(from: .interacting, to: .idle, geometry: geometry(gap: 260))
        #expect(scroll.showsJumpToBottom)

        scroll.phaseChanged(from: .idle, to: .interacting, geometry: geometry(gap: 260))
        scroll.phaseChanged(from: .interacting, to: .idle, geometry: geometry(gap: 12))
        #expect(!scroll.showsJumpToBottom)
    }

    @Test func markdownParserSanitizesLinksAndCacheReusesBlocks() {
        let markdown = """
        # 标题

        ## 核心结论

        参考 [官网](https://businessview.info) 与 [不安全链接](javascript:alert(1)) 以及 [明文](http://example.com)。

        | 指标 | 数值 |
        | --- | ---: |
        | 营收 | $100B |
        """
        let pub = ResearchPublicationDetailDTO(
            publicationId: "pub_test_cache",
            subjectKey: "business:NVDA",
            skillId: "business",
            ticker: "NVDA",
            accessionNumber: nil,
            versionNumber: 1,
            runId: "run_1",
            title: "测试报告",
            summary: "摘要",
            dataAsOf: "2026-12-27",
            publishedAt: "2026-12-27",
            isCurrent: true,
            bodyMarkdown: markdown,
            contentSha256: "sha_cache_1",
            availableVersions: [],
            aiDisclaimer: "AI 提示",
            valuationView: nil
        )

        let first = MarkdownBlockCache.shared.blocks(for: pub)
        let second = MarkdownBlockCache.shared.blocks(for: pub)
        #expect(first.map(\.id) == second.map(\.id))
        #expect(first.contains { if case .heading(_, 2, "核心结论") = $0 { true } else { false } })
        #expect(first.contains { if case .table(_, let headers, _, let rows) = $0 { headers.count == 2 && rows.count == 1 } else { false } })

        let sanitized = MarkdownBlockParser.safeInlineAttributed("见 [安全](https://sec.gov) 和 [拦截](http://sec.gov)")
        let links = sanitized.runs.compactMap(\.link)
        #expect(links.count == 1)
        #expect(links.first?.scheme == "https")
    }

    @Test func portfolioScopeLabelsAreLocalizedInChinese() {
        #expect(PortfolioStageView.scopeLabel("balances") == "余额")
        #expect(PortfolioStageView.scopeLabel("positions") == "持仓")
        #expect(PortfolioStageView.scopeLabel("orders") == "订单")
        #expect(PortfolioStageView.scopeLabel("transactions") == "流水")
        #expect(PortfolioStageView.scopeLabel("accounts") == "账户")
        #expect(PortfolioStageView.scopeLabel("custom_scope") == "custom_scope")
    }

    #if DEBUG
    @Test(arguments: [false, true])
    func idleSidebarLooksTheSameAfterNavigation(isDocked: Bool) throws {
        let store = SpontraStore()
        store.debugPortfolioDashboard = PortfolioPreviewFixtures.populated
        store.sidebarListSelection = .holdings
        store.selectedTicker = "NVDA"

        func render(_ destination: WorkspaceDestination) throws -> Data {
            store.activeDestination = destination
            let host = UIHostingController(rootView: WorkspaceSidebar(isDocked: isDocked).environment(store))
            let view = try #require(host.view)
            view.frame = CGRect(x: 0, y: 0, width: isDocked ? 280 : 390, height: 720)
            view.layoutIfNeeded()
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            format.preferredRange = .standard
            let image = UIGraphicsImageRenderer(bounds: view.bounds, format: format).image { _ in
                view.drawHierarchy(in: view.bounds, afterScreenUpdates: true)
            }
            let bitmap = try #require(image.cgImage)
            let bytes = try #require(bitmap.dataProvider?.data) as Data
            // Raster row padding is not part of the rendered sidebar.
            let rowSize = bitmap.width * bitmap.bitsPerPixel / 8
            var pixels = Data(capacity: rowSize * bitmap.height)
            for y in 0..<bitmap.height {
                let offset = y * bitmap.bytesPerRow
                pixels.append(bytes[offset..<(offset + rowSize)])
            }
            return pixels
        }

        let home = try render(.home)
        let repeatHome = try render(.home)
        func matchesHome(_ destination: WorkspaceDestination) throws -> Bool {
            let pixels = try render(destination)
            guard home.count == pixels.count, repeatHome.count == pixels.count else { return false }
            // SE 上相同的 Canvas 连续绘制会在刻度边缘交替出现两种抗锯齿结果。
            // 只在基准图自身变化的位置接受第二次采样，仍限制每个通道的最大偏差。
            return home.indices.allSatisfy { i in
                let delta = abs(Int(home[i]) - Int(pixels[i]))
                if delta <= 1 { return true }
                return delta <= 3 && home[i] != repeatHome[i]
                    && abs(Int(repeatHome[i]) - Int(pixels[i])) <= 1
            }
        }

        #expect(try matchesHome(.portfolio))
        #expect(try matchesHome(.company))
        store.selectedTicker = "ORCL"
        #expect(try matchesHome(.company))

        // 换列表应改变画面，防止空白截图让检查误通过。
        store.sidebarListSelection = .watchlist
        #expect(try !matchesHome(.company))
    }
    #endif

    @Test func adaptiveDesignTokensResolveDistinctLightAndDarkAppearances() {
        let lightTraits = UITraitCollection(userInterfaceStyle: .light)
        let darkTraits = UITraitCollection(userInterfaceStyle: .dark)

        let lightScrim = UIColor(DesignTokens.Colors.sidebarReadingTint).resolvedColor(with: lightTraits)
        let darkScrim = UIColor(DesignTokens.Colors.sidebarReadingTint).resolvedColor(with: darkTraits)
        #expect(lightScrim != darkScrim)

        var lightAlpha: CGFloat = 0
        lightScrim.getRed(nil, green: nil, blue: nil, alpha: &lightAlpha)
        #expect(lightAlpha >= 0.80)

        let lightMaLong = UIColor(DesignTokens.Colors.chartMaLong).resolvedColor(with: lightTraits)
        let darkMaLong = UIColor(DesignTokens.Colors.chartMaLong).resolvedColor(with: darkTraits)
        #expect(lightMaLong != darkMaLong)

        let lightTabIndicator = UIColor(DesignTokens.Colors.sidebarTabIndicator).resolvedColor(with: lightTraits)
        let darkTabIndicator = UIColor(DesignTokens.Colors.sidebarTabIndicator).resolvedColor(with: darkTraits)
        #expect(lightTabIndicator != darkTabIndicator)

        let lightMeterFill = UIColor(DesignTokens.Colors.sidebarMeterFill).resolvedColor(with: lightTraits)
        let darkMeterFill = UIColor(DesignTokens.Colors.sidebarMeterFill).resolvedColor(with: darkTraits)
        #expect(lightMeterFill != darkMeterFill)
    }

    @Test func swipeToReplyEvaluatesThresholdsAndRejectsVerticalOrDrawerSwipes() {
        let jitter = ChatReplySwipe.evaluate(translation: CGSize(width: -8, height: 0), reduceMotion: false)
        #expect(!jitter.isActive && !jitter.isTriggered && jitter.progress == 0 && jitter.visualOffset == 0)

        let partial = ChatReplySwipe.evaluate(translation: CGSize(width: -34, height: 4), reduceMotion: false)
        #expect(partial.isActive && !partial.isTriggered)
        #expect(partial.progress == 0.5)
        #expect(partial.visualOffset == -34)

        let triggered = ChatReplySwipe.evaluate(translation: CGSize(width: -64, height: 6), reduceMotion: false)
        #expect(triggered.isActive && triggered.isTriggered && triggered.progress == 1)
        #expect(triggered.visualOffset < -ChatReplySwipe.triggerThreshold)
        #expect(triggered.visualOffset >= -ChatReplySwipe.maxVisualOffset)

        let clamped = ChatReplySwipe.evaluate(translation: CGSize(width: -240, height: 0), reduceMotion: false)
        #expect(clamped.isTriggered && clamped.visualOffset == -ChatReplySwipe.maxVisualOffset)

        // Vertical scrolls must never begin or activate swipe-to-reply.
        #expect(!ChatReplySwipe.shouldBegin(velocity: CGSize(width: -40, height: 220), startLocationX: 180))
        let verticalScroll = ChatReplySwipe.evaluate(translation: CGSize(width: -24, height: 48), reduceMotion: false)
        #expect(!verticalScroll.isActive && !verticalScroll.isTriggered && verticalScroll.visualOffset == 0)

        // Leading-edge rightward drawer swipes must never trigger swipe-to-reply.
        #expect(!ChatReplySwipe.shouldBegin(velocity: CGSize(width: 280, height: 10), startLocationX: 16))
        let drawerSwipe = ChatReplySwipe.evaluate(
            translation: CGSize(width: 72, height: 4),
            startLocationX: 16,
            reduceMotion: false
        )
        #expect(!drawerSwipe.isActive && !drawerSwipe.isTriggered && drawerSwipe.visualOffset == 0)

        // Clear leftward velocity away from vertical scrolling should begin.
        #expect(ChatReplySwipe.shouldBegin(velocity: CGSize(width: -240, height: 20), startLocationX: 180))
    }

    @Test func swipeToReplySuppressesOffsetWhenReduceMotionIsEnabled() {
        let partial = ChatReplySwipe.evaluate(translation: CGSize(width: -34, height: 0), reduceMotion: true)
        #expect(partial.isActive && !partial.isTriggered)
        #expect(partial.progress == 0.5)
        #expect(partial.visualOffset == 0)

        let triggered = ChatReplySwipe.evaluate(translation: CGSize(width: -64, height: 0), reduceMotion: true)
        #expect(triggered.isActive && triggered.isTriggered)
        #expect(triggered.progress == 1)
        #expect(triggered.visualOffset == 0)
    }

    @Test func copyToastUpdatesActiveToastForUserAndAgentMessages() {
        let store = SpontraStore()
        #expect(store.activeToast == nil)

        store.showToast("已复制消息")
        #expect(store.activeToast?.message == "已复制消息")
        #expect(store.activeToast?.icon == "checkmark.circle.fill")
        let userToastID = store.activeToast?.id

        store.showToast("已复制 Spontra 回复")
        #expect(store.activeToast?.message == "已复制 Spontra 回复")
        #expect(store.activeToast?.icon == "checkmark.circle.fill")
        #expect(store.activeToast?.id != userToastID)
    }
}
