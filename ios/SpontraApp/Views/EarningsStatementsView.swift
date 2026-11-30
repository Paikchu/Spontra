import SwiftUI

struct EarningsStatementsView: View {
    @Environment(SpontraStore.self) private var store

    let periodTarget: StatementPeriodTarget
    let periodHeading: String
    let flowResponse: CompanyFlowAPIResponse?
    let capitalResponse: CapitalAPIResponse?
    let revenueSegments: [String: [StatementRevenueSegment]]
    let isLoading: Bool
    @Binding var statement: CompanyStatement
    @Binding var selectedPeriodEnd: String?
    @Binding var fallbackToLatest: Bool
    let onRetry: () -> Void

    private var flowQuarters: [BusinessFlowQuarterDTO] { flowResponse?.allFlowQuarters ?? [] }
    private var capitalQuarters: [CapitalQuarterDTO] { capitalResponse?.capital?.quarters ?? [] }

    private var failedToLoadStatement: Bool {
        switch statement {
        case .profit: flowResponse == nil || flowResponse?.status == "failed"
        case .cash, .balance: capitalResponse == nil || capitalResponse?.status == "failed"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            statementHeader

            Group {
                if isLoading {
                    ProgressView()
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .accessibilityLabel("\(statement.label)加载中")
                } else if failedToLoadStatement {
                    VStack(spacing: 10) {
                        Text("\(statement.label)加载失败")
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                        Button("重试", action: onRetry)
                            .tint(DesignTokens.Colors.techCyan)
                    }
                    .font(.footnote)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    GeometryReader { geometry in
                        charts(in: geometry.size)
                            .transaction(value: statement) { transaction in
                                transaction.animation = nil
                                transaction.disablesAnimations = true
                            }
                    }
                    .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
                }
            }
        }
        .padding(.top, 8)
        .padding(.bottom, 8)
    }

    private var statementHeader: some View {
        ViewThatFits(in: .horizontal) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 8) {
                    statementTabs.fixedSize(horizontal: true, vertical: false)
                    Spacer(minLength: 0)
                    comparisonTabs
                }
                period
            }

            VStack(alignment: .leading, spacing: 0) {
                statementTabs

                HStack(spacing: 8) {
                    period
                    Spacer(minLength: 0)
                    comparisonTabs
                }
            }
        }
        .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
    }

    private var statementTabs: some View {
        HStack(spacing: 0) {
            ForEach(CompanyStatement.allCases, id: \.self) { item in
                control(item.label, selected: statement == item) {
                    DesignTokens.selectionTick()
                    statement = item
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("报表类型")
    }

    private var comparisonTabs: some View {
        HStack(spacing: 0) {
            ForEach(StatementComparison.allCases, id: \.self) { comparison in
                let available = comparisonIsAvailable(comparison)
                control(comparison.label, selected: resolvedComparison == comparison) {
                    DesignTokens.selectionTick()
                    store.statementComparison = comparison
                }
                .disabled(!available)
                .opacity(available ? 1 : 0.5)
            }
        }
        .fixedSize(horizontal: true, vertical: false)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("比较基准")
    }

    @ViewBuilder
    private var period: some View {
        if let dateLabel = periodLabel, !isLoading {
            if statement == .cash && cashPeriods.count > 1 {
                Menu {
                    ForEach(cashPeriods, id: \.periodEnd) { quarter in
                        Button {
                            selectedPeriodEnd = quarter.periodEnd
                        } label: {
                            if quarter.periodEnd == activeCashQuarter?.periodEnd {
                                Label(cashPeriodTitle(quarter), systemImage: "checkmark")
                            } else {
                                Text(cashPeriodTitle(quarter))
                            }
                        }
                    }
                } label: {
                    HStack(spacing: 5) {
                        periodText(dateLabel)
                        Image(systemName: "chevron.up.chevron.down")
                            .font(.caption2)
                    }
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .accessibilityLabel("现金流期间")
                .accessibilityValue(dateLabel)
            } else {
                periodText(dateLabel)
            }
        }
    }

    private func periodText(_ label: String) -> some View {
        Text(label)
            .font(.caption.monospacedDigit())
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .foregroundStyle(DesignTokens.Colors.textSecondary)
    }

    private func control(_ label: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(label)
                .font(.footnote.weight(.medium))
                .lineLimit(1)
                .minimumScaleFactor(0.68)
                .foregroundStyle(selected ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
                .padding(.horizontal, 7)
                .padding(.vertical, 6)
                .background(selected ? DesignTokens.Colors.elevated : .clear, in: Capsule())
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    // MARK: - Period Matching & Anchoring

    private var matchedFlowQuarter: BusinessFlowQuarterDTO? {
        guard periodTarget.hasCriteria else { return flowQuarters.first }
        return periodTarget.match(
            in: flowQuarters,
            periodEnd: \.periodEnd,
            fiscalYear: \.fiscalYear,
            fiscalQuarter: \.fiscalQuarter
        )
    }

    private var activeFlowQuarter: BusinessFlowQuarterDTO? {
        if let selected = selectedPeriodEnd {
            if let exact = flowQuarters.first(where: { $0.periodEnd == selected }) {
                return exact
            }
            if let near = StatementPeriodTarget(periodEnd: selected, fiscalYear: nil, fiscalQuarter: nil)
                .match(in: flowQuarters, periodEnd: \.periodEnd) {
                return near
            }
        }
        if let matchedFlowQuarter {
            return matchedFlowQuarter
        }
        return fallbackToLatest ? flowQuarters.first : nil
    }

    private var flowAnchorPeriodEnd: String? {
        if fallbackToLatest && matchedFlowQuarter == nil {
            return flowQuarters.first?.periodEnd
        }
        return matchedFlowQuarter?.periodEnd ?? periodTarget.normalizedPeriodEnd
    }

    private var allCashPeriods: [CapitalQuarterDTO] {
        capitalQuarters
            .filter { $0.cashFlow != nil || $0.yearToDate != nil }
            .sorted { $0.periodEnd > $1.periodEnd }
    }

    private var matchedCashQuarter: CapitalQuarterDTO? {
        guard periodTarget.hasCriteria else { return allCashPeriods.first }
        return periodTarget.match(
            in: allCashPeriods,
            periodEnd: \.periodEnd,
            fiscalYear: \.fiscalYear,
            fiscalQuarter: \.fiscalQuarter
        )
    }

    private var cashAnchorPeriodEnd: String? {
        if fallbackToLatest && matchedCashQuarter == nil {
            return allCashPeriods.first?.periodEnd
        }
        return matchedCashQuarter?.periodEnd ?? matchedFlowQuarter?.periodEnd ?? periodTarget.normalizedPeriodEnd
    }

    private var cashPeriods: [CapitalQuarterDTO] {
        guard let anchor = cashAnchorPeriodEnd else { return allCashPeriods }
        let upToAnchor = allCashPeriods.filter { $0.periodEnd <= anchor }
        return upToAnchor.isEmpty ? allCashPeriods : upToAnchor
    }

    private var activeCashQuarter: CapitalQuarterDTO? {
        if let selected = selectedPeriodEnd {
            if let exact = allCashPeriods.first(where: { $0.periodEnd == selected }) {
                return exact
            }
            if let near = StatementPeriodTarget(periodEnd: selected, fiscalYear: nil, fiscalQuarter: nil)
                .match(in: allCashPeriods, periodEnd: \.periodEnd) {
                return near
            }
        }
        if let matchedCashQuarter {
            return matchedCashQuarter
        }
        return fallbackToLatest ? allCashPeriods.first : nil
    }

    private var allBalancePeriods: [CapitalQuarterDTO] {
        capitalQuarters
            .filter { $0.balanceSheet != nil }
            .sorted { $0.periodEnd > $1.periodEnd }
    }

    private var matchedBalanceQuarter: CapitalQuarterDTO? {
        guard periodTarget.hasCriteria else { return allBalancePeriods.first }
        return periodTarget.match(
            in: allBalancePeriods,
            periodEnd: \.periodEnd,
            fiscalYear: \.fiscalYear,
            fiscalQuarter: \.fiscalQuarter
        )
    }

    private var balanceAnchorPeriodEnd: String? {
        if fallbackToLatest && matchedBalanceQuarter == nil {
            return allBalancePeriods.first?.periodEnd
        }
        return matchedBalanceQuarter?.periodEnd ?? matchedFlowQuarter?.periodEnd ?? periodTarget.normalizedPeriodEnd
    }

    private var activeBalanceQuarter: CapitalQuarterDTO? {
        if let selected = selectedPeriodEnd {
            if let exact = allBalancePeriods.first(where: { $0.periodEnd == selected }) {
                return exact
            }
            if let near = StatementPeriodTarget(periodEnd: selected, fiscalYear: nil, fiscalQuarter: nil)
                .match(in: allBalancePeriods, periodEnd: \.periodEnd) {
                return near
            }
        }
        if let matchedBalanceQuarter {
            return matchedBalanceQuarter
        }
        return fallbackToLatest ? allBalancePeriods.first : nil
    }

    private var periodLabel: String? {
        switch statement {
        case .profit:
            guard let q = activeFlowQuarter else { return nil }
            return [q.fiscalPeriod?.shortLabel, StatementFormatter.formatDate(q.periodEnd), "单季", q.currency]
                .compactMap { $0 }.joined(separator: " · ")
        case .cash:
            guard let q = activeCashQuarter, let cash = q.cashFlow ?? q.yearToDate else { return nil }
            let kind = q.cashFlow != nil ? "单季" : "累计"
            return "\(StatementFormatter.formatDate(cash.periodStart))–\(StatementFormatter.formatDate(cash.periodEnd)) · \(kind)"
        case .balance:
            guard let b = activeBalanceQuarter?.balanceSheet else { return nil }
            return "截至 \(StatementFormatter.formatDate(b.asOf))"
        }
    }

    private func cashPeriodTitle(_ quarter: CapitalQuarterDTO) -> String {
        let date = StatementFormatter.formatDate(quarter.periodEnd)
        return "\(date) · \(quarter.cashFlow != nil ? "单季" : "累计")"
    }

    private var visibleRevenueGrowth: [StatementComparison: [String: Double]] {
        guard let history = flowResponse?.history else { return [:] }
        let sortedEnds = history.quarters.map(\.periodEnd).sorted()
        let anchoredEnds: [String]
        if let anchor = flowAnchorPeriodEnd {
            let upToAnchor = sortedEnds.filter { $0 <= anchor }
            anchoredEnds = upToAnchor.isEmpty ? sortedEnds : upToAnchor
        } else {
            anchoredEnds = sortedEnds
        }
        let visible = Set(anchoredEnds.suffix(5))
        var result: [StatementComparison: [String: Double]] = [:]
        for comparison in StatementComparison.allCases {
            result[comparison] = history.growthRates(for: comparison).filter { visible.contains($0.key) }
        }
        return result
    }

    private var resolvedComparison: StatementComparison? {
        let requested = store.statementComparison ?? .yearOverYear
        return comparisonIsAvailable(requested) ? requested : StatementComparison.allCases.first(where: comparisonIsAvailable)
    }

    private func comparisonIsAvailable(_ comparison: StatementComparison) -> Bool {
        statement == .profit && visibleRevenueGrowth[comparison]?.isEmpty == false
    }

    private var cashTrendSeries: [CapitalTrendSeries] {
        guard let active = activeCashQuarter?.cashFlow else { return [] }
        let recent = cashPeriods.reversed()
            .compactMap { quarter -> (CapitalQuarterDTO, CashFlowStatementDTO)? in
                guard let cash = quarter.cashFlow, cash.currency == active.currency else { return nil }
                return (quarter, cash)
            }
            .suffix(5)
        guard recent.count > 1 else { return [] }

        func points(for section: KeyPath<CashFlowStatementDTO, CashFlowSectionDTO>) -> [CapitalTrendPoint] {
            recent.map { quarter, cash in
                CapitalTrendPoint(
                    periodEnd: quarter.periodEnd,
                    periodLabel: capitalPeriodLabel(quarter),
                    value: cash[keyPath: section].numericTotal
                )
            }
        }
        return [
            CapitalTrendSeries(id: "operating", title: "经营现金流", accent: StatementChartColors.flowProfit, points: points(for: \.operating)),
            CapitalTrendSeries(id: "investing", title: "投资现金流", accent: StatementChartColors.biz4, points: points(for: \.investing)),
            CapitalTrendSeries(id: "financing", title: "筹资现金流", accent: StatementChartColors.biz3, points: points(for: \.financing)),
        ]
    }

    private var balanceTrendSeries: [CapitalTrendSeries] {
        let candidates: [CapitalQuarterDTO]
        if let anchor = balanceAnchorPeriodEnd {
            let upToAnchor = allBalancePeriods.filter { $0.periodEnd <= anchor }
            candidates = upToAnchor.isEmpty ? allBalancePeriods : upToAnchor
        } else {
            candidates = allBalancePeriods
        }
        let sorted = candidates.reversed().suffix(5)
        guard !sorted.isEmpty else { return [] }

        let assetPoints = sorted.compactMap { q -> CapitalTrendPoint? in
            guard let b = q.balanceSheet else { return nil }
            return CapitalTrendPoint(periodEnd: q.periodEnd, periodLabel: capitalPeriodLabel(q), value: Double(b.totals.assets) ?? 0)
        }
        let debtPoints = sorted.compactMap { q -> CapitalTrendPoint? in
            guard let b = q.balanceSheet else { return nil }
            let debt = b.liabilities.filter { $0.group == "debt" || $0.group == "leases" }.reduce(0) { $0 + $1.numericValue }
            return CapitalTrendPoint(periodEnd: q.periodEnd, periodLabel: capitalPeriodLabel(q), value: debt)
        }
        let cashPoints = sorted.compactMap { q -> CapitalTrendPoint? in
            guard let b = q.balanceSheet else { return nil }
            let cash = b.assets.filter { $0.group == "cash" }.reduce(0) { $0 + $1.numericValue }
            return CapitalTrendPoint(periodEnd: q.periodEnd, periodLabel: capitalPeriodLabel(q), value: cash)
        }
        return [
            CapitalTrendSeries(id: "assets", title: "总资产", accent: StatementChartColors.biz4, points: assetPoints),
            CapitalTrendSeries(id: "debt", title: "债务及租赁", accent: StatementChartColors.flowExpense, points: debtPoints),
            CapitalTrendSeries(id: "cash", title: "现金储备", accent: StatementChartColors.chart1, points: cashPoints),
        ]
    }

    private func capitalPeriodLabel(_ quarter: CapitalQuarterDTO) -> String {
        let reported = flowResponse?.history?.quarters.first { $0.periodEnd == quarter.periodEnd }?.fiscalPeriod
        return (quarter.fiscalPeriod ?? reported)?.shortLabel ?? StatementFormatter.compactPeriodEnd(quarter.periodEnd)
    }

    @ViewBuilder
    private func charts(in size: CGSize) -> some View {
        let plotHeight = min(168, max(64, size.height * 0.29))
        let compact = size.height < 420
        switch statement {
        case .profit:
            if let q = activeFlowQuarter {
                let trendPeriods = Set((flowAnchorPeriodEnd.map { anchor in
                    flowQuarters.filter { $0.periodEnd <= anchor }
                } ?? flowQuarters).map(\.periodEnd))
                NativeFlowChartView(
                    quarter: q,
                    availablePeriods: trendPeriods.isEmpty ? Set(flowQuarters.map(\.periodEnd)) : trendPeriods,
                    revenueHistory: flowResponse?.history,
                    revenueSegments: revenueSegments,
                    revenueGrowth: resolvedComparison.flatMap { visibleRevenueGrowth[$0] } ?? [:],
                    availableSize: size,
                    anchorPeriodEnd: flowAnchorPeriodEnd,
                    onSelectPeriod: { selectedPeriodEnd = $0 }
                )
            } else {
                emptyStatementView(
                    message: flowResponse?.status == "preparing" ? "利润表数据准备中" : "暂无 \(periodHeading) 利润表",
                    latestPeriod: flowQuarters.first?.periodEnd
                )
            }
        case .cash:
            if let q = activeCashQuarter, let cash = q.cashFlow ?? q.yearToDate {
                NativePoolChartView(
                    pool: PoolModelBuilder.buildCashPool(from: cash),
                    leftHeader: "现金来源",
                    rightHeader: "现金去向",
                    trendSeries: cashTrendSeries,
                    currentPeriodEnd: q.periodEnd,
                    plotHeight: plotHeight,
                    compact: compact,
                    onSelectPeriod: { selectedPeriodEnd = $0 }
                )
            } else {
                emptyStatementView(
                    message: "暂无 \(periodHeading) 现金流",
                    latestPeriod: allCashPeriods.first?.periodEnd
                )
            }
        case .balance:
            if let q = activeBalanceQuarter, let b = q.balanceSheet {
                NativePoolChartView(
                    pool: PoolModelBuilder.buildBalancePool(from: b),
                    leftHeader: "资金来源",
                    rightHeader: "资金去向",
                    trendSeries: balanceTrendSeries,
                    currentPeriodEnd: q.periodEnd,
                    plotHeight: plotHeight,
                    compact: compact,
                    onSelectPeriod: { selectedPeriodEnd = $0 }
                )
            } else {
                emptyStatementView(
                    message: "暂无 \(periodHeading) 资产负债表",
                    latestPeriod: allBalancePeriods.first?.periodEnd
                )
            }
        }
    }

    private func emptyStatementView(message: String, latestPeriod: String?) -> some View {
        VStack(spacing: 12) {
            Text(message)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .multilineTextAlignment(.center)
            if let latestPeriod {
                Button("查看最近一期（\(StatementFormatter.formatDate(latestPeriod))）") {
                    DesignTokens.selectionTick()
                    fallbackToLatest = true
                    selectedPeriodEnd = latestPeriod
                }
                .tint(DesignTokens.Colors.techCyan)
            }
        }
        .font(.footnote)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
