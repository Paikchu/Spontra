import SwiftUI

struct ValuationStageView: View {
    @Environment(SpontraStore.self) private var store
    let ticker: String

    private enum Section: String, CaseIterable {
        case valuation, expectations

        var label: String { self == .valuation ? "公司估值" : "市场预期" }
    }

    private enum Sheet: Identifiable {
        case report(String)
        case history(ResearchPublicationDetailDTO)
        var id: String {
            switch self {
            case .report(let key): key
            case .history: "history"
            }
        }
    }

    @State private var section: Section = .valuation
    @State private var selectedCase = 1
    @State private var publication: ResearchPublicationDetailDTO?
    @State private var showing: Sheet?
    @State private var loading = true
    @State private var error: String?
    @State private var requestID = UUID()
    @Namespace private var tabNamespace
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: 0) {
            navigation
            Group {
                if loading {
                    StageLoadingRow("正在读取\(section.label)…", axis: .vertical, verticalPadding: 0)
                } else if let error {
                    ContentUnavailableView {
                        Label("暂时无法读取\(section.label)", systemImage: "exclamationmark.circle")
                    } description: {
                        Text(error)
                    } actions: {
                        Button("重新获取") { Task { await load() } }
                    }
                } else if let publication, publication.skillId == section.rawValue, publication.ticker == ticker {
                    if section == .valuation, let view = publication.valuationView {
                        valuation(publication, view)
                            .id(publication.publicationId)
                    } else {
                        ResearchMarkdownView(publication: publication, onSelectVersion: selectVersion)
                            .refreshable { await load() }
                    }
                } else {
                    ContentUnavailableView {
                        Label("暂无\(section.label)报告", systemImage: "doc.text.magnifyingglass")
                    } description: {
                        Text(section == .valuation
                             ? "\(ticker) 尚无通过复核的公司估值。可先阅读市场预期，了解股价对应的经营条件。"
                             : "\(ticker) 暂无已发布的市场预期研究。")
                    } actions: {
                        if section == .valuation {
                            Button("阅读市场预期") { section = .expectations }
                                .buttonStyle(.borderedProminent)
                        }
                        Button {
                            let name = store.selectedCompany?.displayName ?? ticker
                            store.askAgent(
                                prompt: "帮我从独立估值和市场隐含预期的角度，分析 \(ticker)（\(name)）当前股价隐含了怎样的经营增速与利润率假设。",
                                attachments: [.init(kind: "ticker", ticker: ticker, label: ticker)],
                                autoSend: true
                            )
                        } label: {
                            Label("让 Spontra 解读估值", systemImage: "sparkles")
                        }
                        Button("查看财报与动态") { store.companySubView = .stream }
                        Button("刷新") { Task { await load() } }
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .padding(.top, DesignTokens.Layout.topSafeClearance)
        .background(DesignTokens.Colors.canvas.ignoresSafeArea())
        .task(id: "\(ticker)-\(section.rawValue)-\(store.valuationRefreshID)") { await load() }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active, !loading, publication?.isCurrent == true,
                  store.companySubView == .valuation else { return }
            Task { await load() }
        }
        .sheet(item: $showing) { sheet in
            switch sheet {
            case .report(let id): ResearchPublicationLoaderView(publicationId: id)
            case .history(let report):
                ValuationHistory(report: report, onSelect: selectVersion)
                    .presentationDetents([.medium, .large])
                    .presentationDragIndicator(.visible)
            }
        }
    }

    private func selectVersion(_ version: Int) {
        showing = nil
        Task { await load(version: version) }
    }

    private func load(version: Int? = nil) async {
        let token = UUID()
        requestID = token
        let selected = section
        loading = version != nil || publication?.skillId != selected.rawValue || publication?.ticker != ticker
        error = nil
        defer { if requestID == token { loading = false } }
        do {
            let result: ResearchPublicationDetailDTO
            if selected == .valuation {
                result = try await store.api.fetchValuation(ticker: ticker, version: version)
            } else {
                result = try await store.loadResearchPublicationDetail(publicationId: "expectations:\(ticker)", version: version)
            }
            guard requestID == token, selected == section, !Task.isCancelled else { return }
            guard result.matchesCompanyResearch(ticker: ticker, skill: selected.rawValue, version: version) else {
                throw SpontraAPIError.decodingFailed("研究版本与当前公司不一致")
            }
            if result.publicationId != publication?.publicationId { selectedCase = 1 }
            publication = result
        } catch SpontraAPIError.httpStatus(404) where version == nil {
            if requestID == token { publication = nil }
        } catch {
            if requestID == token, !Task.isCancelled {
                self.error = error.localizedDescription
            }
        }
    }

    private var navigation: some View {
        HStack(spacing: 22) {
            ForEach(Section.allCases, id: \.self) { tab in
                Button {
                    if tab != section {
                        DesignTokens.selectionTick()
                        withAnimation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion)) {
                            section = tab
                        }
                    }
                } label: {
                    Text(tab.label)
                        .font(tab == section ? DesignTokens.Typography.rowTitleStrong : DesignTokens.Typography.rowTitle)
                        .foregroundStyle(tab == section ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
                        .frame(minHeight: 44)
                        .overlay(alignment: .bottom) {
                            if tab == section {
                                Capsule()
                                    .fill(DesignTokens.Colors.financialUp)
                                    .frame(height: 2.5)
                                    .matchedGeometryEffect(id: "valuationTabUnderline", in: tabNamespace)
                            }
                        }
                }
                .accessibilityAddTraits(tab == section ? .isSelected : [])
            }
            Spacer(minLength: 0)
            if let publication, section == .valuation, publication.skillId == section.rawValue, !loading {
                Button {
                    showing = .history(publication)
                } label: {
                    Image(systemName: "clock.arrow.circlepath")
                        .font(.body.weight(.medium))
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .frame(width: 44, height: 44, alignment: .trailing)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("估值更新时间与历史")
            }
        }
        .buttonStyle(.plain)
        .frame(maxWidth: DesignTokens.Layout.readingWidth)
        .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
    }

    private func valuation(_ report: ResearchPublicationDetailDTO, _ view: ValuationViewDTO) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 21) {
                if !report.isCurrent {
                    HStack {
                        Text("回看 \(ValuationHistory.timestamp(report.publishedAt))")
                        Spacer()
                        Button("返回最新") { Task { await load() } }
                    }
                    .font(DesignTokens.Typography.bodyCompactEmphasis)
                    .foregroundStyle(DesignTokens.Colors.financialShift)
                }
                if view.comparable == nil {
                    Label(view.explanation, systemImage: "exclamationmark.circle")
                        .foregroundStyle(DesignTokens.Colors.financialShift)
                        .font(DesignTokens.Typography.bodyCompact)
                }
                ValuationSpectrum(model: view, selected: $selectedCase)
                if let comparison = view.ranges[selectedCase].comparison {
                    Divider()
                    PriceHurdle(comparison: comparison, currency: view.currency)
                }
                ForEach(view.charts) { module in
                    Divider()
                    ValuationChart(module: module, currency: view.currency, showScope: selectedCase != 1, quote: view.comparable == nil ? nil : view.quote?.price)
                }
                if let delta = view.attribution, let change = delta.change, abs(change) >= 0.005 {
                    Divider()
                    ValuationRevision(delta: delta, updated: view.previousPublishedAt.map { ValuationHistory.priorDate($0, current: report.publishedAt) }) {
                        showing = .history(report)
                    }
                }
                if !view.drivers.isEmpty {
                    Divider()
                    verification(view)
                }
                Divider()
                researchLinks(report, view)
            }
            .frame(maxWidth: DesignTokens.Layout.readingWidth)
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .padding(.top, 20)
            .padding(.bottom, DesignTokens.Layout.menuBottomClearance)
            .foregroundStyle(DesignTokens.Colors.textPrimary)
        }
        .refreshable { await load() }
    }

    private func verification(_ view: ValuationViewDTO) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                Text("下一次看什么").font(DesignTokens.Typography.sectionTitle)
                Spacer()
                Text("\(FinanceFormat.dotDate(view.reviewOn)) 复核")
                    .font(DesignTokens.Typography.metaNumeric).foregroundStyle(DesignTokens.Colors.textSecondary)
            }
            ForEach(Array(view.drivers.enumerated()), id: \.offset) { index, driver in
                DriverSignal(driver: driver, expanded: index == 0)
            }
        }
    }

    private func researchLinks(_ report: ResearchPublicationDetailDTO, _ view: ValuationViewDTO) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            DisclosureGroup {
                VStack(alignment: .leading, spacing: 10) {
                    Text(view.reason)
                    if view.risks != view.reason { Text(view.risks) }
                    if let note = view.attribution?.note { Text(note) }
                    Text("财务数据截至 \(view.periodEnd)")
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
                .font(DesignTokens.Typography.bodyCompact)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 10)
            } label: {
                Text(view.method + " · 假设与风险").font(DesignTokens.Typography.rowTitle).frame(minHeight: 44)
            }
            reportButton("估值报告与五年预测", report.publicationId)
            reportButton("业务研究", view.businessId)
            if let id = view.earningsId { reportButton("财报分析", id) }

            Button {
                let selectedScenario = view.ranges[selectedCase]
                store.askAgent(
                    prompt: "请结合 \(ticker) 的独立估值（\(selectedScenario.label)情景 \(ValuationDisplay.number(selectedScenario.price)) \(view.currency)）和关键验证指标，帮我分析当前性价比与核心分歧点。",
                    attachments: [.init(kind: "ticker", ticker: ticker, label: ticker)]
                )
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "sparkles")
                        .font(DesignTokens.Typography.metaEmphasis)
                        .foregroundStyle(DesignTokens.Colors.techBlue)
                    Text("让 Spontra 讨论这份估值")
                        .font(DesignTokens.Typography.ctaLabel)
                        .foregroundStyle(DesignTokens.Colors.techBlue)
                    Spacer()
                    Image(systemName: "arrow.up.right")
                        .font(DesignTokens.Typography.meta)
                        .foregroundStyle(DesignTokens.Colors.techBlue)
                }
                .padding(.horizontal, 12)
                .frame(minHeight: 46)
                .background(DesignTokens.Colors.techBlue.opacity(0.09), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(LiquidGlassPressStyle())
            .padding(.top, 4)

            Text(report.aiDisclaimer)
                .font(DesignTokens.Typography.meta)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .padding(.top, 6)
        }
    }

    private func reportButton(_ title: String, _ id: String) -> some View {
        Button {
            showing = .report(id)
        } label: {
            HStack {
                Text(title)
                Spacer()
                Image(systemName: "chevron.right").font(DesignTokens.Typography.meta)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
            }
            .font(DesignTokens.Typography.rowTitle)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

private struct DriverSignal: View {
    let driver: ValuationViewDTO.Driver
    @State var expanded: Bool

    var body: some View {
        DisclosureGroup(isExpanded: $expanded) {
            VStack(alignment: .leading, spacing: 9) {
                Text(driver.reason).foregroundStyle(DesignTokens.Colors.textSecondary)
                Label(driver.upside, systemImage: "arrow.up.right").foregroundStyle(DesignTokens.Colors.financialUp)
                    .accessibilityLabel("支持上调，\(driver.upside)")
                Label(driver.downside, systemImage: "arrow.down.right").foregroundStyle(DesignTokens.Colors.financialDown)
                    .accessibilityLabel("需要下调，\(driver.downside)")
                Text(driver.reviewAt).font(DesignTokens.Typography.meta).foregroundStyle(DesignTokens.Colors.textSecondary)
            }
            .font(DesignTokens.Typography.bodyCompact)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 6)
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(driver.hypothesis).font(DesignTokens.Typography.rowTitleStrong)
                if driver.hypothesis != driver.indicator || driver.watch {
                    Text((driver.watch ? "仅观察 · " : "") + driver.indicator)
                        .font(DesignTokens.Typography.meta).foregroundStyle(DesignTokens.Colors.textSecondary)
                }
            }
            .frame(minHeight: 44)
        }
        .tint(DesignTokens.Colors.textSecondary)
    }
}

struct ValuationHistory: View {
    let report: ResearchPublicationDetailDTO
    let onSelect: (Int) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                SwiftUI.Section("更新时间与每股基准估值") {
                    ForEach(report.availableVersions) { item in
                        Button { onSelect(item.versionNumber) } label: {
                            HStack {
                                let sameMinute = report.availableVersions.contains {
                                    $0.publicationId != item.publicationId && $0.publishedAt.prefix(16) == item.publishedAt.prefix(16)
                                }
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(Self.timestamp(item.publishedAt, precise: sameMinute))
                                    if item.isCurrent {
                                        Text("最新").font(DesignTokens.Typography.meta).foregroundStyle(DesignTokens.Colors.financialUp)
                                    } else if item.publicationId == report.valuationView?.attribution?.previousId {
                                        Text("上次更新").font(DesignTokens.Typography.meta).foregroundStyle(DesignTokens.Colors.textSecondary)
                                    }
                                }
                                Spacer(minLength: 4)
                                if let price = report.valuationPrice(for: item.publicationId), let view = report.valuationView {
                                    Text(ValuationDisplay.number(price) + " " + view.currency).font(DesignTokens.Typography.rowValue)
                                }
                                if item.publicationId == report.publicationId { Image(systemName: "checkmark") }
                            }
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .contentShape(Rectangle())
                        }
                    }
                }
                if let view = report.valuationView {
                    SwiftUI.Section("本次估值的依据") {
                        LabeledContent("行情日期", value: view.quote?.day ?? "暂无")
                        LabeledContent("财务数据截至", value: view.periodEnd)
                        LabeledContent("研究截至", value: FinanceFormat.isoDay(report.dataAsOf))
                    }
                }
            }
            .listStyle(.plain)
            .font(DesignTokens.Typography.rowTitle.monospacedDigit())
            .navigationTitle("估值记录")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    SheetCloseButton(fallbackTitle: "完成") { dismiss() }
                }
            }
        }
    }

    static func priorDate(_ raw: String, current: String) -> String {
        guard let date = FinanceFormat.parseISO(raw), let latest = FinanceFormat.parseISO(current) else {
            return FinanceFormat.dotDate(raw)
        }
        if Calendar.current.isDate(date, inSameDayAs: latest) {
            return String(timestamp(raw, precise: raw.prefix(16) == current.prefix(16)).dropFirst(5))
        }
        return String(timestamp(raw).prefix(10))
    }

    static func timestamp(_ s: String, precise: Bool = false) -> String {
        guard let date = FinanceFormat.parseISO(s) else { return FinanceFormat.dotDate(s) }
        let format = DateFormatter()
        format.locale = Locale(identifier: "zh_CN")
        format.dateFormat = precise ? "yyyy.MM.dd HH:mm:ss" : "yyyy.MM.dd HH:mm"
        return format.string(from: date)
    }
}
