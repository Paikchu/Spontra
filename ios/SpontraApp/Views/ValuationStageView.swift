import SwiftUI

struct ValuationStageView: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    @Environment(\.dynamicTypeSize) private var typeSize
    private enum Tab: String, CaseIterable {
        case core = "核心估值"
        case range = "价值区间"
        case scores = "五维图"
        case scenarios = "情景经营路径检视"
    }
    @State private var tab: Tab = .core
    @State private var selectedDimKey: String = "businessQuality"
    @State private var pickedCaseKey: String = "base"
    @State private var openEvidence: ValuationEvidenceDTO?

    private static let orderedDimensionKeys = [
        "businessQuality",
        "growthExecution",
        "valuationSafety",
        "mispricingCatalysts",
        "financialResilience"
    ]

    var body: some View {
        VStack(spacing: 0) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 14) {
                    ForEach(Tab.allCases, id: \.self) { item in
                        Button { tab = item } label: {
                            Text(item.rawValue)
                                .font(.subheadline.weight(item == tab ? .semibold : .regular))
                                .foregroundStyle(item == tab ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
                                .fixedSize()
                                .frame(minHeight: 44)
                                .overlay(alignment: .bottom) {
                                    if item == tab { Capsule().fill(DesignTokens.Colors.techCyan).frame(height: 2) }
                                }
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(item == tab ? .isSelected : [])
                    }
                }
                .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            }
            Divider()
            ScrollView(showsIndicators: false) {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if tab == .core, let company = store.selectedCompany {
                        companyOverviewSection(company)
                        Divider().padding(.vertical, 12)
                    }
                    if store.phase(.valuation) == .failed {
                        CompanyFeedFailure(feed: .valuation)
                    }
                    if (store.phase(.valuation) == nil || store.phase(.valuation) == .loading) && store.currentValuation == nil {
                        loadingState
                    } else if let val = store.currentValuation {
                        valuationDocument(val)
                    } else if store.phase(.valuation) != .failed {
                        emptyState(failed: false)
                    }
                }
                .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
                .padding(.top, 12)
                .padding(.bottom, DesignTokens.Layout.companyDockClearance)
            }
            .modifier(CompanyStageRefresh())
            .id(tab)
        }
        .padding(.top, DesignTokens.Layout.topSafeClearance)
        .onChange(of: store.selectedTicker) { _, _ in
            tab = .core
            selectedDimKey = "businessQuality"
            pickedCaseKey = "base"
            openEvidence = nil
        }
        .sheet(item: $openEvidence) { evidence in
            ValuationSourceSheet(evidence: evidence)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
                .presentationBackground(DesignTokens.Colors.surfaceRaised)
        }
    }

    // MARK: - 文档主壳（对齐 ValuationPanel.tsx ValuationDocument）

    @ViewBuilder
    private func valuationDocument(_ val: ValuationAPIResponse) -> some View {
        if let report = val.report {
            let guide = resolvedGuide(for: val, report: report)
            let activeModel = resolvedModel(for: val, report: report)
            let footnotes = buildCitationOrder(report: report, model: activeModel)
            let evidenceMap = Dictionary(uniqueKeysWithValues: (report.evidence ?? []).map { ($0.evidenceId, $0) })

            VStack(alignment: .leading, spacing: 0) {
                statusBanner(val)

                switch tab {
                case .core:
                    coreMetrics(report: report, model: activeModel, guide: guide)
                case .range:
                    if let model = activeModel {
                        rangeCharts(report: report, model: model, guide: guide, versions: val.versions ?? [])
                    } else {
                        Text("暂无可用价值区间").foregroundStyle(.secondary)
                    }
                case .scores:
                    scoresSection(report: report, citationOrder: footnotes, onCite: { id in openEvidence = evidenceMap[id] })
                case .scenarios:
                    let cases = activeModel.map(buildInspectorCases) ?? []
                    if let model = activeModel, !cases.isEmpty {
                        scenarioInspectorSection(report: report, model: model, cases: cases, citationOrder: footnotes,
                                                 onCite: { id in openEvidence = evidenceMap[id] })
                    } else {
                        Text("暂无可用经营情景").foregroundStyle(.secondary)
                    }
                }
            }

        } else {
            emptyState(failed: val.availability == "failed")
        }
    }

    // MARK: - 量化有效性门控与模型解析（对齐 ValuationPanel.tsx lines 503-510）

    private func resolvedGuide(for val: ValuationAPIResponse, report: ValuationReportDTO) -> ValuationPriceGuideDTO {
        if let pg = val.priceGuide, pg.reportVersionId == report.versionId {
            return pg
        }
        let reason = report.model?.fairValueRange?.status == "available" ? "no_quote" : "no_range"
        return ValuationPriceGuideDTO(
            status: "unavailable",
            reportVersionId: report.versionId,
            quote: nil,
            position: nil,
            gapToLow: nil,
            gapToBase: nil,
            gapToHigh: nil,
            discountToBase: nil,
            reason: reason
        )
    }

    private func resolvedModel(for val: ValuationAPIResponse, report: ValuationReportDTO) -> ValuationModelDTO? {
        if val.outdated == true { return nil }
        if let rs = val.researchStatus, rs != "valid" { return nil }
        if val.priceImpact?.quantificationStatus == "unavailable" { return nil }
        if report.reportStatus != "ready" { return nil }
        return report.model
    }

    private func hasCompleteScores(_ report: ValuationReportDTO) -> Bool {
        guard report.reportStatus == "ready",
              let ws = report.weightedScore, ws.isFinite,
              let dims = report.dimensions else { return false }
        return Self.orderedDimensionKeys.allSatisfy { key in
            dims.contains { $0.key == key && ($0.score?.isFinite == true) }
        }
    }

    // MARK: - 状态横幅（对齐 ValuationPanel.tsx Status）

    @ViewBuilder
    private func statusBanner(_ val: ValuationAPIResponse) -> some View {
        if val.report != nil, val.outdated == true {
            bannerBox(tone: .info) {
                Text("新的评估正在进行")
            }
        } else if let report = val.report,
                  let attempt = val.latestAttempt,
                  let genAt = report.generatedAt,
                  attempt.updatedAt > genAt,
                  ["failed", "empty", "superseded", "cancelled"].contains(attempt.status) {
            let codes = Set((attempt.gaps ?? []).map(\.code))
            let reason: String = {
                if attempt.status == "failed" { return "本次评估未能完成。" }
                if codes.contains("unresolved_counter_evidence") { return "复核发现决定性的反方证据未被回应，假设需要重新审视。" }
                if codes.contains("research_budget_exhausted") { return "本次评估尚未完成。" }
                if codes.contains("review_incomplete") { return "复核未完成。" }
                return "结论不足以替换当前报告。"
            }()
            let attemptDay = ValuationFormat.day(attempt.updatedAt)
            let asOfDay = ValuationFormat.day(report.researchAsOf ?? "")
            bannerBox(tone: .warn) {
                Text("\(attemptDay) 的评估未发布。").fontWeight(.semibold).foregroundStyle(DesignTokens.Colors.textPrimary)
                + Text(" \(reason) 沿用 \(asOfDay) 研究的报告。").foregroundStyle(DesignTokens.Colors.textSecondary)
            }
        } else if val.report?.reportStatus == "insufficient" {
            bannerBox(tone: .warn) {
                Text("评估尚未完成").fontWeight(.semibold).foregroundStyle(DesignTokens.Colors.textPrimary)
                + Text(" 下方保留已有研究信息；评估完成前不展示评分。").foregroundStyle(DesignTokens.Colors.textSecondary)
            }
        }
    }

    private enum BannerTone { case info, warn }

    private func bannerBox<Content: View>(tone: BannerTone, @ViewBuilder content: () -> Content) -> some View {
        let tint = tone == .info ? DesignTokens.Colors.financialUp : DesignTokens.Colors.chart3
        return content()
            .font(.footnote)
            .foregroundStyle(DesignTokens.Colors.textPrimary)
            .padding(.horizontal, 14)
            .padding(.vertical, 9)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(tint.opacity(tone == .info ? 0.08 : 0.10))
                    .overlay(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .strokeBorder(tint.opacity(tone == .info ? 0.25 : 0.30), lineWidth: 1)
                    )
            )
            .padding(.bottom, 16)
    }

    // MARK: - Section 1: 五维研究评分（对齐 ValuationPanel.tsx Scores）

    @ViewBuilder
    private func scoresSection(
        report: ValuationReportDTO,
        citationOrder: [String: Int],
        onCite: @escaping (String) -> Void
    ) -> some View {
        let complete = hasCompleteScores(report)
        let dims = report.dimensions ?? []
        let activeDim = dims.first(where: { $0.key == selectedDimKey }) ?? dims.first

        VStack(alignment: .leading, spacing: 16) {
            sectionTitle(complete ? "五维研究评分" : "已获取的研究信息")

            if complete {
                ValuationRadarView(
                    dimensions: dims,
                    selectedKey: activeDim?.key ?? "businessQuality",
                    onSelect: { key in
                        selectedDimKey = key
                    }
                )
            } else if !dims.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(dims) { d in
                            let active = activeDim?.key == d.key
                            Button {
                                selectedDimKey = d.key
                            } label: {
                                Text(d.titleZh)
                                    .font(.caption.weight(active ? .semibold : .regular))
                                    .foregroundStyle(active ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 6)
                                    .background(
                                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                                            .fill(active ? DesignTokens.Colors.chart2.opacity(0.14) : Color.clear)
                                            .overlay(
                                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                                    .strokeBorder(
                                                        active ? DesignTokens.Colors.chart2.opacity(0.6) : DesignTokens.Colors.hairline,
                                                        lineWidth: 1
                                                    )
                                            )
                                    )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }

            if let dim = activeDim {
                VStack(alignment: .leading, spacing: 10) {
                    Divider().overlay(DesignTokens.Colors.hairline)

                    HStack(alignment: .firstTextBaseline) {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(dim.titleZh)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                            if complete {
                                Text(ValuationFormat.pct(dim.weight, digits: 0))
                                    .font(.caption)
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                            }
                            if let conf = dim.confidence, conf != "medium" {
                                Text("置信度 \(ValuationFormat.confidenceLabel(conf))")
                                    .font(.caption)
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                            }
                        }
                        Spacer()
                        if complete, let score = dim.score {
                            HStack(alignment: .firstTextBaseline, spacing: 2) {
                                Text(String(format: "%.1f", score))
                                    .font(.callout.weight(.semibold).monospacedDigit())
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                                Text("/10")
                                    .font(.caption.monospacedDigit())
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                            }
                        }
                    }
                    .padding(.top, 4)

                    if let rationale = dim.rationale, !rationale.isEmpty {
                        ValuationCitationText(
                            text: rationale,
                            citationOrder: citationOrder,
                            font: .subheadline,
                            color: DesignTokens.Colors.textSecondary,
                            onCite: onCite
                        )
                    }

                    if let gaps = dim.gaps, !gaps.isEmpty {
                        (Text("缺口 ").fontWeight(.semibold).foregroundStyle(DesignTokens.Colors.textPrimary)
                         + Text(gaps.map(ValuationProse.readerText).joined(separator: "；")).foregroundStyle(DesignTokens.Colors.textSecondary))
                            .font(.footnote)
                            .lineSpacing(3)
                    }

                    if let nextCheck = dim.nextCheck, !nextCheck.isEmpty {
                        (Text("下一验证点 ").fontWeight(.semibold).foregroundStyle(DesignTokens.Colors.textPrimary)
                         + Text(ValuationProse.readerText(nextCheck)).foregroundStyle(DesignTokens.Colors.textSecondary))
                            .font(.footnote)
                            .lineSpacing(3)
                    }

                    Divider().overlay(DesignTokens.Colors.hairline)
                        .padding(.top, 4)
                }
            }
        }
    }

    // MARK: - Section 2: 核心估值与价格区间（对齐 ValuationPanel.tsx KeyMetricsStrip + DualSpectrum）

    @ViewBuilder
    private func coreMetrics(
        report: ValuationReportDTO,
        model: ValuationModelDTO?,
        guide: ValuationPriceGuideDTO
    ) -> some View {
        let currency = report.currency ?? "USD"
        let fair = model?.fairValueRange
        let normalOk = showsNormalRange(model: model, guide: guide)
        let range = model?.range
        let methods = baseMethods(model: model)
        let priceGap = guide.status == "available" ? guide.discountToBase : range?.marginOfSafety
        let priceUpside = guide.status == "available" ? guide.gapToBase : range?.baseUpside

        VStack(alignment: .leading, spacing: 16) {
            let quote = guide.quote ?? report.quote
            VStack(alignment: .leading, spacing: 4) {
                Text("参考价 " + ValuationFormat.perShare(quote?.price, currency: quote?.currency ?? currency))
                    .font(.headline.monospacedDigit())
                Text("报价日 \(quote?.priceDate ?? "—") · 研究时点 \(ValuationFormat.day(report.researchAsOf ?? ""))")
                    .font(.subheadline)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
            }

            // 4-KPI 网格（窄屏 2x2，宽屏 4x1）
            let cols = horizontalSizeClass == .regular
                ? Array(repeating: GridItem(.flexible(), alignment: .topLeading), count: 4)
                : Array(repeating: GridItem(.flexible(), alignment: .topLeading), count: 2)

            LazyVGrid(columns: cols, alignment: .leading, spacing: 16) {
                // KPI 1: 12 个月合理价值区间
                kpiCell(
                    label: "12 个月合理价值区间",
                    value: normalOk
                        ? ValuationFormat.range(
                            ValuationFormat.perShare(fair?.low, currency: currency),
                            ValuationFormat.perShare(fair?.high, currency: currency)
                        )
                        : "—",
                    sub: normalOk
                        ? "正常经营区间 · 未来 \(model?.forward?.months ?? 12) 个月"
                        : (guide.status == "unavailable" ? ValuationFormat.guideReason(guide.reason) : ""),
                    isDisplay: true
                )

                // KPI 2: 基准价值
                kpiCell(
                    label: "基准价值",
                    value: normalOk
                        ? ValuationFormat.perShare(fair?.base, currency: currency)
                        : (range?.base != nil ? ValuationFormat.perShare(range?.base, currency: currency) : "—"),
                    sub: methods.map { "\(ValuationFormat.methodLabel($0.key)) \(ValuationFormat.pct($0.weight, digits: 0))" }.joined(separator: " + ")
                )

                // KPI 3: 相对基准折价 / 安全边际
                kpiCell(
                    label: guide.status == "available" ? "相对基准折价" : "安全边际",
                    value: ValuationFormat.pct(priceGap),
                    sub: priceUpside != nil
                        ? "至基准价值 \(ValuationFormat.signedPct(priceUpside))"
                        : (range?.expected != nil ? "情景加权值 \(ValuationFormat.perShare(range?.expected, currency: currency))" : ""),
                    valueColor: priceGap.map { $0 > 0 ? DesignTokens.Colors.financialUp : ($0 < 0 ? DesignTokens.Colors.financialDown : DesignTokens.Colors.textPrimary) } ?? DesignTokens.Colors.textPrimary
                )

                // KPI 4: 现价隐含营收增长
                kpiCell(
                    label: "现价隐含营收增长",
                    value: model?.implied?.converged == true ? ValuationFormat.pct(model?.implied?.implied) : "—",
                    sub: model?.implied?.converged == true
                        ? "基准均值 \(ValuationFormat.pct(model?.implied?.baseAverage))"
                        : (model?.implied != nil ? "参考收盘价超出模型增长区间能复现的范围。" : "")
                )
            }
            .padding(.bottom, 12)
            .overlay(alignment: .bottom) {
                Divider().overlay(DesignTokens.Colors.hairline)
            }

        }
    }

    private func showsNormalRange(model: ValuationModelDTO?, guide: ValuationPriceGuideDTO) -> Bool {
        let fair = model?.fairValueRange
        guard fair?.status == "available", fair?.low != nil, fair?.high != nil else { return false }
        return guide.status == "available" || ["no_quote", "unusable_quote", "stale_quote", "currency_mismatch"].contains(guide.reason ?? "")
    }

    private func rangeCharts(report: ValuationReportDTO, model: ValuationModelDTO, guide: ValuationPriceGuideDTO,
                             versions: [ValuationVersionSummaryDTO]) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            if showsNormalRange(model: model, guide: guide), let fair = model.fairValueRange,
               let lo = fair.low, let base = fair.base, let hi = fair.high {
                ValuationNormalSpectrumView(low: lo, base: base, high: hi, latestQuote: guide.quote,
                                            currency: model.currency ?? report.currency ?? "USD")
            }
            LivePriceValuationChartView(report: report, model: model, guide: guide, versions: versions)
        }
    }

    private func adaptiveRow<Content: View>(spacing: CGFloat, @ViewBuilder content: () -> Content) -> some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: spacing))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: spacing))
        return layout { content() }
    }

    private func companyOverviewSection(_ company: HomeCompanyDTO) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            adaptiveRow(spacing: 4) {
                Text(company.name)
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                if !typeSize.isAccessibilitySize { Spacer() }
                Text(company.formattedFiscalLabel)
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
            }

            adaptiveRow(spacing: 16) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("单季营收")
                        .font(.caption2)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                    adaptiveRow(spacing: 4) {
                        Text(FinanceFormat.compactMoney(company.revenue?.value, currency: company.revenue?.currency ?? "USD"))
                            .font(.headline.weight(.bold).monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                        if let yoy = company.revenue?.yoyPct {
                            Text(FinanceFormat.signedPercent(yoy))
                                .font(.caption2.weight(.semibold).monospacedDigit())
                                .foregroundStyle(yoy >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                if let om = company.operatingMargin {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("营业利润率")
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                        adaptiveRow(spacing: 4) {
                            Text(String(format: "%.1f%%", om.pct))
                                .font(.headline.weight(.bold).monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                            if let ago = om.yearAgoPct {
                                let diff = om.pct - ago
                                Text("\(diff >= 0 ? "+" : "−")\(String(format: "%.1f", abs(diff))) pts")
                                    .font(.caption2.weight(.semibold).monospacedDigit())
                                    .foregroundStyle(diff >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }

            if let topFinding = company.topFindings?.first {
                HStack(alignment: .top, spacing: 7) {
                    Circle()
                        .fill(topFinding.kind == "risk" ? DesignTokens.Colors.financialDown : DesignTokens.Colors.techCyan)
                        .frame(width: 5, height: 5)
                        .padding(.top, 5)
                    Text(topFinding.title)
                        .font(.footnote)
                        .fontDesign(.serif)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                        .lineSpacing(2)
                }
                .padding(.top, 2)
            }
        }
        .padding(.vertical, 4)
    }

    private func kpiCell(
        label: String,
        value: String,
        sub: String,
        isDisplay: Bool = false,
        valueColor: Color = DesignTokens.Colors.textPrimary
    ) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label)
                .font(.caption)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
            Text(value)
                .font(isDisplay ? .title3.weight(.medium).monospacedDigit() : .headline.weight(.semibold).monospacedDigit())
                .fontDesign(isDisplay ? .serif : .default)
                .foregroundStyle(valueColor)
                .lineLimit(2)
                .minimumScaleFactor(0.8)
            if !sub.isEmpty {
                Text(sub)
                    .font(.caption2)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .lineSpacing(2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func baseMethods(model: ValuationModelDTO?) -> [(key: String, value: Double, weight: Double)] {
        guard let v = model?.scenarios?.base.valuation,
              let methods = v.methods, let weights = v.weights else { return [] }
        let pairs: [(String, Double?, Double?)] = [
            ("dcf", methods.dcf, weights.dcf),
            ("ev_ebitda_forward", methods.evEbitdaForward, weights.evEbitdaForward),
            ("pe_forward", methods.peForward, weights.peForward)
        ]
        return pairs.compactMap { key, val, wt in
            guard let val, let wt, val.isFinite, wt > 0 else { return nil }
            return (key, val, wt)
        }
    }

    // MARK: - Section 3: 情景与经营路径检视（对齐 ValuationPanel.tsx WorkbenchView inspector）

    private struct InspectorCase: Identifiable {
        let key: String
        let label: String
        let value: Double
        let entry: ValuationScenarioEntryDTO
        var id: String { key }
    }

    private func buildInspectorCases(model: ValuationModelDTO) -> [InspectorCase] {
        guard let sc = model.scenarios else { return [] }
        var list: [InspectorCase] = [
            InspectorCase(key: "bear", label: "悲观", value: sc.bear.valuation?.perShare ?? sc.bear.result.perShare, entry: sc.bear)
        ]
        if let fair = model.fairValueRange, fair.status == "available", let lo = fair.low, let lower = fair.lower {
            list.append(InspectorCase(key: "lower", label: "正常下限", value: lo, entry: lower))
        }
        list.append(InspectorCase(key: "base", label: "基准", value: sc.base.valuation?.perShare ?? sc.base.result.perShare, entry: sc.base))
        if let fair = model.fairValueRange, fair.status == "available", let hi = fair.high, let upper = fair.upper {
            list.append(InspectorCase(key: "upper", label: "正常上限", value: hi, entry: upper))
        }
        list.append(InspectorCase(key: "bull", label: "乐观", value: sc.bull.valuation?.perShare ?? sc.bull.result.perShare, entry: sc.bull))
        if let mgmt = model.managementScenario {
            list.append(InspectorCase(key: "management", label: "管理层", value: mgmt.valuation?.perShare ?? mgmt.result.perShare, entry: mgmt))
        }
        return list
    }

    @ViewBuilder
    private func scenarioInspectorSection(
        report: ValuationReportDTO,
        model: ValuationModelDTO,
        cases: [InspectorCase],
        citationOrder: [String: Int],
        onCite: @escaping (String) -> Void
    ) -> some View {
        let currency = model.currency ?? report.currency ?? "USD"
        let activeCase = cases.first(where: { $0.key == pickedCaseKey })
            ?? cases.first(where: { $0.key == "base" })
            ?? cases[0]

        VStack(alignment: .leading, spacing: 14) {
            sectionTitle("情景与经营路径检视")

            // 情景切换标签（横向滚动）
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(cases) { c in
                        let selected = activeCase.key == c.key
                        Button {
                            DesignTokens.selectionTick()
                            pickedCaseKey = c.key
                        } label: {
                            HStack(alignment: .firstTextBaseline, spacing: 5) {
                                Text(c.label)
                                    .font(.caption.weight(.medium))
                                Text(ValuationFormat.perShare(c.value, currency: currency))
                                    .font(.caption.weight(.semibold).monospacedDigit())
                            }
                            .foregroundStyle(selected ? DesignTokens.Colors.canvas : DesignTokens.Colors.textSecondary)
                            .padding(.horizontal, 11)
                            .padding(.vertical, 7)
                            .background(
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .fill(selected ? DesignTokens.Colors.textPrimary : Color.clear)
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                                            .strokeBorder(
                                                selected ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.hairline,
                                                lineWidth: 1
                                            )
                                    )
                            )
                        }
                        .buttonStyle(.plain)
                    }
                }
            }

            // 情景核心指标行（对齐网页 flex-wrap，窄屏自动换行不截断）
            LazyVGrid(
                columns: [
                    GridItem(.adaptive(minimum: 105), alignment: .leading)
                ],
                alignment: .leading,
                spacing: 12
            ) {
                caseMetricItem("加权价值", ValuationFormat.perShare(activeCase.value, currency: currency))
                caseMetricItem("现金流折现值", ValuationFormat.perShare(activeCase.entry.result.perShare, currency: currency))
                caseMetricItem("终值占比", ValuationFormat.pct(activeCase.entry.result.terminalShare, digits: 0))
                if let prob = activeCase.entry.probability {
                    caseMetricItem("概率", ValuationFormat.pct(prob, digits: 0))
                }
            }
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(alignment: .top) { Divider().overlay(DesignTokens.Colors.hairline) }
            .overlay(alignment: .bottom) { Divider().overlay(DesignTokens.Colors.hairline) }

            // 情景叙述
            if !activeCase.entry.narrative.isEmpty {
                ValuationCitationText(
                    text: activeCase.entry.narrative,
                    citationOrder: citationOrder,
                    font: .subheadline,
                    color: DesignTokens.Colors.textPrimary,
                    onCite: onCite
                )
            }

            // 营收 / 利润率 / 资本开支路径
            if let assumptions = activeCase.entry.assumptions {
                VStack(alignment: .leading, spacing: 10) {
                    Divider().overlay(DesignTokens.Colors.hairline)
                    pathRow(title: "营收路径", judgement: assumptions.revenue, citationOrder: citationOrder, onCite: onCite)
                    pathRow(title: "利润率路径", judgement: assumptions.margin, citationOrder: citationOrder, onCite: onCite)
                    pathRow(title: "资本开支路径", judgement: assumptions.capex, citationOrder: citationOrder, onCite: onCite)
                }
            }

            // 触发信号 & 失效条件
            let triggers = activeCase.entry.triggers ?? []
            let invalidations = activeCase.entry.invalidation ?? []
            if !triggers.isEmpty || !invalidations.isEmpty {
                VStack(alignment: .leading, spacing: 12) {
                    if !triggers.isEmpty {
                        conditionList(title: "触发信号", items: triggers)
                    }
                    if !invalidations.isEmpty {
                        conditionList(title: "失效条件", items: invalidations)
                    }
                }
            }

            // FCFF 逐年现金流路径图与明细表
            if activeCase.entry.drivers?.modelType == "fcff",
               let yearly = activeCase.entry.result.yearly,
               !yearly.isEmpty {
                YearlyTrajectoryView(
                    yearly: yearly,
                    currency: report.currency ?? currency,
                    explicitCapital: activeCase.entry.drivers?.path?.capitalPlan != nil,
                    normalization: activeCase.entry.drivers?.path?.normalization
                )
                .padding(.top, 4)
            }
        }
    }

    private func caseMetricItem(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .font(.caption2)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
            Text(value)
                .font(.subheadline.weight(.semibold).monospacedDigit())
                .foregroundStyle(DesignTokens.Colors.textPrimary)
        }
    }

    private func pathRow(
        title: String,
        judgement: ValuationJudgementDTO,
        citationOrder: [String: Int],
        onCite: @escaping (String) -> Void
    ) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(DesignTokens.Colors.textPrimary)
            ValuationCitationText(
                text: judgement.rationale,
                trailingEvidenceIds: judgement.evidenceIds ?? [],
                citationOrder: citationOrder,
                font: .footnote,
                color: DesignTokens.Colors.textSecondary,
                onCite: onCite
            )
        }
    }

    private func conditionList(title: String, items: [String]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(DesignTokens.Colors.textPrimary)
            ForEach(Array(items.enumerated()), id: \.offset) { _, line in
                HStack(alignment: .top, spacing: 6) {
                    Text("•")
                        .font(.footnote)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                    Text(line)
                        .font(.footnote)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .lineSpacing(3)
                }
            }
        }
    }

    // MARK: - 章节标题（左侧 --brand 竖条 + 粗体标题）

    private func sectionTitle(_ title: String) -> some View {
        HStack(spacing: 10) {
            Capsule()
                .fill(DesignTokens.Colors.brand)
                .frame(width: 4, height: 18)
            Text(title)
                .font(.headline.weight(.bold))
                .foregroundStyle(DesignTokens.Colors.textPrimary)
        }
    }

    // MARK: - 引用编号计算（对齐 ValuationPanel.tsx footnotesOf）

    private func buildCitationOrder(report: ValuationReportDTO, model: ValuationModelDTO?) -> [String: Int] {
        var texts: [String] = []
        if let fair = model?.fairValueRange, fair.status == "unavailable", let r = fair.reason {
            texts.append(r)
        }
        for d in report.dimensions ?? [] {
            if let r = d.rationale { texts.append(r) }
            texts.append(contentsOf: d.supportingEvidenceIds ?? [])
            texts.append(contentsOf: d.counterEvidenceIds ?? [])
        }
        if let model, let sc = model.scenarios {
            var entries: [ValuationScenarioEntryDTO] = [sc.bear, sc.base, sc.bull]
            if let mgmt = model.managementScenario { entries.append(mgmt) }
            if let fair = model.fairValueRange, fair.status == "available" {
                if let lo = fair.lower { entries.append(lo) }
                if let hi = fair.upper { entries.append(hi) }
            }
            for e in entries {
                texts.append(e.narrative)
                if let a = e.assumptions {
                    for j in [a.revenue, a.margin, a.capex] {
                        let ids = (j.evidenceIds ?? []).filter(ValuationProse.isEvidenceId).map { "[\($0)]" }.joined()
                        texts.append("\(j.rationale) \(ids)")
                    }
                }
            }
        }
        return ValuationProse.citationOrder(
            texts: texts,
            evidenceIds: (report.evidence ?? []).map(\.evidenceId)
        )
    }

    // MARK: - 加载与空状态（对齐 ValuationPanel.tsx empty states）

    private var loadingState: some View {
        HStack(spacing: 10) {
            ProgressView().tint(DesignTokens.Colors.brand)
            Text("正在加载 \(store.selectedTicker) 估值评估...")
                .font(.footnote)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
        }
        .padding(.vertical, 32)
    }

    private func emptyState(failed: Bool) -> some View {
        VStack(spacing: 8) {
            Text(failed ? "上一次评估未完成" : "评估正在准备")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(DesignTokens.Colors.textPrimary)
            Text(failed
                 ? "公司材料更新或再次请求评估时会开始新的尝试。"
                 : "研究基于已归档的申报、财务数据与电话会；报告写成并核验后会显示在这里。")
                .font(.footnote)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .multilineTextAlignment(.center)
                .lineSpacing(3)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 48)
    }
}

// MARK: - 引用来源快照弹窗（对齐 ValuationPanel.tsx Sources）

private struct ValuationSourceSheet: View {
    @Environment(\.dismiss) private var dismiss
    let evidence: ValuationEvidenceDTO

    var body: some View {
        ScrollView(showsIndicators: false) {
            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .top, spacing: 12) {
                    Text(evidence.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                    Spacer()
                    Button {
                        dismiss()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .frame(width: 30, height: 30)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("关闭")
                }

                HStack(spacing: 10) {
                    if let path = evidence.path, !path.isEmpty {
                        Text(path)
                    }
                    if let pub = evidence.publishedAt, !pub.isEmpty {
                        Text(ValuationFormat.day(pub))
                    }
                    Text("报告写成时读取的快照")
                }
                .font(.caption)
                .foregroundStyle(DesignTokens.Colors.textTertiary)

                Text(evidence.excerpt)
                    .font(.footnote)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .lineSpacing(4)
                    .padding(.vertical, 10)
                    .padding(.horizontal, 14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(DesignTokens.Colors.chart2.opacity(0.06))
                    )
                    .overlay(alignment: .leading) {
                        Rectangle()
                            .fill(DesignTokens.Colors.chart2.opacity(0.55))
                            .frame(width: 2)
                    }

                if let urlStr = evidence.url, let url = URL(string: urlStr) {
                    Link("打开申报原文", destination: url)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(DesignTokens.Colors.brand)
                }
            }
            .padding(20)
        }
    }
}
