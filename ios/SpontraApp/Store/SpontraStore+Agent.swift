import Foundation
import SwiftUI

@MainActor
enum HomeUnread {
    // 只收起点击时已有的提醒。序号覆盖翻页补出的旧消息，ID 兼容没有序号的缓存。
    struct Batch: Equatable {
        var through = 0
        var ids: Set<String> = []
    }

    struct Shortcut {
        let first: UserBriefingItemDTO
        let count: Int
        let request: ConversationJump
    }

    static func shortcut(
        in briefings: [UserBriefingItemDTO], items: [UserThreadItemDTO],
        lastSeq: Int = 0, after dismissed: Batch = Batch()
    ) -> Shortcut? {
        var batch = Batch(through: max(lastSeq, dismissed.through))
        var candidates: [(briefing: UserBriefingItemDTO, id: String, seq: Int?)] = []
        for briefing in briefings where briefing.isUnread && briefing.dismissedAt == nil {
            guard let id = briefing.conversationItemId, briefing.threadItemUnavailable != true,
                  !briefing.isBrokerDisconnectionNotice else { continue }
            let item = briefing.threadSeq == nil || briefing.category == "portfolio_risk"
                ? items.last { $0.itemId == id } : nil
            guard !briefing.isUnrelatedWelcome(item), item?.isBrokerDisconnectionNotice != true else { continue }
            let seq = briefing.threadSeq ?? item?.seq
            batch.through = max(batch.through, seq ?? 0)
            batch.ids.insert(briefing.id)
            guard !dismissed.ids.contains(briefing.id), seq.map({ $0 > dismissed.through }) ?? true else { continue }
            candidates.append((briefing, id, seq))
        }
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
        let request = ConversationJump(itemId: first.id, briefingId: first.briefing.id, unreadBatch: batch)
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
    let unreadBatch: HomeUnread.Batch?
    private(set) var isQuote = false

    init(itemId: String, briefingId: String? = nil, unreadBatch: HomeUnread.Batch? = nil) {
        self.itemId = itemId
        self.briefingId = briefingId
        self.notification = nil
        self.unreadBatch = unreadBatch
    }

    init?(notification news: BriefingAnalysisRoute) {
        guard news.topic == .portfolioNews, news.threadItemId.hasPrefix("news_") else { return nil }
        self.itemId = news.threadItemId
        self.briefingId = news.briefingId
        self.notification = news
        self.unreadBatch = nil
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
                && (unreadBatch == nil || $0.threadItemUnavailable != true)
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
            return threadItemId.hasPrefix("news_") && item.cards.isEmpty &&
                item.bubbles.map(\.bubbleId) == sections &&
                item.bubbles.allSatisfy { !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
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
        agentActiveToolStatus = nil
        streamingBubbles = []
        streamingCards = []
        guardrailCardDecisions = [:]
        streamingClientMessageId = nil
        agentItems = []
        agentBriefings = []
        dismissedUnreadBatch = HomeUnread.Batch()
        briefingWriter?.cancel()
        briefingWriter = nil
        briefingChanges = AgentBriefingChanges()
        requestedConversationJump = nil
        briefingAnalysis = nil
        privateResearch = nil
        homeSheet = nil
        agentGuardrails = []
        agentScheduledTasks = nil
        agentTaskSyncFailed = false
        agentLastSeq = 0
        agentHasPortfolioAccess = false
        agentError = nil
        privateCache.remove(forKey: Self.agentStateCacheKey)
    }

    func persistAgentStateToDisk() {
        guard account.isSignedIn, let owner = normalizedAccountOwner else { return }
        #if DEBUG
        if SpontraAccount.isAgentPreview { return }
        #endif
        let snapshot = UserAgentStateResponseDTO(
            hasPortfolioAccess: agentHasPortfolioAccess,
            lastSeq: agentLastSeq,
            items: Array(agentItems.filter { !$0.itemId.hasPrefix("pending_") }.suffix(80)),
            briefings: briefingChanges.confirmed ?? agentBriefings,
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
        let existing = Set(agentItems.map(\.itemId))
        agentItems = HomeUnread.mergingItems(history.filter { !existing.contains($0.itemId) }, local: agentItems)
        reconcileAgentOutbox()
    }

    func loadAgentState(incremental: Bool = true, requireFresh: Bool = false) async {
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
                agentItems = AgentPreviewFixtures.initialItems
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
                let revision = self.briefingChanges.revision
                let window = try await AgentSyncWindow.read(after: self.agentLastSeq, refresh: !incremental) { cursor, limit in
                    guard self.account.sessionGeneration == generation else { throw CancellationError() }
                    return try await self.account.fetchAgentState(afterSeq: cursor, limit: limit)
                }
                guard !Task.isCancelled, self.account.sessionGeneration == generation else { return }
                let state = window.state
                let briefings = self.briefingChanges.acceptsSnapshot(startedAt: revision)
                    ? state.briefings.filter { !$0.isBrokerDisconnectionNotice } : self.agentBriefings
                // 刷新期间可能收到本轮 SSE 回执。合并到最新内存状态，绝不以旧的窗口覆盖它。
                let merged = window.items.isEmpty ? self.agentItems
                    : HomeUnread.mergingItems(window.items, local: self.agentItems)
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
                    self.agentTaskSyncFailed = true
                    if self.agentItems.isEmpty { self.agentError = error.localizedDescription }
                }
            }
        }
        inFlightAgentSyncTask = task
        await task.value
    }

    func resetAgentOutbox() {
        activeAgentStreamTask?.cancel()
        activeAgentStreamTask = nil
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
        let snapshot = agentSendQueue.snapshot(owner: owner)
        let key = AgentOutbox.cacheKey(owner: owner)
        if snapshot.messages.isEmpty {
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
            companyLookupSheet = .profile
            return false
        }
        if let error = AgentOutgoingMessage.validationError(text: trimmed, attachments: attachments) {
            agentError = error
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

    var currentAnalysisReply: UserChatReplyDTO? {
        guard isAgentStreaming, let id = activeOperationId, id == streamingClientMessageId else { return nil }
        return agentItems.last { $0.isUser && $0.clientMessageId == id }?.replyReference
    }

    // A correction has its own receipt. It must not advance or cancel the main outbox.
    func supplementAnalysis(_ text: String, replyingTo target: UserChatReplyDTO) async {
        guard account.isSignedIn, currentAnalysisReply?.itemId == target.itemId else {
            homeChatDraft.validationError = "本轮分析已结束。"
            return
        }
        let generation = account.sessionGeneration
        let message = AgentOutgoingMessage(
            text: "补充当前分析：" + text, attachments: [], createdAt: FinanceFormat.isoNow(), replyTo: target
        )
        do {
            let events = try await openAgentStream(message, lastSeq: agentLastSeq)
            for try await event in events {
                guard generation == account.sessionGeneration, !Task.isCancelled else { return }
                switch event {
                case .ack(let item, _):
                    replaceOrAppendThreadItem(item)
                    if homeChatDraft.text.trimmingCharacters(in: .whitespacesAndNewlines) == text {
                        homeChatDraft.text = ""
                    }
                case .done(let item, _), .guardBlocked(let item):
                    replaceOrAppendThreadItem(item)
                    persistAgentStateToDisk()
                    return
                case .error(let error, _):
                    homeChatDraft.validationError = error
                    return
                default: continue
                }
            }
        } catch { /* Reconcile an interrupted stream below. */ }
        guard generation == account.sessionGeneration else { return }
        homeChatDraft.validationError = "未能确认补充要求是否送达，请查看聊天记录。"
        syncAfterAgentTurn(generation: generation)
    }

    func retryAgentMessage(_ id: String) {
        guard account.isSignedIn, agentOutboxGeneration == account.sessionGeneration else { return }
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
        isAgentStreaming = true
        streamingClientMessageId = message.id
        agentActiveToolStatus = "正在连接 Spontra…"
        agentError = nil

        activeAgentStreamTask = Task { @MainActor [weak self] in
            guard let self, !Task.isCancelled, self.account.sessionGeneration == generation else { return }
            do {
                let stream = try await self.openAgentStream(message, lastSeq: lastSeq)
                for try await event in stream {
                    guard !Task.isCancelled, self.account.sessionGeneration == generation,
                          self.agentSendQueue.active?.token == attempt.token else { return }
                    switch event {
                    case .ack(let item, let operationId):
                        self.activeOperationId = operationId
                        self.replaceOrAppendThreadItem(item, replacingPendingId: message.pendingId)
                        self.persistAgentStateToDisk()
                    case .toolStatus(let step):
                        self.agentActiveToolStatus = step.status == "running" ? step.label : nil
                    case .bubbleDelta(let index, let bubbleId, let text):
                        self.agentActiveToolStatus = nil
                        let next = UserAgentBubbleDTO(bubbleId: bubbleId, text: text, emphasis: "normal")
                        self.setStreamingBubble(next, index: index)
                        if index == 0, self.streamingBubbles.count > 1 {
                            self.streamingBubbles.removeSubrange(1...)
                        }
                    case .bubbleDone(let index, let bubble):
                        self.setStreamingBubble(bubble, index: index)
                    case .card(let card):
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
        guard account.sessionGeneration == generation, agentSendQueue.active?.token == attempt.token else { return }
        let message = attempt.message
        let answered = failure != nil && agentItems.contains { !$0.isUser && $0.clientMessageId == message.id }
        let pending = agentItems.contains { $0.itemId == message.pendingId }
        agentSendQueue.finish(
            attempt.token, failure: answered ? nil : failure, needsReply: !pending, invalidReply: pending && invalidReply
        )
        if pending { agentItems.removeAll { $0.itemId == message.pendingId } }
        activeAgentStreamTask = nil
        resetAgentStreamingState()
        persistAgentStateToDisk()
        persistAgentOutbox()
        startNextAgentMessage()
        syncAfterAgentTurn(generation: generation)
    }

    func cancelAgentStream() {
        guard agentOutboxGeneration == account.sessionGeneration, let attempt = agentSendQueue.active else { return }
        let generation = account.sessionGeneration
        let message = attempt.message
        let operationId = activeOperationId.flatMap { $0.isEmpty ? nil : $0 } ?? message.id
        let pending = agentItems.contains { $0.itemId == message.pendingId }
        agentSendQueue.finish(attempt.token, failure: pending ? "已停止，送达待确认" : nil, cancelled: true)
        if pending { agentItems.removeAll { $0.itemId == message.pendingId } }
        activeAgentStreamTask?.cancel()
        resetAgentStreamingState()
        persistAgentOutbox()

        // 在取消确认前仍接受后续输入，但不会启动另一轮网络请求。
        activeAgentStreamTask = Task { @MainActor [weak self] in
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
            self.activeAgentStreamTask = nil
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
        agentActiveToolStatus = nil
        streamingBubbles = []
        streamingCards = []
        streamingClientMessageId = nil
    }

    func replaceOrAppendThreadItem(_ item: UserThreadItemDTO, replacingPendingId: String? = nil) {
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
        agentItems = updated
        #if DEBUG
        if SpontraAccount.isAgentPreview { agentLastSeq = max(agentLastSeq, item.seq) }
        #endif
    }

    func openNotification(_ push: MacroPushRoute) {
        guard account.isSignedIn, account.macroPush.accepts(push, account: account) else { return }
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
        route.topic == .portfolioNews && account.isSignedIn && route.generation == account.sessionGeneration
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
        guard account.isSignedIn else { return }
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
                self.agentBriefings = self.briefingChanges.finish(
                    response: response?.briefings.filter { !$0.isBrokerDisconnectionNotice }
                )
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
    /// 若用户未登录，打开登录面板并保留意图。
    func askAgent(
        prompt: String,
        attachments: [UserChatAttachmentDTO] = [],
        autoSend: Bool = false
    ) {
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
        guard account.isSignedIn else {
            activeDestination = .home
            companyLookupSheet = .profile
            return
        }
        activeDestination = .home
        if autoSend {
            _ = sendAgentMessage(text: trimmed, attachments: attachments)
            return
        }
        for att in attachments {
            homeChatDraft.append(att)
        }
        if !trimmed.isEmpty {
            homeChatDraft.replyTo = nil
            homeChatDraft.text = trimmed
        }
        shouldFocusHomeComposer = true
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
