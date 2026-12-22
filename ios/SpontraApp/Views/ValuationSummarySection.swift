import SwiftUI

extension ValuationStageView {
    // MARK: - 状态横幅（对齐 ValuationPanel.tsx Status）

    @ViewBuilder
    func statusBanner(_ val: ValuationAPIResponse) -> some View {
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
                        store.openLatestResearchReport(kind: .macro)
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

    enum BannerTone { case info, warn }

    func bannerBox<Content: View>(tone: BannerTone, @ViewBuilder content: () -> Content) -> some View {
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


    // MARK: - 顶部固定锚点与 Agent 编排舞台流（Single-Page Stage Layout）

    @ViewBuilder
    func topAnchorSection(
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
            }

            if !showsNormalRange(model: model, guide: guide),
               guide.status == "unavailable" {
                let reason = ValuationFormat.guideReason(guide.reason)
                if !reason.isEmpty {
                    Text(reason)
                        .font(.caption2)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
            }

            if let model {
                VStack(alignment: .leading, spacing: 12) {
                    rangeCharts(report: report, model: model, guide: guide, versions: val.versions ?? [])
                    macroAnchorSection(model: model, currency: currency)
                }
            }
        }
    }

    @ViewBuilder
    func macroAnchorSection(model: ValuationModelDTO, currency: String) -> some View {
        let anchors = model.macroAnchors
        let stresses = model.macroStressTests ?? []
        if anchors != nil || !stresses.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .firstTextBaseline) {
                    sectionTitle("宏观定锚与压力测试")
                    Spacer()
                    Button("宏观报告") {
                        store.openLatestResearchReport(kind: .macro)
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
            .cardSurface(fill: DesignTokens.Colors.elevated, radius: 12)
        }
    }


    func decisionKpiStrip(range: ValuationRangeDTO, currency: String) -> some View {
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

    func decisionKpiCell(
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

    func hasSummaryOrThesis(_ sections: ValuationSectionsDTO) -> Bool {
        let s = sections.summary?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let t = sections.thesis?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return !s.isEmpty || !t.isEmpty
    }

    @ViewBuilder
    func summaryThesisBody(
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
                                .foregroundStyle(DesignTokens.Colors.financialUp)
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


    func showsNormalRange(model: ValuationModelDTO?, guide: ValuationPriceGuideDTO) -> Bool {
        let fair = model?.fairValueRange
        guard fair?.status == "available", fair?.low != nil, fair?.base != nil, fair?.high != nil else { return false }
        return guide.status == "available" || ["no_quote", "unusable_quote", "stale_quote", "currency_mismatch"].contains(guide.reason ?? "")
    }

    func rangeCharts(report: ValuationReportDTO, model: ValuationModelDTO, guide: ValuationPriceGuideDTO,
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

    var sharePriceHeader: some View {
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
            AdaptiveRow(spacing: 12) {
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

    func verdictBadge(_ verdict: String) -> some View {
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

}
