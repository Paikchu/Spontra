import SwiftUI

struct MacroStageView: View {
    @Environment(SpontraStore.self) private var store

    @State private var selectedTabId: String = "overview"
    @State private var inspectSeries: (id: String, title: String)?

    var body: some View {
        Group {
            if let stage = store.macroStage {
                stageContent(stage)
            } else if store.isLoadingMacroStage {
                VStack(spacing: 10) {
                    ProgressView()
                    Text("正在同步宏观定锚舞台...")
                        .font(.footnote)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let error = store.macroStageError {
                ContentUnavailableView {
                    Label("宏观数据暂不可用", systemImage: "chart.xyaxis.line")
                } description: {
                    Text(error)
                } actions: {
                    Button("重试") {
                        Task { await store.loadMacroStage(force: true) }
                    }
                }
            } else {
                ContentUnavailableView(
                    "暂无宏观数据",
                    systemImage: "chart.xyaxis.line",
                    description: Text("点击刷新获取最新八大支柱宏观账本、流动性管道与估值锚。")
                )
            }
        }
        .task {
            await store.loadMacroStage(force: false)
        }
        .refreshable {
            await store.loadMacroStage(force: true)
        }
        .sheet(isPresented: Binding(
            get: { inspectSeries != nil },
            set: { if !$0 { inspectSeries = nil } }
        )) {
            if let item = inspectSeries {
                MacroSeriesDetailSheet(seriesId: item.id, initialTitle: item.title)
                    .presentationDetents([.medium, .large])
                    .presentationDragIndicator(.visible)
            }
        }
    }

    @ViewBuilder
    private func stageContent(_ stage: MacroStageResponseDTO) -> some View {
        let activeTab = stage.tabs.first(where: { $0.id == selectedTabId }) ?? stage.tabs.first

        ScrollView(showsIndicators: false) {
            LazyVStack(alignment: .leading, spacing: 18) {
                regimeHeader(stage)

                if !stage.keyMetrics.isEmpty {
                    keyMetricStrip(stage.keyMetrics)
                }

                if stage.tabs.count > 1 {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(stage.tabs) { tab in
                                let selected = tab.id == activeTab?.id
                                Button {
                                    DesignTokens.selectionTick()
                                    selectedTabId = tab.id
                                } label: {
                                    Text(tab.title)
                                        .font(.footnote.weight(.medium))
                                        .foregroundStyle(selected ? DesignTokens.Colors.canvas : DesignTokens.Colors.textSecondary)
                                        .padding(.horizontal, 12)
                                        .padding(.vertical, 7)
                                        .background(
                                            selected ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.elevated,
                                            in: Capsule()
                                        )
                                        .frame(minHeight: 40)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }

                if let activeTab {
                    ForEach(activeTab.blocks) { block in
                        blockCard(block)
                    }
                }
            }
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .padding(.top, DesignTokens.Layout.topSafeClearance + 8)
            .padding(.bottom, DesignTokens.Layout.bottomSafeClearance)
        }
    }

    private func regimeHeader(_ stage: MacroStageResponseDTO) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(stage.regime.label)
                    .font(.headline.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                if let liq = stage.liquidityRegime {
                    Text(liq.label)
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.brand)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(DesignTokens.Colors.brand.opacity(0.12), in: Capsule())
                }
                Spacer()
                Text("置信度 \(Int((stage.regime.confidence * 100).rounded()))%")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
            }
            Text(stage.regime.summary)
                .font(.footnote.monospacedDigit())
                .foregroundStyle(DesignTokens.Colors.textSecondary)
            if let liq = stage.liquidityRegime {
                Text(liq.summary)
                    .font(.caption)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
            }
            HStack(spacing: 10) {
                Text("数据截至 \(stage.asOf)")
                if let hash = stage.materialAnchorHash {
                    Text("锚点 \(hash.prefix(10))")
                }
                Text(stage.mode == "compiled_report" ? "双路反证已发布" : "确定性硬数据遥测")
            }
            .font(.caption2.monospacedDigit())
            .foregroundStyle(DesignTokens.Colors.textTertiary)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
        )
    }

    private func keyMetricStrip(_ metrics: [MacroStageMetricCardDTO]) -> some View {
        LazyVGrid(
            columns: [GridItem(.adaptive(minimum: 145), spacing: 10)],
            spacing: 10
        ) {
            ForEach(metrics) { item in
                Button {
                    DesignTokens.selectionTick()
                    inspectSeries = (item.seriesId, item.title)
                } label: {
                    VStack(alignment: .leading, spacing: 5) {
                        HStack {
                            Text(item.title)
                                .font(.caption2)
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                                .lineLimit(1)
                            Spacer()
                            Text(MacroFormat.stanceLabelZh(item.stance))
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(MacroFormat.stanceColor(item.stance))
                        }
                        Text(MacroFormat.metric(item.latestValue, unit: item.unit))
                            .font(.subheadline.weight(.semibold).monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                        HStack(spacing: 6) {
                            if let delta = item.deltaAbs {
                                Text(MacroFormat.signedDelta(delta, unit: item.unit))
                            }
                            if let z = item.zScore3y {
                                Text(String(format: "%.1fσ", z))
                            }
                        }
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                    }
                    .padding(11)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
                    )
                }
                .buttonStyle(.plain)
            }
        }
    }

    @ViewBuilder
    private func blockCard(_ block: MacroStageBlockDTO) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(block.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                if let sub = block.subtitle, !sub.isEmpty {
                    Text(sub)
                        .font(.caption)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
            }

            switch block.type {
            case "valuation_anchors":
                if let pack = block.valuationPack {
                    valuationAnchorsContent(pack)
                }
            case "yield_curve":
                if let tenors = block.tenors {
                    MacroYieldCurveChartView(points: tenors)
                    HStack(spacing: 14) {
                        Text("10Y-2Y: \(MacroFormat.bps(block.slope10y2yBps))")
                        Text("10Y-3M: \(MacroFormat.bps(block.slope10y3mBps))")
                    }
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    if let note = block.note {
                        Text(note)
                            .font(.caption)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                    }
                }
            case "chart":
                if let series = block.series {
                    MacroMultiSeriesChartView(series: series, chartKind: block.chartKind ?? "line")
                    if !series.isEmpty {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 8) {
                                ForEach(series) { item in
                                    Button("下钻 \(item.label)") {
                                        inspectSeries = (item.seriesId, item.label)
                                    }
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(DesignTokens.Colors.brand)
                                }
                            }
                        }
                    }
                }
            case "macro_matrix":
                if let rows = block.rows {
                    VStack(spacing: 0) {
                        ForEach(rows) { row in
                            Button {
                                DesignTokens.selectionTick()
                                inspectSeries = (row.seriesId, row.title)
                            } label: {
                                HStack(spacing: 10) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(row.title)
                                            .font(.footnote.weight(.medium))
                                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                                        Text(row.pillarLabel)
                                            .font(.caption2)
                                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                                    }
                                    Spacer()
                                    VStack(alignment: .trailing, spacing: 2) {
                                        Text(MacroFormat.metric(row.latestValue, unit: row.unit))
                                            .font(.footnote.weight(.semibold).monospacedDigit())
                                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                                        Text(row.zScore3y.map { String(format: "Z %.2f", $0) } ?? "--")
                                            .font(.caption2.monospacedDigit())
                                            .foregroundStyle(MacroFormat.stanceColor(row.stance))
                                    }
                                }
                                .padding(.vertical, 9)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            Divider().overlay(DesignTokens.Colors.hairline)
                        }
                    }
                }
            case "scenario_watch":
                if let scenarios = block.scenarios {
                    ForEach(scenarios) { sc in
                        VStack(alignment: .leading, spacing: 4) {
                            HStack {
                                Text(sc.labelZh)
                                    .font(.footnote.weight(.semibold))
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                                Spacer()
                                Text("p=\(Int((sc.probability * 100).rounded()))% · WACC \(sc.waccShiftBps >= 0 ? "+" : "")\(Int(sc.waccShiftBps))bps")
                                    .font(.caption.monospacedDigit())
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                            }
                            Text(sc.summaryZh)
                                .font(.caption)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }
                        .padding(.vertical, 6)
                        Divider().overlay(DesignTokens.Colors.hairline)
                    }
                }
                if let shocks = block.stressShocks, !shocks.isEmpty {
                    Text("公司估值固定压力冲击基准")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                        .padding(.top, 4)
                    ForEach(shocks) { sh in
                        HStack {
                            Text(sh.labelZh)
                                .font(.caption)
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                            Spacer()
                            Text("Rf \(sh.rfDeltaBps >= 0 ? "+" : "")\(Int(sh.rfDeltaBps)) / ERP \(sh.erpDeltaBps >= 0 ? "+" : "")\(Int(sh.erpDeltaBps))bps")
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }
                    }
                }
            case "transmission_map":
                if let links = block.links {
                    ForEach(links) { link in
                        VStack(alignment: .leading, spacing: 3) {
                            HStack {
                                Text(link.macroDriver)
                                    .font(.footnote.weight(.medium))
                                Spacer()
                                Text(link.valuationParameter)
                                    .font(.caption2.monospacedDigit())
                                    .foregroundStyle(DesignTokens.Colors.brand)
                            }
                            Text("\(link.transmissionChannel) · \(link.magnitudeNote)")
                                .font(.caption)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }
                        .padding(.vertical, 6)
                        Divider().overlay(DesignTokens.Colors.hairline)
                    }
                }
            case "web_intel_brief":
                if let items = block.items {
                    ForEach(items) { item in
                        VStack(alignment: .leading, spacing: 4) {
                            if let url = URL(string: item.url) {
                                Link(item.title, destination: url)
                                    .font(.footnote.weight(.medium))
                                    .foregroundStyle(DesignTokens.Colors.brand)
                            } else {
                                Text(item.title)
                                    .font(.footnote.weight(.medium))
                            }
                            Text(item.takeaway)
                                .font(.caption)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                            Text("估值影响：\(item.impact)")
                                .font(.caption2)
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                        }
                        .padding(.vertical, 6)
                        Divider().overlay(DesignTokens.Colors.hairline)
                    }
                }
            case "claim_brief":
                if let claims = block.claims {
                    ForEach(claims) { c in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(c.headline)
                                .font(.footnote.weight(.semibold))
                            Text(c.statement)
                                .font(.caption)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                            Text("证伪触发：\(c.invalidationCondition)")
                                .font(.caption2)
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                        }
                        .padding(.vertical, 6)
                        Divider().overlay(DesignTokens.Colors.hairline)
                    }
                }
            default:
                EmptyView()
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
        )
    }

    private func valuationAnchorsContent(_ pack: MacroValuationPackDTO) -> some View {
        let d = pack.discountAnchors
        let g = pack.growthAnchors
        return LazyVGrid(
            columns: [GridItem(.adaptive(minimum: 135), spacing: 10)],
            alignment: .leading,
            spacing: 12
        ) {
            anchorCell("10Y 无风险锚", MacroFormat.decimalPct(d.riskFree10y))
            anchorCell("10Y 实际利率", MacroFormat.decimalPct(d.realRate10y))
            anchorCell("隐含 ERP", MacroFormat.decimalPct(d.impliedErp))
            anchorCell("HY 信用利差", MacroFormat.bps(d.hyOasBps))
            anchorCell("有效债务成本锚", MacroFormat.decimalPct(d.effectiveCostOfDebtAnchor))
            anchorCell("长期名义增长锚", MacroFormat.decimalPct(g.longRunNominalGrowth))
            anchorCell("永续增长上限", MacroFormat.decimalPct(g.terminalGrowthCeiling))
            anchorCell("信用利差边际", MacroFormat.stanceLabelZh(d.waccSpreadSignal))
        }
    }

    private func anchorCell(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .font(.caption2)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
            Text(value)
                .font(.subheadline.weight(.semibold).monospacedDigit())
                .foregroundStyle(DesignTokens.Colors.textPrimary)
        }
    }
}
