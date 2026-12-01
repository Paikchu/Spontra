import SwiftUI

struct CapitalFlowStageView: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize

    @State private var isVerdictExpanded = false
    @State private var isCoverageExpanded = false
    @State private var isArchiveSheetPresented = false
    @State private var activeReaderSummary: PublicReportSummaryDTO?
    @State private var drilldownRequest: FlowSeriesDrilldownRequest?

    var body: some View {
        ScrollView(showsIndicators: false) {
            VStack(alignment: .leading, spacing: 20) {
                if store.isLoadingCapitalFlowStage && store.capitalFlowStage == nil {
                    loadingState
                } else if let error = store.capitalFlowStageError, store.capitalFlowStage == nil {
                    errorState(error)
                } else if let stage = store.capitalFlowStage {
                    stageContent(stage)
                } else {
                    unavailableState
                }

                Divider().overlay(DesignTokens.Colors.hairline)

                fixedBottomSection
            }
            .frame(maxWidth: DesignTokens.Layout.readingWidth, alignment: .leading)
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .padding(.top, DesignTokens.Layout.topSafeClearance)
            .padding(.bottom, DesignTokens.Layout.bottomSafeClearance)
            .frame(maxWidth: .infinity)
        }
        .background(DesignTokens.Colors.canvas.ignoresSafeArea())
        .refreshable {
            await store.refreshAll()
        }
        .task {
            await store.loadCapitalFlowStage(force: false)
        }
        .sheet(item: $drilldownRequest) { req in
            FlowSeriesDetailSheet(seriesId: req.seriesId, initialRange: req.range)
                .environment(store)
                .presentationDetents([.large])
                .presentationDragIndicator(.visible)
        }
        .sheet(item: $activeReaderSummary) { summary in
            ResearchReader(summary: summary)
                .environment(store)
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $isArchiveSheetPresented) {
            CapitalFlowArchiveSheet { summary in
                isArchiveSheetPresented = false
                activeReaderSummary = summary
            }
            .environment(store)
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
    }

    // MARK: - 主舞台内容（由 Agent 决定区块顺序与密度）

    @ViewBuilder
    private func stageContent(_ stage: CapitalFlowStageResponse) -> some View {
        let density = CapitalFlowDensity(preset: stage.stylePreset)

        if stage.status == "telemetry_only" {
            telemetryOnlyBanner(stage)
        } else if stage.status == "unavailable" {
            unavailableStageNotice
        }

        topVerdictCard(stage, density: density)

        if !stage.signals.isEmpty {
            signalStrip(stage.signals, density: density)
        }

        VStack(alignment: .leading, spacing: density.blockSpacing) {
            ForEach(stage.blocks) { block in
                blockView(block, density: density)
            }
        }
    }

    // MARK: - 买方 v4 顶部研判卡（对齐 BusinessGuideStage）

    private func topVerdictCard(_ stage: CapitalFlowStageResponse, density: CapitalFlowDensity) -> some View {
        let regime = stage.regime
        let matchingReport = resolveReportSummary(for: stage)

        return VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 8) {
                Text("截至 \(FinanceFormat.dotDate(stage.asOf))")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textSecondary)

                if let published = stage.publishedAt, !published.isEmpty {
                    Text("· 发布 \(FinanceFormat.dotDate(published))")
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                }

                Spacer(minLength: 8)

                regimeBadge(status: regime.status, label: regime.label)
            }

            Text(regime.headline)
                .font(.title3.weight(.bold))
                .fontDesign(.serif)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)

            Text(regime.summary)
                .font(.subheadline)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .lineSpacing(3.5)
                .fixedSize(horizontal: false, vertical: true)

            if !regime.keyTension.isEmpty {
                HStack(alignment: .top, spacing: 10) {
                    RoundedRectangle(cornerRadius: 1.5)
                        .fill(DesignTokens.Colors.techCyan)
                        .frame(width: 3)
                        .accessibilityHidden(true)

                    VStack(alignment: .leading, spacing: 3) {
                        Text("核心流动性张力")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.techCyan)
                        Text(regime.keyTension)
                            .font(.footnote)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .lineSpacing(3)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(.vertical, 8)
                .padding(.horizontal, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(DesignTokens.Colors.elevated.opacity(0.65), in: RoundedRectangle(cornerRadius: 10))
            }

            DisclosureGroup(isExpanded: $isVerdictExpanded) {
                VStack(alignment: .leading, spacing: 14) {
                    if !regime.marketImpliedView.isEmpty {
                        verdictBulletGroup(
                            title: "市场共识",
                            systemImage: "chart.bar.doc.horizontal",
                            tint: DesignTokens.Colors.textSecondary,
                            items: [regime.marketImpliedView]
                        )
                    }
                    if !regime.variantPerception.isEmpty {
                        verdictBulletGroup(
                            title: "非共识背离",
                            systemImage: "sparkles",
                            tint: DesignTokens.Colors.techCyan,
                            items: [regime.variantPerception]
                        )
                    }
                    if !regime.whatChanged.isEmpty {
                        verdictBulletGroup(
                            title: "本期边际变化",
                            systemImage: "bolt.circle.fill",
                            tint: DesignTokens.Colors.financialShift,
                            items: regime.whatChanged
                        )
                    }
                }
                .padding(.top, 8)
                .padding(.bottom, 4)
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "sparkles.rectangle.stack")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.techCyan)
                    Text("市场共识、非共识背离与边际变化")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                }
                .frame(minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .tint(DesignTokens.Colors.textSecondary)

            if let matchingReport {
                Button {
                    DesignTokens.selectionTick()
                    activeReaderSummary = matchingReport
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "doc.text.magnifyingglass")
                            .font(.footnote.weight(.semibold))
                        Text("阅读完整研判")
                            .font(.subheadline.weight(.semibold))
                        Spacer()
                        Text("v\(matchingReport.version)")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                        Image(systemName: "chevron.right")
                            .font(.caption2.weight(.bold))
                    }
                    .foregroundStyle(DesignTokens.Colors.techCyan)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(DesignTokens.Colors.elevated.opacity(0.65), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(density.cardPadding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous)
                .fill(DesignTokens.Colors.card)
        )
        .overlay(
            RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
        )
    }

    private func verdictBulletGroup(title: String, systemImage: String, tint: Color, items: [String]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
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
                    Text(line)
                        .font(.footnote)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .lineSpacing(3)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private func regimeBadge(status: CapitalFlowRegimeStatus, label: String) -> some View {
        let color = CapitalFlowPalette.regimeColor(status)
        let icon = CapitalFlowPalette.regimeIcon(status)
        return HStack(spacing: 4) {
            Image(systemName: icon)
                .font(.caption2.weight(.semibold))
            Text(label)
                .font(.caption2.weight(.semibold))
        }
        .foregroundStyle(color)
        .padding(.horizontal, 8)
        .padding(.vertical, 3.5)
        .background(color.opacity(0.14), in: Capsule())
    }

    // MARK: - 顶部高频信号条 (Signal Strip)

    private func signalStrip(_ signals: [CapitalFlowSignalDTO], density: CapitalFlowDensity) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: density.isCompact ? 8 : 10) {
                ForEach(signals) { signal in
                    Button {
                        DesignTokens.selectionTick()
                        drilldownRequest = FlowSeriesDrilldownRequest(seriesId: signal.seriesId, range: .m3)
                    } label: {
                        signalChip(signal)
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("轻点查看 \(signal.label) 序列明细")
                }
            }
            .padding(.vertical, 2)
        }
    }

    private func signalChip(_ signal: CapitalFlowSignalDTO) -> some View {
        let dirColor: Color = switch signal.direction {
        case "up": DesignTokens.Colors.financialUp
        case "down": DesignTokens.Colors.financialDown
        case "stress": DesignTokens.Colors.financialShift
        default: DesignTokens.Colors.textSecondary
        }
        let dirIcon: String = switch signal.direction {
        case "up": "arrow.up.right"
        case "down": "arrow.down.right"
        case "stress": "exclamationmark.triangle"
        default: "minus"
        }

        return VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 5) {
                Text(signal.label)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .lineLimit(1)

                Image(systemName: dirIcon)
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(dirColor)
            }

            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(signal.formattedValue)
                    .font(.subheadline.weight(.bold).monospacedDigit())
                    .foregroundStyle(signal.status == "missing" ? DesignTokens.Colors.textTertiary : DesignTokens.Colors.textPrimary)

                if let delta = signal.formattedDelta1w, !delta.isEmpty {
                    Text(delta)
                        .font(.caption2.weight(.semibold).monospacedDigit())
                        .foregroundStyle(dirColor)
                }
            }

            Text(signal.interpretation)
                .font(.caption2)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
                .lineLimit(2)
                .multilineTextAlignment(.leading)

            HStack(spacing: 4) {
                FlowBasisBadge(basis: signal.basis)
                if let obs = signal.obsDate {
                    Text(FinanceFormat.shortMonthDay(obs))
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                }
            }
        }
        .padding(11)
        .frame(width: typeSize.isAccessibilitySize ? 236 : 188, alignment: .leading)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
        )
    }

    // MARK: - 动态区块分发 (Agent 自主排序的 8 类原生组件)

    @ViewBuilder
    private func blockView(_ block: CapitalFlowBlockDTO, density: CapitalFlowDensity) -> some View {
        switch block {
        case .chart(let chartBlock):
            FlowStandardChartCard(block: chartBlock, density: density) { seriesId, range in
                drilldownRequest = FlowSeriesDrilldownRequest(seriesId: seriesId, range: range)
            }
        case .leverageScorecard(let scorecardBlock):
            LeverageScorecardCard(block: scorecardBlock, density: density) { seriesId, range in
                drilldownRequest = FlowSeriesDrilldownRequest(seriesId: seriesId, range: range)
            }
        case .webIntelBrief(let intelBlock):
            WebIntelBriefCard(block: intelBlock, density: density)
        case .flowMatrix(let matrixBlock):
            FlowRotationMatrixCard(block: matrixBlock, density: density) { seriesId, range in
                drilldownRequest = FlowSeriesDrilldownRequest(seriesId: seriesId, range: range)
            }
        case .positioningGauge(let gaugeBlock):
            FlowPositioningGaugeCard(block: gaugeBlock, density: density) { seriesId, range in
                drilldownRequest = FlowSeriesDrilldownRequest(seriesId: seriesId, range: range)
            }
        case .corporateTape(let tapeBlock):
            FlowCorporateTapeCard(block: tapeBlock, density: density) { ticker in
                store.selectCompany(ticker)
            }
        case .claimBrief(let claimBlock):
            FlowClaimBriefCard(block: claimBlock, density: density)
        case .scenarioWatch(let scenarioBlock):
            FlowScenarioWatchCard(block: scenarioBlock, density: density) { seriesId, range in
                drilldownRequest = FlowSeriesDrilldownRequest(seriesId: seriesId, range: range)
            }
        case .unknown:
            EmptyView()
        }
    }

    // MARK: - 固定底部：「历期资金面研判归档」与「数据口径与覆盖缺口」

    private var fixedBottomSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            Button {
                DesignTokens.selectionTick()
                if store.capitalFlowReports.count == 1, let only = store.capitalFlowReports.first {
                    activeReaderSummary = only
                } else {
                    isArchiveSheetPresented = true
                }
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: "books.vertical")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.techCyan)

                    VStack(alignment: .leading, spacing: 2) {
                        Text("历期资金面研判归档")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                        Text(store.capitalFlowReports.isEmpty ? "暂无历史研判版本" : "已归档 \(store.capitalFlowReports.count) 期深度研判")
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                    }

                    Spacer()

                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
                )
            }
            .buttonStyle(.plain)

            if let stage = store.capitalFlowStage {
                coverageFooter(stage.coverage, provenance: stage.provenance)
            }
        }
    }

    private func coverageFooter(
        _ coverage: CapitalFlowCoverageDTO,
        provenance: CapitalFlowProvenanceDTO
    ) -> some View {
        DisclosureGroup(isExpanded: $isCoverageExpanded) {
            VStack(alignment: .leading, spacing: 12) {
                if !coverage.pillars.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("六大支柱覆盖")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                        ForEach(coverage.pillars) { p in
                            HStack {
                                Text(p.label)
                                    .font(.caption)
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                                Spacer()
                                Text("\(p.observedCount) / \(p.totalCount)")
                                    .font(.caption.weight(.medium).monospacedDigit())
                                    .foregroundStyle(p.observedCount == p.totalCount ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialShift)
                            }
                        }
                    }
                }

                if !coverage.missingSeries.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("覆盖缺口与缺失原因")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.financialShift)
                        ForEach(coverage.missingSeries) { missing in
                            VStack(alignment: .leading, spacing: 2) {
                                HStack {
                                    Text(missing.label)
                                        .font(.caption.weight(.medium))
                                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                                    Spacer()
                                    Text(missing.provider.uppercased())
                                        .font(.caption2)
                                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                                }
                                Text(missing.reason)
                                    .font(.caption2)
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                            }
                            .padding(.vertical, 2)
                        }
                    }
                }

                if !provenance.sources.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("公开数据与机构来源 (\(provenance.sources.count))")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                        ForEach(provenance.sources) { src in
                            if let url = URL(string: src.uri) {
                                Link(destination: url) {
                                    HStack(spacing: 6) {
                                        Text(src.title)
                                            .font(.caption)
                                            .foregroundStyle(DesignTokens.Colors.techCyan)
                                            .lineLimit(1)
                                        Spacer()
                                        Text(FinanceFormat.dotDate(src.publishedAt))
                                            .font(.caption2.monospacedDigit())
                                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                                        Image(systemName: "arrow.up.right")
                                            .font(.caption2)
                                            .foregroundStyle(DesignTokens.Colors.techCyan)
                                    }
                                }
                            }
                        }
                    }
                }
            }
            .padding(.top, 8)
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "checkmark.shield")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(coverage.missingSeriesCount == 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialShift)

                VStack(alignment: .leading, spacing: 2) {
                    Text("数据口径与覆盖缺口")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                    Text("已观测 \(coverage.observedSeriesCount) 序列 · 缺失 \(coverage.missingSeriesCount) 序列 · 模式 \(coverage.mode)")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
            }
            .frame(minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .tint(DesignTokens.Colors.textSecondary)
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
        )
    }

    // MARK: - 降级 / 加载 / 错误状态

    private func telemetryOnlyBanner(_ stage: CapitalFlowStageResponse) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "waveform.path.ecg")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(DesignTokens.Colors.techCyan)
                .padding(.top, 2)
            VStack(alignment: .leading, spacing: 3) {
                Text("当前展示实时遥测底座（研判文本更新中）")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Text("已同步 \(stage.coverage.observedSeriesCount) 条官方与市场资金面序列；AI 深度研判与编排完成后将自动升级舞台布局。")
                    .font(.caption)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesignTokens.Colors.elevated.opacity(0.7), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
        )
    }

    private var unavailableStageNotice: some View {
        HStack(spacing: 8) {
            Image(systemName: "info.circle")
                .foregroundStyle(DesignTokens.Colors.financialShift)
            Text("资金面舞台当前暂无可用快照，请下拉刷新重试。")
                .font(.caption)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesignTokens.Colors.elevated.opacity(0.6), in: RoundedRectangle(cornerRadius: 12))
    }

    private var loadingState: some View {
        HStack(spacing: 10) {
            ProgressView().tint(DesignTokens.Colors.techCyan)
            Text("正在加载全球资金面与流动性舞台...")
                .font(.footnote)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
        }
        .frame(maxWidth: .infinity, minHeight: 220)
    }

    private func errorState(_ message: String) -> some View {
        ContentUnavailableView {
            Label("资金面加载失败", systemImage: "wifi.exclamationmark")
        } description: {
            Text(message)
        } actions: {
            Button("重试") {
                Task { await store.loadCapitalFlowStage(force: true) }
            }
        }
        .frame(maxWidth: .infinity, minHeight: 220)
    }

    private var unavailableState: some View {
        ContentUnavailableView(
            "暂无资金面数据",
            systemImage: "arrow.left.arrow.right.circle",
            description: Text("下拉刷新以拉取最新资金面遥测与研判。")
        )
        .frame(maxWidth: .infinity, minHeight: 220)
    }

    private func resolveReportSummary(for stage: CapitalFlowStageResponse) -> PublicReportSummaryDTO? {
        if let reportId = stage.reportId,
           let match = store.capitalFlowReports.first(where: { $0.reportId == reportId && (stage.version == nil || $0.version == stage.version) }) {
            return match
        }
        if let reportId = stage.reportId, let version = stage.version {
            return PublicReportSummaryDTO(
                reportId: reportId,
                version: version,
                type: PublicResearchKind.capitalFlow.rawValue,
                title: stage.regime.headline,
                language: stage.language,
                scope: nil,
                asOf: stage.asOf,
                publishedAt: stage.publishedAt,
                freshnessStatus: stage.freshnessStatus,
                coverage: stage.coverage.mode,
                summary: stage.regime.summary,
                changes: stage.regime.whatChanged
            )
        }
        return store.capitalFlowReports.first
    }
}

// MARK: - 历期资金面研判归档 Sheet

private struct CapitalFlowArchiveSheet: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let onSelect: (PublicReportSummaryDTO) -> Void

    var body: some View {
        NavigationStack {
            List {
                if store.capitalFlowReports.isEmpty {
                    ContentUnavailableView(
                        "暂无已归档研判",
                        systemImage: "books.vertical",
                        description: Text("发布资金面研判后将在此按时间倒序归档。")
                    )
                    .listRowBackground(Color.clear)
                } else {
                    ForEach(store.capitalFlowReports) { report in
                        Button {
                            DesignTokens.selectionTick()
                            onSelect(report)
                        } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack(spacing: 6) {
                                    Text("v\(report.version)")
                                        .font(.caption2.weight(.bold).monospacedDigit())
                                        .foregroundStyle(DesignTokens.Colors.techCyan)
                                    Text("· \(report.scopeLine)")
                                        .font(.caption2)
                                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                                    Spacer()
                                    Text(report.freshnessLabel)
                                        .font(.caption2.weight(.medium))
                                        .foregroundStyle(DesignTokens.Colors.financialUp)
                                }

                                Text(report.title)
                                    .font(.subheadline.weight(.semibold))
                                    .fontDesign(.serif)
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)

                                Text(report.summary)
                                    .font(.caption)
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                                    .lineLimit(2)

                                Text("截至 \(report.shortDate)")
                                    .font(.caption2.monospacedDigit())
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                            }
                            .padding(.vertical, 4)
                        }
                        .buttonStyle(.plain)
                        .listRowBackground(DesignTokens.Colors.card)
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(DesignTokens.Colors.canvas.ignoresSafeArea())
            .navigationTitle("历期资金面研判归档")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                }
            }
        }
    }
}
