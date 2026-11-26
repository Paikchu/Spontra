import SwiftUI

struct CompanyStatementsStageView: View {
    @Environment(SpontraStore.self) private var store
    let ticker: String

    @State private var flowResponse: CompanyFlowAPIResponse?
    @State private var capitalResponse: CapitalAPIResponse?
    @State private var revenueSegments: [String: [StatementRevenueSegment]] = [:]
    @State private var visibleRevenueGrowth: [StatementComparison: [String: Double]] = [:]
    @State private var selectedPeriodEnd: String?
    @State private var isLoading = true
    @State private var attempt = 0
    @State private var showingDetails = false

    private var statement: CompanyStatement { store.companyStatement }
    private var flowQuarters: [BusinessFlowQuarterDTO] { flowResponse?.flow?.quarters ?? [] }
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
                .sheet(isPresented: $showingDetails) {
                    StatementDetailList(title: statement.label, period: periodLabel, sections: detailSections)
                }

            Group {
                if isLoading {
                    ProgressView()
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .accessibilityLabel("\(statement.label)加载中")
                } else if failedToLoadStatement {
                    VStack(spacing: 10) {
                        Text("\(statement.label)加载失败")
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
                periodAndDetails
            }

            VStack(alignment: .leading, spacing: 0) {
                statementTabs

                HStack(spacing: 8) {
                    periodAndDetails
                    Spacer(minLength: 0)
                    comparisonTabs
                }
            }
        }
        .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
    }

    private var periodAndDetails: some View {
        HStack {
            period
            if periodLabel != nil && !isLoading {
                Spacer(minLength: 4)
                Button("查看明细") { showingDetails = true }
                    .font(.subheadline)
                    .frame(minHeight: 44)
            }
        }
    }

    private var detailSections: [StatementDetailSection] {
        switch statement {
        case .profit:
            guard let q = activeFlowQuarter else { return [] }
            let nodes = StatementGraphBuilder.buildFlowGraph(from: q, segments: revenueSegments[q.periodEnd] ?? []).nodes
            let revenue = nodes.first { $0.id == "revenue" }?.value
            let ordered = nodes.sorted { ($0.depth, $0.id) < ($1.depth, $1.id) }
            let rows = ordered.map { node in
                let format = { (value: Double) in StatementFormatter.compactFlowValue(value, currency: q.currency, scale: q.scale) }
                return StatementDetailRow(id: node.id, label: node.label, amount: format(node.value),
                                          share: Self.share(node.value, of: revenue, label: "营收占比"),
                                          lines: node.details.map { ($0.0, format($0.1)) })
            }
            return [StatementDetailSection(title: "利润流向", rows: rows)]
        case .cash:
            guard let cash = activeCashQuarter?.cashFlow ?? activeCashQuarter?.yearToDate else { return [] }
            return poolSections(PoolModelBuilder.buildCashPool(from: cash), source: "现金来源", use: "现金去向")
        case .balance:
            guard let balance = activeBalanceQuarter?.balanceSheet else { return [] }
            return poolSections(PoolModelBuilder.buildBalancePool(from: balance), source: "资金来源", use: "资金去向")
        }
    }

    private static func share(_ value: Double, of total: Double?, label: String) -> String? {
        guard let total, total > 0 else { return nil }
        return "\(label) " + String(format: "%.1f%%", value / total * 100)
    }

    private func poolSections(_ pool: PoolModel, source: String, use: String) -> [StatementDetailSection] {
        [(source, pool.sources), (use, pool.uses)].map { title, items in
            let rows = items.map { item in
                StatementDetailRow(id: item.id, label: item.label,
                                   amount: StatementFormatter.compactMoney(item.value, currency: pool.currency),
                                   share: Self.share(item.value, of: pool.total, label: "资金占比"),
                                   lines: item.lines.map { ($0.label, StatementFormatter.compactMoney($0.value, currency: pool.currency)) })
            }
            return StatementDetailSection(title: title, rows: rows)
        }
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

    private var activeFlowQuarter: BusinessFlowQuarterDTO? {
        if let selected = selectedPeriodEnd,
           let matched = flowQuarters.first(where: { $0.periodEnd == selected }) {
            return matched
        }
        return flowQuarters.max(by: { $0.periodEnd < $1.periodEnd })
    }

    private var cashPeriods: [CapitalQuarterDTO] {
        capitalQuarters
            .filter { $0.cashFlow != nil || $0.yearToDate != nil }
            .sorted { $0.periodEnd > $1.periodEnd }
    }

    private var activeCashQuarter: CapitalQuarterDTO? {
        let valid = cashPeriods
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
                CapitalTrendPoint(periodEnd: quarter.periodEnd, periodLabel: capitalPeriodLabel(quarter),
                                  value: cash[keyPath: section].numericTotal)
            }
        }
        return [
            CapitalTrendSeries(id: "operating", title: "经营现金流", accent: StatementChartColors.flowProfit, points: points(for: \.operating)),
            CapitalTrendSeries(id: "investing", title: "投资现金流", accent: StatementChartColors.biz4, points: points(for: \.investing)),
            CapitalTrendSeries(id: "financing", title: "筹资现金流", accent: StatementChartColors.biz3, points: points(for: \.financing)),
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
                NativeFlowChartView(
                    quarter: q,
                    availablePeriods: Set(flowQuarters.map(\.periodEnd)),
                    revenueHistory: flowResponse?.history,
                    revenueSegments: revenueSegments,
                    revenueGrowth: resolvedComparison.flatMap { visibleRevenueGrowth[$0] } ?? [:],
                    availableSize: size,
                    onSelectPeriod: { selectedPeriodEnd = $0 }
                )
            } else {
                Text(flowResponse?.status == "preparing" ? "利润表数据准备中" : "暂无利润表")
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
        selectedPeriodEnd = nil

        async let flowTask = try? SpontraAPIClient.shared.fetchCompanyFlow(ticker: ticker)
        async let capitalTask = try? SpontraAPIClient.shared.fetchCapitalStructure(ticker: ticker)

        let (flowRes, capRes) = await (flowTask, capitalTask)
        guard !Task.isCancelled else { return }
        flowResponse = flowRes
        capitalResponse = capRes
        let history = flowRes?.history
        revenueSegments = StatementRevenueSegments.byPeriod(flow: flowQuarters, history: history?.quarters ?? [])
        visibleRevenueGrowth = [:]
        if let history {
            let visible = Set(history.quarters.map(\.periodEnd).sorted().suffix(5))
            for comparison in StatementComparison.allCases {
                visibleRevenueGrowth[comparison] = history.growthRates(for: comparison).filter { visible.contains($0.key) }
            }
        }
        isLoading = false
    }
}

private struct StatementDetailSection {
    let title: String
    let rows: [StatementDetailRow]
}

private struct StatementDetailRow: Identifiable {
    let id: String
    let label: String
    let amount: String
    let share: String?
    let lines: [(String, String)]
}

private struct StatementDetailList: View {
    @Environment(\.dismiss) private var dismiss
    let title: String
    let period: String?
    let sections: [StatementDetailSection]

    var body: some View {
        NavigationStack {
            List {
                if let period { Text(period).font(.subheadline) }
                ForEach(sections, id: \.title) { section in
                    Section(section.title) {
                        ForEach(section.rows) { row in
                            NavigationLink {
                                List {
                                    Text(row.amount).font(.title2.monospacedDigit())
                                    if let share = row.share { Text(share) }
                                    ForEach(row.lines.indices, id: \.self) { i in
                                        LabeledContent(row.lines[i].0, value: row.lines[i].1)
                                    }
                                }
                                .navigationTitle(row.label)
                            } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(row.label)
                                    Text([row.amount, row.share].compactMap { $0 }.joined(separator: " · "))
                                        .font(.subheadline.monospacedDigit()).foregroundStyle(.secondary)
                                }
                                .accessibilityElement(children: .combine)
                            }
                        }
                    }
                }
            }
            .overlay {
                if sections.allSatisfy({ $0.rows.isEmpty }) { ContentUnavailableView("暂无项目明细", systemImage: "list.bullet") }
            }
            .navigationTitle("\(title)明细")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } } }
        }
        .presentationDetents([.large])
    }
}
