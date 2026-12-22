import SwiftUI

struct ValuationStageView: View {
    @Environment(SpontraStore.self) var store

    @Environment(\.dynamicTypeSize) var typeSize
    @ScaledMetric(relativeTo: .largeTitle) var priceSize: CGFloat = 36
    @State var selectedDimKey: String = "businessQuality"
    @State var pickedCaseKey: String = "base"
    @State var openEvidence: ValuationEvidenceDTO?
    @State var isThesisExpanded: Bool = false
    @State var isWeightsExpanded: Bool = false
    @State var moduleExpandedState: [String: Bool] = [:]

    static let fallbackExpandedModuleIds = [
        "thesis",
        "expectations_gap",
        "scenarios",
        "catalysts_risks"
    ]

    static let fallbackCollapsedModuleIds = [
        "triangulation",
        "sensitivity",
        "valuation_bridge",
        "dimensions_radar",
        "postmortem",
        "model_notes"
    ]

    static let knownModuleIds: Set<String> = Set(fallbackExpandedModuleIds + fallbackCollapsedModuleIds)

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
            .padding(.bottom, DesignTokens.Layout.bottomSafeClearance)
            .frame(maxWidth: .infinity)
        }
        .refreshable {
            await store.refreshCompanyAsync(ticker: store.selectedTicker)
        }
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
    func valuationDocument(_ val: ValuationAPIResponse) -> some View {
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

    func resolvedGuide(for val: ValuationAPIResponse, report: ValuationReportDTO) -> ValuationPriceGuideDTO {
        if let pg = val.priceGuide, pg.reportVersionId == report.versionId {
            return pg
        }
        let reason = report.model?.fairValueRange?.status == "available" ? "no_quote" : "no_range"
        return ValuationPriceGuideDTO(
            status: "unavailable",
            reportVersionId: report.versionId,
            quote: nil,
            reason: reason
        )
    }

    func resolvedModel(for val: ValuationAPIResponse, report: ValuationReportDTO) -> ValuationModelDTO? {
        if report.reportStatus != "ready" { return nil }
        if let rs = val.researchStatus, rs != "valid", rs != "review_required" { return nil }
        let refreshing = val.outdated == true
            || val.researchStatus == "review_required"
            || val.priceImpact?.freshnessStatus == "updating"
            || val.priceImpact?.freshnessStatus == "review_required"
        if val.priceImpact?.quantificationStatus == "unavailable", !refreshing { return nil }
        return report.model
    }

    func hasCompleteScores(_ report: ValuationReportDTO) -> Bool {
        guard report.reportStatus == "ready",
              let ws = report.weightedScore, ws.isFinite,
              let dims = report.dimensions else { return false }
        return ValuationDimensionDTO.orderedKeys.allSatisfy { key in
            dims.contains { $0.key == key && ($0.score?.isFinite == true) }
        }
    }


    func resolvedStageModules(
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
                        headline: mod.headline.trimmedNonEmpty,
                        lead: mod.lead.trimmedNonEmpty,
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

    func isModuleAvailable(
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

    func defaultModuleTitle(_ id: String, report: ValuationReportDTO) -> String {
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

    func modulePreviewMetric(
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
            return (ValuationFormat.signedPerShare(bridge.totalDelta, currency: currency), tint)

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
            let cCount = (report.sections?.catalysts ?? []).compactMap(\.trimmedNonEmpty).count
            let rCount = (report.sections?.counterEvidence ?? []).compactMap(\.trimmedNonEmpty).count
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
            let nCount = (report.sections?.nextChecks ?? []).compactMap(\.trimmedNonEmpty).count
            return nCount > 0 ? ("\(nCount)项验证", DesignTokens.Colors.textSecondary) : nil

        case "thesis":
            let hasSummary = report.sections?.summary.trimmedNonEmpty != nil
            let hasThesis = report.sections?.thesis.trimmedNonEmpty != nil
            if hasSummary && hasThesis { return ("摘要与论点", DesignTokens.Colors.textSecondary) }
            if hasSummary { return ("核心摘要", DesignTokens.Colors.textSecondary) }
            if hasThesis { return ("投资论点", DesignTokens.Colors.textSecondary) }
            return nil

        case "model_notes":
            let flaggedCount = (model?.gates ?? []).filter { $0.status != "pass" }.count
            if flaggedCount > 0 {
                return ("\(flaggedCount)项风控提示", DesignTokens.Colors.financialShift)
            }
            let limCount = (model?.limitations ?? []).compactMap(\.trimmedNonEmpty).count
            if limCount > 0 {
                return ("\(limCount)项边界", DesignTokens.Colors.textSecondary)
            }
            return ("方法说明", DesignTokens.Colors.textSecondary)

        default:
            return nil
        }
    }

    func moduleExpandedBinding(for module: ValuationStageModuleDTO) -> Binding<Bool> {
        let defaultExpanded = module.presentation == "expanded"
        return Binding(
            get: { moduleExpandedState[module.id] ?? defaultExpanded },
            set: { newValue in
                DesignTokens.selectionTick()
                moduleExpandedState[module.id] = newValue
            }
        )
    }

    func plainLeadText(_ text: String) -> String {
        ValuationProse.proseParts(ValuationProse.readerText(text))
            .compactMap { part -> String? in
                if case .text(let chunk) = part { return chunk }
                return nil
            }
            .joined()
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    @ViewBuilder
    func stageModuleView(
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
    func collapsedModuleLabel(
        headline: String,
        lead: String?,
        emphasis: String?,
        preview: (text: String, tint: Color)?,
        isExpanded: Bool
    ) -> some View {
        let barColor = emphasis == "supporting"
            ? DesignTokens.Colors.textTertiary.opacity(0.45)
            : DesignTokens.Colors.brand.opacity(0.85)

        VStack(alignment: .leading, spacing: 4) {
            AdaptiveRow(spacing: 8, verticalSpacing: 6) {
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
    func stageModuleBody(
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


    // MARK: - 加载与空状态（对齐 ValuationPanel.tsx empty states）

    var loadingState: some View {
        StageLoadingRow(
            "正在加载 \(store.selectedTicker) 估值评估...",
            tint: DesignTokens.Colors.brand,
            verticalPadding: 32
        )
    }

    func emptyState(failed: Bool) -> some View {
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
