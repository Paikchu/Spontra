import SwiftUI

/// 纯确定性宏观数据监控页面（已移除宏观分析 Agent 与宏观研报模块）。
struct MacroStageView: View {
    @Environment(SpontraStore.self) private var store

    @State private var inspectSeries: (id: String, title: String)?

    var body: some View {
        Group {
            if let stage = store.macroStage {
                stageContent(stage)
            } else if store.isLoadingMacroStage {
                StageLoadingRow("正在同步宏观监控数据…", axis: .vertical, verticalPadding: 0)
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
                    description: Text("下拉刷新获取最新宏观监控指标与信号。")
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

    private func stageContent(_ stage: MacroStageResponseDTO) -> some View {
        let snapshot = stage.latestSnapshot
        let signals = (stage.notableSignals ?? stage.signals ?? []).filter { $0.active || $0.severity != "normal" }
        let seriesList = (stage.series ?? []).filter(\.enabled)

        return ScrollView(showsIndicators: false) {
            LazyVStack(alignment: .leading, spacing: 18) {
                // Header summary card
                VStack(alignment: .leading, spacing: 8) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(regimeLabel(snapshot?.regime))
                            .font(.headline.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                        if let liq = snapshot?.liquidityRegime, !liq.isEmpty {
                            Text(liquidityLabel(liq))
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(DesignTokens.Colors.techBlue)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(DesignTokens.Colors.techBlue.opacity(0.12), in: Capsule())
                        }
                        Spacer()
                        if let asOf = snapshot?.asOf {
                            Text(asOf)
                                .font(.caption.monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }
                    }
                    if let summary = snapshot?.summaryZh, !summary.isEmpty {
                        Text(summary)
                            .font(.subheadline)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .lineSpacing(3)
                    }
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous))

                // Active macro signals
                if !signals.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("活跃监控信号")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                        ForEach(signals) { sig in
                            VStack(alignment: .leading, spacing: 4) {
                                HStack {
                                    Text(sig.titleZh)
                                        .font(.subheadline.weight(.medium))
                                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                                    Spacer()
                                    Text(sig.severity.uppercased())
                                        .font(.caption2.weight(.semibold))
                                        .foregroundStyle(sig.severity == "critical" ? DesignTokens.Colors.financialDown : .orange)
                                }
                                Text(sig.summaryZh)
                                    .font(.caption)
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                            }
                            .padding(12)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        }
                    }
                }

                // Series list
                if !seriesList.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("核心指标（\(seriesList.count)）")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                        VStack(spacing: 0) {
                            ForEach(Array(seriesList.prefix(40).enumerated()), id: \.element.id) { idx, row in
                                Button {
                                    inspectSeries = (id: row.seriesId, title: row.titleZh)
                                } label: {
                                    HStack(spacing: 12) {
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(row.titleZh)
                                                .font(.subheadline.weight(.medium))
                                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                                                .lineLimit(1)
                                            Text("\(row.sourceName) · \(row.latestDate ?? "--")")
                                                .font(.caption2.monospacedDigit())
                                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                                        }
                                        Spacer()
                                        VStack(alignment: .trailing, spacing: 2) {
                                            Text(row.latestValue.map { String(format: "%.2f", $0) } ?? "—")
                                                .font(.subheadline.weight(.semibold).monospacedDigit())
                                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                                            if let delta = row.deltaAbs {
                                                Text(String(format: "%+.2f", delta))
                                                    .font(.caption2.monospacedDigit())
                                                    .foregroundStyle(delta >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                                            }
                                        }
                                        Image(systemName: "chevron.right")
                                            .font(.caption2.weight(.semibold))
                                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                                    }
                                    .padding(.horizontal, 14)
                                    .padding(.vertical, 10)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                if idx < min(seriesList.count, 40) - 1 {
                                    Divider().overlay(DesignTokens.Colors.hairline).padding(.leading, 14)
                                }
                            }
                        }
                        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous))
                    }
                }
            }
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .padding(.top, DesignTokens.Layout.topSafeClearance + 8)
            .padding(.bottom, DesignTokens.Layout.bottomSafeClearance)
        }
    }

    private func regimeLabel(_ raw: String?) -> String {
        switch raw {
        case "goldilocks": "金发姑娘"
        case "reflation": "再通胀"
        case "stagflation": "滞胀压力"
        case "deflation": "通缩风险"
        case "recession_risk": "衰退防御"
        default: "宏观数据监控"
        }
    }

    private func liquidityLabel(_ raw: String) -> String {
        switch raw {
        case "risk_on_easing", "ample", "abundant": "流动性充裕"
        case "neutral_mixed", "neutral": "流动性中性"
        case "tightening_fragile", "tightening", "tight": "流动性收紧"
        case "deleveraging_stress", "stressed": "去杠杆压力"
        default: raw
        }
    }
}
