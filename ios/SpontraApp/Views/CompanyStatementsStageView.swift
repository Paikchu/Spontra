import SwiftUI

struct CompanyStatementsStageView: View {
    @Environment(SpontraStore.self) private var store
    let ticker: String

    @State private var flowQuarters: [BusinessFlowQuarterDTO] = []
    @State private var revenueHistory: RevenueHistoryDTO?
    @State private var revenueSegments: [String: [StatementRevenueSegment]] = [:]
    @State private var capitalQuarters: [CapitalQuarterDTO] = []
    @State private var selectedPeriodEnd: String?
    @State private var isLoading = true
    @State private var errorMessage: String?
    @State private var attempt = 0

    private var statement: CompanyStatement { store.companyStatement }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            statementHeader

            Group {
                if isLoading {
                    ProgressView()
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .accessibilityLabel("\(statement.label)加载中")
                } else if let errorMessage {
                    VStack(spacing: 10) {
                        Text(errorMessage)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                        Button("重试") {
                            attempt += 1
                        }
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
        .padding(.top, DesignTokens.Layout.topSafeClearance)
        .padding(.bottom, DesignTokens.Layout.companyDockHeight + DesignTokens.Layout.statementDockFadeHeight + 6)
        .task(id: "\(ticker)-\(attempt)") {
            await loadData()
        }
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
            ForEach(CompanyStatement.allCases, id: \.self) { statement in
                control(statement.label, selected: self.statement == statement) {
                    DesignTokens.selectionTick()
                    store.companyStatement = statement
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
            Text(dateLabel)
                .font(.caption.monospacedDigit())
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
        }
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

    private var activeFlowQuarter: BusinessFlowQuarterDTO? {
        if let selected = selectedPeriodEnd,
           let matched = flowQuarters.first(where: { $0.periodEnd == selected }) {
            return matched
        }
        return flowQuarters.max(by: { $0.periodEnd < $1.periodEnd })
    }

    private var activeCashQuarter: CapitalQuarterDTO? {
        let valid = capitalQuarters
            .filter { $0.cashFlow != nil || $0.yearToDate != nil }
            .sorted { $0.periodEnd > $1.periodEnd }
        if let selected = selectedPeriodEnd,
           let matched = valid.first(where: { $0.periodEnd == selected }) {
            return matched
        }
        return valid.first
    }

    private var activeBalanceQuarter: CapitalQuarterDTO? {
        let valid = capitalQuarters
            .filter { $0.balanceSheet != nil }
            .sorted { $0.periodEnd > $1.periodEnd }
        if let selected = selectedPeriodEnd,
           let matched = valid.first(where: { $0.periodEnd == selected }) {
            return matched
        }
        return valid.first
    }

    private var periodLabel: String? {
        switch statement {
        case .profit:
            guard let q = activeFlowQuarter else { return nil }
            return "\(StatementFormatter.formatDate(q.periodEnd)) · 单季 · \(q.currency)"
        case .cash:
            guard let q = activeCashQuarter, let cash = q.cashFlow ?? q.yearToDate else { return nil }
            let kind = q.cashFlow != nil ? "单季" : "累计"
            return "\(StatementFormatter.formatDate(cash.periodStart))–\(StatementFormatter.formatDate(cash.periodEnd)) · \(kind)"
        case .balance:
            guard let b = activeBalanceQuarter?.balanceSheet else { return nil }
            return "截至 \(StatementFormatter.formatDate(b.asOf))"
        }
    }

    private var resolvedComparison: StatementComparison? {
        guard comparisonIsAvailable(.quarterOverQuarter) else { return nil }
        let requested = store.statementComparison ?? .yearOverYear
        return comparisonIsAvailable(requested) ? requested : .quarterOverQuarter
    }

    private func comparisonIsAvailable(_ comparison: StatementComparison) -> Bool {
        statement == .profit && (revenueHistory?.quarters.count ?? 0) > comparison.rawValue
    }

    private var cashTrendSeries: [CapitalTrendSeries] {
        let sorted = capitalQuarters
            .filter { $0.cashFlow != nil || $0.yearToDate != nil }
            .sorted { $0.periodEnd < $1.periodEnd }
            .suffix(5)
        guard !sorted.isEmpty else { return [] }

        let opPoints = sorted.compactMap { q -> CapitalTrendPoint? in
            guard let c = q.cashFlow ?? q.yearToDate else { return nil }
            return CapitalTrendPoint(periodEnd: q.periodEnd, periodLabel: shortQuarter(q.periodEnd), value: c.operating.numericTotal)
        }
        let invPoints = sorted.compactMap { q -> CapitalTrendPoint? in
            guard let c = q.cashFlow ?? q.yearToDate else { return nil }
            return CapitalTrendPoint(periodEnd: q.periodEnd, periodLabel: shortQuarter(q.periodEnd), value: c.investing.numericTotal)
        }
        let finPoints = sorted.compactMap { q -> CapitalTrendPoint? in
            guard let c = q.cashFlow ?? q.yearToDate else { return nil }
            return CapitalTrendPoint(periodEnd: q.periodEnd, periodLabel: shortQuarter(q.periodEnd), value: c.financing.numericTotal)
        }
        return [
            CapitalTrendSeries(id: "operating", title: "经营现金流", accent: StatementChartColors.flowProfit, points: opPoints),
            CapitalTrendSeries(id: "investing", title: "投资现金流", accent: StatementChartColors.biz4, points: invPoints),
            CapitalTrendSeries(id: "financing", title: "筹资现金流", accent: StatementChartColors.biz3, points: finPoints),
        ]
    }

    private var balanceTrendSeries: [CapitalTrendSeries] {
        let sorted = capitalQuarters
            .filter { $0.balanceSheet != nil }
            .sorted { $0.periodEnd < $1.periodEnd }
            .suffix(5)
        guard !sorted.isEmpty else { return [] }

        let assetPoints = sorted.compactMap { q -> CapitalTrendPoint? in
            guard let b = q.balanceSheet else { return nil }
            return CapitalTrendPoint(periodEnd: q.periodEnd, periodLabel: shortQuarter(q.periodEnd), value: Double(b.totals.assets) ?? 0)
        }
        let debtPoints = sorted.compactMap { q -> CapitalTrendPoint? in
            guard let b = q.balanceSheet else { return nil }
            let debt = b.liabilities.filter { $0.group == "debt" || $0.group == "leases" }.reduce(0) { $0 + $1.numericValue }
            return CapitalTrendPoint(periodEnd: q.periodEnd, periodLabel: shortQuarter(q.periodEnd), value: debt)
        }
        let cashPoints = sorted.compactMap { q -> CapitalTrendPoint? in
            guard let b = q.balanceSheet else { return nil }
            let cash = b.assets.filter { $0.group == "cash" }.reduce(0) { $0 + $1.numericValue }
            return CapitalTrendPoint(periodEnd: q.periodEnd, periodLabel: shortQuarter(q.periodEnd), value: cash)
        }
        return [
            CapitalTrendSeries(id: "assets", title: "总资产", accent: StatementChartColors.biz4, points: assetPoints),
            CapitalTrendSeries(id: "debt", title: "债务及租赁", accent: StatementChartColors.flowExpense, points: debtPoints),
            CapitalTrendSeries(id: "cash", title: "现金储备", accent: StatementChartColors.chart1, points: cashPoints),
        ]
    }

    private func shortQuarter(_ iso: String) -> String {
        let parts = iso.split(separator: "-")
        guard parts.count >= 2, let y = parts.first, let m = Int(parts[1]) else { return iso }
        return "\(String(y.suffix(2)))Q\((m - 1) / 3 + 1)"
    }

    @ViewBuilder
    private func charts(in size: CGSize) -> some View {
        let plotHeight = min(168, max(64, size.height * 0.29))
        let compact = size.height < 420
        switch statement {
        case .profit:
            if let q = activeFlowQuarter {
                NativeFlowChartView(
                    quarter: q,
                    availablePeriods: Set(flowQuarters.map(\.periodEnd)),
                    revenueHistory: revenueHistory,
                    revenueSegments: revenueSegments,
                    comparison: resolvedComparison,
                    availableSize: size,
                    onSelectPeriod: { selectedPeriodEnd = $0 }
                )
            } else {
                Text("暂无利润表")
                    .font(.footnote)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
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
                Text("暂无现金流")
                    .font(.footnote)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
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
                Text("暂无资产负债表")
                    .font(.footnote)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
    }

    private func loadData() async {
        isLoading = true
        errorMessage = nil
        selectedPeriodEnd = nil
        defer { isLoading = false }

        async let flowTask = try? SpontraAPIClient.shared.fetchCompanyFlow(ticker: ticker)
        async let capitalTask = try? SpontraAPIClient.shared.fetchCapitalStructure(ticker: ticker)

        let (flowRes, capRes) = await (flowTask, capitalTask)
        flowQuarters = flowRes?.flow?.quarters ?? []
        revenueHistory = flowRes?.history
        revenueSegments = StatementRevenueSegments.byPeriod(flow: flowQuarters, history: revenueHistory?.quarters ?? [])
        capitalQuarters = capRes?.capital?.quarters ?? []

        if flowQuarters.isEmpty && capitalQuarters.isEmpty {
            errorMessage = "\(statement.label)数据加载失败"
        }
    }
}
