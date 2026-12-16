import SwiftUI

struct HomeAgentCardView: View {
    @Environment(SpontraStore.self) private var store
    let card: UserAgentCardDTO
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
            MacroSignalCardView(card: macroCard, onPromptFollowUp: onPromptFollowUp)
        }
    }
}

// MARK: - 1. 调仓前后推演卡片（支持交互微调比例重算）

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
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.techCyan)

                Text(card.title)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)

                Spacer(minLength: 4)

                if isSimulating {
                    ProgressView().controlSize(.mini)
                } else {
                    Text("只读推演")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.techCyan)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(DesignTokens.Colors.techCyan.opacity(0.14), in: Capsule())
                }
            }

            if !card.summary.isEmpty {
                Text(card.summary)
                    .font(.footnote)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            // 调仓前后核心指标网格
            LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 8) {
                metricDeltaCell(
                    title: "最大单票权重",
                    before: "\(formatPct(simulation.before.top1WeightPct))",
                    after: "\(formatPct(simulation.after.top1WeightPct))",
                    improved: simulation.after.top1WeightPct <= simulation.before.top1WeightPct
                )
                metricDeltaCell(
                    title: "现金占比",
                    before: "\(formatPct(simulation.before.cashWeightPct))",
                    after: "\(formatPct(simulation.after.cashWeightPct))",
                    improved: simulation.after.cashWeightPct >= simulation.before.cashWeightPct
                )
                metricDeltaCell(
                    title: "净敞口",
                    before: formatCompactCurrency(simulation.before.netExposure, currency: simulation.baseCurrency),
                    after: formatCompactCurrency(simulation.after.netExposure, currency: simulation.baseCurrency),
                    improved: abs(simulation.after.netExposure) <= abs(simulation.before.netExposure)
                )
                metricDeltaCell(
                    title: "杠杆倍数",
                    before: String(format: "%.2fx", simulation.before.leverageRatio),
                    after: String(format: "%.2fx", simulation.after.leverageRatio),
                    improved: simulation.after.leverageRatio <= simulation.before.leverageRatio
                )
            }

            // 压力测试回撤变化（展示前 2 条代表性情景）
            if !simulation.stressComparison.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text("压力测试回撤对比")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textTertiary)

                    ForEach(simulation.stressComparison.prefix(2)) { row in
                        HStack(spacing: 6) {
                            Text(row.label)
                                .font(.caption)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .lineLimit(1)
                            Spacer(minLength: 6)
                            Text("\(formatSignedPct(row.beforeDrawdownPct)) → \(formatSignedPct(row.afterDrawdownPct))")
                                .font(.caption.weight(.semibold).monospacedDigit())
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

            // 卡片内一键微调减/加仓比例并重算
            if card.editable, let firstAction = primaryTrimAction {
                let currentPct = adjustedTrimPct ?? firstAction.value
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("\(firstAction.ticker) \(firstAction.action == "trim_pct" ? "减仓" : "加仓")比例")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                        Spacer()
                        Text("\(Int(round(currentPct)))%")
                            .font(.caption.weight(.bold).monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                    }
                    HStack(spacing: 8) {
                        ForEach([15.0, 25.0, 40.0, 50.0], id: \.self) { step in
                            let selected = abs(currentPct - step) < 0.5
                            Button {
                                rerunWithPct(step, baseAction: firstAction)
                            } label: {
                                Text("\(Int(step))%")
                                    .font(.caption2.weight(.semibold).monospacedDigit())
                                    .foregroundStyle(selected ? .white : DesignTokens.Colors.textPrimary)
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 7)
                                    .background(
                                        selected ? DesignTokens.Colors.techBlue : DesignTokens.Colors.elevated,
                                        in: Capsule()
                                    )
                            }
                            .buttonStyle(.plain)
                            .disabled(isSimulating)
                        }
                    }
                }
            }

            // 底部行动按钮（呼应 ChatGPT Dots 宽按钮风格）
            Button {
                let detail = simulation.appliedSummary.joined(separator: "、")
                onPromptFollowUp("基于「\(detail)」的推演结果，帮我细化分批执行的价格区间与触发条件。")
            } label: {
                Text("细化分批执行计划")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .frame(maxWidth: .infinity)
                    .frame(minHeight: 42)
                    .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            .buttonStyle(.plain)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 0.75)
        }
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
                .font(.caption2)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
            HStack(spacing: 4) {
                Text(before)
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                Image(systemName: "arrow.right")
                    .font(.system(size: 9, weight: .bold))
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                Text(after)
                    .font(.caption.weight(.bold).monospacedDigit())
                    .foregroundStyle(improved ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialShift)
            }
            .lineLimit(1)
            .minimumScaleFactor(0.85)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesignTokens.Colors.elevated.opacity(0.55), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private func formatPct(_ value: Double) -> String {
        String(format: "%.1f%%", value)
    }

    private func formatSignedPct(_ value: Double) -> String {
        String(format: "%+.1f%%", value)
    }

    private func formatCompactCurrency(_ value: Double, currency: String) -> String {
        let absVal = abs(value)
        let sign = value < 0 ? "-" : ""
        let prefix = currency == "USD" ? "$" : "\(currency) "
        if absVal >= 1_000_000 {
            return String(format: "%@%@%.2fM", sign, prefix, absVal / 1_000_000)
        }
        if absVal >= 1_000 {
            return String(format: "%@%@%.1fK", sign, prefix, absVal / 1_000)
        }
        return String(format: "%@%@%.0f", sign, prefix, absVal)
    }
}

// MARK: - 2. 个人风控红线确认卡片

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
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.financialShift)

                Text(card.title)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)

                Spacer()

                if effectiveDecision == "accepted" {
                    Label("已生效", systemImage: "checkmark.circle.fill")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.financialUp)
                } else if effectiveDecision == "dismissed" {
                    Text("已忽略")
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                }
            }

            Text(card.rationale)
                .font(.footnote)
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
                                .font(.subheadline.weight(.semibold))
                        }
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .frame(minHeight: 42)
                        .background(DesignTokens.Colors.techBlue, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .disabled(isSaving)

                    Button {
                        withAnimation(.easeOut(duration: 0.2)) {
                            store.guardrailCardDecisions[card.cardId] = "dismissed"
                        }
                    } label: {
                        Text("忽略")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .padding(.horizontal, 18)
                            .frame(minHeight: 42)
                            .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .disabled(isSaving)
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

    private func applyGuardrail() {
        isSaving = true
        Task {
            defer { isSaving = false }
            if await store.saveGuardrail(card.guardrail) != nil {
                withAnimation(.easeOut(duration: 0.2)) {
                    store.guardrailCardDecisions[card.cardId] = "accepted"
                }
            }
        }
    }
}

// MARK: - 3. 站内研报 / 财报直达卡片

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
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .lineLimit(2)

                    HStack(spacing: 6) {
                        Text(card.badge)
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.techCyan)
                        if let publishedAt = card.publishedAt, !publishedAt.isEmpty {
                            Text("· \(String(publishedAt.prefix(10)))")
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                        }
                    }
                }
                Spacer(minLength: 0)
            }

            if !card.summary.isEmpty {
                Text(card.summary)
                    .font(.footnote)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Button {
                store.openBriefingTarget(card.target)
            } label: {
                Text("查看完整分析报告")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .frame(maxWidth: .infinity)
                    .frame(minHeight: 42)
                    .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            .buttonStyle(.plain)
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

// MARK: - 4. 券商连接状态卡片（复刻 Dots IBKR 连接卡风格）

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
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                    Text(card.subtitle)
                        .font(.caption)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .lineLimit(2)
                }
                Spacer(minLength: 0)
            }

            Button {
                if card.actionKind == "refresh_portfolio" {
                    Task { await store.loadPortfolio(force: true) }
                } else {
                    store.selectDestination(.portfolio)
                }
            } label: {
                Text(card.actionLabel)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .frame(maxWidth: .infinity)
                    .frame(minHeight: 42)
                    .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            .buttonStyle(.plain)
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

// MARK: - 5. 宏观异动与持仓传导卡片

private struct MacroSignalCardView: View {
    @Environment(SpontraStore.self) private var store
    let card: MacroSignalCardDTO
    let onPromptFollowUp: (String) -> Void

    private var severityColor: Color {
        switch card.severity {
        case "high", "critical": DesignTokens.Colors.financialDown
        case "medium", "watch": DesignTokens.Colors.financialShift
        default: DesignTokens.Colors.techCyan
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            HStack(alignment: .top, spacing: 8) {
                Text(card.badge)
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(severityColor)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(severityColor.opacity(0.14), in: Capsule())

                Spacer(minLength: 4)

                Text(String(card.asOf.prefix(10)))
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
            }

            Text(card.title)
                .font(.subheadline.weight(.bold))
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)

            if !card.metrics.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(card.metrics, id: \.labelEn) { metric in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(metric.labelZh)
                                    .font(.caption2)
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                                Text(metric.value)
                                    .font(.caption.weight(.bold).monospacedDigit())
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
                    .font(.footnote)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if !card.portfolioImpact.isEmpty {
                Text("组合传导：\(card.portfolioImpact)")
                    .font(.caption)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if !card.affectedHoldings.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(card.affectedHoldings.prefix(4))) { holding in
                        HStack(alignment: .top, spacing: 6) {
                            Text(holding.ticker)
                                .font(.caption2.weight(.bold).monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.techCyan)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(DesignTokens.Colors.techCyan.opacity(0.14), in: Capsule())
                            Text(holding.note)
                                .font(.caption2)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
            }

            if !card.suggestedFollowUps.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(card.suggestedFollowUps.prefix(3), id: \.self) { prompt in
                            Button {
                                onPromptFollowUp(prompt)
                            } label: {
                                Text(prompt)
                                    .font(.caption2.weight(.medium))
                                    .foregroundStyle(DesignTokens.Colors.techBlue)
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 6)
                                    .background(DesignTokens.Colors.techBlue.opacity(0.12), in: Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }

            Button {
                store.openBriefingTarget(card.target)
            } label: {
                Text("查看宏观与利差详情")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .frame(maxWidth: .infinity)
                    .frame(minHeight: 42)
                    .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            .buttonStyle(.plain)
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
