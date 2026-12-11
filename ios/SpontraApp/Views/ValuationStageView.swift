import SwiftUI

struct ValuationStageView: View {
    @Environment(SpontraStore.self) private var store

    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .largeTitle) private var priceSize: CGFloat = 36
    @State private var selectedDimKey: String = "businessQuality"
    @State private var pickedCaseKey: String = "base"
    @State private var openEvidence: ValuationEvidenceDTO?
    @State private var isThesisExpanded: Bool = false
    @State private var isWeightsExpanded: Bool = false
    @State private var moduleExpandedState: [String: Bool] = [:]

    private static let orderedDimensionKeys = [
        "businessQuality",
        "growthExecution",
        "valuationSafety",
        "mispricingCatalysts",
        "financialResilience"
    ]

    private static let fallbackExpandedModuleIds = [
        "thesis",
        "expectations_gap",
        "scenarios",
        "catalysts_risks"
    ]

    private static let fallbackCollapsedModuleIds = [
        "triangulation",
        "sensitivity",
        "valuation_bridge",
        "dimensions_radar",
        "postmortem",
        "model_notes"
    ]

    private static let knownModuleIds: Set<String> = Set(fallbackExpandedModuleIds + fallbackCollapsedModuleIds)

    var body: some View {
        ScrollView(showsIndicators: false) {
            VStack(alignment: .leading, spacing: 0) {
                sharePriceHeader
                    .padding(.bottom, 20)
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
            .frame(maxWidth: DesignTokens.Layout.readingWidth, alignment: .leading)
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .padding(.top, DesignTokens.Layout.topSafeClearance)
            .padding(.bottom, DesignTokens.Layout.companyDockClearance)
            .frame(maxWidth: .infinity)
        }
        .modifier(CompanyStageRefresh())
        .task(id: store.selectedTicker) {
            let ticker = store.selectedTicker
            await store.loadMarketDaily(ticker: ticker)
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(60)) } catch { break }
                await store.loadMarketDaily(ticker: ticker, force: true)
            }
        }
        .onChange(of: store.selectedTicker) { _, _ in
            selectedDimKey = "businessQuality"
            pickedCaseKey = "base"
            openEvidence = nil
            isThesisExpanded = false
            isWeightsExpanded = false
            moduleExpandedState = [:]
        }
        .onChange(of: store.currentValuation?.report?.versionId) { _, _ in
            moduleExpandedState = [:]
        }
        .sheet(item: $openEvidence) { evidence in
            ValuationSourceSheet(evidence: evidence)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
                .presentationBackground(DesignTokens.Colors.surfaceRaised)
        }
    }

    // MARK: - 文档主壳（单页 Agent 编排基本面估值备忘录）

    @ViewBuilder
    private func valuationDocument(_ val: ValuationAPIResponse) -> some View {
        if let report = val.report {
            let guide = resolvedGuide(for: val, report: report)
            let activeModel = resolvedModel(for: val, report: report)
            let modules = resolvedStageModules(report: report, model: activeModel)
            let footnotes = buildCitationOrder(report: report, model: activeModel, modules: modules)
            let evidenceMap = Dictionary(uniqueKeysWithValues: (report.evidence ?? []).map { ($0.evidenceId, $0) })
            let currency = activeModel?.currency ?? report.currency ?? "USD"
            let referencePrice = guide.quote?.price ?? report.quote?.price ?? activeModel?.range?.price

            VStack(alignment: .leading, spacing: 20) {
                topAnchorSection(
                    val: val,
                    report: report,
                    model: activeModel,
                    guide: guide,
                    currency: currency
                )

                ForEach(modules) { module in
                    Divider().overlay(DesignTokens.Colors.hairline)
                    stageModuleView(
                        module: module,
                        report: report,
                        model: activeModel,
                        referencePrice: referencePrice,
                        currency: currency,
                        citationOrder: footnotes,
                        onCite: { id in openEvidence = evidenceMap[id] }
                    )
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
        if report.reportStatus != "ready" { return nil }
        if let rs = val.researchStatus, rs != "valid", rs != "review_required" { return nil }
        let refreshing = val.outdated == true
            || val.researchStatus == "review_required"
            || val.priceImpact?.freshnessStatus == "updating"
            || val.priceImpact?.freshnessStatus == "review_required"
        if val.priceImpact?.quantificationStatus == "unavailable", !refreshing { return nil }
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
                Text("新的评估正在进行。下方仍保留上一期完整估值模型供参考。")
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
        } else if val.researchStatus == "review_required" {
            bannerBox(tone: .warn) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("宏观锚发生重大变动，估值正在排队重算").fontWeight(.semibold).foregroundStyle(DesignTokens.Colors.textPrimary)
                    + Text(" 下方仍保留上一期完整估值模型供参考。").foregroundStyle(DesignTokens.Colors.textSecondary)
                    Button("查看最新宏观与估值锚") {
                        store.selectDestination(.macro)
                    }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(DesignTokens.Colors.brand)
                }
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
    }

    // MARK: - 模块：五维研究评分（dimensions_radar）

    @ViewBuilder
    private func scoresBody(
        report: ValuationReportDTO,
        citationOrder: [String: Int],
        onCite: @escaping (String) -> Void
    ) -> some View {
        let complete = hasCompleteScores(report)
        let dims = report.dimensions ?? []
        let activeDim = dims.first(where: { $0.key == selectedDimKey }) ?? dims.first

        VStack(alignment: .leading, spacing: 16) {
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
                                    .frame(minWidth: 44, minHeight: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(active ? .isSelected : [])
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

    // MARK: - 模块：历史预测复盘校准（postmortem）

    @ViewBuilder
    private func postmortemBody(entries: [ValuationPostmortemEntryDTO], currency: String) -> some View {
        let first = entries.first
        VStack(alignment: .leading, spacing: 12) {
            if let first {
                Text("前版基准期 \(first.priorPeriodEnd) → 已实现 TTM 截至 \(first.realizedPeriodEnd)")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
            }

            VStack(spacing: 0) {
                ForEach(Array(entries.enumerated()), id: \.element.id) { idx, entry in
                    postmortemRow(entry: entry, currency: currency)
                    if idx < entries.count - 1 {
                        Divider().overlay(DesignTokens.Colors.hairline)
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 4)
            .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(DesignTokens.Colors.surface)
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(DesignTokens.Colors.border, lineWidth: 1)
                    )
            )
        }
    }

    private func postmortemRow(entry: ValuationPostmortemEntryDTO, currency: String) -> some View {
        let isMargin = entry.metric == "operating_margin"
        let metricName: String = {
            switch entry.metric {
            case "revenue": "营收"
            case "operating_margin": "营业利润率"
            case "capex": "资本开支"
            case "fcf": "自由现金流"
            default: entry.metric
            }
        }()
        let predictedText = isMargin
            ? ValuationFormat.pct(entry.predicted)
            : ValuationFormat.compactMoney(entry.predicted, currency: currency)
        let actualText = isMargin
            ? ValuationFormat.pct(entry.actual)
            : ValuationFormat.compactMoney(entry.actual, currency: currency)

        let (errorText, isFavorable): (String, Bool?) = {
            if isMargin {
                let diffPp = (entry.actual - entry.predicted) * 100
                let sign = diffPp > 0.05 ? "+" : (diffPp < -0.05 ? ValuationFormat.minus : "")
                let text = "\(sign)\(String(format: "%.1f", abs(diffPp)))pp"
                return (text, abs(diffPp) < 0.05 ? nil : diffPp > 0)
            }
            let rel: Double = abs(entry.predicted) > 1e-6
                ? (entry.actual - entry.predicted) / abs(entry.predicted)
                : entry.error
            let favorable: Bool? = {
                if abs(rel) < 0.005 { return nil }
                return entry.metric == "capex" ? rel <= 0 : rel >= 0
            }()
            return (ValuationFormat.signedPct(rel), favorable)
        }()

        let badgeColor: Color = {
            switch isFavorable {
            case .some(true): DesignTokens.Colors.financialUp
            case .some(false): DesignTokens.Colors.financialDown
            case .none: DesignTokens.Colors.textSecondary
            }
        }()

        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(metricName)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Spacer()
                Text("偏差 \(errorText)")
                    .font(.caption2.weight(.semibold).monospacedDigit())
                    .foregroundStyle(badgeColor)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(badgeColor.opacity(0.12), in: Capsule())
            }

            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("前版预测")
                        .font(.caption2)
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                    Text(predictedText)
                        .font(.caption.weight(.medium).monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                VStack(alignment: .leading, spacing: 2) {
                    Text("已实现 TTM")
                        .font(.caption2)
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                    Text(actualText)
                        .font(.caption.weight(.semibold).monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }

            if !entry.takeaway.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Text(ValuationProse.readerText(entry.takeaway))
                    .font(.caption)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.vertical, 10)
        .accessibilityElement(children: .combine)
    }

    // MARK: - 顶部固定锚点与 Agent 编排舞台流（Single-Page Stage Layout）

    @ViewBuilder
    private func topAnchorSection(
        val: ValuationAPIResponse,
        report: ValuationReportDTO,
        model: ValuationModelDTO?,
        guide: ValuationPriceGuideDTO,
        currency: String
    ) -> some View {
        VStack(alignment: .leading, spacing: 18) {
            statusBanner(val)

            if let range = model?.range {
                decisionKpiStrip(range: range, currency: currency)
            } else if !showsNormalRange(model: model, guide: guide) {
                coreMetrics(report: report, model: model, guide: guide)
            }

            if let model {
                VStack(alignment: .leading, spacing: 12) {
                    if !showsNormalRange(model: model, guide: guide),
                       guide.status == "unavailable" {
                        let reason = ValuationFormat.guideReason(guide.reason)
                        if !reason.isEmpty {
                            Text(reason)
                                .font(.caption2)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }
                    }
                    rangeCharts(report: report, model: model, guide: guide, versions: val.versions ?? [])
                    macroAnchorSection(model: model, currency: currency)
                }
            }
        }
    }

    @ViewBuilder
    private func macroAnchorSection(model: ValuationModelDTO, currency: String) -> some View {
        let anchors = model.macroAnchors
        let stresses = model.macroStressTests ?? []
        if anchors != nil || !stresses.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .firstTextBaseline) {
                    sectionTitle("宏观定锚与压力测试")
                    Spacer()
                    Button("宏观舞台") {
                        store.selectDestination(.macro)
                    }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(DesignTokens.Colors.brand)
                }

                if let anchors {
                    LazyVGrid(
                        columns: [GridItem(.adaptive(minimum: 110), alignment: .leading)],
                        alignment: .leading,
                        spacing: 10
                    ) {
                        caseMetricItem("10Y 无风险锚", MacroFormat.decimalPct(anchors.riskFree10y))
                        caseMetricItem("隐含 ERP", MacroFormat.decimalPct(anchors.impliedErp))
                        caseMetricItem("HY 信用利差", MacroFormat.bps(anchors.hyOasBps))
                        caseMetricItem("长期名义增长", MacroFormat.decimalPct(anchors.longRunNominalGrowth))
                    }
                }

                if !stresses.isEmpty {
                    VStack(spacing: 8) {
                        ForEach(stresses) { stress in
                            HStack(alignment: .firstTextBaseline) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(stress.labelZh)
                                        .font(.caption.weight(.medium))
                                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                                    Text("WACC \(MacroFormat.decimalPct(stress.stressedWacc))")
                                        .font(.caption2.monospacedDigit())
                                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                                }
                                Spacer()
                                VStack(alignment: .trailing, spacing: 2) {
                                    Text(ValuationFormat.perShare(stress.stressedPerShare, currency: currency))
                                        .font(.caption.weight(.semibold).monospacedDigit())
                                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                                    Text(String(format: "%@%.1f%%", stress.changePercent >= 0 ? "+" : "", stress.changePercent))
                                        .font(.caption2.monospacedDigit())
                                        .foregroundStyle(stress.changePercent >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                                }
                            }
                            .padding(.vertical, 4)
                            Divider().overlay(DesignTokens.Colors.hairline)
                        }
                    }
                }
            }
            .padding(14)
            .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
            )
        }
    }

    private func trimmedText(_ text: String?) -> String? {
        guard let raw = text?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
            return nil
        }
        return raw
    }

    private func resolvedStageModules(
        report: ValuationReportDTO,
        model: ValuationModelDTO?
    ) -> [ValuationStageModuleDTO] {
        if let rawModules = report.stageLayout?.modules, !rawModules.isEmpty {
            var seen: Set<String> = []
            var resolved: [ValuationStageModuleDTO] = []
            for mod in rawModules {
                guard Self.knownModuleIds.contains(mod.id),
                      !seen.contains(mod.id),
                      isModuleAvailable(mod.id, report: report, model: model) else {
                    continue
                }
                seen.insert(mod.id)
                let presentation = mod.presentation == "expanded" ? "expanded" : "collapsed"
                resolved.append(
                    ValuationStageModuleDTO(
                        id: mod.id,
                        headline: trimmedText(mod.headline),
                        lead: trimmedText(mod.lead),
                        presentation: presentation,
                        emphasis: mod.emphasis
                    )
                )
            }
            if !resolved.isEmpty {
                return resolved
            }
        }

        let expanded = Self.fallbackExpandedModuleIds.map { id in
            ValuationStageModuleDTO(id: id, headline: nil, lead: nil, presentation: "expanded", emphasis: nil)
        }
        let collapsed = Self.fallbackCollapsedModuleIds.map { id in
            ValuationStageModuleDTO(id: id, headline: nil, lead: nil, presentation: "collapsed", emphasis: nil)
        }
        return (expanded + collapsed).filter { isModuleAvailable($0.id, report: report, model: model) }
    }

    private func isModuleAvailable(
        _ id: String,
        report: ValuationReportDTO,
        model: ValuationModelDTO?
    ) -> Bool {
        switch id {
        case "thesis":
            return report.sections.map(hasSummaryOrThesis) ?? false
        case "expectations_gap":
            return hasExpectationsGapData(sections: report.sections, model: model)
        case "scenarios":
            guard let model else { return false }
            return !buildInspectorCases(model: model).isEmpty
        case "triangulation":
            return model.map(hasTriangulationData) ?? false
        case "sensitivity":
            return model.map(hasSensitivityData) ?? false
        case "valuation_bridge":
            return model?.valuationBridge != nil
        case "catalysts_risks":
            return hasCatalystsOrRedTeam(report: report)
        case "dimensions_radar":
            return !(report.dimensions ?? []).isEmpty
        case "postmortem":
            return !(report.postmortem ?? []).isEmpty
        case "model_notes":
            return hasModelNotesOrLimitations(sections: report.sections, model: model)
        default:
            return false
        }
    }

    private func defaultModuleTitle(_ id: String, report: ValuationReportDTO) -> String {
        switch id {
        case "thesis": "核心摘要与投资论点"
        case "expectations_gap": "市场预期差"
        case "scenarios": "情景与经营路径检视"
        case "triangulation": "多方法交叉校验"
        case "sensitivity": "关键驱动敏感性"
        case "valuation_bridge": "估值变动归因桥"
        case "catalysts_risks": "催化剂 · 红队反方检视 · 证伪点"
        case "dimensions_radar": hasCompleteScores(report) ? "五维研究评分" : "已获取的研究信息"
        case "postmortem": "历史预测复盘校准"
        case "model_notes": "模型说明与边界提示"
        default: id
        }
    }

    private func modulePreviewMetric(
        id: String,
        report: ValuationReportDTO,
        model: ValuationModelDTO?,
        currency: String
    ) -> (text: String, tint: Color)? {
        switch id {
        case "dimensions_radar":
            if hasCompleteScores(report), let ws = report.weightedScore, ws.isFinite {
                return (String(format: "%.1f/10", ws), DesignTokens.Colors.textPrimary)
            }
            let count = report.dimensions?.count ?? 0
            return count > 0 ? ("\(count)个维度", DesignTokens.Colors.textSecondary) : nil

        case "triangulation":
            let methods = model?.methods ?? []
            let activeCount = methods.filter {
                $0.base?.isFinite == true || ($0.low?.isFinite == true && $0.high?.isFinite == true)
            }.count
            let count = activeCount > 0 ? activeCount : methods.count
            let dispersion = model?.triangulation?.dispersion.flatMap { $0.isFinite ? $0 : nil }
            let tint = (dispersion ?? 0) > 2.0 ? DesignTokens.Colors.financialShift : DesignTokens.Colors.textSecondary
            if count > 0, let disp = dispersion {
                return ("\(count)种方法 · \(String(format: "%.2fx", disp))", tint)
            }
            if count > 0 {
                return ("\(count)种方法", DesignTokens.Colors.textSecondary)
            }
            if let disp = dispersion {
                return ("离散度 \(String(format: "%.2fx", disp))", tint)
            }
            return nil

        case "valuation_bridge":
            guard let bridge = model?.valuationBridge, bridge.totalDelta.isFinite else { return nil }
            let tint: Color = bridge.totalDelta > 0.005
                ? DesignTokens.Colors.financialUp
                : (bridge.totalDelta < -0.005 ? DesignTokens.Colors.financialDown : DesignTokens.Colors.textSecondary)
            return (signedPerShare(bridge.totalDelta, currency: currency), tint)

        case "sensitivity":
            if let grid = model?.sensitivityGrid, !grid.rowLabels.isEmpty, !grid.colLabels.isEmpty {
                return ("\(grid.rowLabels.count)×\(grid.colLabels.count) 矩阵", DesignTokens.Colors.textSecondary)
            }
            let count = model?.sensitivities?.count ?? 0
            return count > 0 ? ("\(count)项单因素", DesignTokens.Colors.textSecondary) : nil

        case "postmortem":
            let count = report.postmortem?.count ?? 0
            return count > 0 ? ("\(count)项校准", DesignTokens.Colors.textSecondary) : nil

        case "scenarios":
            let cases = model.map(buildInspectorCases) ?? []
            guard !cases.isEmpty else { return nil }
            let segCount = model?.scenarios?.base.result.segments?.count ?? 0
            let text = segCount > 0 ? "\(cases.count)情景/\(segCount)分部" : "\(cases.count)情景"
            return (text, DesignTokens.Colors.textSecondary)

        case "expectations_gap":
            if let imp = model?.implied, let impliedVal = imp.implied, let baseAvg = imp.baseAverage,
               impliedVal.isFinite, baseAvg.isFinite {
                let gap = imp.gap ?? (impliedVal - baseAvg)
                let tint: Color = gap < -0.002
                    ? DesignTokens.Colors.financialUp
                    : (gap > 0.002 ? DesignTokens.Colors.financialDown : DesignTokens.Colors.textSecondary)
                return (ValuationFormat.signedPct(gap), tint)
            }
            if let count = model?.managementComparison?.rows?.count, count > 0 {
                return ("\(count)项指引对照", DesignTokens.Colors.textSecondary)
            }
            if let peers = model?.peers?.peerQuality, !peers.isEmpty {
                return ("\(peers.count)家同业", DesignTokens.Colors.textSecondary)
            }
            return nil

        case "catalysts_risks":
            if report.redTeamReview?.decisiveCounterEvidence == true {
                return ("含决定性反方", DesignTokens.Colors.financialDown)
            }
            let cCount = (report.sections?.catalysts ?? []).compactMap(trimmedText).count
            let rCount = (report.sections?.counterEvidence ?? []).compactMap(trimmedText).count
                + (report.redTeamReview?.weakestAssumptions?.count ?? 0)
            if cCount > 0 && rCount > 0 {
                return ("\(cCount)催化 · \(rCount)风险", DesignTokens.Colors.textSecondary)
            }
            if cCount > 0 {
                return ("\(cCount)项催化", DesignTokens.Colors.financialUp)
            }
            if rCount > 0 {
                return ("\(rCount)项风险", DesignTokens.Colors.financialShift)
            }
            let nCount = (report.sections?.nextChecks ?? []).compactMap(trimmedText).count
            return nCount > 0 ? ("\(nCount)项验证", DesignTokens.Colors.textSecondary) : nil

        case "thesis":
            let hasSummary = trimmedText(report.sections?.summary) != nil
            let hasThesis = trimmedText(report.sections?.thesis) != nil
            if hasSummary && hasThesis { return ("摘要与论点", DesignTokens.Colors.textSecondary) }
            if hasSummary { return ("核心摘要", DesignTokens.Colors.textSecondary) }
            if hasThesis { return ("投资论点", DesignTokens.Colors.textSecondary) }
            return nil

        case "model_notes":
            let flaggedCount = (model?.gates ?? []).filter { $0.status != "pass" }.count
            if flaggedCount > 0 {
                return ("\(flaggedCount)项风控提示", DesignTokens.Colors.financialShift)
            }
            let limCount = (model?.limitations ?? []).compactMap(trimmedText).count
            if limCount > 0 {
                return ("\(limCount)项边界", DesignTokens.Colors.textSecondary)
            }
            return ("方法说明", DesignTokens.Colors.textSecondary)

        default:
            return nil
        }
    }

    private func moduleExpandedBinding(for module: ValuationStageModuleDTO) -> Binding<Bool> {
        let defaultExpanded = module.presentation == "expanded"
        return Binding(
            get: { moduleExpandedState[module.id] ?? defaultExpanded },
            set: { newValue in
                DesignTokens.selectionTick()
                moduleExpandedState[module.id] = newValue
            }
        )
    }

    private func plainLeadText(_ text: String) -> String {
        ValuationProse.proseParts(ValuationProse.readerText(text))
            .compactMap { part -> String? in
                if case .text(let chunk) = part { return chunk }
                return nil
            }
            .joined()
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    @ViewBuilder
    private func stageModuleView(
        module: ValuationStageModuleDTO,
        report: ValuationReportDTO,
        model: ValuationModelDTO?,
        referencePrice: Double?,
        currency: String,
        citationOrder: [String: Int],
        onCite: @escaping (String) -> Void
    ) -> some View {
        let headline = module.headline ?? defaultModuleTitle(module.id, report: report)

        if module.presentation == "expanded" {
            VStack(alignment: .leading, spacing: 12) {
                VStack(alignment: .leading, spacing: 6) {
                    sectionTitle(headline, emphasis: module.emphasis)
                    if let lead = module.lead {
                        ValuationCitationText(
                            text: lead,
                            citationOrder: citationOrder,
                            font: .footnote,
                            color: DesignTokens.Colors.textSecondary,
                            onCite: onCite
                        )
                    }
                }

                stageModuleBody(
                    module: module,
                    report: report,
                    model: model,
                    referencePrice: referencePrice,
                    currency: currency,
                    citationOrder: citationOrder,
                    onCite: onCite
                )
            }
        } else {
            let expandedBinding = moduleExpandedBinding(for: module)
            let preview = modulePreviewMetric(id: module.id, report: report, model: model, currency: currency)

            DisclosureGroup(isExpanded: expandedBinding) {
                stageModuleBody(
                    module: module,
                    report: report,
                    model: model,
                    referencePrice: referencePrice,
                    currency: currency,
                    citationOrder: citationOrder,
                    onCite: onCite
                )
                .padding(.top, 12)
                .padding(.bottom, 4)
            } label: {
                collapsedModuleLabel(
                    headline: headline,
                    lead: module.lead,
                    emphasis: module.emphasis,
                    preview: preview,
                    isExpanded: expandedBinding.wrappedValue
                )
            }
            .tint(DesignTokens.Colors.textSecondary)
        }
    }

    @ViewBuilder
    private func collapsedModuleLabel(
        headline: String,
        lead: String?,
        emphasis: String?,
        preview: (text: String, tint: Color)?,
        isExpanded: Bool
    ) -> some View {
        let headerLayout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 8))
        let barColor = emphasis == "supporting"
            ? DesignTokens.Colors.textTertiary.opacity(0.45)
            : DesignTokens.Colors.brand.opacity(0.85)

        VStack(alignment: .leading, spacing: 4) {
            headerLayout {
                HStack(spacing: 8) {
                    Capsule()
                        .fill(barColor)
                        .frame(width: 3, height: 14)
                        .accessibilityHidden(true)

                    Text(headline)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .multilineTextAlignment(.leading)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                if let preview {
                    Text(preview.text)
                        .font(.caption.weight(.medium).monospacedDigit())
                        .foregroundStyle(preview.tint)
                        .lineLimit(1)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(DesignTokens.Colors.elevated, in: Capsule())
                        .fixedSize(horizontal: !typeSize.isAccessibilitySize, vertical: false)
                }
            }

            if let lead {
                let cleanLead = plainLeadText(lead)
                if !cleanLead.isEmpty {
                    Text(cleanLead)
                        .font(.caption)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .lineLimit(typeSize.isAccessibilitySize || isExpanded ? nil : 1)
                        .lineSpacing(2)
                        .multilineTextAlignment(.leading)
                        .padding(.leading, 11)
                }
            }
        }
        .frame(minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
    }

    @ViewBuilder
    private func stageModuleBody(
        module: ValuationStageModuleDTO,
        report: ValuationReportDTO,
        model: ValuationModelDTO?,
        referencePrice: Double?,
        currency: String,
        citationOrder: [String: Int],
        onCite: @escaping (String) -> Void
    ) -> some View {
        switch module.id {
        case "thesis":
            if let sections = report.sections {
                summaryThesisBody(
                    sections: sections,
                    citationOrder: citationOrder,
                    expandThesisDirectly: module.presentation == "collapsed",
                    onCite: onCite
                )
            }

        case "expectations_gap":
            expectationsGapBody(
                sections: report.sections,
                model: model,
                currency: currency,
                citationOrder: citationOrder,
                onCite: onCite
            )

        case "scenarios":
            if let model {
                let cases = buildInspectorCases(model: model)
                if !cases.isEmpty {
                    scenarioInspectorBody(
                        report: report,
                        model: model,
                        cases: cases,
                        citationOrder: citationOrder,
                        onCite: onCite
                    )
                }
            }

        case "triangulation":
            if let model {
                triangulationBody(
                    model: model,
                    referencePrice: referencePrice,
                    currency: currency,
                    citationOrder: citationOrder,
                    onCite: onCite
                )
            }

        case "sensitivity":
            if let model {
                ValuationSensitivityHeatmapView(
                    grid: model.sensitivityGrid,
                    sensitivities: model.sensitivities,
                    baseValue: model.range?.base,
                    referencePrice: referencePrice,
                    currency: currency
                )
            }

        case "valuation_bridge":
            if let bridge = model?.valuationBridge {
                ValuationBridgeWaterfallView(bridge: bridge, currency: currency)
            }

        case "catalysts_risks":
            catalystsRedTeamBody(report: report, citationOrder: citationOrder, onCite: onCite)

        case "dimensions_radar":
            scoresBody(report: report, citationOrder: citationOrder, onCite: onCite)

        case "postmortem":
            if let entries = report.postmortem, !entries.isEmpty {
                postmortemBody(entries: entries, currency: currency)
            }

        case "model_notes":
            modelNotesBody(
                sections: report.sections,
                model: model,
                citationOrder: citationOrder,
                onCite: onCite
            )

        default:
            EmptyView()
        }
    }

    private func decisionKpiStrip(range: ValuationRangeDTO, currency: String) -> some View {
        let columnCount = typeSize.isAccessibilitySize ? 1 : 3
        let columns = Array(repeating: GridItem(.flexible(), alignment: .topLeading), count: columnCount)

        let mosColor: Color = {
            guard let mos = range.marginOfSafety, mos.isFinite else { return DesignTokens.Colors.textPrimary }
            return mos > 0.005 ? DesignTokens.Colors.financialUp : (mos < -0.005 ? DesignTokens.Colors.financialDown : DesignTokens.Colors.textPrimary)
        }()

        let expectedUpsideColor: Color = {
            let up = range.expectedUpside ?? range.baseUpside
            guard let up, up.isFinite else { return DesignTokens.Colors.textSecondary }
            return up > 0.005 ? DesignTokens.Colors.financialUp : (up < -0.005 ? DesignTokens.Colors.financialDown : DesignTokens.Colors.textSecondary)
        }()

        let downsideColor: Color = {
            guard let dc = range.downsideCoverage, dc.isFinite else { return DesignTokens.Colors.textPrimary }
            if dc >= 0 { return DesignTokens.Colors.financialUp }
            if dc >= -0.25 { return DesignTokens.Colors.financialShift }
            return DesignTokens.Colors.financialDown
        }()

        return LazyVGrid(columns: columns, alignment: .leading, spacing: 12) {
            decisionKpiCell(
                label: "安全边际",
                value: ValuationFormat.signedPct(range.marginOfSafety),
                valueColor: mosColor,
                subtitle: "基准 \(ValuationFormat.perShare(range.base, currency: currency))"
            )

            decisionKpiCell(
                label: "概率加权期望",
                value: ValuationFormat.perShare(range.expected ?? range.base, currency: currency),
                valueColor: DesignTokens.Colors.textPrimary,
                subtitle: range.expectedUpside != nil
                    ? "期望空间 \(ValuationFormat.signedPct(range.expectedUpside))"
                    : "基准空间 \(ValuationFormat.signedPct(range.baseUpside))",
                subtitleColor: expectedUpsideColor
            )

            decisionKpiCell(
                label: "悲观情景保护",
                value: ValuationFormat.signedPct(range.downsideCoverage),
                valueColor: downsideColor,
                subtitle: "悲观 \(ValuationFormat.perShare(range.low, currency: currency))"
            )
        }
        .padding(.vertical, 10)
        .overlay(alignment: .top) { Divider().overlay(DesignTokens.Colors.hairline) }
        .overlay(alignment: .bottom) { Divider().overlay(DesignTokens.Colors.hairline) }
    }

    private func decisionKpiCell(
        label: String,
        value: String,
        valueColor: Color = DesignTokens.Colors.textPrimary,
        subtitle: String? = nil,
        subtitleColor: Color = DesignTokens.Colors.textTertiary
    ) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label)
                .font(.caption2)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
            Text(value)
                .font(.subheadline.weight(.bold).monospacedDigit())
                .foregroundStyle(valueColor)
                .lineLimit(1)
                .minimumScaleFactor(0.82)
            if let subtitle, !subtitle.isEmpty {
                Text(subtitle)
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(subtitleColor)
                    .lineLimit(1)
                    .minimumScaleFactor(0.82)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private func hasSummaryOrThesis(_ sections: ValuationSectionsDTO) -> Bool {
        let s = sections.summary?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let t = sections.thesis?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return !s.isEmpty || !t.isEmpty
    }

    @ViewBuilder
    private func summaryThesisBody(
        sections: ValuationSectionsDTO,
        citationOrder: [String: Int],
        expandThesisDirectly: Bool,
        onCite: @escaping (String) -> Void
    ) -> some View {
        let summary = sections.summary?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let thesis = sections.thesis?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""

        VStack(alignment: .leading, spacing: 12) {
            if !summary.isEmpty {
                ValuationCitationText(
                    text: summary,
                    citationOrder: citationOrder,
                    font: .subheadline,
                    color: DesignTokens.Colors.textPrimary,
                    onCite: onCite
                )
            }

            if !thesis.isEmpty {
                let paragraphs = thesis
                    .components(separatedBy: "\n\n")
                    .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                    .filter { !$0.isEmpty }

                if !summary.isEmpty && !expandThesisDirectly {
                    DisclosureGroup(isExpanded: $isThesisExpanded) {
                        VStack(alignment: .leading, spacing: 10) {
                            ForEach(Array(paragraphs.enumerated()), id: \.offset) { _, para in
                                ValuationCitationText(
                                    text: para,
                                    citationOrder: citationOrder,
                                    font: .footnote,
                                    color: DesignTokens.Colors.textSecondary,
                                    onCite: onCite
                                )
                            }
                        }
                        .padding(.top, 8)
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "doc.text.magnifyingglass")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(DesignTokens.Colors.chart2)
                                .accessibilityHidden(true)
                            Text(isThesisExpanded ? "收起完整投资论点" : "展开完整投资论点")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                        }
                        .frame(minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .tint(DesignTokens.Colors.textSecondary)
                } else {
                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(Array(paragraphs.enumerated()), id: \.offset) { _, para in
                            ValuationCitationText(
                                text: para,
                                citationOrder: citationOrder,
                                font: summary.isEmpty ? .subheadline : .footnote,
                                color: summary.isEmpty ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary,
                                onCite: onCite
                            )
                        }
                    }
                }
            }
        }
    }

    private func hasTriangulationData(_ model: ValuationModelDTO) -> Bool {
        if let methods = model.methods, !methods.isEmpty { return true }
        return model.triangulation != nil
    }

    @ViewBuilder
    private func triangulationBody(
        model: ValuationModelDTO,
        referencePrice: Double?,
        currency: String,
        citationOrder: [String: Int],
        onCite: @escaping (String) -> Void
    ) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            ValuationFootballFieldChartView(
                methods: model.methods ?? [],
                triangulation: model.triangulation,
                gates: model.gates,
                referencePrice: referencePrice,
                consensus: model.consensus,
                currency: currency
            )

            // 卖方一致目标价参考
            if let cons = model.consensus, cons.mean.isFinite {
                let rangePart: String = {
                    if let lo = cons.low, let hi = cons.high, lo.isFinite, hi.isFinite {
                        return "（区间 \(ValuationFormat.range(ValuationFormat.perShare(lo, currency: currency), ValuationFormat.perShare(hi, currency: currency)))）"
                    }
                    return ""
                }()
                let countPart = cons.count.map { " · \($0) 家机构" } ?? ""
                let datePart = cons.asOf.map { " · \(ValuationFormat.day($0))" } ?? ""
                let line = "卖方一致目标价均值 \(ValuationFormat.perShare(cons.mean, currency: currency))\(rangePart)\(countPart)\(datePart)"
                ValuationCitationText(
                    text: line,
                    trailingEvidenceIds: cons.evidenceId.map { [$0] } ?? [],
                    citationOrder: citationOrder,
                    font: .caption,
                    color: DesignTokens.Colors.textSecondary,
                    onCite: onCite
                )
            } else if let note = model.consensusNote, let reason = note.reason, !reason.isEmpty {
                Text("卖方一致目标价：\(ValuationProse.readerText(reason))")
                    .font(.caption)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
            }

            // 权重理由折叠说明
            if let mw = model.methodWeights {
                let items: [(String, ValuationMethodWeightJudgementDTO)] = [
                    ("dcf", mw.dcf),
                    ("ev_ebitda_forward", mw.evEbitdaForward),
                    ("pe_forward", mw.peForward)
                ].compactMap { key, val in
                    guard let val, let r = val.rationale, !r.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
                    return (key, val)
                }

                if !items.isEmpty {
                    DisclosureGroup(isExpanded: $isWeightsExpanded) {
                        VStack(alignment: .leading, spacing: 10) {
                            ForEach(items, id: \.0) { key, item in
                                VStack(alignment: .leading, spacing: 3) {
                                    HStack(spacing: 6) {
                                        Text(ValuationFormat.methodLabel(key))
                                            .font(.caption.weight(.semibold))
                                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                                        if let w = item.weight {
                                            Text(ValuationFormat.pct(w, digits: 0))
                                                .font(.caption2.monospacedDigit())
                                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                                        }
                                    }
                                    ValuationCitationText(
                                        text: item.rationale ?? "",
                                        trailingEvidenceIds: item.evidenceIds ?? [],
                                        citationOrder: citationOrder,
                                        font: .caption,
                                        color: DesignTokens.Colors.textSecondary,
                                        onCite: onCite
                                    )
                                }
                            }
                        }
                        .padding(.top, 6)
                    } label: {
                        Text("各估值方法权重依据")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .frame(minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .tint(DesignTokens.Colors.textSecondary)
                }
            }
        }
    }

    private func hasExpectationsGapData(sections: ValuationSectionsDTO?, model: ValuationModelDTO?) -> Bool {
        if trimmedText(sections?.expectationsGap) != nil { return true }
        if let f = model?.impliedFrontier, !f.isEmpty { return true }
        if model?.implied?.implied != nil { return true }
        if let mc = model?.managementComparison, !(mc.rows ?? []).isEmpty || trimmedText(mc.explanation) != nil { return true }
        if let peers = model?.peers {
            if peers.qualitySpread != nil || !(peers.peerQuality ?? []).isEmpty { return true }
        }
        return false
    }

    @ViewBuilder
    private func expectationsGapBody(
        sections: ValuationSectionsDTO?,
        model: ValuationModelDTO?,
        currency: String,
        citationOrder: [String: Int],
        onCite: @escaping (String) -> Void
    ) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            if let gapText = sections?.expectationsGap?.trimmingCharacters(in: .whitespacesAndNewlines),
               !gapText.isEmpty {
                ValuationCitationText(
                    text: gapText,
                    citationOrder: citationOrder,
                    font: .subheadline,
                    color: DesignTokens.Colors.textPrimary,
                    onCite: onCite
                )
            }

            if (model?.impliedFrontier?.isEmpty == false) || (model?.implied?.implied != nil) {
                ValuationImpliedFrontierView(
                    frontier: model?.impliedFrontier,
                    implied: model?.implied
                )
            }

            if let mc = model?.managementComparison,
               !(mc.rows ?? []).isEmpty || !(mc.explanation ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                managementComparisonBlock(mc, currency: currency, citationOrder: citationOrder, onCite: onCite)
            }

            if let peers = model?.peers,
               peers.qualitySpread != nil || !(peers.peerQuality ?? []).isEmpty {
                peerQualitySpreadBlock(peers)
            }
        }
    }

    private func managementComparisonBlock(
        _ mc: ValuationManagementComparisonDTO,
        currency: String,
        citationOrder: [String: Int],
        onCite: @escaping (String) -> Void
    ) -> some View {
        let rows = mc.rows ?? []
        return VStack(alignment: .leading, spacing: 8) {
            Text("管理层公开指引对照")
                .font(.caption.weight(.semibold))
                .foregroundStyle(DesignTokens.Colors.textPrimary)

            if !rows.isEmpty {
                VStack(spacing: 0) {
                    HStack {
                        Text("指标 / 财年")
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Text("管理层目标")
                            .frame(width: 78, alignment: .trailing)
                        Text("基准模型")
                            .frame(width: 78, alignment: .trailing)
                        Text("差异")
                            .frame(width: 56, alignment: .trailing)
                    }
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                    .padding(.vertical, 6)
                    .overlay(alignment: .bottom) { Divider().overlay(DesignTokens.Colors.border) }

                    ForEach(rows) { row in
                        let formatMetricVal: (Double) -> String = { v in
                            switch row.metric {
                            case "operating_margin": ValuationFormat.pct(v)
                            case "eps": ValuationFormat.perShare(v, currency: currency)
                            default: ValuationFormat.compactMoney(v, currency: currency)
                            }
                        }
                        let metricTitle: String = {
                            switch row.metric {
                            case "revenue": "总营收"
                            case "segment_revenue": "分部营收"
                            case "operating_margin": "营业利润率"
                            case "eps": "每股收益"
                            case "capex": "资本开支"
                            case "fcf": "自由现金流"
                            case "rpo": "RPO"
                            default: row.metric
                            }
                        }()
                        let gapColor: Color = row.gap < -0.15
                            ? DesignTokens.Colors.financialShift
                            : (row.gap > 0.05 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.textSecondary)

                        HStack(spacing: 4) {
                            VStack(alignment: .leading, spacing: 1) {
                                Text(metricTitle)
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                                Text("FY\(row.fiscalYear) · 第\(row.year)年")
                                    .font(.caption2.monospacedDigit())
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)

                            Text(formatMetricVal(row.target))
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .lineLimit(1)
                                .minimumScaleFactor(0.8)
                                .frame(width: 78, alignment: .trailing)

                            Text(formatMetricVal(row.base))
                                .font(.caption2.weight(.medium).monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                                .lineLimit(1)
                                .minimumScaleFactor(0.8)
                                .frame(width: 78, alignment: .trailing)

                            Text(ValuationFormat.signedPct(row.gap))
                                .font(.caption2.weight(.semibold).monospacedDigit())
                                .foregroundStyle(gapColor)
                                .frame(width: 56, alignment: .trailing)
                        }
                        .padding(.vertical, 7)
                        .overlay(alignment: .bottom) { Divider().overlay(DesignTokens.Colors.hairline) }
                        .accessibilityElement(children: .combine)
                    }
                }
            }

            if let explanation = mc.explanation?.trimmingCharacters(in: .whitespacesAndNewlines),
               !explanation.isEmpty {
                ValuationCitationText(
                    text: explanation,
                    trailingEvidenceIds: mc.evidenceIds ?? [],
                    citationOrder: citationOrder,
                    font: .footnote,
                    color: DesignTokens.Colors.textSecondary,
                    onCite: onCite
                )
            }
        }
    }

    private func peerQualitySpreadBlock(_ peers: ValuationPeerMultiplesDTO) -> some View {
        let basisLabel: String? = {
            switch peers.basis {
            case "curated": "精选可比"
            case "ranking": "业务标签匹配"
            case "unit": "分部敞口加权"
            case "category": "同业分类"
            default: nil
            }
        }()

        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                Text("同业基本面质量与估值对照")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Spacer()
                if let basisLabel {
                    Text(basisLabel)
                        .font(.caption2)
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                }
            }

            if let spread = peers.qualitySpread,
               spread.subjectGrowth != nil || spread.peerMedianGrowth != nil || spread.subjectMargin != nil || spread.peerMedianMargin != nil || spread.subjectCapexToEbitda != nil || spread.peerMedianCapexToEbitda != nil {
                let cols = Array(repeating: GridItem(.flexible(), alignment: .topLeading), count: typeSize.isAccessibilitySize ? 1 : 2)
                LazyVGrid(columns: cols, alignment: .leading, spacing: 10) {
                    if spread.subjectGrowth != nil || spread.peerMedianGrowth != nil {
                        qualitySpreadTile(
                            title: "TTM 营收增速",
                            subject: spread.subjectGrowth,
                            peerMedian: spread.peerMedianGrowth
                        )
                    }
                    if spread.subjectMargin != nil || spread.peerMedianMargin != nil {
                        qualitySpreadTile(
                            title: "TTM 营业利润率",
                            subject: spread.subjectMargin,
                            peerMedian: spread.peerMedianMargin
                        )
                    }
                    if spread.subjectCapexToEbitda != nil || spread.peerMedianCapexToEbitda != nil {
                        qualitySpreadTile(
                            title: "CapEx / EBITDA 强度",
                            subject: spread.subjectCapexToEbitda,
                            peerMedian: spread.peerMedianCapexToEbitda,
                            higherIsPositive: false
                        )
                    }
                }
            }

            if let rows = peers.peerQuality, !rows.isEmpty {
                let hasCapex = rows.contains { $0.capexToEbitdaTtm != nil }
                ScrollView(.horizontal, showsIndicators: false) {
                    VStack(spacing: 0) {
                        HStack(spacing: 8) {
                            Text("同业")
                                .frame(width: 58, alignment: .leading)
                            Text("营收增速")
                                .frame(width: 68, alignment: .trailing)
                            Text("营业利润率")
                                .frame(width: 72, alignment: .trailing)
                            if hasCapex {
                                Text("CapEx/EBITDA")
                                    .frame(width: 84, alignment: .trailing)
                            }
                            Text("EV/EBITDA")
                                .frame(width: 72, alignment: .trailing)
                            Text("P/E")
                                .frame(width: 58, alignment: .trailing)
                        }
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                        .padding(.vertical, 6)
                        .overlay(alignment: .bottom) { Divider().overlay(DesignTokens.Colors.border) }

                        ForEach(rows) { peer in
                            HStack(spacing: 8) {
                                Text(peer.ticker)
                                    .font(.caption.weight(.semibold).monospacedDigit())
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                                    .frame(width: 58, alignment: .leading)
                                Text(ValuationFormat.pct(peer.revenueGrowthTtm))
                                    .frame(width: 68, alignment: .trailing)
                                Text(ValuationFormat.pct(peer.operatingMarginTtm))
                                    .frame(width: 72, alignment: .trailing)
                                if hasCapex {
                                    Text(ValuationFormat.pct(peer.capexToEbitdaTtm))
                                        .frame(width: 84, alignment: .trailing)
                                }
                                Text(formatMultiple(peer.evToEbitda))
                                    .frame(width: 72, alignment: .trailing)
                                Text(formatMultiple(peer.peRatio))
                                    .frame(width: 58, alignment: .trailing)
                            }
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .padding(.vertical, 7)
                            .overlay(alignment: .bottom) { Divider().overlay(DesignTokens.Colors.hairline) }
                            .accessibilityElement(children: .combine)
                        }
                    }
                    .frame(minWidth: hasCapex ? 430 : 340)
                }
            }

            if peers.evToEbitda != nil || peers.peRatio != nil {
                HStack(spacing: 12) {
                    if let ev = peers.evToEbitda {
                        Text("同业 EV/EBITDA 中位数 \(formatMultiple(ev.median))（P25–P75: \(formatMultiple(ev.p25))–\(formatMultiple(ev.p75))）")
                    }
                    if let pe = peers.peRatio {
                        Text("P/E 中位数 \(formatMultiple(pe.median))")
                    }
                }
                .font(.caption2.monospacedDigit())
                .foregroundStyle(DesignTokens.Colors.textTertiary)
                .lineLimit(2)
            }
        }
    }

    private func qualitySpreadTile(title: String, subject: Double?, peerMedian: Double?, higherIsPositive: Bool = true) -> some View {
        let diffPp: Double? = {
            guard let s = subject, let p = peerMedian, s.isFinite, p.isFinite else { return nil }
            return (s - p) * 100
        }()
        let diffColor: Color = {
            guard let diffPp else { return DesignTokens.Colors.textSecondary }
            if !higherIsPositive {
                return diffPp > 5.0 ? DesignTokens.Colors.financialShift : (diffPp < -5.0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.textSecondary)
            }
            return diffPp > 0.2 ? DesignTokens.Colors.financialUp : (diffPp < -0.2 ? DesignTokens.Colors.financialDown : DesignTokens.Colors.textSecondary)
        }()

        return VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text(title)
                    .font(.caption2)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                Spacer()
                if let diffPp {
                    let sign = diffPp > 0.05 ? "+" : (diffPp < -0.05 ? ValuationFormat.minus : "")
                    Text("\(sign)\(String(format: "%.1f", abs(diffPp)))pp")
                        .font(.caption2.weight(.semibold).monospacedDigit())
                        .foregroundStyle(diffColor)
                }
            }
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("本公司 \(ValuationFormat.pct(subject))")
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Text("同业 \(ValuationFormat.pct(peerMedian))")
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(DesignTokens.Colors.surface)
                .overlay(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .strokeBorder(DesignTokens.Colors.border, lineWidth: 1)
                )
        )
        .accessibilityElement(children: .combine)
    }

    private func hasSensitivityData(_ model: ValuationModelDTO) -> Bool {
        if let grid = model.sensitivityGrid, !grid.rowLabels.isEmpty, !grid.colLabels.isEmpty, !grid.values.isEmpty {
            return true
        }
        return !(model.sensitivities ?? []).isEmpty
    }

    private func hasCatalystsOrRedTeam(report: ValuationReportDTO) -> Bool {
        if (report.sections?.catalysts ?? []).contains(where: { trimmedText($0) != nil }) { return true }
        if (report.sections?.counterEvidence ?? []).contains(where: { trimmedText($0) != nil }) { return true }
        if (report.sections?.nextChecks ?? []).contains(where: { trimmedText($0) != nil }) { return true }
        return report.redTeamReview != nil
    }

    @ViewBuilder
    private func catalystsRedTeamBody(
        report: ValuationReportDTO,
        citationOrder: [String: Int],
        onCite: @escaping (String) -> Void
    ) -> some View {
        let catalysts = (report.sections?.catalysts ?? []).filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        let counterEvidence = (report.sections?.counterEvidence ?? []).filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        let nextChecks = (report.sections?.nextChecks ?? []).filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        let redTeam = report.redTeamReview

        VStack(alignment: .leading, spacing: 16) {
            if !catalysts.isEmpty {
                citedBulletGroup(
                    title: "核心催化剂",
                    systemImage: "arrow.up.right.circle.fill",
                    tint: DesignTokens.Colors.financialUp,
                    items: catalysts,
                    citationOrder: citationOrder,
                    onCite: onCite
                )
            }

            if redTeam != nil || !counterEvidence.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    Text("红队反方检视与反方证据")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)

                    if let rt = redTeam {
                        redTeamStatusStrip(rt)

                        if let summary = rt.resolutionSummary?.trimmingCharacters(in: .whitespacesAndNewlines),
                           !summary.isEmpty {
                            HStack(alignment: .top, spacing: 10) {
                                RoundedRectangle(cornerRadius: 1.5)
                                    .fill(rt.decisiveCounterEvidence == true ? DesignTokens.Colors.financialDown : DesignTokens.Colors.chart2)
                                    .frame(width: 3)
                                    .accessibilityHidden(true)
                                VStack(alignment: .leading, spacing: 3) {
                                    Text("投委会复核结论")
                                        .font(.caption2.weight(.semibold))
                                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                                    ValuationCitationText(
                                        text: summary,
                                        trailingEvidenceIds: rt.counterEvidenceIds ?? [],
                                        citationOrder: citationOrder,
                                        font: .footnote,
                                        color: DesignTokens.Colors.textPrimary,
                                        onCite: onCite
                                    )
                                }
                            }
                            .padding(.vertical, 8)
                            .padding(.horizontal, 10)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(DesignTokens.Colors.elevated.opacity(0.55), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        }

                        if let weakest = rt.weakestAssumptions, !weakest.isEmpty {
                            VStack(alignment: .leading, spacing: 8) {
                                Text("最脆弱假设排查")
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                                ForEach(weakest) { item in
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(ValuationSensitivityHeatmapView.factorLabel(item.factor))
                                            .font(.caption2.weight(.semibold))
                                            .foregroundStyle(DesignTokens.Colors.financialShift)
                                            .padding(.horizontal, 6)
                                            .padding(.vertical, 2)
                                            .background(DesignTokens.Colors.financialShift.opacity(0.12), in: Capsule())
                                        ValuationCitationText(
                                            text: item.why,
                                            trailingEvidenceIds: item.evidenceIds ?? [],
                                            citationOrder: citationOrder,
                                            font: .footnote,
                                            color: DesignTokens.Colors.textSecondary,
                                            onCite: onCite
                                        )
                                    }
                                    .padding(.vertical, 4)
                                }
                            }
                        }
                    }

                    if !counterEvidence.isEmpty {
                        citedBulletGroup(
                            title: redTeam == nil ? "反方证据" : "关键反方清单",
                            systemImage: "exclamationmark.triangle.fill",
                            tint: DesignTokens.Colors.financialDown,
                            items: counterEvidence,
                            citationOrder: citationOrder,
                            onCite: onCite
                        )
                    }
                }
            }

            if !nextChecks.isEmpty {
                citedBulletGroup(
                    title: "证伪条件与下阶段验证点",
                    systemImage: "scope",
                    tint: DesignTokens.Colors.techCyan,
                    items: nextChecks,
                    citationOrder: citationOrder,
                    onCite: onCite
                )
            }
        }
    }

    private func redTeamStatusStrip(_ rt: ValuationRedTeamReviewDTO) -> some View {
        let revised = rt.revisedAfterReview == true
        let decisive = rt.decisiveCounterEvidence == true

        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                redTeamBadge(
                    icon: revised ? "checkmark.shield.fill" : "shield.lefthalf.filled",
                    text: revised ? "已按红队意见修订模型" : "红队复核后维持原假设",
                    tint: revised ? DesignTokens.Colors.financialUp : DesignTokens.Colors.chart2
                )
                if decisive {
                    redTeamBadge(
                        icon: "exclamationmark.octagon.fill",
                        text: "存在决定性反方证据",
                        tint: DesignTokens.Colors.financialDown
                    )
                }
            }
            VStack(alignment: .leading, spacing: 6) {
                redTeamBadge(
                    icon: revised ? "checkmark.shield.fill" : "shield.lefthalf.filled",
                    text: revised ? "已按红队意见修订模型" : "红队复核后维持原假设",
                    tint: revised ? DesignTokens.Colors.financialUp : DesignTokens.Colors.chart2
                )
                if decisive {
                    redTeamBadge(
                        icon: "exclamationmark.octagon.fill",
                        text: "存在决定性反方证据",
                        tint: DesignTokens.Colors.financialDown
                    )
                }
            }
        }
    }

    private func redTeamBadge(icon: String, text: String, tint: Color) -> some View {
        HStack(spacing: 4) {
            Image(systemName: icon)
                .font(.caption2)
                .accessibilityHidden(true)
            Text(text)
                .font(.caption2.weight(.semibold))
        }
        .foregroundStyle(tint)
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(tint.opacity(0.12), in: Capsule())
        .accessibilityElement(children: .combine)
    }

    private func citedBulletGroup(
        title: String,
        systemImage: String,
        tint: Color,
        items: [String],
        citationOrder: [String: Int],
        onCite: @escaping (String) -> Void
    ) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(DesignTokens.Colors.textSecondary)
            ForEach(Array(items.enumerated()), id: \.offset) { _, line in
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: systemImage)
                        .font(.caption)
                        .foregroundStyle(tint)
                        .padding(.top, 3)
                        .accessibilityHidden(true)
                    ValuationCitationText(
                        text: line,
                        citationOrder: citationOrder,
                        font: .footnote,
                        color: DesignTokens.Colors.textPrimary,
                        onCite: onCite
                    )
                }
            }
        }
    }

    private func hasModelNotesOrLimitations(sections: ValuationSectionsDTO?, model: ValuationModelDTO?) -> Bool {
        if trimmedText(sections?.modelNotes) != nil { return true }
        if (model?.limitations ?? []).contains(where: { trimmedText($0) != nil }) { return true }
        if (model?.gates ?? []).contains(where: { $0.status != "pass" }) { return true }
        return false
    }

    @ViewBuilder
    private func modelNotesBody(
        sections: ValuationSectionsDTO?,
        model: ValuationModelDTO?,
        citationOrder: [String: Int],
        onCite: @escaping (String) -> Void
    ) -> some View {
        let flaggedGates = (model?.gates ?? []).filter { $0.status != "pass" }
        let limitations = (model?.limitations ?? []).compactMap(trimmedText)
        let modelNotes = sections?.modelNotes?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""

        VStack(alignment: .leading, spacing: 10) {
            if !modelNotes.isEmpty {
                ValuationCitationText(
                    text: modelNotes,
                    citationOrder: citationOrder,
                    font: .caption,
                    color: DesignTokens.Colors.textSecondary,
                    onCite: onCite
                )
            }

            if !flaggedGates.isEmpty {
                VStack(alignment: .leading, spacing: 5) {
                    Text("模型风控校验提示")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.financialShift)
                    ForEach(flaggedGates) { gate in
                        Text("· \(ValuationProse.readerText(gate.detail ?? gate.key))")
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .lineSpacing(2)
                    }
                }
            }

            if !limitations.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("方法边界")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                    ForEach(Array(limitations.enumerated()), id: \.offset) { _, line in
                        Text("· \(ValuationProse.readerText(line))")
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                            .lineSpacing(2)
                    }
                }
            }
        }
    }

    private func formatMultiple(_ value: Double?) -> String {
        guard let value, value.isFinite else { return "—" }
        return String(format: "%.1fx", value)
    }

    private func formatShares(_ shares: Double?) -> String {
        guard let shares, shares.isFinite, shares > 0 else { return "—" }
        return "\(ValuationFormat.compactNumber(shares))股"
    }

    private func signedPerShare(_ delta: Double, currency: String) -> String {
        guard delta.isFinite else { return "—" }
        let prefix = delta > 0.005 ? "+" : (delta < -0.005 ? ValuationFormat.minus : "")
        return "\(prefix)\(ValuationFormat.perShare(abs(delta), currency: currency))"
    }

    @ViewBuilder
    private func coreMetrics(
        report: ValuationReportDTO,
        model: ValuationModelDTO?,
        guide: ValuationPriceGuideDTO
    ) -> some View {
        let currency = report.currency ?? "USD"
        let columnCount = typeSize.isAccessibilitySize ? 1 : 2
        let columns = Array(repeating: GridItem(.flexible(), alignment: .topLeading), count: columnCount)

        VStack(alignment: .leading, spacing: 8) {
            LazyVGrid(columns: columns, alignment: .leading, spacing: 12) {
                kpiCell(
                    label: "12 个月合理价值区间",
                    value: "—"
                )

                kpiCell(
                    label: "基准价值",
                    value: ValuationFormat.perShare(model?.range?.base, currency: currency)
                )
            }

            if guide.status == "unavailable" {
                let reason = ValuationFormat.guideReason(guide.reason)
                if !reason.isEmpty {
                    Text(reason)
                        .font(.caption2)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
            }
        }
    }

    private func showsNormalRange(model: ValuationModelDTO?, guide: ValuationPriceGuideDTO) -> Bool {
        let fair = model?.fairValueRange
        guard fair?.status == "available", fair?.low != nil, fair?.base != nil, fair?.high != nil else { return false }
        return guide.status == "available" || ["no_quote", "unusable_quote", "stale_quote", "currency_mismatch"].contains(guide.reason ?? "")
    }

    private func rangeCharts(report: ValuationReportDTO, model: ValuationModelDTO, guide: ValuationPriceGuideDTO,
                             versions: [ValuationVersionSummaryDTO]) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            if showsNormalRange(model: model, guide: guide), let fair = model.fairValueRange,
               let lo = fair.low, let base = fair.base, let hi = fair.high {
                let currency = model.currency ?? report.currency ?? "USD"
                let marketKey = store.selectedTicker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
                let market = store.marketDailyByTicker[marketKey]
                ValuationNormalSpectrumView(low: lo, base: base, high: hi, latestQuote: guide.quote,
                                            currency: currency, fiftyTwoWeekBounds: market?.currency == currency ? market?.fiftyTwoWeekBounds : nil)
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

    private var sharePriceHeader: some View {
        let val = store.currentValuation
        let report = val?.report
        let market = store.marketDailyByTicker[store.selectedTicker]
        let guide = val.flatMap { response in response.report.flatMap { resolvedGuide(for: response, report: $0).quote } }
        let quote = guide ?? report?.quote
        let marketPrice = market?.livePrice ?? market?.bars.last?.close
        let currency = marketPrice == nil ? quote?.currency : market?.currency
        let price = marketPrice ?? quote?.price
        let change = marketPrice.flatMap { close in
            market?.previousClose.flatMap { $0 > 0 ? (close - $0) / $0 : nil }
        }
        let showVerdict = report?.reportStatus == "ready" && val?.outdated != true

        return VStack(alignment: .leading, spacing: 6) {
            adaptiveRow(spacing: 12) {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(ValuationFormat.perShare(price, currency: currency))
                        .font(.system(size: priceSize, weight: .semibold).monospacedDigit())
                        .accessibilityLabel("股价 \(ValuationFormat.perShare(price, currency: currency))")
                    if let change {
                        Text(ValuationFormat.signedPct(change))
                            .font(.subheadline.weight(.semibold).monospacedDigit())
                            .foregroundStyle(change > 0 ? DesignTokens.Colors.financialUp :
                                             change < 0 ? DesignTokens.Colors.financialDown : DesignTokens.Colors.textSecondary)
                            .accessibilityLabel("当日涨跌幅 \(ValuationFormat.signedPct(change))")
                    }
                }

                if !typeSize.isAccessibilitySize {
                    Spacer(minLength: 8)
                }

                if showVerdict, let verdict = report?.verdict {
                    verdictBadge(verdict)
                }
            }

            if showVerdict, let report {
                let metaParts: [String] = {
                    var parts: [String] = []
                    if let score = report.weightedScore, score.isFinite {
                        parts.append("综合评分 \(String(format: "%.1f", score))/10")
                    }
                    if let conf = report.confidence, !conf.isEmpty {
                        parts.append("置信度 \(ValuationFormat.confidenceLabel(conf))")
                    }
                    if let asOf = report.researchAsOf, !asOf.isEmpty {
                        parts.append("截至 \(ValuationFormat.day(asOf))")
                    }
                    return parts
                }()
                if !metaParts.isEmpty {
                    Text(metaParts.joined(separator: " · "))
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
            }
        }
    }

    private func verdictBadge(_ verdict: String) -> some View {
        let (label, icon, tint): (String, String, Color) = {
            switch verdict {
            case "supported":
                ("支持", "checkmark.seal.fill", DesignTokens.Colors.financialUp)
            case "not_supported":
                ("不支持", "xmark.seal.fill", DesignTokens.Colors.financialDown)
            default:
                ("待定", "clock.badge.questionmark", DesignTokens.Colors.financialShift)
            }
        }()

        return HStack(spacing: 4) {
            Image(systemName: icon)
                .font(.caption.weight(.semibold))
                .accessibilityHidden(true)
            Text(label)
                .font(.caption.weight(.bold))
        }
        .foregroundStyle(tint)
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(tint.opacity(0.14), in: Capsule())
        .overlay(Capsule().strokeBorder(tint.opacity(0.32), lineWidth: 1))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("基本面估值结论：\(label)")
    }

    private func kpiCell(label: String, value: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label)
                .font(.caption)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
            Text(value)
                .font(.headline.monospacedDigit())
                .foregroundStyle(DesignTokens.Colors.textPrimary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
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
    private func scenarioInspectorBody(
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
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(selected ? .isSelected : [])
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
                if let sotp = activeCase.entry.result.sotpPerShare, sotp.isFinite, abs(sotp) > 1e-6 {
                    caseMetricItem("SOTP 调整", signedPerShare(sotp, currency: currency))
                }
                if let termShares = activeCase.entry.result.terminalEconomicShares, termShares.isFinite, termShares > 0 {
                    caseMetricItem("终期稀释股本", formatShares(termShares))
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

            // SOTP 非经营项调整与终期稀释股本说明
            if hasSotpOrShareNotes(entry: activeCase.entry) {
                Divider().overlay(DesignTokens.Colors.hairline)
                scenarioSotpAndSharesSection(
                    entry: activeCase.entry,
                    startingEconomicShares: model.shares?.economic,
                    currency: currency,
                    citationOrder: citationOrder,
                    onCite: onCite
                )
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

            // 分部营收与 EBIT 驱动拆解
            if let segments = activeCase.entry.result.segments, !segments.isEmpty {
                Divider().overlay(DesignTokens.Colors.hairline)
                ValuationSegmentBreakdownView(
                    segments: segments,
                    driverSegments: activeCase.entry.drivers?.segments,
                    currency: report.currency ?? currency,
                    citationOrder: citationOrder,
                    onCite: onCite
                )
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

    private func hasSotpOrShareNotes(entry: ValuationScenarioEntryDTO) -> Bool {
        if let sotp = entry.result.sotpPerShare, sotp.isFinite, abs(sotp) > 1e-6 { return true }
        if !(entry.drivers?.sotpAdjustments ?? []).isEmpty { return true }
        if let shares = entry.result.terminalEconomicShares, shares.isFinite, shares > 0 { return true }
        if entry.drivers?.sharePath != nil { return true }
        return false
    }

    @ViewBuilder
    private func scenarioSotpAndSharesSection(
        entry: ValuationScenarioEntryDTO,
        startingEconomicShares: Double?,
        currency: String,
        citationOrder: [String: Int],
        onCite: @escaping (String) -> Void
    ) -> some View {
        let sotpItems = entry.drivers?.sotpAdjustments ?? []
        let sotpPerShare = entry.result.sotpPerShare.flatMap { $0.isFinite && abs($0) > 1e-6 ? $0 : nil }
        let terminalShares = entry.result.terminalEconomicShares.flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
        let sharePath = entry.drivers?.sharePath

        VStack(alignment: .leading, spacing: 10) {
            if !sotpItems.isEmpty || sotpPerShare != nil {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .firstTextBaseline) {
                        Text("SOTP 非经营项调整")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                        Spacer()
                        if let sotpPerShare {
                            Text("\(signedPerShare(sotpPerShare, currency: currency))/股")
                                .font(.caption.weight(.semibold).monospacedDigit())
                                .foregroundStyle(sotpPerShare >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                        }
                    }

                    if !sotpItems.isEmpty {
                        ForEach(sotpItems) { item in
                            VStack(alignment: .leading, spacing: 3) {
                                HStack(alignment: .firstTextBaseline, spacing: 6) {
                                    Text(item.name)
                                        .font(.caption.weight(.medium))
                                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                                    Text("· \(item.basis)")
                                        .font(.caption2)
                                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                                    Spacer()
                                    Text(ValuationFormat.compactMoney(item.equityValue, currency: currency))
                                        .font(.caption.weight(.semibold).monospacedDigit())
                                        .foregroundStyle(item.equityValue >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                                }
                                if !item.rationale.isEmpty {
                                    ValuationCitationText(
                                        text: item.rationale,
                                        trailingEvidenceIds: item.evidenceIds ?? [],
                                        citationOrder: citationOrder,
                                        font: .caption2,
                                        color: DesignTokens.Colors.textSecondary,
                                        onCite: onCite
                                    )
                                }
                            }
                            .padding(.vertical, 4)
                        }
                    } else if let sotpPerShare {
                        Text("在经营性企业价值桥之外，单列经证据支持的非经营/孵化资产股权调整 \(signedPerShare(sotpPerShare, currency: currency))/股。")
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .lineSpacing(2)
                    }
                }
            }

            if terminalShares != nil || sharePath != nil {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(alignment: .firstTextBaseline) {
                        Text("终期稀释股本路径")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                        Spacer()
                        if let term = terminalShares {
                            let pctChange: Double? = {
                                guard let start = startingEconomicShares, start > 0 else { return nil }
                                return (term - start) / start
                            }()
                            HStack(spacing: 4) {
                                if let start = startingEconomicShares, start > 0 {
                                    Text("\(formatShares(start)) → \(formatShares(term))")
                                        .font(.caption2.monospacedDigit())
                                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                                } else {
                                    Text(formatShares(term))
                                        .font(.caption2.monospacedDigit())
                                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                                }
                                if let pctChange {
                                    // 股本减少（回购）利好每股价值，股本扩张（稀释）承压
                                    Text("(\(ValuationFormat.signedPct(pctChange)))")
                                        .font(.caption2.weight(.semibold).monospacedDigit())
                                        .foregroundStyle(pctChange < -0.005 ? DesignTokens.Colors.financialUp : (pctChange > 0.005 ? DesignTokens.Colors.financialDown : DesignTokens.Colors.textSecondary))
                                }
                            }
                        }
                    }

                    if let rationale = sharePath?.rationale, !rationale.isEmpty {
                        ValuationCitationText(
                            text: rationale,
                            trailingEvidenceIds: sharePath?.evidenceIds ?? [],
                            citationOrder: citationOrder,
                            font: .caption2,
                            color: DesignTokens.Colors.textSecondary,
                            onCite: onCite
                        )
                    }
                }
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(DesignTokens.Colors.elevated.opacity(0.45))
        )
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
        .accessibilityElement(children: .combine)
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

    private func sectionTitle(_ title: String, emphasis: String? = nil) -> some View {
        let barColor = emphasis == "supporting"
            ? DesignTokens.Colors.textTertiary.opacity(0.6)
            : DesignTokens.Colors.brand
        return HStack(spacing: 10) {
            Capsule()
                .fill(barColor)
                .frame(width: 4, height: 18)
                .accessibilityHidden(true)
            Text(title)
                .font(.headline.weight(.bold))
                .foregroundStyle(DesignTokens.Colors.textPrimary)
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    // MARK: - 引用编号计算（按单页实际编排顺序从上到下编号）

    private func buildCitationOrder(
        report: ValuationReportDTO,
        model: ValuationModelDTO?,
        modules: [ValuationStageModuleDTO]
    ) -> [String: Int] {
        var texts: [String] = []
        func appendWithIds(_ text: String?, _ ids: [String]?) {
            let idTokens = (ids ?? []).filter(ValuationProse.isEvidenceId).map { "[\($0)]" }.joined()
            if let text, !text.isEmpty {
                texts.append(idTokens.isEmpty ? text : "\(text) \(idTokens)")
            } else if !idTokens.isEmpty {
                texts.append(idTokens)
            }
        }

        for module in modules {
            appendWithIds(module.lead, nil)
            switch module.id {
            case "thesis":
                if let sec = report.sections {
                    appendWithIds(sec.summary, nil)
                    appendWithIds(sec.thesis, nil)
                }

            case "expectations_gap":
                if let sec = report.sections {
                    appendWithIds(sec.expectationsGap, nil)
                }
                if let mc = model?.managementComparison {
                    appendWithIds(mc.explanation, mc.evidenceIds)
                }

            case "scenarios":
                if let model {
                    for item in buildInspectorCases(model: model) {
                        let e = item.entry
                        texts.append(e.narrative)
                        if let a = e.assumptions {
                            for j in [a.revenue, a.margin, a.capex] {
                                appendWithIds(j.rationale, j.evidenceIds)
                            }
                        }
                        for sotp in e.drivers?.sotpAdjustments ?? [] {
                            appendWithIds(sotp.rationale, sotp.evidenceIds)
                        }
                        if let sp = e.drivers?.sharePath {
                            appendWithIds(sp.rationale, sp.evidenceIds)
                        }
                        for seg in e.drivers?.segments ?? [] {
                            appendWithIds(seg.rationale, seg.evidenceIds)
                        }
                    }
                }

            case "triangulation":
                if let consId = model?.consensus?.evidenceId {
                    appendWithIds(nil, [consId])
                }
                if let mw = model?.methodWeights {
                    for item in [mw.dcf, mw.evEbitdaForward, mw.peForward].compactMap({ $0 }) {
                        appendWithIds(item.rationale, item.evidenceIds)
                    }
                }

            case "catalysts_risks":
                if let sec = report.sections {
                    for c in sec.catalysts ?? [] { appendWithIds(c, nil) }
                }
                if let rt = report.redTeamReview {
                    appendWithIds(rt.resolutionSummary, rt.counterEvidenceIds)
                    for weak in rt.weakestAssumptions ?? [] {
                        appendWithIds(weak.why, weak.evidenceIds)
                    }
                }
                if let sec = report.sections {
                    for ce in sec.counterEvidence ?? [] { appendWithIds(ce, nil) }
                    for nc in sec.nextChecks ?? [] { appendWithIds(nc, nil) }
                }

            case "dimensions_radar":
                for d in report.dimensions ?? [] {
                    if let r = d.rationale { texts.append(r) }
                    texts.append(contentsOf: d.supportingEvidenceIds ?? [])
                    texts.append(contentsOf: d.counterEvidenceIds ?? [])
                }

            case "postmortem":
                for entry in report.postmortem ?? [] {
                    appendWithIds(entry.takeaway, nil)
                }

            case "model_notes":
                if let fair = model?.fairValueRange, fair.status == "unavailable", let r = fair.reason {
                    texts.append(r)
                }
                appendWithIds(report.sections?.modelNotes, nil)

            default:
                break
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
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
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
