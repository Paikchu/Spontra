import Foundation
import SwiftUI

@MainActor
struct HomeUnread {
    let targets: [String: [String]]
    let shortcut: Shortcut?

    init(briefings: [UserBriefingItemDTO], items: [UserThreadItemDTO], firstRowIDs: [String: String]) {
        let pending = Self.candidates(briefings, items: items)
        var rows: [String: [String]] = [:]
        for candidate in pending {
            guard let row = firstRowIDs[candidate.id] else { continue }
            rows[row, default: []].append(candidate.briefing.id)
        }
        targets = rows
        shortcut = Self.firstShortcut(pending)
    }

    struct Shortcut {
        let first: UserBriefingItemDTO
        let count: Int
        let request: ConversationJump
    }

    private struct Candidate {
        let briefing: UserBriefingItemDTO
        let id: String
        let seq: Int?
    }

    private static func candidates(_ briefings: [UserBriefingItemDTO], items: [UserThreadItemDTO]) -> [Candidate] {
        guard briefings.contains(where: { $0.isUnread && $0.dismissedAt == nil }) else { return [] }
        let byID = Dictionary(items.map { ($0.itemId, $0) }, uniquingKeysWith: { _, last in last })
        return briefings.compactMap { briefing in
            guard briefing.isUnread, briefing.dismissedAt == nil,
                  let id = briefing.conversationItemId, briefing.threadItemUnavailable != true,
                  !briefing.isBrokerDisconnectionNotice else { return nil }
            let item = byID[id]
            guard !briefing.isUnrelatedWelcome(item), item?.isBrokerDisconnectionNotice != true else { return nil }
            return Candidate(briefing: briefing, id: id, seq: briefing.threadSeq ?? item?.seq)
        }
    }

    static func shortcut(in briefings: [UserBriefingItemDTO], items: [UserThreadItemDTO]) -> Shortcut? {
        firstShortcut(candidates(briefings, items: items))
    }

    private static func firstShortcut(_ candidates: [Candidate]) -> Shortcut? {
        // 对话按消息序号排列。旧版简报缺序号且正文尚未载入时，统一按时间比较。
        let useDates = candidates.contains { $0.seq == nil }
        let first = candidates.min { a, b in
            if useDates {
                let lhs = FinanceFormat.parseISO(a.briefing.createdAt) ?? .distantFuture
                let rhs = FinanceFormat.parseISO(b.briefing.createdAt) ?? .distantFuture
                if lhs != rhs { return lhs < rhs }
            }
            return (a.seq ?? 0, a.briefing.id) < (b.seq ?? 0, b.briefing.id)
        }
        guard let first else { return nil }
        let request = ConversationJump(itemId: first.id, briefingId: first.briefing.id)
        return Shortcut(first: first.briefing, count: candidates.count, request: request)
    }

    // 从最新窗口往前查找。旧服务端忽略 beforeSeq 时退回 afterSeq，并用严格递减的边界防止重复翻页。
    static func history(
        containing itemId: String,
        fetch: (_ afterSeq: Int, _ beforeSeq: Int?, _ limit: Int) async throws -> [UserThreadItemDTO]
    ) async throws -> [UserThreadItemDTO] {
        let limit = 100
        var before: Int?
        var legacy = false
        var history: [UserThreadItemDTO] = []
        while true {
            try Task.checkCancellation()
            var page: [UserThreadItemDTO]
            if let before, legacy {
                guard before > 2 else { return [] }
                page = try await fetch(max(1, before - limit - 1), nil, limit)
            } else {
                page = try await fetch(0, before, limit)
                if let before, let last = page.last, last.seq >= before {
                    legacy = true
                    continue
                }
            }
            try Task.checkCancellation()
            let older = page.prefix { item in before.map { item.seq < $0 } ?? true }
            guard let first = older.first else { return [] }
            history.append(contentsOf: older)
            if older.contains(where: { $0.itemId == itemId }) { return history }
            guard first.seq > 1, page.count == limit else { return [] }
            before = first.seq
        }
    }

    // 补页可能抢在发送回执前到达。与增量同步一样，正式消息和本地占位只能留一条。
    static func mergingItems(_ incoming: [UserThreadItemDTO], local: [UserThreadItemDTO]) -> [UserThreadItemDTO] {
        var byId = Dictionary(local.map { ($0.itemId, $0) }, uniquingKeysWith: { _, last in last })
        for item in incoming {
            if item.isUser, let clientId = item.clientMessageId, !clientId.isEmpty {
                byId.removeValue(forKey: "pending_\(clientId)")
            }
            byId[item.itemId] = item
        }
        return byId.values.sorted {
            $0.seq != $1.seq ? $0.seq < $1.seq : $0.createdAt < $1.createdAt
        }
    }
}

struct ConversationJump: Equatable {
    let itemId: String
    let briefingId: String?
    let notification: BriefingAnalysisRoute?
    private(set) var isQuote = false

    init(itemId: String, briefingId: String? = nil) {
        self.itemId = itemId
        self.briefingId = briefingId
        self.notification = nil
    }

    init?(notification news: BriefingAnalysisRoute) {
        guard news.topic == .portfolioNews, news.threadItemId.hasPrefix("news_") else { return nil }
        self.itemId = news.threadItemId
        self.briefingId = news.briefingId
        self.notification = news
    }

    init(quote: UserChatReplyDTO) {
        self.init(itemId: quote.itemId)
        isQuote = true
    }

    func briefingToMarkRead(in unread: [UserBriefingItemDTO]) -> UserBriefingItemDTO? {
        guard !isQuote, notification == nil else { return nil }
        return unread.first {
            $0.conversationItemId == itemId && (briefingId == nil || $0.id == briefingId)
        }
    }

    func stillAvailable(in briefings: [UserBriefingItemDTO]) -> Bool {
        // A notification can point outside the latest page, or to an already-read message.
        guard notification == nil, let briefingId else { return true }
        return briefings.contains {
            $0.id == briefingId && $0.isUnread && $0.dismissedAt == nil && $0.conversationItemId == itemId
                && $0.threadItemUnavailable != true
        }
    }
}

struct BriefingAnalysisRoute: Identifiable, Equatable {
    let id = UUID()
    let topic: PushTopic
    let threadItemId: String
    let briefingId: String
    let generation: Int
    let owner: String

    var title: String {
        switch topic {
        case .portfolioNews: "持仓新闻分析"
        case .companionAlerts: "伴投提醒"
        case .macroSignal: "宏观分析"
        }
    }

    func isCurrent(activeID: UUID?, sessionGeneration: Int, accountOwner: String?) -> Bool {
        id == activeID && generation == sessionGeneration && owner == accountOwner
    }

    func matches(_ item: UserThreadItemDTO) -> Bool {
        guard item.itemId == threadItemId, item.role == "assistant", item.status == "completed" else { return false }
        switch topic {
        case .macroSignal:
            return !threadItemId.hasPrefix("news_") && !threadItemId.hasPrefix("cmp_") && !item.macroCards.isEmpty
        case .companionAlerts:
            return threadItemId.hasPrefix("cmp_") && !item.bubbles.isEmpty
        case .portfolioNews:
            let sections = ["fact", "impact", "sources"].map { "\(threadItemId)_\($0)" }
            // The server keeps the impact bubble ID even when analysis is unavailable.
            return threadItemId.hasPrefix("news_") && item.cards.isEmpty &&
                item.bubbles.map(\.bubbleId) == sections &&
                item.bubbles.first?.text.trimmedNonEmpty != nil &&
                item.bubbles.last?.text.trimmedNonEmpty != nil
        }
    }

    func canMarkRead(_ briefing: UserBriefingItemDTO?) -> Bool {
        // Exact lookup can finish before the recent briefings window loads on cold launch.
        guard let briefing else { return true }
        return briefing.id == briefingId && briefing.isUnread && briefing.dismissedAt == nil &&
            briefing.conversationItemId == threadItemId && briefing.analysisTopic == topic
    }
}

extension SpontraStore {
    func clearAgentState() {
        resetAgentOutbox()
        homeChatDraft = HomeChatDraft()
        shouldFocusHomeComposer = false
        restoredAgentOutboxOwner = nil
        activeOperationId = nil
        agentSyncToken = nil
        inFlightAgentSyncTask?.cancel()
        inFlightAgentSyncTask = nil
        isLoadingAgentState = false
        isAgentStreaming = false
        streamingBubbles = []
        streamingCards = []
        guardrailCardDecisions = [:]
        streamingClientMessageId = nil
        agentItems = []
        agentBriefings = []
        failedAutomaticReads.removeAll()
        briefingWriter?.cancel()
        briefingWriter = nil
        briefingChanges = AgentBriefingChanges()
        requestedConversationJump = nil
        briefingAnalysis = nil
        privateResearch = nil
        lastPrivateReport = nil
        homeSheet = nil
        agentGuardrails = []
        agentScheduledTasks = nil
        agentTaskSyncFailed = false
        agentLastSeq = 0
        agentHasPortfolioAccess = false
        agentError = nil
        privateCache.remove(forKey: Self.agentStateCacheKey)
    }

    func removeRestrictedNews() {
        if requestedConversationJump?.itemId.hasPrefix("news_") == true { requestedConversationJump = nil }
        if briefingAnalysis?.topic == .portfolioNews { briefingAnalysis = nil }
        if homeChatDraft.replyTo?.requiresPortfolioAccess == true { homeChatDraft.replyTo = nil }
        homeChatDraft.attachments.removeAll(where: \.requiresPortfolio)
        if homeChatDraft.pendingSuggestion?.attachments.contains(where: \.requiresPortfolio) == true {
            homeChatDraft.pendingSuggestion = nil
        }
        agentItems = agentItems.compactMap(\.withoutPortfolioNews)
        agentBriefings.removeAll { $0.conversationItemId?.hasPrefix("news_") == true }
        agentSendQueue.removeRestrictedContext()
        persistAgentOutbox()
        persistAgentStateToDisk()
    }

    func persistAgentStateToDisk() {
        guard account.isSignedIn, let owner = normalizedAccountOwner else { return }
        #if DEBUG
        if SpontraAccount.isAgentPreview { return }
        #endif
        let snapshot = UserAgentStateResponseDTO(
            hasPortfolioAccess: agentHasPortfolioAccess,
            lastSeq: agentLastSeq,
            items: Array(agentItems.reversed().lazy.filter { !$0.itemId.hasPrefix("pending_") }.prefix(80).reversed()),
            briefings: (briefingChanges.confirmed ?? agentBriefings).filter {
                !portfolioDenied || $0.conversationItemId?.hasPrefix("news_") != true
            },
            guardrails: agentGuardrails,
            scheduledTasks: agentScheduledTasks
        )
        privateCache.saveValue(
            snapshot,
            forKey: Self.agentStateCacheKey,
            etag: nil,
            owner: owner
        )
    }

    func loadMissingConversationItem(_ itemId: String) async {
        guard account.isSignedIn, !agentItems.contains(where: { $0.itemId == itemId }) else { return }
        #if DEBUG
        if SpontraAccount.isAgentPreview { return }
        #endif
        let generation = account.sessionGeneration
        // Prefer the exact item. Servers predating this query may return their latest page instead.
        let history: [UserThreadItemDTO]
        if let match = try? await account.fetchThreadItem(id: itemId) {
            history = [match]
        } else {
            guard !Task.isCancelled, generation == account.sessionGeneration else { return }
            history = (try? await HomeUnread.history(containing: itemId, fetch: { afterSeq, beforeSeq, limit in
                guard self.account.sessionGeneration == generation else { throw CancellationError() }
                return try await self.account.fetchAgentState(afterSeq: afterSeq, beforeSeq: beforeSeq, limit: limit).items
            })) ?? []
        }
        guard !history.isEmpty, !Task.isCancelled, account.isSignedIn, generation == account.sessionGeneration else { return }
        // 补历史不能覆盖较新的本地消息，也不能推进正常增量同步的游标。
        let visibleHistory = portfolioDenied ? history.compactMap(\.withoutPortfolioNews) : history
        let existing = Set(agentItems.map(\.itemId))
        agentItems = HomeUnread.mergingItems(visibleHistory.filter { !existing.contains($0.itemId) }, local: agentItems)
        reconcileAgentOutbox()
    }

    func loadAgentState(incremental: Bool = true, requireFresh: Bool = false) async {
        await hydrationTask?.value
        guard account.isSignedIn else {
            clearAgentState()
            return
        }
        if let owner = normalizedAccountOwner, owner != restoredAgentOutboxOwner {
            restoreAgentOutbox()
            restoredAgentOutboxOwner = owner
        }
        #if DEBUG
        if SpontraAccount.isAgentPreview {
            agentScheduledTasks = AgentPreviewFixtures.scheduledTasks
            if agentItems.isEmpty {
                if ProcessInfo.processInfo.arguments.contains("-unreadHistory") {
                    (agentItems, agentBriefings) = AgentPreviewFixtures.unreadHistory()
                } else {
                    agentItems = AgentPreviewFixtures.initialItems
                }
                agentLastSeq = agentItems.last?.seq ?? 0
                agentHasPortfolioAccess = true
            }
            return
        }
        #endif
        let generation = account.sessionGeneration
        if let existing = inFlightAgentSyncTask {
            // 完成一轮发送后必须让至少一个请求在完成事件之后开始。
            let followUp = requireFresh || (!incremental && inFlightAgentSyncIncremental)
            await existing.value
            guard followUp, !Task.isCancelled, account.sessionGeneration == generation else { return }
            if let successor = inFlightAgentSyncTask {
                await successor.value
                return
            }
        }
        let token = UUID()
        agentSyncToken = token
        inFlightAgentSyncIncremental = incremental
        let task = Task<Void, Never> { @MainActor [weak self] in
            guard let self else { return }
            defer {
                if self.agentSyncToken == token {
                    self.agentSyncToken = nil
                    self.isLoadingAgentState = false
                    self.inFlightAgentSyncTask = nil
                }
            }
            guard !Task.isCancelled, self.account.sessionGeneration == generation else { return }
            if self.agentItems.isEmpty { self.isLoadingAgentState = true }
            do {
                let accessRevision = self.accessRevision
                let revision = self.briefingChanges.revision
                let window = try await AgentSyncWindow.read(after: self.agentLastSeq, refresh: !incremental || self.portfolioDenied) { cursor, limit in
                    guard self.account.sessionGeneration == generation else { throw CancellationError() }
                    return try await self.account.fetchAgentState(afterSeq: cursor, limit: limit)
                }
                guard !Task.isCancelled, self.account.sessionGeneration == generation else { return }
                guard self.accessRevision == accessRevision || !window.state.hasPortfolioAccess else { return }
                let state = window.state
                if state.hasPortfolioAccess {
                    self.grantPortfolioAccess()
                } else if !self.portfolioDenied || self.agentHasPortfolioAccess || self.portfolioDashboard != nil {
                    self.revokePortfolioAccess()
                }
                self.updatePendingResearch(count: state.pendingResearchCount ?? 0, progress: state.pendingResearchProgress)
                let briefings = self.briefingChanges.acceptsSnapshot(startedAt: revision)
                    ? state.briefings.filter { !$0.isBrokerDisconnectionNotice } : self.agentBriefings
                // 刷新期间可能收到本轮 SSE 回执。合并到最新内存状态，绝不以旧的窗口覆盖它。
                let incoming = state.hasPortfolioAccess ? window.items : window.items.compactMap(\.withoutPortfolioNews)
                let merged = incoming.isEmpty ? self.agentItems
                    : HomeUnread.mergingItems(incoming, local: self.agentItems)
                if !self.unconfirmedStops.isEmpty {
                    self.unconfirmedStops.subtract(merged.compactMap { $0.isUser ? nil : $0.clientMessageId })
                    self.persistAgentOutbox()
                }
                if self.agentError != nil { self.agentError = nil }
                let tasks = state.currentTasks
                self.agentTaskSyncFailed = tasks == nil
                let tasksChanged = tasks != nil && self.agentScheduledTasks != tasks
                let itemsChanged = self.agentItems != merged
                guard itemsChanged || tasksChanged || self.agentLastSeq != window.cursor || self.agentBriefings != briefings
                    || self.agentGuardrails != state.guardrails || self.agentHasPortfolioAccess != state.hasPortfolioAccess
                else { return }
                if itemsChanged { self.agentItems = merged }
                self.agentLastSeq = window.cursor
                if self.agentBriefings != briefings { self.agentBriefings = briefings }
                if self.agentGuardrails != state.guardrails { self.agentGuardrails = state.guardrails }
                if tasksChanged { self.agentScheduledTasks = tasks }
                self.agentHasPortfolioAccess = state.hasPortfolioAccess
                self.reconcileAgentOutbox()
                self.persistAgentStateToDisk()
            } catch is CancellationError {
                return
            } catch let error as URLError where error.code == .cancelled {
                return
            } catch {
                if self.account.sessionGeneration == generation, !Task.isCancelled {
                    self.updatePendingResearch(count: 0)
                    self.agentTaskSyncFailed = true
                    if self.agentItems.isEmpty { self.agentError = error.localizedDescription }
                }
            }
        }
        inFlightAgentSyncTask = task
        await task.value
    }

    func resetAgentOutbox() {
        for task in agentStreamTasks.values { task.cancel() }
        agentStreamTasks.removeAll()
        agentActivities.removeAll()
        updatePendingResearch(count: 0)
        unconfirmedStops.removeAll()
        agentAbortTask?.cancel()
        agentAbortTask = nil
        agentSendQueue = AgentOutbox()
        agentOutboxGeneration = nil
    }

    func restoreAgentOutbox() {
        #if DEBUG
        if SpontraAccount.isAgentPreview { return }
        #endif
        guard account.isSignedIn, let owner = normalizedAccountOwner else { return }
        if let agentOutboxGeneration, agentOutboxGeneration != account.sessionGeneration { return }
        agentOutboxGeneration = account.sessionGeneration
        if let cached = privateCache.load(AgentOutbox.Snapshot.self, forKey: AgentOutbox.cacheKey(owner: owner)) {
            agentSendQueue.restore(cached.value, owner: owner, items: agentItems)
            if cached.value.owner == owner {
                unconfirmedStops.formUnion(cached.value.unconfirmedStops ?? [])
                unconfirmedStops.subtract(agentItems.compactMap { $0.isUser ? nil : $0.clientMessageId })
            }
        }
        // 账号资料迟于输入到达时，把同一登录会话的内存队列一并保存。
        persistAgentOutbox()
    }

    private func persistAgentOutbox() {
        #if DEBUG
        if SpontraAccount.isAgentPreview { return }
        #endif
        guard account.isSignedIn, agentOutboxGeneration == account.sessionGeneration,
              let owner = normalizedAccountOwner else { return }
        var snapshot = agentSendQueue.snapshot(owner: owner)
        snapshot.unconfirmedStops = unconfirmedStops
        let key = AgentOutbox.cacheKey(owner: owner)
        if snapshot.messages.isEmpty && unconfirmedStops.isEmpty {
            privateCache.remove(forKey: key)
        } else {
            privateCache.saveValue(snapshot, forKey: key, owner: owner)
        }
    }

    func reconcileAgentOutbox() {
        guard !agentOutbox.isEmpty else { return }
        let oldCount = agentOutbox.count
        agentSendQueue.reconcile(agentItems)
        if oldCount != agentOutbox.count { persistAgentOutbox() }
    }

    @discardableResult
    func sendAgentMessage(
        text: String, attachments: [UserChatAttachmentDTO] = [], replyTo: UserChatReplyDTO? = nil
    ) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !attachments.isEmpty else { return false }
        guard account.isSignedIn else {
            selectDestination(.home)
            return false
        }
        guard !portfolioDenied || (!attachments.contains(where: \.requiresPortfolio) && replyTo?.requiresPortfolioAccess != true) else {
            agentError = ProfileLoginError.forbidden.localizedDescription
            return false
        }
        if let error = AgentOutgoingMessage.validationError(text: trimmed, attachments: attachments) {
            agentError = error
            return false
        }
        if !account.hasActiveAiConsent {
            _ = requestAiConsentIfNeeded { [weak self] in
                guard let self else { return }
                let sentFromDraft = self.homeChatDraft.submit {
                    self.sendAgentMessage(text: $0, attachments: $1, replyTo: $2)
                }
                if !sentFromDraft {
                    _ = self.sendAgentMessage(text: trimmed, attachments: attachments, replyTo: replyTo)
                }
            }
            return false
        }

        if let agentOutboxGeneration, agentOutboxGeneration != account.sessionGeneration { return false }
        agentOutboxGeneration = account.sessionGeneration
        let message = AgentOutgoingMessage(
            text: trimmed, attachments: attachments, createdAt: FinanceFormat.isoNow(), replyTo: replyTo
        )
        agentSendQueue.enqueue(message)
        persistAgentOutbox()
        startNextAgentMessage()
        DesignTokens.lightImpact()
        return true
    }

    func retryAgentMessage(_ id: String) {
        guard account.isSignedIn, agentOutboxGeneration == account.sessionGeneration else { return }
        guard account.hasActiveAiConsent else {
            _ = requestAiConsentIfNeeded { [weak self] in
                self?.retryAgentMessage(id)
            }
            return
        }
        agentSendQueue.retry(id)
        persistAgentOutbox()
        startNextAgentMessage()
    }

    func discardAgentMessage(_ id: String) {
        guard agentOutboxGeneration == account.sessionGeneration else { return }
        agentSendQueue.discard(id)
        persistAgentOutbox()
    }

    private func startNextAgentMessage() {
        guard account.isSignedIn, let attempt = agentSendQueue.startNext() else { return }
        let generation = account.sessionGeneration
        let message = attempt.message
        let lastSeq = max(agentLastSeq, agentItems.last?.seq ?? 0)
        if !agentItems.contains(where: { $0.isUser && $0.clientMessageId == message.id }) {
            agentItems.append(message.makeItem(seq: lastSeq + 1, status: "streaming"))
        }
        if agentSendQueue.active?.token == attempt.token { showActiveAgentStream() }

        agentStreamTasks[attempt.token] = Task { @MainActor [weak self] in
            guard let self, !Task.isCancelled, self.account.sessionGeneration == generation else { return }
            do {
                let stream = try await self.openAgentStream(message, lastSeq: lastSeq)
                var progress = AgentTurnProgress()
                for try await event in stream {
                    guard !Task.isCancelled, self.account.sessionGeneration == generation,
                          self.agentStreamTasks[attempt.token] != nil else { return }
                    let foreground = self.agentSendQueue.active?.token == attempt.token && self.agentSendQueue.aborting == nil
                    progress.receive(event)
                    if self.agentActivities[attempt.token] != progress.activity {
                        self.agentActivities[attempt.token] = progress.activity
                    }
                    switch event {
                    case .ack(let item, let operationId):
                        self.agentSendQueue.acknowledge(attempt.token)
                        if foreground { self.activeOperationId = operationId }
                        self.replaceOrAppendThreadItem(item, replacingPendingId: message.pendingId)
                        self.persistAgentStateToDisk()
                        self.startNextAgentMessage()
                    case .progress, .toolStatus, .bubbleDelta:
                        break
                    case .bubbleDone(let index, let bubble):
                        guard foreground else { continue }
                        self.setStreamingBubble(bubble, index: index)
                    case .card(let card):
                        guard foreground else { continue }
                        self.streamingCards.acceptStreamingCard(card)
                    case .systemSync(let scopes, let profile):
                        if let profile {
                            self.account.applySyncedProfile(profile)
                        } else if scopes.contains("watchlist") || scopes.contains("investment_profile") || scopes.contains("profile") {
                            Task { await self.account.reload() }
                        }
                    case .guardBlocked(let assistantItem), .done(let assistantItem, _):
                        self.replaceOrAppendThreadItem(assistantItem)
                        self.finishAgentMessage(attempt, generation: generation)
                        DesignTokens.selectionTick()
                        return
                    case .error(let error, let assistantItem):
                        if let assistantItem { self.replaceOrAppendThreadItem(assistantItem) }
                        self.finishAgentMessage(attempt, generation: generation, failure: assistantItem == nil ? error : nil)
                        return
                    }
                }
                self.finishAgentMessage(attempt, generation: generation, failure: "连接已中断，请重试")
            } catch is URLError {
                self.finishAgentMessage(attempt, generation: generation, failure: "网络连接失败，请重试")
            } catch ProfileLoginError.aiConsentRequired(let message) {
                Task { await self.account.reload() }
                self.finishAgentMessage(attempt, generation: generation, failure: message)
            } catch ProfileLoginError.invalidReply {
                self.finishAgentMessage(attempt, generation: generation, failure: ProfileLoginError.invalidReply.localizedDescription,
                                        invalidReply: true)
            } catch {
                self.finishAgentMessage(attempt, generation: generation, failure: error.localizedDescription)
            }
        }
    }

    private func openAgentStream(
        _ message: AgentOutgoingMessage,
        lastSeq: Int
    ) async throws -> AsyncThrowingStream<UserAgentSseEventDTO, Error> {
        #if DEBUG
        if SpontraAccount.isAgentPreview {
            return AgentPreviewFixtures.stream(message, lastSeq: lastSeq)
        }
        #endif
        return try await account.streamAgentMessage(message.request)
    }

    private func showActiveAgentStream() {
        resetAgentStreamingState()
        guard let active = agentSendQueue.active else { return }
        isAgentStreaming = true
        streamingClientMessageId = active.message.id
        agentError = nil
    }

    private func setStreamingBubble(_ bubble: UserAgentBubbleDTO, index: Int) {
        let slot = streamingBubbles.firstIndex(where: { $0.bubbleId == bubble.bubbleId }) ?? index
        if streamingBubbles.indices.contains(slot) {
            streamingBubbles[slot] = bubble
        } else {
            streamingBubbles.append(bubble)
        }
    }

    // 旧任务晚到的回调（包括 catch）不得清除新任务句柄或重启队列。
    private func finishAgentMessage(
        _ attempt: AgentOutbox.Attempt, generation: Int, failure: String? = nil, invalidReply: Bool = false
    ) {
        guard account.sessionGeneration == generation, agentStreamTasks.removeValue(forKey: attempt.token) != nil else { return }
        agentActivities[attempt.token] = nil
        let foreground = agentSendQueue.active?.token == attempt.token && agentSendQueue.aborting == nil
        let message = attempt.message
        let answered = failure != nil && agentItems.contains { !$0.isUser && $0.clientMessageId == message.id }
        let pending = agentItems.contains { $0.itemId == message.pendingId }
        agentSendQueue.finish(
            attempt.token, failure: answered ? nil : failure, needsReply: !pending, invalidReply: pending && invalidReply
        )
        if pending { agentItems.removeAll { $0.itemId == message.pendingId } }
        if foreground { showActiveAgentStream() }
        persistAgentStateToDisk()
        persistAgentOutbox()
        startNextAgentMessage()
        syncAfterAgentTurn(generation: generation)
    }

    func retryStop(_ id: String) async {
        let generation = account.sessionGeneration
        guard unconfirmedStops.contains(id) else { return }
        let confirmed = await account.abortAgentTurn(operationId: id)
        guard generation == account.sessionGeneration else { return }
        if confirmed {
            unconfirmedStops.remove(id)
            persistAgentOutbox()
        }
        await loadAgentState(incremental: true, requireFresh: true)
    }

    func cancelAgentStream() {
        guard agentOutboxGeneration == account.sessionGeneration, let attempt = agentSendQueue.active else { return }
        let generation = account.sessionGeneration
        let message = attempt.message
        let operationId = activeOperationId.flatMap { $0.isEmpty ? nil : $0 } ?? message.id
        let pending = agentItems.contains { $0.itemId == message.pendingId }
        agentSendQueue.finish(attempt.token, failure: pending ? "已停止，送达待确认" : nil, cancelled: true)
        if pending { agentItems.removeAll { $0.itemId == message.pendingId } }
        agentStreamTasks.removeValue(forKey: attempt.token)?.cancel()
        agentActivities[attempt.token] = nil
        resetAgentStreamingState()
        persistAgentOutbox()

        // 在取消确认前仍接受后续输入，但不会启动另一轮网络请求。
        agentAbortTask = Task { @MainActor [weak self] in
            guard let self, !Task.isCancelled, self.account.sessionGeneration == generation else { return }
            let confirmed: Bool
            #if DEBUG
            if SpontraAccount.isAgentPreview {
                confirmed = true
            } else {
                confirmed = await self.account.abortAgentTurn(operationId: operationId)
            }
            #else
            confirmed = await self.account.abortAgentTurn(operationId: operationId)
            #endif
            guard !Task.isCancelled, self.account.sessionGeneration == generation,
                  self.agentSendQueue.finishAbort(attempt.token, confirmed: confirmed) else { return }
            self.agentAbortTask = nil
            if !confirmed && !self.agentItems.contains(where: { !$0.isUser && $0.clientMessageId == message.id }) {
                self.unconfirmedStops.insert(message.id)
            }
            self.showActiveAgentStream()
            self.persistAgentOutbox()
            self.startNextAgentMessage()
            self.syncAfterAgentTurn(generation: generation)
        }
    }

    private func syncAfterAgentTurn(generation: Int) {
        #if DEBUG
        if SpontraAccount.isAgentPreview { return }
        #endif
        // SSE 只包含当前轮次，不能推进完整同步游标。独立补拉不会阻塞下一条消息。
        Task { @MainActor [weak self] in
            guard let self, self.account.isSignedIn, self.account.sessionGeneration == generation else { return }
            await self.loadAgentState(incremental: true, requireFresh: true)
        }
    }

    private func resetAgentStreamingState() {
        isAgentStreaming = false
        activeOperationId = nil
        streamingBubbles = []
        streamingCards = []
        streamingClientMessageId = nil
    }

    func replaceOrAppendThreadItem(_ item: UserThreadItemDTO, replacingPendingId: String? = nil) {
        guard let item = portfolioDenied ? item.withoutPortfolioNews : item else { return }
        // 每次回执一次性替换占位，避免先删除再追加触发两次历史行重建。
        var updated = agentItems
        if let replacingPendingId { updated.removeAll { $0.itemId == replacingPendingId } }
        if let index = updated.firstIndex(where: { $0.itemId == item.itemId }) {
            updated[index] = item
        } else if item.seq >= (updated.last?.seq ?? 0) {
            updated.append(item)
        } else {
            updated = HomeUnread.mergingItems([item], local: updated)
        }
        if !item.isUser, let id = item.clientMessageId { unconfirmedStops.remove(id) }
        agentItems = updated
        #if DEBUG
        if SpontraAccount.isAgentPreview { agentLastSeq = max(agentLastSeq, item.seq) }
        #endif
    }

    func openNotification(_ push: MacroPushRoute) {
        guard account.isSignedIn, account.macroPush.accepts(push, account: account) else { return }
        guard push.topic != .portfolioNews || !portfolioDenied else { return }
        guard let route = prepareBriefing(push.topic, threadItemId: push.threadItemId, briefingId: push.briefingId) else { return }
        if let request = ConversationJump(notification: route) {
            requestedConversationJump = request
        } else {
            briefingAnalysis = route
        }
    }

    func openBriefingAnalysis(_ topic: PushTopic, threadItemId: String, briefingId: String) {
        if let route = prepareBriefing(topic, threadItemId: threadItemId, briefingId: briefingId) {
            briefingAnalysis = route
        }
    }

    private func prepareBriefing(_ topic: PushTopic, threadItemId: String, briefingId: String) -> BriefingAnalysisRoute? {
        guard account.isSignedIn, let owner = normalizedAccountOwner,
              (topic == .portfolioNews) == threadItemId.hasPrefix("news_") else { return nil }
        homeSheet = nil
        companyLookupSheet = nil
        activeResearchPublicationId = nil
        privateResearch = nil
        isMenuOpen = false
        activeDestination = .home
        requestedConversationJump = nil
        briefingAnalysis = nil
        return BriefingAnalysisRoute(topic: topic, threadItemId: threadItemId, briefingId: briefingId,
                                     generation: account.sessionGeneration, owner: owner)
    }

    func isCurrentNewsAccount(_ route: BriefingAnalysisRoute) -> Bool {
        !portfolioDenied && route.topic == .portfolioNews && account.isSignedIn && route.generation == account.sessionGeneration
            && route.owner == normalizedAccountOwner
    }

    // Even a cached item requires fresh portfolio authorization when opened from the lock screen.
    func loadNewsNotification(_ route: BriefingAnalysisRoute) async -> Bool {
        guard isCurrentNewsAccount(route),
              let item = try? await account.fetchThreadItem(id: route.threadItemId),
              !Task.isCancelled, isCurrentNewsAccount(route), route.matches(item) else { return false }
        replaceOrAppendThreadItem(item)
        persistAgentStateToDisk()
        return true
    }

    func markNewsNotificationVisible(_ route: BriefingAnalysisRoute) {
        guard isCurrentNewsAccount(route),
              let item = agentItems.first(where: { $0.itemId == route.threadItemId }), route.matches(item),
              route.canMarkRead(agentBriefings.first { $0.id == route.briefingId }) else { return }
        submitBriefingRead(route.briefingId)
    }

    func isCurrentAnalysis(_ route: BriefingAnalysisRoute) -> Bool {
        account.isSignedIn && route.isCurrent(activeID: briefingAnalysis?.id,
                                             sessionGeneration: account.sessionGeneration,
                                             accountOwner: normalizedAccountOwner)
    }

    func markAnalysisVisible(_ route: BriefingAnalysisRoute) {
        guard isCurrentAnalysis(route),
              route.canMarkRead(agentBriefings.first { $0.id == route.briefingId }) else { return }
        submitBriefingRead(route.briefingId)
    }

    func submitBriefingRead(_ id: String) {
        guard account.isSignedIn, !briefingChanges.contains(id) else { return }
        let read = AgentBriefingChanges.Read(id: id, time: FinanceFormat.isoNow())
        #if DEBUG
        if SpontraAccount.isAgentPreview {
            agentBriefings = read.applying(to: agentBriefings)
            return
        }
        #endif
        agentBriefings = briefingChanges.enqueue(read, current: agentBriefings)
        guard briefingWriter == nil else { return }
        let generation = account.sessionGeneration
        briefingWriter = Task { @MainActor [weak self] in
            guard let self else { return }
            defer {
                if !Task.isCancelled { self.briefingWriter = nil }
            }
            while let id = self.briefingChanges.nextID {
                guard !Task.isCancelled, self.account.sessionGeneration == generation else { return }
                let response = try? await self.account.markAgentBriefingRead(briefingId: id)
                guard !Task.isCancelled, self.account.sessionGeneration == generation else { return }
                // A failed optimistic read restores the unread row. Do not start a retry loop while it stays visible.
                if response == nil {
                    self.failedAutomaticReads.insert(id)
                } else {
                    self.failedAutomaticReads.remove(id)
                }
                self.agentBriefings = self.briefingChanges.finish(
                    response: response?.briefings.filter { !$0.isBrokerDisconnectionNotice }
                ).filter { !self.portfolioDenied || $0.conversationItemId?.hasPrefix("news_") != true }
                self.persistAgentStateToDisk()
            }
        }
    }

    @discardableResult
    func saveGuardrail(_ input: UserRiskGuardrailInputDTO) async -> Bool {
        guard account.isSignedIn else { return false }
        do {
            let res = try await account.upsertAgentGuardrail(input)
            agentGuardrails = res.guardrails
            persistAgentStateToDisk()
            DesignTokens.lightImpact()
            return true
        } catch {
            agentError = error.localizedDescription
            return false
        }
    }

    func simulateRebalance(actions: [RebalanceActionInputDTO]) async -> RebalanceSimulationResultDTO? {
        guard account.isSignedIn else { return nil }
        do {
            return try await account.simulateAgentRebalance(actions: actions)
        } catch {
            agentError = error.localizedDescription
            return nil
        }
    }

    /// 从任意分析页面一键携带上下文跳转到首页对话。
    /// 访客回到登录引导，只有已登录的账号才能写入对话草稿。
    func askAgent(
        prompt: String,
        attachments: [UserChatAttachmentDTO] = []
    ) {
        guard !portfolioDenied || !attachments.contains(where: \.requiresPortfolio) else { return }
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !attachments.isEmpty else { return }
        DesignTokens.selectionTick()
        homeSheet = nil
        companyLookupSheet = nil
        activeResearchPublicationId = nil
        privateResearch = nil
        briefingAnalysis = nil
        requestedConversationJump = nil
        withAnimation(DesignTokens.Motion.transitionSpring) {
            isMenuOpen = false
        }
        activeDestination = .home
        guard account.isSignedIn else { return }
        homeChatDraft.suggest(trimmed, attachments: attachments)
        shouldFocusHomeComposer = homeChatDraft.pendingSuggestion == nil
    }

    func openBriefingTarget(_ target: UserBriefingTargetDTO) {
        DesignTokens.selectionTick()
        switch target {
        case .researchPublication(let publicationId, _, _, _):
            homeSheet = nil
            activeResearchPublicationId = publicationId
        case .filing(let ticker, let filingKey, let accessionNumber):
            let normalized = ticker.uppercased()
            let accession = (accessionNumber?.isEmpty == false ? accessionNumber! : filingKey)
            selectedTicker = normalized
            companySubView = .stream
            pendingOpenAccession = PendingFilingTarget(ticker: normalized, accession: accession)
            activeDestination = .company
            homeSheet = nil
            Task { await loadCompanyBundle(ticker: normalized, force: false) }
        case .valuation(let ticker):
            selectCompany(ticker.uppercased())
            companySubView = .valuation
            homeSheet = nil
        case .companyStream(let ticker):
            selectCompany(ticker.uppercased())
            homeSheet = nil
        case .privateResearch(let reportId):
            guard account.isSignedIn else { return }
            homeSheet = nil
            privateResearch = PrivateResearchRoute(id: reportId, generation: account.sessionGeneration)
        case .marketReport:
            homeSheet = nil
            archivedReportAlertMessage = "该历史报告已清理，当前版本仅展示新版中文 Markdown 研究报告。"
        case .macroStage:
            return
        case .portfolio:
            homeSheet = nil
            selectDestination(.portfolio)
        case .threadItem(let threadItemId):
            homeSheet = nil
            activeDestination = .home
            requestedConversationJump = ConversationJump(itemId: threadItemId)
        }
    }

}
