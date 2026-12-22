import Foundation
import SwiftUI

extension SpontraStore {
    func clearAgentState() {
        activeAgentStreamTask?.cancel()
        activeAgentStreamTask = nil
        activeOperationId = nil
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
        agentGuardrails = []
        agentLastSeq = 0
        agentHasPortfolioAccess = false
        agentError = nil
        privateCache.remove(forKey: Self.agentStateCacheKey)
    }

    func persistAgentStateToDisk() {
        guard account.isSignedIn else { return }
        let snapshot = UserAgentStateResponseDTO(
            hasPortfolioAccess: agentHasPortfolioAccess,
            lastSeq: agentLastSeq,
            items: Array(agentItems.filter { !$0.itemId.hasPrefix("pending_") }.suffix(80)),
            briefings: agentBriefings,
            guardrails: agentGuardrails
        )
        privateCache.saveValue(
            snapshot,
            forKey: Self.agentStateCacheKey,
            etag: nil,
            owner: normalizedAccountOwner
        )
    }

    func loadAgentState(incremental: Bool = true) async {
        guard account.isSignedIn else {
            clearAgentState()
            return
        }
        if let existing = inFlightAgentSyncTask {
            if incremental || !inFlightAgentSyncIncremental {
                await existing.value
                return
            }
            existing.cancel()
        }
        #if DEBUG
        if SpontraAccount.isAgentPreview {
            if agentItems.isEmpty {
                agentItems = AgentPreviewFixtures.initialItems
                agentLastSeq = agentItems.last?.seq ?? 0
                agentHasPortfolioAccess = true
            }
            return
        }
        #endif
        let afterSeq = incremental ? agentLastSeq : 0
        inFlightAgentSyncIncremental = incremental
        let task = Task<Void, Never> { @MainActor [weak self] in
            guard let self else { return }
            if self.agentItems.isEmpty {
                self.isLoadingAgentState = true
            }
            defer {
                self.isLoadingAgentState = false
                self.inFlightAgentSyncTask = nil
            }
            do {
                let pageSize = 60
                let firstPage = try await self.account.fetchAgentState(afterSeq: afterSeq, limit: pageSize)
                guard !Task.isCancelled else { return }
                var latestState = firstPage
                var collectedItems = firstPage.items
                if afterSeq > 0 {
                    var cursor = firstPage.items.map(\.seq).max() ?? afterSeq
                    var pages = 1
                    while latestState.items.count == pageSize && cursor < latestState.lastSeq && pages < 6 {
                        let nextPage = try await self.account.fetchAgentState(afterSeq: cursor, limit: pageSize)
                        guard !Task.isCancelled else { return }
                        latestState = nextPage
                        guard !nextPage.items.isEmpty else { break }
                        collectedItems.append(contentsOf: nextPage.items)
                        let nextCursor = nextPage.items.map(\.seq).max() ?? cursor
                        guard nextCursor > cursor else { break }
                        cursor = nextCursor
                        pages += 1
                    }
                    var byId = Dictionary(uniqueKeysWithValues: self.agentItems.map { ($0.itemId, $0) })
                    for item in collectedItems {
                        if item.role == "user", let clientId = item.clientMessageId, !clientId.isEmpty {
                            byId.removeValue(forKey: "pending_\(clientId)")
                        }
                        byId[item.itemId] = item
                    }
                    self.agentItems = byId.values.sorted { lhs, rhs in
                        if lhs.seq != rhs.seq { return lhs.seq < rhs.seq }
                        return lhs.createdAt < rhs.createdAt
                    }
                } else {
                    self.agentItems = collectedItems.sorted { lhs, rhs in
                        if lhs.seq != rhs.seq { return lhs.seq < rhs.seq }
                        return lhs.createdAt < rhs.createdAt
                    }
                }
                self.agentLastSeq = max(self.agentLastSeq, latestState.lastSeq)
                self.agentBriefings = latestState.briefings
                self.agentGuardrails = latestState.guardrails
                self.agentHasPortfolioAccess = latestState.hasPortfolioAccess
                self.agentError = nil
                self.persistAgentStateToDisk()
            } catch is CancellationError {
                return
            } catch let error as URLError where error.code == .cancelled {
                return
            } catch {
                if self.agentItems.isEmpty {
                    self.agentError = error.localizedDescription
                }
            }
        }
        inFlightAgentSyncTask = task
        await task.value
    }

    func cancelAgentStream() {
        let opId = activeOperationId ?? streamingClientMessageId
        activeAgentStreamTask?.cancel()
        activeAgentStreamTask = nil
        resetAgentStreamingState()
        Task {
            if let opId, !opId.isEmpty {
                await account.abortAgentTurn(operationId: opId)
            }
            await loadAgentState(incremental: true)
        }
    }

    /// 一次性清理流式状态：与落库条目写入处于同一主线程周期，保证 SwiftUI 只看到一次「流式 → 落库」替换
    func resetAgentStreamingState() {
        isAgentStreaming = false
        activeOperationId = nil
        agentActiveToolStatus = nil
        streamingBubbles = []
        streamingCards = []
        streamingClientMessageId = nil
    }

    func sendAgentMessage(text: String, attachments: [UserChatAttachmentDTO] = []) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !attachments.isEmpty else { return }
        guard account.isSignedIn else {
            companyLookupSheet = .profile
            return
        }
        guard !isAgentStreaming else { return }

        let clientMessageId = "ios_\(UUID().uuidString.lowercased())"
        let nowIso = FinanceFormat.isoNow()
        let displayText = trimmed.isEmpty ? attachments.map(\.label).joined(separator: " · ") : trimmed
        let optimisticUser = UserThreadItemDTO(
            seq: agentLastSeq + 1,
            itemId: "pending_\(clientMessageId)",
            clientMessageId: clientMessageId,
            role: "user",
            status: "streaming",
            bubbles: [UserAgentBubbleDTO(bubbleId: "ub_\(clientMessageId)", text: displayText, emphasis: "normal")],
            cards: [],
            attachments: attachments,
            createdAt: nowIso
        )

        agentItems.append(optimisticUser)
        isAgentStreaming = true
        activeOperationId = nil
        agentActiveToolStatus = "正在连接 Spontra…"
        streamingBubbles = []
        streamingCards = []
        streamingClientMessageId = clientMessageId
        agentError = nil
        DesignTokens.lightImpact()

        activeAgentStreamTask = Task<Void, Never> { @MainActor [weak self] in
            guard let self else { return }
            defer {
                if self.streamingClientMessageId == clientMessageId {
                    self.resetAgentStreamingState()
                }
                self.activeAgentStreamTask = nil
            }
            do {
                let stream: AsyncThrowingStream<UserAgentSseEventDTO, Error>
                #if DEBUG
                if SpontraAccount.isAgentPreview {
                    stream = AgentPreviewFixtures.stream(clientMessageId: clientMessageId, text: displayText, lastSeq: self.agentLastSeq)
                } else {
                    stream = try await self.account.streamAgentMessage(
                        clientMessageId: clientMessageId,
                        text: trimmed,
                        attachments: attachments
                    )
                }
                #else
                stream = try await self.account.streamAgentMessage(
                    clientMessageId: clientMessageId,
                    text: trimmed,
                    attachments: attachments
                )
                #endif
                var receivedTerminal = false
                for try await event in stream {
                    switch event {
                    case .ack(let userItem, let opId):
                        if let opId, !opId.isEmpty { self.activeOperationId = opId }
                        self.replaceOrAppendThreadItem(userItem, replacingPendingId: optimisticUser.itemId)
                        self.agentLastSeq = max(self.agentLastSeq, userItem.seq)
                    case .toolStatus(let step):
                        self.agentActiveToolStatus = step.status == "running" ? step.label : nil
                    case .bubbleDelta(let index, let bubbleId, let text):
                        // 收到正文流式片段说明工具阶段已结束，同步清除工具提示避免状态行残留抖动
                        if self.agentActiveToolStatus != nil {
                            self.agentActiveToolStatus = nil
                        }
                        let nextBubble = UserAgentBubbleDTO(bubbleId: bubbleId, text: text, emphasis: "normal")
                        if let existingIdx = self.streamingBubbles.firstIndex(where: { $0.bubbleId == bubbleId }) {
                            self.streamingBubbles[existingIdx] = nextBubble
                            if index == 0, self.streamingBubbles.count > 1, existingIdx == 0 {
                                self.streamingBubbles.removeSubrange(1...)
                            }
                        } else if index < self.streamingBubbles.count {
                            self.streamingBubbles[index] = nextBubble
                            if index == 0, self.streamingBubbles.count > 1 {
                                self.streamingBubbles.removeSubrange(1...)
                            }
                        } else {
                            self.streamingBubbles.append(nextBubble)
                        }
                    case .bubbleDone(let index, let bubble):
                        if let existingIdx = self.streamingBubbles.firstIndex(where: { $0.bubbleId == bubble.bubbleId }) {
                            self.streamingBubbles[existingIdx] = bubble
                        } else if index < self.streamingBubbles.count {
                            self.streamingBubbles[index] = bubble
                        } else {
                            self.streamingBubbles.append(bubble)
                        }
                    case .card(let card):
                        if !self.streamingCards.contains(where: { $0.id == card.id }) {
                            self.streamingCards.append(card)
                        }
                    case .guardBlocked(let assistantItem):
                        receivedTerminal = true
                        self.replaceOrAppendThreadItem(assistantItem)
                        self.resetAgentStreamingState()
                        self.agentLastSeq = max(self.agentLastSeq, assistantItem.seq)
                        self.persistAgentStateToDisk()
                    case .done(let assistantItem, let lastSeq):
                        receivedTerminal = true
                        self.replaceOrAppendThreadItem(assistantItem)
                        self.resetAgentStreamingState()
                        self.agentLastSeq = max(self.agentLastSeq, lastSeq)
                        self.persistAgentStateToDisk()
                        DesignTokens.selectionTick()
                    case .error(let message, let assistantItem):
                        receivedTerminal = true
                        if let assistantItem {
                            self.replaceOrAppendThreadItem(assistantItem)
                            self.agentLastSeq = max(self.agentLastSeq, assistantItem.seq)
                        } else {
                            self.agentError = message
                        }
                        self.resetAgentStreamingState()
                    }
                }
                if !receivedTerminal {
                    await self.loadAgentState(incremental: true)
                }
            } catch is CancellationError {
                return
            } catch {
                self.agentError = error.localizedDescription
                await self.loadAgentState(incremental: true)
                if self.activeOperationId == nil {
                    self.agentItems.removeAll { $0.itemId == optimisticUser.itemId }
                }
            }
        }
    }

    func replaceOrAppendThreadItem(_ item: UserThreadItemDTO, replacingPendingId: String? = nil) {
        if let pendingId = replacingPendingId,
           let idx = agentItems.firstIndex(where: { $0.itemId == pendingId }) {
            agentItems[idx] = item
            return
        }
        if item.role == "user",
           let clientId = item.clientMessageId, !clientId.isEmpty,
           let pendingIdx = agentItems.firstIndex(where: { $0.itemId == "pending_\(clientId)" }) {
            agentItems[pendingIdx] = item
            return
        }
        if let idx = agentItems.firstIndex(where: { $0.itemId == item.itemId }) {
            agentItems[idx] = item
        } else {
            agentItems.append(item)
            agentItems.sort { lhs, rhs in
                if lhs.seq != rhs.seq { return lhs.seq < rhs.seq }
                return lhs.createdAt < rhs.createdAt
            }
        }
    }

    func markBriefingRead(_ briefing: UserBriefingItemDTO, dismiss: Bool = false) {
        guard account.isSignedIn else { return }
        briefingMutationRevision += 1
        let rev = briefingMutationRevision
        if dismiss {
            agentBriefings.removeAll { $0.briefingId == briefing.briefingId }
        } else if let idx = agentBriefings.firstIndex(where: { $0.briefingId == briefing.briefingId }) {
            agentBriefings[idx].readAt = FinanceFormat.isoNow()
        }
        persistAgentStateToDisk()
        Task {
            if let res = try? await account.updateAgentBriefing(
                briefingId: briefing.briefingId,
                read: true,
                dismiss: dismiss
            ), self.briefingMutationRevision == rev {
                agentBriefings = res.briefings
                persistAgentStateToDisk()
            }
        }
    }

    func markAllBriefingsRead() {
        guard account.isSignedIn else { return }
        briefingMutationRevision += 1
        let rev = briefingMutationRevision
        let nowIso = FinanceFormat.isoNow()
        for idx in agentBriefings.indices where agentBriefings[idx].readAt == nil {
            agentBriefings[idx].readAt = nowIso
        }
        persistAgentStateToDisk()
        Task {
            if let res = try? await account.markAllAgentBriefingsRead(),
               self.briefingMutationRevision == rev {
                agentBriefings = res.briefings
                persistAgentStateToDisk()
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

    func deleteGuardrail(_ ruleId: String) async {
        guard account.isSignedIn else { return }
        do {
            let res = try await account.deleteAgentGuardrail(ruleId: ruleId)
            agentGuardrails = res.guardrails
            persistAgentStateToDisk()
            DesignTokens.lightImpact()
        } catch {
            agentError = error.localizedDescription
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

    func openBriefingTarget(_ target: UserBriefingTargetDTO) {
        DesignTokens.selectionTick()
        switch target {
        case .filing(let ticker, let filingKey, let accessionNumber):
            let normalized = ticker.uppercased()
            let accession = (accessionNumber?.isEmpty == false ? accessionNumber! : filingKey)
            selectedTicker = normalized
            companySubView = .stream
            pendingOpenAccession = PendingFilingTarget(ticker: normalized, accession: accession)
            activeDestination = .company
            isHomeBriefingSheetPresented = false
            Task { await loadCompanyBundle(ticker: normalized, force: false) }
        case .valuation(let ticker):
            selectCompany(ticker.uppercased())
            isHomeBriefingSheetPresented = false
        case .companyStream(let ticker):
            selectCompany(ticker.uppercased())
            companySubView = .stream
            isHomeBriefingSheetPresented = false
        case .marketReport(let researchKind, let reportId):
            isHomeBriefingSheetPresented = false
            // 宏观 / 行业已下沉为底层研报板块：统一以报告阅读器打开，不再跳转独立舞台
            if let match = researchReports.first(where: { $0.reportId == reportId }) {
                homeMarketReportSummary = match
            } else {
                Task {
                    await refreshResearchReports()
                    let kind = PublicResearchKind(rawValue: researchKind.lowercased()) ?? .macro
                    homeMarketReportSummary = researchReports.first(where: { $0.reportId == reportId })
                        ?? latestResearchReport(kind: kind)
                }
            }
        case .macroStage(_, let seriesId, _):
            isHomeBriefingSheetPresented = false
            selectDestination(.macro)
            if let seriesId, !seriesId.isEmpty {
                Task { await loadMacroSeries(seriesId: seriesId) }
            }
        case .portfolio:
            isHomeBriefingSheetPresented = false
            selectDestination(.portfolio)
        case .threadItem(let threadItemId):
            isHomeBriefingSheetPresented = false
            activeDestination = .home
            scrollToThreadItemId = threadItemId
        }
    }

}
