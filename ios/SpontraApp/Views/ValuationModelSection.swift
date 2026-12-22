import SwiftUI

extension ValuationStageView {
    // MARK: - 模块：五维研究评分（dimensions_radar）

    @ViewBuilder
    func scoresBody(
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
                                            .fill(active ? DesignTokens.Colors.financialUp.opacity(0.14) : Color.clear)
                                            .overlay(
                                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                                    .strokeBorder(
                                                        active ? DesignTokens.Colors.financialUp.opacity(0.6) : DesignTokens.Colors.hairline,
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
    func postmortemBody(entries: [ValuationPostmortemEntryDTO], currency: String) -> some View {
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
            .cardSurface(fill: DesignTokens.Colors.surface, stroke: DesignTokens.Colors.border, radius: 10)
        }
    }

    func postmortemRow(entry: ValuationPostmortemEntryDTO, currency: String) -> some View {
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


    func hasTriangulationData(_ model: ValuationModelDTO) -> Bool {
        if let methods = model.methods, !methods.isEmpty { return true }
        return model.triangulation != nil
    }

    @ViewBuilder
    func triangulationBody(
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

    func hasExpectationsGapData(sections: ValuationSectionsDTO?, model: ValuationModelDTO?) -> Bool {
        if sections?.expectationsGap.trimmedNonEmpty != nil { return true }
        if let f = model?.impliedFrontier, !f.isEmpty { return true }
        if model?.implied?.implied != nil { return true }
        if let mc = model?.managementComparison, !(mc.rows ?? []).isEmpty || mc.explanation.trimmedNonEmpty != nil { return true }
        if let peers = model?.peers {
            if peers.qualitySpread != nil || !(peers.peerQuality ?? []).isEmpty { return true }
        }
        return false
    }

    @ViewBuilder
    func expectationsGapBody(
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

    func managementComparisonBlock(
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

    func peerQualitySpreadBlock(_ peers: ValuationPeerMultiplesDTO) -> some View {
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

    func qualitySpreadTile(title: String, subject: Double?, peerMedian: Double?, higherIsPositive: Bool = true) -> some View {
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
        .cardSurface(fill: DesignTokens.Colors.surface, stroke: DesignTokens.Colors.border, radius: 8)
        .accessibilityElement(children: .combine)
    }

    func hasSensitivityData(_ model: ValuationModelDTO) -> Bool {
        if let grid = model.sensitivityGrid, !grid.rowLabels.isEmpty, !grid.colLabels.isEmpty, !grid.values.isEmpty {
            return true
        }
        return !(model.sensitivities ?? []).isEmpty
    }


    // MARK: - Section 3: 情景与经营路径检视（对齐 ValuationPanel.tsx WorkbenchView inspector）

    struct InspectorCase: Identifiable {
        let key: String
        let label: String
        let value: Double
        let entry: ValuationScenarioEntryDTO
        var id: String { key }
    }

    func buildInspectorCases(model: ValuationModelDTO) -> [InspectorCase] {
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
    func scenarioInspectorBody(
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
                    caseMetricItem("SOTP 调整", ValuationFormat.signedPerShare(sotp, currency: currency))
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

    func hasSotpOrShareNotes(entry: ValuationScenarioEntryDTO) -> Bool {
        if let sotp = entry.result.sotpPerShare, sotp.isFinite, abs(sotp) > 1e-6 { return true }
        if !(entry.drivers?.sotpAdjustments ?? []).isEmpty { return true }
        if let shares = entry.result.terminalEconomicShares, shares.isFinite, shares > 0 { return true }
        if entry.drivers?.sharePath != nil { return true }
        return false
    }

    @ViewBuilder
    func scenarioSotpAndSharesSection(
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
                            Text("\(ValuationFormat.signedPerShare(sotpPerShare, currency: currency))/股")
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
                        Text("在经营性企业价值桥之外，单列经证据支持的非经营/孵化资产股权调整 \(ValuationFormat.signedPerShare(sotpPerShare, currency: currency))/股。")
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

    func caseMetricItem(_ label: String, _ value: String) -> some View {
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

    func pathRow(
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

    func conditionList(title: String, items: [String]) -> some View {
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

}
