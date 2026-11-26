import SwiftUI

struct CompanyStatementsStageView: View {
    @Environment(SpontraStore.self) private var store
    @State private var activeComparison: StatementComparison?
    let ticker: String

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                HStack(spacing: 0) {
                    ForEach(CompanyStatement.allCases, id: \.self) { statement in
                        control(statement.label, selected: store.companyStatement == statement) {
                            DesignTokens.selectionTick()
                            store.companyStatement = statement
                        }
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityLabel("报表类型")

                Spacer(minLength: 8)

                HStack(spacing: 0) {
                    ForEach(StatementComparison.allCases, id: \.self) { comparison in
                        control(comparison.label, selected: activeComparison == comparison) {
                            DesignTokens.selectionTick()
                            store.statementComparison = comparison
                        }
                    }
                }
                .fixedSize(horizontal: true, vertical: false)
                .disabled(activeComparison == nil)
                .opacity(activeComparison == nil ? 0.5 : 1)
                .accessibilityElement(children: .contain)
                .accessibilityLabel("比较基准")
            }
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)

            NativeStatementsPage(
                ticker: ticker,
                statement: store.companyStatement,
                comparison: store.statementComparison,
                onComparisonChange: { activeComparison = $0 }
            )
            .id(ticker)
        }
        .padding(.top, DesignTokens.Layout.topSafeClearance)
    }

    private func control(_ label: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(label)
                .font(.footnote.weight(.medium))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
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
}

private struct NativeStatementsPage: View {
    let ticker: String
    let statement: CompanyStatement
    let comparison: StatementComparison?
    let onComparisonChange: (StatementComparison?) -> Void

    @State private var flowQuarters: [BusinessFlowQuarterDTO] = []
    @State private var revenueHistory: RevenueHistoryDTO?
    @State private var capitalQuarters: [CapitalQuarterDTO] = []
    @State private var selectedPeriodEnd: String?
    @State private var isLoading = true
    @State private var errorMessage: String?
    @State private var attempt = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let dateLabel = periodLabel, !isLoading {
                Text(dateLabel)
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            }

            Group {
                if isLoading {
                    ProgressView()
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .accessibilityLabel("正在加载\(statement.label)")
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
                    chartContent
                }
            }
        }
        .task(id: "\(ticker)-\(attempt)") {
            await loadData()
        }
        .onChange(of: statement) { _, _ in
            syncActiveComparison()
        }
        .onChange(of: comparison) { _, _ in
            syncActiveComparison()
        }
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
            return "\(StatementFormatter.formatDate(q.periodEnd)) · 单季"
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
        guard statement == .profit, let history = revenueHistory, history.quarters.count >= 2 else {
            return nil
        }
        let requested = comparison ?? .yearOverYear
        if requested == .yearOverYear && history.quarters.count < 5 {
            return .quarterOverQuarter
        }
        return requested
    }

    private func syncActiveComparison() {
        onComparisonChange(resolvedComparison)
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
    private var chartContent: some View {
        switch statement {
        case .profit:
            if let q = activeFlowQuarter {
                NativeFlowChartView(
                    quarter: q,
                    availablePeriods: Set(flowQuarters.map(\.periodEnd)),
                    revenueHistory: revenueHistory,
                    comparison: resolvedComparison,
                    onSelectPeriod: { period in
                        withAnimation(DesignTokens.Motion.transitionSpring) {
                            selectedPeriodEnd = period
                        }
                    }
                )
            } else {
                Text("暂无可用利润表数据")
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
                    onSelectPeriod: { period in
                        withAnimation(DesignTokens.Motion.transitionSpring) {
                            selectedPeriodEnd = period
                        }
                    }
                )
            } else {
                Text("暂无可用现金流数据")
                    .font(.footnote)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        case .balance:
            if let q = activeBalanceQuarter, let b = q.balanceSheet {
                NativePoolChartView(
                    pool: PoolModelBuilder.buildBalancePool(from: b),
                    leftHeader: "资金来源（负债与权益）",
                    rightHeader: "资金去向（资产与亏损）",
                    trendSeries: balanceTrendSeries,
                    currentPeriodEnd: q.periodEnd,
                    onSelectPeriod: { period in
                        withAnimation(DesignTokens.Motion.transitionSpring) {
                            selectedPeriodEnd = period
                        }
                    }
                )
            } else {
                Text("暂无可用资产负债表数据")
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
        defer {
            isLoading = false
            syncActiveComparison()
        }

        async let flowTask = try? SpontraAPIClient.shared.fetchCompanyFlow(ticker: ticker)
        async let capitalTask = try? SpontraAPIClient.shared.fetchCapitalStructure(ticker: ticker)

        let (flowRes, capRes) = await (flowTask, capitalTask)
        flowQuarters = flowRes?.flow?.quarters ?? []
        revenueHistory = flowRes?.history
        capitalQuarters = capRes?.capital?.quarters ?? []

        if flowQuarters.isEmpty && capitalQuarters.isEmpty {
            errorMessage = "\(statement.label)数据加载失败"
        }
    }
}
