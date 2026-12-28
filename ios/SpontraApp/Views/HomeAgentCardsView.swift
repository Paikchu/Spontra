import SwiftUI

struct HomeAgentCardView: View {
    let card: UserAgentCardDTO
    let onExpand: () -> Void
    let onPromptFollowUp: (String) -> Void

    var body: some View {
        switch card {
        case .rebalanceSim(let simCard):
            RebalanceSimCardView(card: simCard, onPromptFollowUp: onPromptFollowUp)
        case .guardrailProposal(let proposal):
            GuardrailProposalCardView(card: proposal)
        case .reportLink(let report):
            ReportLinkCardView(card: report)
        case .brokerageStatus(let broker):
            BrokerageStatusCardView(card: broker)
        case .macroSignal(let macroCard):
            MacroSignalCardView(card: macroCard, onExpand: onExpand, onPromptFollowUp: onPromptFollowUp)
        case .onboardingChoice(let choice):
            OnboardingChoiceCardView(card: choice, onPromptFollowUp: onPromptFollowUp)
        case .watchlistSync(let syncCard):
            WatchlistSyncCardView(card: syncCard)
        case .brokerageConnect(let connectCard):
            BrokerageConnectCardView(card: connectCard, onPromptFollowUp: onPromptFollowUp)
        case .reportingCadence(let cadenceCard):
            ReportingCadenceCardView(card: cadenceCard)
        case .proactiveSignal(let signalCard):
            ProactiveSignalCardView(card: signalCard, onPromptFollowUp: onPromptFollowUp)
        case .unsupportedFallback(_, let title):
            HStack(spacing: 8) {
                Image(systemName: "info.circle")
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                Text(title)
                    .font(.caption)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
    }
}

private struct RebalanceSimCardView: View {
    @Environment(SpontraStore.self) private var store
    let card: RebalanceSimCardDTO
    let onPromptFollowUp: (String) -> Void

    @State private var activeSimulation: RebalanceSimulationResultDTO?
    @State private var adjustedTrimPct: Double?
    @State private var isSimulating = false

    private var simulation: RebalanceSimulationResultDTO {
        activeSimulation ?? card.simulation
    }

    private var primaryTrimAction: RebalanceActionInputDTO? {
        simulation.actions.first(where: { $0.action == "trim_pct" || $0.action == "add_pct" })
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Image(systemName: "slider.horizontal.below.square.and.square.filled")
                    .font(DesignTokens.Typography.cardTitle)
                    .foregroundStyle(DesignTokens.Colors.techCyan)

                Text(card.title)
                    .font(DesignTokens.Typography.cardTitle)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)

                Spacer(minLength: 4)

                if isSimulating {
                    ProgressView().controlSize(.mini)
                } else {
                    Text("只读推演")
                        .font(DesignTokens.Typography.badge)
                        .foregroundStyle(DesignTokens.Colors.techCyan)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(DesignTokens.Colors.techCyan.opacity(0.14), in: Capsule())
                }
            }

            if !card.summary.isEmpty {
                Text(card.summary)
                    .font(DesignTokens.Typography.bodyCompact)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 8) {
                metricDeltaCell(
                    title: "最大单票权重",
                    before: FinanceFormat.pct(simulation.before.top1WeightPct),
                    after: FinanceFormat.pct(simulation.after.top1WeightPct),
                    improved: simulation.after.top1WeightPct <= simulation.before.top1WeightPct
                )
                metricDeltaCell(
                    title: "现金占比",
                    before: FinanceFormat.pct(simulation.before.cashWeightPct),
                    after: FinanceFormat.pct(simulation.after.cashWeightPct),
                    improved: simulation.after.cashWeightPct >= simulation.before.cashWeightPct
                )
                metricDeltaCell(
                    title: "净敞口",
                    before: FinanceFormat.compactMoney(simulation.before.netExposure, currency: simulation.baseCurrency, compactThousands: true),
                    after: FinanceFormat.compactMoney(simulation.after.netExposure, currency: simulation.baseCurrency, compactThousands: true),
                    improved: abs(simulation.after.netExposure) <= abs(simulation.before.netExposure)
                )
                metricDeltaCell(
                    title: "杠杆倍数",
                    before: String(format: "%.2fx", simulation.before.leverageRatio),
                    after: String(format: "%.2fx", simulation.after.leverageRatio),
                    improved: simulation.after.leverageRatio <= simulation.before.leverageRatio
                )
            }

            if !simulation.stressComparison.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text("压力测试回撤对比")
                        .font(DesignTokens.Typography.badge)
                        .foregroundStyle(DesignTokens.Colors.textTertiary)

                    ForEach(simulation.stressComparison.prefix(2)) { row in
                        HStack(spacing: 6) {
                            Text(row.label)
                                .font(DesignTokens.Typography.meta)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .lineLimit(1)
                            Spacer(minLength: 6)
                            Text("\(FinanceFormat.signedPct(row.beforeDrawdownPct)) → \(FinanceFormat.signedPct(row.afterDrawdownPct))")
                                .font(DesignTokens.Typography.tickerCompact)
                                .foregroundStyle(
                                    row.deltaPnl >= 0
                                        ? DesignTokens.Colors.financialUp
                                        : DesignTokens.Colors.financialDown
                                )
                        }
                    }
                }
                .padding(10)
                .background(DesignTokens.Colors.elevated.opacity(0.65), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }

            if card.editable, let firstAction = primaryTrimAction {
                let currentPct = adjustedTrimPct ?? firstAction.value
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("\(firstAction.ticker) \(firstAction.action == "trim_pct" ? "减仓" : "加仓")比例")
                            .font(DesignTokens.Typography.metaEmphasis)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                        Spacer()
                        Text("\(Int(round(currentPct)))%")
                            .font(DesignTokens.Typography.tickerCompact)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                    }
                    HStack(spacing: 8) {
                        ForEach([15.0, 25.0, 40.0, 50.0], id: \.self) { step in
                            let selected = abs(currentPct - step) < 0.5
                            Button {
                                rerunWithPct(step, baseAction: firstAction)
                            } label: {
                                Text("\(Int(step))%")
                                    .font((selected ? DesignTokens.Typography.pillLabelSelected : DesignTokens.Typography.pillLabel).monospacedDigit())
                                    .foregroundStyle(selected ? .white : DesignTokens.Colors.textPrimary)
                                    .frame(maxWidth: .infinity)
                                    .frame(minHeight: 34)
                                    .background(
                                        selected ? DesignTokens.Colors.techBlue : DesignTokens.Colors.elevated,
                                        in: Capsule()
                                    )
                                    .frame(minHeight: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(selected ? .isSelected : [])
                            .disabled(isSimulating)
                        }
                    }
                }
            }

            Button {
                DesignTokens.lightImpact()
                let detail = simulation.appliedSummary.joined(separator: "、")
                onPromptFollowUp("基于「\(detail)」的推演结果，帮我细化分批执行的价格区间与触发条件。")
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "sparkles")
                        .font(DesignTokens.Typography.metaEmphasis)
                        .foregroundStyle(DesignTokens.Colors.techCyan)
                    Text("细化分批执行计划")
                        .font(DesignTokens.Typography.ctaLabel)
                }
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .frame(maxWidth: .infinity)
                .frame(minHeight: 44)
                .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            .buttonStyle(LiquidGlassPressStyle())
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface(lineWidth: 0.75)
    }

    private func rerunWithPct(_ pct: Double, baseAction: RebalanceActionInputDTO) {
        adjustedTrimPct = pct
        isSimulating = true
        let updatedActions = simulation.actions.map { act in
            if act.id == baseAction.id {
                return RebalanceActionInputDTO(
                    ticker: act.ticker,
                    positionId: act.positionId,
                    action: act.action,
                    value: pct,
                    note: act.note
                )
            }
            return act
        }
        Task {
            defer { isSimulating = false }
            if let next = await store.simulateRebalance(actions: updatedActions) {
                withAnimation(.easeOut(duration: 0.2)) {
                    activeSimulation = next
                }
                DesignTokens.selectionTick()
            }
        }
    }

    private func metricDeltaCell(title: String, before: String, after: String, improved: Bool) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title)
                .font(DesignTokens.Typography.micro)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
            HStack(spacing: 4) {
                Text(before)
                    .font(DesignTokens.Typography.metaNumeric)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                Image(systemName: "arrow.right")
                    .font(.system(size: 9, weight: .bold))
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                Text(after)
                    .font(DesignTokens.Typography.compactValue)
                    .foregroundStyle(improved ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialShift)
            }
            .lineLimit(1)
            .minimumScaleFactor(0.85)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesignTokens.Colors.elevated.opacity(0.55), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

private struct GuardrailProposalCardView: View {
    @Environment(SpontraStore.self) private var store
    let card: GuardrailProposalCardDTO

    @State private var isSaving = false

    private var effectiveDecision: String {
        store.guardrailCardDecisions[card.cardId] ?? card.decision
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "shield.lefthalf.filled")
                    .font(DesignTokens.Typography.cardTitle)
                    .foregroundStyle(DesignTokens.Colors.financialShift)

                Text(card.title)
                    .font(DesignTokens.Typography.cardTitle)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)

                Spacer()

                if effectiveDecision == "accepted" {
                    Label("已生效", systemImage: "checkmark.circle.fill")
                        .font(DesignTokens.Typography.badge)
                        .foregroundStyle(DesignTokens.Colors.financialUp)
                } else if effectiveDecision == "dismissed" {
                    Text("已忽略")
                        .font(DesignTokens.Typography.badge)
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                }
            }

            Text(card.rationale)
                .font(DesignTokens.Typography.bodyCompact)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)

            if effectiveDecision == "pending" {
                HStack(spacing: 10) {
                    Button {
                        applyGuardrail()
                    } label: {
                        HStack(spacing: 6) {
                            if isSaving {
                                ProgressView().controlSize(.mini).tint(.white)
                            }
                            Text("确认启用红线")
                                .font(DesignTokens.Typography.ctaLabel)
                        }
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .frame(minHeight: 44)
                        .background(DesignTokens.Colors.techBlue, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    }
                    .buttonStyle(LiquidGlassPressStyle())
                    .disabled(isSaving)

                    Button {
                        DesignTokens.selectionTick()
                        withAnimation(.easeOut(duration: 0.2)) {
                            store.guardrailCardDecisions[card.cardId] = "dismissed"
                        }
                    } label: {
                        Text("忽略")
                            .font(DesignTokens.Typography.rowTitle)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .padding(.horizontal, 18)
                            .frame(minHeight: 44)
                            .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .disabled(isSaving)
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface(lineWidth: 0.75)
    }

    private func applyGuardrail() {
        isSaving = true
        Task {
            defer { isSaving = false }
            if await store.saveGuardrail(card.guardrail) {
                DesignTokens.notifySuccess()
                withAnimation(.easeOut(duration: 0.2)) {
                    store.guardrailCardDecisions[card.cardId] = "accepted"
                }
            }
        }
    }
}

private struct ReportLinkCardView: View {
    @Environment(SpontraStore.self) private var store
    let card: ReportLinkCardDTO

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                if let ticker = card.ticker, !ticker.isEmpty {
                    CompanyLogoView(ticker: ticker, size: 34, cornerRadius: 9)
                } else {
                    ZStack {
                        RoundedRectangle(cornerRadius: 9, style: .continuous)
                            .fill(DesignTokens.Colors.techBlue.opacity(0.16))
                            .frame(width: 34, height: 34)
                        Image(systemName: "doc.text.magnifyingglass")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(DesignTokens.Colors.techBlue)
                    }
                }

                VStack(alignment: .leading, spacing: 2) {
                    Text(card.title)
                        .font(DesignTokens.Typography.cardTitle)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .lineLimit(2)

                    HStack(spacing: 6) {
                        Text(card.badge)
                            .font(DesignTokens.Typography.badge)
                            .foregroundStyle(DesignTokens.Colors.techCyan)
                        if let publishedAt = card.publishedAt, !publishedAt.isEmpty {
                            Text("· \(FinanceFormat.isoDay(publishedAt))")
                                .font(DesignTokens.Typography.microNumeric)
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                        }
                    }
                }
                Spacer(minLength: 0)
            }

            if !card.summary.isEmpty {
                Text(card.summary)
                    .font(DesignTokens.Typography.bodyCompact)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Button {
                DesignTokens.selectionTick()
                store.openBriefingTarget(card.target)
            } label: {
                HStack(spacing: 6) {
                    Text("查看完整分析报告")
                        .font(DesignTokens.Typography.ctaLabel)
                    Image(systemName: "arrow.right")
                        .font(DesignTokens.Typography.metaEmphasis)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .frame(maxWidth: .infinity)
                .frame(minHeight: 44)
                .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            .buttonStyle(LiquidGlassPressStyle())
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface(lineWidth: 0.75)
    }
}

private struct BrokerageStatusCardView: View {
    @Environment(SpontraStore.self) private var store
    let card: BrokerageStatusCardDTO

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                ZStack {
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(DesignTokens.Colors.elevated)
                        .frame(width: 40, height: 40)
                    Image(systemName: card.status == "disconnected" ? "link.badge.plus" : "briefcase.fill")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(
                            card.status == "disconnected"
                                ? DesignTokens.Colors.financialDown
                                : DesignTokens.Colors.techCyan
                        )
                }

                VStack(alignment: .leading, spacing: 3) {
                    Text(card.title)
                        .font(DesignTokens.Typography.cardTitle)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                    Text(card.subtitle)
                        .font(DesignTokens.Typography.bodyCompact)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .lineLimit(2)
                }
                Spacer(minLength: 0)
            }

            Button {
                DesignTokens.selectionTick()
                if card.actionKind == "refresh_portfolio" {
                    Task { await store.loadPortfolio(force: true) }
                } else {
                    store.selectDestination(.portfolio)
                }
            } label: {
                Text(card.actionLabel)
                    .font(DesignTokens.Typography.ctaLabel)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .frame(maxWidth: .infinity)
                    .frame(minHeight: 44)
                    .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            .buttonStyle(LiquidGlassPressStyle())
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface(lineWidth: 0.75)
    }
}

struct BriefingAnalysisDetailView: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    let route: BriefingAnalysisRoute
    @State private var attempt = 0
    @State private var loadedItem: UserThreadItemDTO?
    @State private var failure: String?
    @State private var firstCardVisible = false
    @State private var confirmed = false

    var body: some View {
        NavigationStack {
            ZStack {
                DesignTokens.Colors.canvas.ignoresSafeArea()
                if let failure {
                    ContentUnavailableView {
                        Label("未能加载这条分析", systemImage: "exclamationmark.triangle")
                    } description: {
                        Text(failure)
                    } actions: {
                        Button("重试") { attempt += 1 }
                            .buttonStyle(.borderedProminent)
                    }
                } else if let item = loadedItem {
                    ScrollView {
                        VStack(spacing: 14) {
                            switch route.topic {
                            case .portfolioNews:
                                newsAnalysis(item)
                                    .onScrollVisibilityChange(threshold: 0.01) { firstCardVisible = $0 }
                            case .companionAlerts:
                                VStack(alignment: .leading, spacing: 12) {
                                    ForEach(item.bubbles) { bubble in
                                        AgentMarkdownParagraph(text: bubble.text, isMuted: bubble.isMuted)
                                    }
                                    ForEach(item.cards) { card in
                                        HomeAgentCardView(card: card, onExpand: {}) { prompt in
                                            guard store.isCurrentAnalysis(route) else { return }
                                            if store.sendAgentMessage(text: prompt) { store.briefingAnalysis = nil }
                                        }
                                    }
                                }
                                .onScrollVisibilityChange(threshold: 0.01) { firstCardVisible = $0 }
                            case .macroSignal:
                                let cards = item.macroCards
                                ForEach(cards, id: \.cardId) { card in
                                    MacroSignalCardView(card: card, isDetail: true, onExpand: {}) { prompt in
                                        guard store.isCurrentAnalysis(route) else { return }
                                        if store.sendAgentMessage(text: prompt) { store.briefingAnalysis = nil }
                                    }
                                    .onScrollVisibilityChange(threshold: 0.01) { visible in
                                        if card.cardId == cards.first?.cardId { firstCardVisible = visible }
                                    }
                                }
                            }
                        }
                        .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
                        .padding(.vertical, 12)
                    }
                } else {
                    ProgressView("正在读取\(route.title)…")
                }
            }
            .navigationTitle(route.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    SheetCloseButton(fallbackTitle: "关闭") { store.briefingAnalysis = nil }
                }
            }
        }
        .task(id: attempt) { await load() }
        .task(id: firstCardVisible && scenePhase == .active) {
            guard !confirmed, firstCardVisible, scenePhase == .active, loadedItem != nil else { return }
            guard !Task.isCancelled, store.isCurrentAnalysis(route) else { return }
            confirmed = true
            store.markAnalysisVisible(route)
        }
    }

    private func newsAnalysis(_ item: UserThreadItemDTO) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(item.bubbles) { bubble in
                if bubble.id != item.bubbles.first?.id { Divider() }
                if bubble.id == item.bubbles.last?.id {
                    Text("核查来源与相关报道")
                        .font(DesignTokens.Typography.subSectionTitle)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
                AgentMarkdownParagraph(text: bubble.text, isMuted: bubble.isMuted)
            }
            Button {
                guard store.isCurrentAnalysis(route) else { return }
                store.briefingAnalysis = nil
                store.openBriefingTarget(.threadItem(threadItemId: item.itemId))
            } label: {
                Text("在对话中查看")
                    .font(DesignTokens.Typography.ctaLabel)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            .buttonStyle(.plain)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface(lineWidth: 0.75)
    }

    private func load() async {
        guard store.isCurrentAnalysis(route) else { return }
        failure = nil
        do {
            let item = try await store.account.fetchThreadItem(id: route.threadItemId)
            guard !Task.isCancelled, store.isCurrentAnalysis(route) else { return }
            guard let item, route.matches(item) else {
                failure = "未找到与这条提醒对应的\(route.title)。请稍后重试。"
                return
            }
            // A review can be replaced in place after a failed first attempt.
            store.replaceOrAppendThreadItem(item)
            store.persistAgentStateToDisk()
            loadedItem = item
        } catch {
            guard !Task.isCancelled, store.isCurrentAnalysis(route) else { return }
            failure = "暂时无法获取最新内容，请检查网络后重试。"
        }
    }
}

private struct MacroSignalCardView: View {
    @Environment(SpontraStore.self) private var store
    let card: MacroSignalCardDTO
    var isDetail = false
    let onExpand: () -> Void
    let onPromptFollowUp: (String) -> Void

    private var severityColor: Color {
        switch card.severity {
        case "high", "critical": DesignTokens.Colors.financialDown
        case "medium", "watch", "alert": DesignTokens.Colors.financialShift
        default: DesignTokens.Colors.techCyan
        }
    }

    var body: some View {
        let sections = MacroSignalCardDTO.portfolioSections(card.portfolioImpact)
        let portfolioDetails = isDetail ? sections.details : card.portfolioImpact
        VStack(alignment: .leading, spacing: 11) {
            HStack(alignment: .top, spacing: 8) {
                Text(card.badge)
                    .font(DesignTokens.Typography.badge)
                    .foregroundStyle(severityColor)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(severityColor.opacity(0.14), in: Capsule())

                Spacer(minLength: 4)

                Text(String(card.asOf.prefix(10)))
                    .font(DesignTokens.Typography.microNumeric)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
            }

            Text(card.title)
                .font(DesignTokens.Typography.cardTitle)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)

            if isDetail {
                if !sections.summary.isEmpty {
                    analysisSection("对组合的影响", text: sections.summary)
                }
                companyAnalysis
            }

            if !card.metrics.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(card.metrics, id: \.labelEn) { metric in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(metric.labelZh)
                                    .font(DesignTokens.Typography.micro)
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                                Text(metric.value)
                                    .font(DesignTokens.Typography.compactValue)
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        }
                    }
                }
            }

            if !card.whatItMeans.isEmpty {
                Text(card.whatItMeans)
                    .font(DesignTokens.Typography.bodyCompact)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if !portfolioDetails.isEmpty || !card.affectedHoldings.isEmpty {
                Divider()
                if !portfolioDetails.isEmpty {
                    analysisSection(isDetail ? "测算依据" : "对组合的影响", text: portfolioDetails)
                }
                ForEach(card.affectedHoldings.prefix(4)) { holding in
                    holdingImpact(holding)
                }
            }

            if !isDetail { companyAnalysis }

            if let next = card.valuationImpact, !next.isEmpty, next != card.portfolioImpact, next != card.whatItMeans {
                Divider()
                analysisSection("接下来看什么", text: next)
            }

            if !card.suggestedFollowUps.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(card.suggestedFollowUps.prefix(3), id: \.self) { prompt in
                            Button {
                                DesignTokens.selectionTick()
                                onPromptFollowUp(prompt)
                            } label: {
                                Text(prompt)
                                    .font(DesignTokens.Typography.pillLabel)
                                    .foregroundStyle(DesignTokens.Colors.techBlue)
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 7)
                                    .background(DesignTokens.Colors.techBlue.opacity(0.12), in: Capsule())
                                    .frame(minHeight: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }

            Button {
                DesignTokens.selectionTick()
                if isDetail { store.briefingAnalysis = nil }
                store.openBriefingTarget(card.target)
            } label: {
                HStack(spacing: 6) {
                    Text("查看宏观数据")
                        .font(DesignTokens.Typography.ctaLabel)
                    Image(systemName: "arrow.right")
                        .font(DesignTokens.Typography.metaEmphasis)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .frame(maxWidth: .infinity)
                .frame(minHeight: 44)
                .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            .buttonStyle(LiquidGlassPressStyle())
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface(lineWidth: 0.75)
    }

    @ViewBuilder
    private var companyAnalysis: some View {
        if let report = card.companyAnalysis {
            Divider()
            analysisSection("逐家公司看影响", text: report.summary)
            let first = report.companies.first { $0.status == "analyzed" }?.ticker
            ForEach(report.companies) { company in
                MacroCompanyDisclosure(company: company, onExpand: onExpand, expanded: isDetail && company.ticker == first)
            }
        }
    }

    private func analysisSection(_ title: String, text: String) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title)
                .font(DesignTokens.Typography.subSectionTitle)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
            Text(text)
                .font(DesignTokens.Typography.bodyCompactNumeric)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func holdingImpact(_ holding: MacroSignalCardHoldingImpactDTO) -> some View {
        let contribution = holding.contributionPctPoints ?? 0
        let color = contribution == 0 ? DesignTokens.Colors.techCyan
            : (contribution > 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)

        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(holding.ticker)
                .font(DesignTokens.Typography.tickerCompact)
                .foregroundStyle(color)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(color.opacity(0.12), in: Capsule())
                .fixedSize()
            Text(holding.note)
                .font(DesignTokens.Typography.bodyCompactNumeric)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}

private struct MacroCompanyDisclosure: View {
    let company: MacroCompanyAnalysisDTO.Company
    let onExpand: () -> Void
    @State var expanded: Bool

    var body: some View {
        DisclosureGroup(isExpanded: $expanded) {
            VStack(alignment: .leading, spacing: 12) {
                paragraph("盈利", company.earnings)
                paragraph("估值", company.valuation)
                paragraph("投资逻辑", company.thesis)
                paragraph("后续观察", company.watch)
                if let evidence = company.evidence, !evidence.isEmpty {
                    DisclosureGroup("查看原文") {
                        Text(evidence)
                            .font(DesignTokens.Typography.bodyCompact)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.vertical, 6)
                    }
                }
                if let url = company.sourceLink {
                    Link(destination: url) {
                        Label(company.sourceLabel.isEmpty ? "打开来源" : company.sourceLabel, systemImage: "arrow.up.right.square")
                    }
                } else if !company.sourceLabel.isEmpty {
                    Text(company.sourceLabel)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
                DisclosureGroup("如何管理我的投资逻辑") {
                    Text("在首页对话中发送以下指令，可替换买入理由。\n\n记录投资逻辑 \(company.ticker) 买入理由…\n查看投资逻辑 \(company.ticker)\n删除投资逻辑 \(company.ticker)")
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 6)
                }
            }
            .font(DesignTokens.Typography.bodyCompact)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.vertical, 8)
        } label: {
            HStack(spacing: 8) {
                Text(company.ticker).font(DesignTokens.Typography.ticker)
                if let weight = company.weightPct {
                    Text("\(weight.formatted(.number.precision(.fractionLength(0...2))))%")
                        .font(DesignTokens.Typography.bodyCompactNumeric)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
                if company.status != "analyzed" {
                    Text("资料不足")
                        .font(DesignTokens.Typography.meta)
                        .foregroundStyle(DesignTokens.Colors.financialShift)
                }
            }
            .frame(minHeight: 44)
        }
        .tint(DesignTokens.Colors.techBlue)
        .onChange(of: expanded) { _, _ in onExpand() }
    }

    @ViewBuilder
    private func paragraph(_ title: String, _ body: String) -> some View {
        if !body.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .font(DesignTokens.Typography.bodyCompactEmphasis)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Text(body)
                    .font(DesignTokens.Typography.bodyCompact)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .lineSpacing(3)
                    .textSelection(.enabled)
            }
        }
    }
}

// MARK: - 伴投引导、自选同步、券商入口、汇报节律与主动信号卡片

private struct OnboardingChoiceCardView: View {
    @Environment(SpontraStore.self) private var store
    let card: OnboardingChoiceCardDTO
    let onPromptFollowUp: (String) -> Void
    @State private var chosenValue: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Image(systemName: "sparkles")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.techBlue)
                Text(card.title)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
            }
            Text(card.subtitle)
                .font(.caption)
                .foregroundStyle(DesignTokens.Colors.textSecondary)

            VStack(spacing: 8) {
                ForEach(card.options) { option in
                    let isSelected = chosenValue == option.value || (card.selectedValues?.contains(option.value) ?? false)
                    Button {
                        chosenValue = option.value
                        DesignTokens.lightImpact()
                        store.sendAgentMessage(
                            text: "我选择：\(option.label)",
                            attachments: [
                                UserChatAttachmentDTO(
                                    kind: "onboarding_choice",
                                    ticker: nil,
                                    label: "\(card.step):\(option.value)（\(option.label)）"
                                )
                            ]
                        )
                    } label: {
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(option.label)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(isSelected ? .white : DesignTokens.Colors.textPrimary)
                                if let sub = option.subtitle, !sub.isEmpty {
                                    Text(sub)
                                        .font(.caption2)
                                        .foregroundStyle(isSelected ? .white.opacity(0.85) : DesignTokens.Colors.textSecondary)
                                }
                            }
                            Spacer(minLength: 6)
                            if let badge = option.badge, !badge.isEmpty {
                                Text(badge)
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(isSelected ? .white : DesignTokens.Colors.techCyan)
                                    .padding(.horizontal, 7)
                                    .padding(.vertical, 3)
                                    .background(
                                        isSelected ? Color.white.opacity(0.2) : DesignTokens.Colors.techCyan.opacity(0.14),
                                        in: Capsule()
                                    )
                            }
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(
                            isSelected ? DesignTokens.Colors.techBlue : DesignTokens.Colors.elevated.opacity(0.85),
                            in: RoundedRectangle(cornerRadius: 14, style: .continuous)
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(store.isAgentStreaming)
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 0.75)
        }
    }
}

private struct WatchlistSyncCardView: View {
    @Environment(SpontraStore.self) private var store
    let card: WatchlistSyncCardDTO

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "star.circle.fill")
                    .font(.subheadline)
                    .foregroundStyle(DesignTokens.Colors.techCyan)
                Text(card.title)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
            }
            Text(card.summary)
                .font(.caption)
                .foregroundStyle(DesignTokens.Colors.textSecondary)

            ForEach(card.items) { item in
                HStack(spacing: 10) {
                    CompanyLogoView(ticker: item.ticker, size: 26)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(item.ticker)
                                .font(.caption.weight(.bold).monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                            Text(item.isEtf ? "ETF" : (item.coverageTier == "full_research" ? "深度研报" : "行情+盯盘"))
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(item.coverageTier == "full_research" ? DesignTokens.Colors.techCyan : DesignTokens.Colors.textSecondary)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(DesignTokens.Colors.elevated, in: Capsule())
                        }
                        Text(item.displayName)
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .lineLimit(1)
                    }
                    Spacer()
                    Button {
                        store.selectCompany(item.ticker)
                    } label: {
                        Text("查看")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.techBlue)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .background(DesignTokens.Colors.techBlue.opacity(0.12), in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }

            if let unresolved = card.unresolved, !unresolved.isEmpty {
                Text("未解析：\(unresolved.joined(separator: "、"))（可补充美股代码重试）")
                    .font(.caption2)
                    .foregroundStyle(DesignTokens.Colors.financialDown)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 0.75)
        }
    }
}

private struct BrokerageConnectCardView: View {
    @Environment(SpontraStore.self) private var store
    let card: BrokerageConnectCardDTO
    let onPromptFollowUp: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: card.connected ? "checkmark.shield.fill" : "briefcase.fill")
                    .font(.subheadline)
                    .foregroundStyle(card.connected ? DesignTokens.Colors.financialUp : DesignTokens.Colors.techBlue)
                Text(card.title)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
            }
            Text(card.subtitle)
                .font(.caption)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)

            HStack(spacing: 8) {
                Button {
                    DesignTokens.lightImpact()
                    if card.primaryActionKind == "open_portfolio" {
                        store.selectDestination(.portfolio)
                    } else {
                        onPromptFollowUp("我想先添加几只关注的美股到自选股")
                    }
                } label: {
                    Text(card.primaryActionLabel)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .frame(minHeight: 38)
                        .background(DesignTokens.Colors.techBlue, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)

                if let secondary = card.secondaryActionLabel, !secondary.isEmpty {
                    Button {
                        onPromptFollowUp("暂时先不看账户，我想直接指定追踪的股票")
                    } label: {
                        Text(secondary)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .padding(.horizontal, 12)
                            .frame(minHeight: 38)
                            .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 0.75)
        }
    }
}

private struct ReportingCadenceCardView: View {
    @Environment(SpontraStore.self) private var store
    let card: ReportingCadenceCardDTO

    var body: some View {
        let push = store.account.macroPush
        let companionOn = push.isEnabled(.companionAlerts)
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "bell.badge.fill")
                    .font(.subheadline)
                    .foregroundStyle(DesignTokens.Colors.techCyan)
                Text(card.title)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
            }
            Text("汇报节律：\(card.cadenceLabelZh)")
                .font(.caption.weight(.semibold))
                .foregroundStyle(DesignTokens.Colors.textPrimary)
            Text("重点主动提醒：\(card.highPrioritySummary)")
                .font(.caption2)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
            Text("自动降噪过滤：\(card.mutedSummary)")
                .font(.caption2)
                .foregroundStyle(DesignTokens.Colors.textTertiary)

            if card.showPushOptIn && !companionOn {
                Button {
                    Task {
                        await push.set(.companionAlerts, enabled: true, account: store.account)
                    }
                } label: {
                    HStack(spacing: 6) {
                        if push.isRequesting { ProgressView().controlSize(.mini).tint(.white) }
                        Image(systemName: "iphone.radiowaves.left.and.right")
                        Text("开启锁屏伴投主动提醒")
                            .font(.caption.weight(.semibold))
                    }
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity)
                    .frame(minHeight: 38)
                    .background(DesignTokens.Colors.techBlue, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(push.isRequesting)
            } else if companionOn {
                Label("伴投锁屏提醒已开启", systemImage: "checkmark.circle.fill")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.financialUp)
            }
            Text("锁屏默认隐私脱敏，不显示持仓金额与账户详情。")
                .font(.caption2)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 0.75)
        }
    }
}

private struct ProactiveSignalCardView: View {
    @Environment(SpontraStore.self) private var store
    let card: ProactiveSignalCardDTO
    let onPromptFollowUp: (String) -> Void

    private var accent: Color {
        if card.severity == "high" { return DesignTokens.Colors.financialDown }
        if card.severity == "watch" { return DesignTokens.Colors.techCyan }
        return DesignTokens.Colors.techBlue
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Text(card.badge)
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(accent)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(accent.opacity(0.14), in: Capsule())
                if let ticker = card.ticker, !ticker.isEmpty {
                    Text(ticker)
                        .font(.caption2.weight(.bold).monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                }
                Spacer()
            }
            Text(card.title)
                .font(.subheadline.weight(.bold))
                .foregroundStyle(DesignTokens.Colors.textPrimary)
            Text(card.summary)
                .font(.caption)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)

            if !card.metrics.isEmpty {
                HStack(spacing: 8) {
                    ForEach(card.metrics.prefix(3)) { m in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(m.label).font(.caption2).foregroundStyle(DesignTokens.Colors.textTertiary)
                            Text(m.value).font(.caption.weight(.bold).monospacedDigit()).foregroundStyle(DesignTokens.Colors.textPrimary)
                        }
                        .padding(.horizontal, 8)
                        .padding(.vertical, 6)
                        .background(DesignTokens.Colors.elevated.opacity(0.75), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                }
            }

            HStack(spacing: 8) {
                if let followUp = card.suggestedFollowUp, !followUp.isEmpty {
                    Button {
                        onPromptFollowUp(followUp)
                    } label: {
                        Text("深入分析")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.white)
                            .frame(maxWidth: .infinity)
                            .frame(minHeight: 36)
                            .background(DesignTokens.Colors.techBlue, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                    .buttonStyle(.plain)
                }
                Button {
                    store.openBriefingTarget(card.target)
                } label: {
                    Text(card.actionLabel ?? "查看详情")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .padding(.horizontal, 12)
                        .frame(minHeight: 36)
                        .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)
            }
            Text("仅作只读研究与风控提醒，不构成投资建议。")
                .font(.caption2)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 0.75)
        }
    }
}
