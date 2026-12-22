import SwiftUI

extension ValuationStageView {
    func hasCatalystsOrRedTeam(report: ValuationReportDTO) -> Bool {
        if (report.sections?.catalysts ?? []).contains(where: { $0.trimmedNonEmpty != nil }) { return true }
        if (report.sections?.counterEvidence ?? []).contains(where: { $0.trimmedNonEmpty != nil }) { return true }
        if (report.sections?.nextChecks ?? []).contains(where: { $0.trimmedNonEmpty != nil }) { return true }
        return report.redTeamReview != nil
    }

    @ViewBuilder
    func catalystsRedTeamBody(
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
                                    .fill(rt.decisiveCounterEvidence == true ? DesignTokens.Colors.financialDown : DesignTokens.Colors.financialUp)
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

    @ViewBuilder
    func redTeamBadges(revised: Bool, decisive: Bool) -> some View {
        redTeamBadge(
            icon: revised ? "checkmark.shield.fill" : "shield.lefthalf.filled",
            text: revised ? "已按红队意见修订模型" : "红队复核后维持原假设",
            tint: DesignTokens.Colors.financialUp
        )
        if decisive {
            redTeamBadge(
                icon: "exclamationmark.octagon.fill",
                text: "存在决定性反方证据",
                tint: DesignTokens.Colors.financialDown
            )
        }
    }

    func redTeamStatusStrip(_ rt: ValuationRedTeamReviewDTO) -> some View {
        let revised = rt.revisedAfterReview == true
        let decisive = rt.decisiveCounterEvidence == true

        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                redTeamBadges(revised: revised, decisive: decisive)
            }
            VStack(alignment: .leading, spacing: 6) {
                redTeamBadges(revised: revised, decisive: decisive)
            }
        }
    }

    func redTeamBadge(icon: String, text: String, tint: Color) -> some View {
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

    func citedBulletGroup(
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

    func hasModelNotesOrLimitations(sections: ValuationSectionsDTO?, model: ValuationModelDTO?) -> Bool {
        if sections?.modelNotes.trimmedNonEmpty != nil { return true }
        if (model?.limitations ?? []).contains(where: { $0.trimmedNonEmpty != nil }) { return true }
        if (model?.gates ?? []).contains(where: { $0.status != "pass" }) { return true }
        return false
    }

    @ViewBuilder
    func modelNotesBody(
        sections: ValuationSectionsDTO?,
        model: ValuationModelDTO?,
        citationOrder: [String: Int],
        onCite: @escaping (String) -> Void
    ) -> some View {
        let flaggedGates = (model?.gates ?? []).filter { $0.status != "pass" }
        let limitations = (model?.limitations ?? []).compactMap(\.trimmedNonEmpty)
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

    func formatMultiple(_ value: Double?) -> String {
        guard let value, value.isFinite else { return "—" }
        return String(format: "%.1fx", value)
    }

    func formatShares(_ shares: Double?) -> String {
        guard let shares, shares.isFinite, shares > 0 else { return "—" }
        return "\(ValuationFormat.compactNumber(shares))股"
    }


    // MARK: - 章节标题（左侧 --brand 竖条 + 粗体标题）

    func sectionTitle(_ title: String, emphasis: String? = nil) -> some View {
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

    func buildCitationOrder(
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
                }

            case "postmortem":
                for entry in report.postmortem ?? [] {
                    appendWithIds(entry.takeaway, nil)
                }

            case "model_notes":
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

}

// MARK: - 引用来源快照弹窗（对齐 ValuationPanel.tsx Sources）

struct ValuationSourceSheet: View {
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
                            .fill(DesignTokens.Colors.financialUp.opacity(0.06))
                    )
                    .overlay(alignment: .leading) {
                        Rectangle()
                            .fill(DesignTokens.Colors.financialUp.opacity(0.55))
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
