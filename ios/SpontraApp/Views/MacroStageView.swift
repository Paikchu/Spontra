import SwiftUI

struct MacroStageView: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var inspectSeries: (id: String, title: String)?
    @State private var selectedPillar: String = "all"
    @State private var searchQuery: String = ""
    @State private var showAllSeries: Bool = false
    @State private var expandedSignalIDs: Set<String> = []
    @State private var isCurveDetailExpanded: Bool = false

    private static let pillarOrder: [(id: String, label: String)] = [
        ("growth", "增长"),
        ("inflation", "通胀"),
        ("rates", "利率"),
        ("credit", "信用"),
        ("liquidity", "流动性"),
        ("policy", "政策"),
        ("positioning", "仓位"),
        ("fx_commodities", "汇商"),
    ]

    var body: some View {
        Group {
            if let stage = store.macroStage {
                stageContent(stage)
            } else if store.isLoadingMacroStage {
                ScrollView(showsIndicators: false) {
                    StageSkeletonList(rowCount: 6)
                        .frame(maxWidth: DesignTokens.Layout.readingWidth, alignment: .leading)
                        .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
                        .padding(.top, DesignTokens.Layout.topSafeClearance + 10)
                        .frame(maxWidth: .infinity)
                }
            } else if let error = store.macroStageError {
                ContentUnavailableView {
                    Label("宏观数据暂不可用", systemImage: "chart.xyaxis.line")
                } description: {
                    Text(error)
                } actions: {
                    Button("重试") {
                        Task { await store.loadMacroStage(force: true) }
                    }
                    .buttonStyle(.borderedProminent)
                }
            } else {
                ContentUnavailableView(
                    "暂无宏观数据",
                    systemImage: "chart.xyaxis.line",
                    description: Text("下拉刷新获取最新宏观监控指标与信号。")
                )
            }
        }
        .background(DesignTokens.Colors.canvas.ignoresSafeArea())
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
                    .environment(store)
                    .presentationDetents([.medium, .large])
                    .presentationDragIndicator(.visible)
            }
        }
    }

    private func stageContent(_ stage: MacroStageResponseDTO) -> some View {
        let snapshot = stage.latestSnapshot
        let signals = (stage.notableSignals ?? stage.signals ?? []).filter { $0.active || $0.severity != "normal" }
        let allSeries = (stage.series ?? []).filter(\.enabled)

        return ScrollView(showsIndicators: false) {
            LazyVStack(alignment: .leading, spacing: 18) {
                if let snapshot {
                    regimeHeroCard(snapshot)
                }

                if let scores = snapshot?.pillarScores, !scores.isEmpty {
                    pillarScorecardSection(scores)
                }

                if let curve = stage.yieldCurveAnalysis {
                    yieldCurveCard(curve)
                }

                if !signals.isEmpty {
                    activeSignalsSection(signals)
                }

                if !allSeries.isEmpty {
                    indicatorsSection(allSeries)
                }
            }
            .frame(maxWidth: DesignTokens.Layout.readingWidth, alignment: .leading)
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .frame(maxWidth: .infinity)
            .padding(.top, DesignTokens.Layout.topSafeClearance + 8)
            .padding(.bottom, DesignTokens.Layout.bottomSafeClearance)
        }
        .scrollDismissesKeyboard(.interactively)
    }

    // MARK: - 宏观体制与流动性总览

    private func regimeHeroCard(_ snapshot: MacroStageSnapshotSummaryDTO) -> some View {
        let regimeColor = regimeTint(snapshot.regime)
        return VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 8) {
                Circle()
                    .fill(regimeColor)
                    .frame(width: 8, height: 8)
                    .accessibilityHidden(true)

                Text(regimeLabel(snapshot.regime))
                    .font(DesignTokens.Typography.reportHeading1)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)

                if let conf = snapshot.regimeConfidence, conf.isFinite {
                    Text("置信度 \(Int((conf * 100).rounded()))%")
                        .font(DesignTokens.Typography.badgeNumeric)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .background(DesignTokens.Colors.elevated, in: Capsule())
                }

                Spacer(minLength: 4)

                if let asOf = snapshot.asOf {
                    Text(asOf)
                        .font(DesignTokens.Typography.microNumeric)
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                }
            }

            if let liq = snapshot.liquidityRegime, !liq.isEmpty {
                let liqColor = liquidityTint(liq)
                HStack(spacing: 6) {
                    Image(systemName: "drop.fill")
                        .font(DesignTokens.Typography.badge)
                    Text(liquidityLabel(liq))
                        .font(DesignTokens.Typography.metaEmphasis)
                }
                .foregroundStyle(liqColor)
                .padding(.horizontal, 9)
                .padding(.vertical, 4)
                .background(liqColor.opacity(0.14), in: Capsule())
            }

            if let summary = snapshot.summaryZh, !summary.isEmpty {
                Text(summary)
                    .font(DesignTokens.Typography.bodyCompact)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .lineSpacing(3.5)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let liq = snapshot.liquiditySummary {
                LazyVGrid(
                    columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)],
                    spacing: 8
                ) {
                    if let netLiq = liq.netLiquidityUsdBn, netLiq.isFinite {
                        heroMetricCell(
                            label: "美联储净流动性",
                            value: MacroFormat.metric(netLiq, unit: "USD Bn"),
                            tint: DesignTokens.Colors.textPrimary
                        )
                    }
                    if let delta4w = liq.netLiquidityDelta4wBn, delta4w.isFinite {
                        heroMetricCell(
                            label: "净流动性 4W 变动",
                            value: MacroFormat.signedDelta(delta4w, unit: "USD Bn"),
                            tint: delta4w >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown
                        )
                    }
                    if let spread = liq.sofrIorbSpreadBps, spread.isFinite {
                        heroMetricCell(
                            label: "SOFR-IORB 利差",
                            value: MacroFormat.signedDelta(spread, unit: "bps"),
                            tint: spread > 10 ? DesignTokens.Colors.financialShift : DesignTokens.Colors.textPrimary
                        )
                    }
                    if let vixRatio = liq.vixTermRatio, vixRatio.isFinite {
                        heroMetricCell(
                            label: "VIX 期限结构",
                            value: String(format: "%.2fx", vixRatio),
                            tint: vixRatio >= 1.0 ? DesignTokens.Colors.financialDown : DesignTokens.Colors.financialUp
                        )
                    }
                }
            }

            Button {
                let regimeText = regimeLabel(snapshot.regime)
                store.askAgent(
                    prompt: "当前宏观处于「\(regimeText)」阶段，请帮我解读最新的美联储净流动性、利差与通胀信号对科技成长股和我的持仓意味着什么。",
                    attachments: [.init(kind: "macro_monitor", ticker: nil, label: "当前宏观市场状态")]
                )
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "sparkles")
                        .font(DesignTokens.Typography.badge)
                    Text("让 Spontra 解读当前宏观格局")
                        .font(DesignTokens.Typography.ctaLabel)
                    Spacer()
                    Image(systemName: "arrow.up.right")
                        .font(DesignTokens.Typography.badge)
                }
                .foregroundStyle(DesignTokens.Colors.techBlue)
                .padding(.horizontal, 12)
                .frame(minHeight: 44)
                .background(DesignTokens.Colors.techBlue.opacity(0.09), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(LiquidGlassPressStyle())
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface()
    }

    private func heroMetricCell(label: String, value: String, tint: Color) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label)
                .font(DesignTokens.Typography.micro)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
                .lineLimit(1)
            Text(value)
                .font(DesignTokens.Typography.rowValue)
                .foregroundStyle(tint)
                .lineLimit(1)
                .minimumScaleFactor(0.85)
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesignTokens.Colors.elevated.opacity(0.65), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    // MARK: - 八大支柱评分卡

    private func pillarScorecardSection(_ scores: [String: MacroPillarScoreDTO]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("八大支柱评分")
                    .font(DesignTokens.Typography.sectionTitle)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Spacer()
                if selectedPillar != "all" {
                    Button("查看全部") {
                        DesignTokens.selectionTick()
                        withAnimation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion)) {
                            selectedPillar = "all"
                        }
                    }
                    .font(DesignTokens.Typography.metaEmphasis)
                    .foregroundStyle(DesignTokens.Colors.techBlue)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
            }

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 10) {
                    ForEach(Self.pillarOrder, id: \.id) { pillar in
                        if let item = scores[pillar.id] {
                            pillarCard(id: pillar.id, label: pillar.label, score: item)
                        }
                    }
                }
                .padding(.vertical, 2)
            }
            .scrollClipDisabled()
        }
    }

    private func pillarCard(id: String, label: String, score: MacroPillarScoreDTO) -> some View {
        let isSelected = selectedPillar == id
        let tone = stanceColor(score.stance)
        let normalizedBar = min(max(abs(score.score) / 100.0, 0.08), 1.0)

        return Button {
            DesignTokens.selectionTick()
            withAnimation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion)) {
                selectedPillar = isSelected ? "all" : id
                showAllSeries = true
            }
        } label: {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Text(label)
                        .font(DesignTokens.Typography.metaEmphasis)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                    Spacer(minLength: 4)
                    Text(String(format: "%+.0f", score.score))
                        .font(DesignTokens.Typography.metaEmphasis.monospacedDigit())
                        .foregroundStyle(tone)
                }

                GeometryReader { proxy in
                    Capsule()
                        .fill(DesignTokens.Colors.elevated)
                        .overlay(alignment: .leading) {
                            Capsule()
                                .fill(tone)
                                .frame(width: proxy.size.width * normalizedBar)
                        }
                }
                .frame(height: 4)
                .accessibilityHidden(true)

                if let headline = score.headlineZh, !headline.isEmpty {
                    Text(headline)
                        .font(DesignTokens.Typography.microNumeric)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                }
            }
            .padding(11)
            .frame(width: 152, alignment: .topLeading)
            .cardSurface(
                fill: isSelected ? tone.opacity(0.10) : DesignTokens.Colors.card,
                stroke: isSelected ? tone.opacity(0.55) : DesignTokens.Colors.hairline,
                radius: DesignTokens.Layout.subCardRadius,
                lineWidth: isSelected ? 1.25 : 1
            )
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityHint("点按筛选\(label)相关指标")
    }

    // MARK: - 美债收益率曲线雷达

    private func yieldCurveCard(_ curve: MacroYieldCurveAnalysisDTO) -> some View {
        let statusTone: Color = curve.isInverted
            ? DesignTokens.Colors.financialDown
            : (curve.status == "flat" ? DesignTokens.Colors.financialShift : DesignTokens.Colors.financialUp)

        return VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Label("美债收益率曲线", systemImage: "waveform.path.ecg")
                    .font(DesignTokens.Typography.sectionTitle)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Spacer(minLength: 4)
                Text(curveStatusLabel(curve.status))
                    .font(DesignTokens.Typography.badge)
                    .foregroundStyle(statusTone)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3.5)
                    .background(statusTone.opacity(0.14), in: Capsule())
            }

            if let spreads = curve.spreads, !spreads.isEmpty {
                LazyVGrid(
                    columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)],
                    spacing: 8
                ) {
                    ForEach(spreads) { sp in
                        Button {
                            DesignTokens.selectionTick()
                            inspectSeries = (id: sp.seriesId, title: "美债 \(sp.pair) 利差")
                        } label: {
                            HStack(spacing: 6) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(sp.pair)
                                        .font(DesignTokens.Typography.badgeNumeric)
                                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                                    Text(sp.spreadBps.map { MacroFormat.signedDelta($0, unit: "bps") } ?? "—")
                                        .font(DesignTokens.Typography.rowValue)
                                        .foregroundStyle(sp.isInverted ? DesignTokens.Colors.financialDown : DesignTokens.Colors.textPrimary)
                                }
                                Spacer(minLength: 2)
                                if let d5 = sp.delta5dBps, d5.isFinite {
                                    VStack(alignment: .trailing, spacing: 1) {
                                        HStack(spacing: 3) {
                                            Text("5D")
                                                .font(DesignTokens.Typography.micro)
                                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                                            Image(systemName: "chevron.right")
                                                .font(.system(size: 8, weight: .bold))
                                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                                                .accessibilityHidden(true)
                                        }
                                        Text(MacroFormat.signedDelta(d5, unit: "bps"))
                                            .font(DesignTokens.Typography.microNumeric)
                                            .foregroundStyle(d5 >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                                    }
                                } else {
                                    Image(systemName: "chevron.right")
                                        .font(DesignTokens.Typography.micro)
                                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                                        .accessibilityHidden(true)
                                }
                            }
                            .padding(.horizontal, 11)
                            .padding(.vertical, 9)
                            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                            .background(DesignTokens.Colors.elevated.opacity(0.65), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("查看 \(sp.pair) 历史走势")
                    }
                }
            }

            if let whatItMeans = curve.whatItMeansZh, !whatItMeans.isEmpty {
                DisclosureGroup(isExpanded: $isCurveDetailExpanded) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(whatItMeans)
                            .font(DesignTokens.Typography.bodyCompact)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .lineSpacing(3)
                        if let impact = curve.portfolioImpactZh, !impact.isEmpty {
                            Text(impact)
                                .font(DesignTokens.Typography.bodyCompact)
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                                .lineSpacing(3)
                                .padding(10)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(DesignTokens.Colors.elevated.opacity(0.6), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        }
                    }
                    .padding(.top, 6)
                } label: {
                    Text(isCurveDetailExpanded ? "收起曲线解读" : "查看曲线解读与组合建议")
                        .font(DesignTokens.Typography.metaEmphasis)
                        .foregroundStyle(DesignTokens.Colors.techBlue)
                        .frame(minHeight: 44, alignment: .leading)
                }
                .tint(DesignTokens.Colors.techBlue)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface()
    }

    // MARK: - 活跃监控信号

    private func activeSignalsSection(_ signals: [MacroStageSignalDTO]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("活跃监控信号")
                    .font(DesignTokens.Typography.sectionTitle)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Text("\(signals.count)")
                    .font(DesignTokens.Typography.badgeNumeric)
                    .foregroundStyle(DesignTokens.Colors.financialDown)
                    .padding(.horizontal, 6.5)
                    .padding(.vertical, 2)
                    .background(DesignTokens.Colors.financialDown.opacity(0.14), in: Capsule())
                Spacer()
            }

            ForEach(signals) { sig in
                signalCard(sig)
            }
        }
    }

    private func signalCard(_ sig: MacroStageSignalDTO) -> some View {
        let isExpanded = expandedSignalIDs.contains(sig.id)
        let badge = severityPresentation(sig.severity)
        let hasDetails = (sig.whatItMeansZh?.isEmpty == false) || (sig.portfolioImpactZh?.isEmpty == false)

        return VStack(alignment: .leading, spacing: 9) {
            HStack(alignment: .top, spacing: 8) {
                Text(badge.label)
                    .font(DesignTokens.Typography.badge)
                    .foregroundStyle(badge.color)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(badge.color.opacity(0.14), in: Capsule())
                    .fixedSize()

                Text(sig.titleZh)
                    .font(DesignTokens.Typography.rowTitleStrong)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)

                Spacer(minLength: 4)
            }

            Text(sig.summaryZh)
                .font(DesignTokens.Typography.bodyCompactNumeric)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .lineSpacing(3)

            if let metrics = sig.metrics, !metrics.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(metrics, id: \.labelEn) { metric in
                            let chip = HStack(spacing: 5) {
                                Text(metric.labelZh)
                                    .font(DesignTokens.Typography.micro)
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                                Text(metric.value)
                                    .font(DesignTokens.Typography.badgeNumeric)
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                            }
                            .padding(.horizontal, 9)
                            .padding(.vertical, 5)
                            .background(DesignTokens.Colors.elevated, in: Capsule())

                            if let sid = metric.seriesId, !sid.isEmpty {
                                Button {
                                    DesignTokens.selectionTick()
                                    inspectSeries = (id: sid, title: metric.labelZh)
                                } label: {
                                    chip
                                        .frame(minHeight: 44)
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            } else {
                                chip
                            }
                        }
                    }
                }
            }

            if hasDetails {
                if isExpanded {
                    VStack(alignment: .leading, spacing: 8) {
                        Divider().overlay(DesignTokens.Colors.hairline)
                        if let meaning = sig.whatItMeansZh, !meaning.isEmpty {
                            Text(meaning)
                                .font(DesignTokens.Typography.bodyCompact)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .lineSpacing(3)
                        }
                        if let impact = sig.portfolioImpactZh, !impact.isEmpty {
                            HStack(alignment: .top, spacing: 6) {
                                Image(systemName: "briefcase.fill")
                                    .font(DesignTokens.Typography.badge)
                                    .foregroundStyle(DesignTokens.Colors.techCyan)
                                    .padding(.top, 2)
                                Text(impact)
                                    .font(DesignTokens.Typography.bodyCompact)
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                                    .lineSpacing(3)
                            }
                            .padding(10)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(DesignTokens.Colors.elevated.opacity(0.6), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        }

                        Button {
                            let attachments: [UserChatAttachmentDTO] = store.agentHasPortfolioAccess
                                ? [
                                    .init(kind: "macro_monitor", ticker: nil, label: "当前宏观市场状态"),
                                    .init(kind: "portfolio_snapshot", ticker: nil, label: "当前持仓快照")
                                ]
                                : [.init(kind: "macro_monitor", ticker: nil, label: "当前宏观市场状态")]
                            store.askAgent(
                                prompt: "请帮我分析宏观信号「\(sig.titleZh)」对市场风格与我组合的具体传导路径和应对建议。",
                                attachments: attachments
                            )
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "sparkles")
                                    .font(DesignTokens.Typography.badge)
                                Text("让 Spontra 分析对我组合的影响")
                                    .font(DesignTokens.Typography.metaEmphasis)
                                Spacer()
                                Image(systemName: "arrow.up.right")
                                    .font(DesignTokens.Typography.badge)
                            }
                            .foregroundStyle(DesignTokens.Colors.techBlue)
                            .padding(.horizontal, 10)
                            .frame(minHeight: 44)
                            .background(DesignTokens.Colors.techBlue.opacity(0.09), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        }
                        .buttonStyle(LiquidGlassPressStyle())
                    }
                }

                Button {
                    DesignTokens.selectionTick()
                    withAnimation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion)) {
                        if isExpanded {
                            expandedSignalIDs.remove(sig.id)
                        } else {
                            expandedSignalIDs.insert(sig.id)
                        }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text(isExpanded ? "收起解读" : "查看解读与组合影响")
                            .font(DesignTokens.Typography.metaEmphasis)
                        Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
                            .font(DesignTokens.Typography.badge)
                    }
                    .foregroundStyle(DesignTokens.Colors.techBlue)
                    .frame(minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface(stroke: badge.color.opacity(0.28), radius: DesignTokens.Layout.subCardRadius)
    }

    // MARK: - 核心指标目录（支持搜索与支柱筛选）

    private func indicatorsSection(_ allSeries: [MacroStageSeriesSummaryDTO]) -> some View {
        let trimmedQuery = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        let filtered = allSeries.filter { row in
            if selectedPillar != "all", row.pillar != selectedPillar { return false }
            if !trimmedQuery.isEmpty {
                let matchesTitle = row.titleZh.localizedCaseInsensitiveContains(trimmedQuery)
                let matchesSource = row.sourceName.localizedCaseInsensitiveContains(trimmedQuery)
                let matchesId = row.seriesId.localizedCaseInsensitiveContains(trimmedQuery)
                return matchesTitle || matchesSource || matchesId
            }
            return true
        }
        let isFiltering = selectedPillar != "all" || !trimmedQuery.isEmpty
        let displayed = (showAllSeries || isFiltering) ? filtered : Array(filtered.prefix(24))

        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("核心指标（\(filtered.count)）")
                    .font(DesignTokens.Typography.sectionTitle)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Spacer()
                if isFiltering {
                    Button("重置筛选") {
                        DesignTokens.selectionTick()
                        selectedPillar = "all"
                        searchQuery = ""
                    }
                    .font(DesignTokens.Typography.metaEmphasis)
                    .foregroundStyle(DesignTokens.Colors.techBlue)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
            }

            // 指标内联搜索栏
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .font(DesignTokens.Typography.bodyCompactEmphasis)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .accessibilityHidden(true)

                TextField("搜索宏观指标或数据源…", text: $searchQuery)
                    .font(DesignTokens.Typography.reportBody)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled(true)

                if !searchQuery.isEmpty {
                    Button {
                        searchQuery = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(DesignTokens.Typography.rowTitle)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .padding(.trailing, -8)
                    .accessibilityLabel("清空指标搜索")
                }
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 44)
            .cardSurface(fill: DesignTokens.Colors.card, radius: 12)

            // 支柱快捷筛选条
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    pillarFilterChip(id: "all", label: "全部", count: allSeries.count)
                    ForEach(Self.pillarOrder, id: \.id) { pillar in
                        let count = allSeries.count { $0.pillar == pillar.id }
                        if count > 0 {
                            pillarFilterChip(id: pillar.id, label: pillar.label, count: count)
                        }
                    }
                }
            }
            .scrollClipDisabled()

            if displayed.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text("没有匹配的宏观指标")
                        .font(DesignTokens.Typography.cardTitle)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                    Text("试试更换关键词，或切换回全部支柱查看。")
                        .font(DesignTokens.Typography.bodyCompact)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .cardSurface(radius: DesignTokens.Layout.subCardRadius)
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(displayed.enumerated()), id: \.element.id) { idx, row in
                        indicatorRow(row)
                        if idx < displayed.count - 1 {
                            Divider().overlay(DesignTokens.Colors.hairline).padding(.leading, 14)
                        }
                    }
                }
                .cardSurface(radius: DesignTokens.Layout.subCardRadius)

                if !showAllSeries && !isFiltering && filtered.count > displayed.count {
                    Button {
                        DesignTokens.selectionTick()
                        withAnimation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion)) {
                            showAllSeries = true
                        }
                    } label: {
                        HStack(spacing: 6) {
                            Text("展开其余 \(filtered.count - displayed.count) 项指标")
                                .font(DesignTokens.Typography.ctaLabel)
                            Image(systemName: "chevron.down")
                                .font(DesignTokens.Typography.metaEmphasis)
                        }
                        .foregroundStyle(DesignTokens.Colors.techBlue)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .cardSurface(radius: DesignTokens.Layout.subCardRadius)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private func pillarFilterChip(id: String, label: String, count: Int) -> some View {
        let active = selectedPillar == id
        return Button {
            DesignTokens.selectionTick()
            withAnimation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion)) {
                selectedPillar = id
            }
        } label: {
            HStack(spacing: 4) {
                Text(label)
                    .font(active ? DesignTokens.Typography.pillLabelSelected : DesignTokens.Typography.pillLabel)
                Text("\(count)")
                    .font(DesignTokens.Typography.microNumeric)
                    .opacity(active ? 0.85 : 0.65)
            }
            .foregroundStyle(active ? .white : DesignTokens.Colors.textSecondary)
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .background(
                active ? DesignTokens.Colors.techBlue : DesignTokens.Colors.elevated,
                in: Capsule()
            )
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(active ? .isSelected : [])
    }

    private func indicatorRow(_ row: MacroStageSeriesSummaryDTO) -> some View {
        let isExtreme = (row.zScore3y.map { abs($0) >= 1.5 } ?? false)
            || (row.pctRank3y.map { $0 >= 88 || $0 <= 12 } ?? false)

        return Button {
            DesignTokens.selectionTick()
            inspectSeries = (id: row.seriesId, title: row.titleZh)
        } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(row.titleZh)
                        .font(DesignTokens.Typography.rowTitle)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .lineLimit(1)

                    HStack(spacing: 6) {
                        Text("\(row.sourceName) · \(row.latestDate ?? "--")")
                            .font(DesignTokens.Typography.microNumeric)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                            .lineLimit(1)

                        if isExtreme, let pct = row.pctRank3y {
                            Text("3Y \(Int(pct.rounded()))% 分位")
                                .font(DesignTokens.Typography.badgeNumeric)
                                .foregroundStyle(DesignTokens.Colors.financialShift)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1.5)
                                .background(DesignTokens.Colors.financialShift.opacity(0.14), in: Capsule())
                                .fixedSize()
                        }
                    }
                }

                Spacer(minLength: 6)

                VStack(alignment: .trailing, spacing: 2) {
                    Text(MacroFormat.metric(row.latestValue, unit: row.unit))
                        .font(DesignTokens.Typography.rowValue)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .fixedSize()
                    if let delta = row.deltaAbs, delta.isFinite {
                        Text(MacroFormat.signedDelta(delta, unit: row.unit))
                            .font(DesignTokens.Typography.microNumeric)
                            .foregroundStyle(
                                delta > 0 ? DesignTokens.Colors.financialUp :
                                    delta < 0 ? DesignTokens.Colors.financialDown : DesignTokens.Colors.textTertiary
                            )
                            .fixedSize()
                    }
                }

                Image(systemName: "chevron.right")
                    .font(DesignTokens.Typography.badge)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 11)
            .frame(minHeight: 54)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint("查看\(row.titleZh)历史曲线与分位数")
    }

    // MARK: - 语义映射

    private func regimeLabel(_ raw: String?) -> String {
        switch raw {
        case "goldilocks": "金发姑娘"
        case "reflation": "再通胀"
        case "stagflation": "滞胀压力"
        case "deflation": "通缩风险"
        case "recession_risk": "衰退防御"
        case "neutral_transition": "中性换挡"
        default: "宏观数据监控"
        }
    }

    private func regimeTint(_ raw: String?) -> Color {
        switch raw {
        case "goldilocks": DesignTokens.Colors.financialUp
        case "reflation", "neutral_transition": DesignTokens.Colors.financialShift
        case "stagflation", "recession_risk", "deflation": DesignTokens.Colors.financialDown
        default: DesignTokens.Colors.techBlue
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

    private func liquidityTint(_ raw: String) -> Color {
        switch raw {
        case "risk_on_easing", "ample", "abundant": DesignTokens.Colors.financialUp
        case "tightening_fragile", "tightening", "tight": DesignTokens.Colors.financialShift
        case "deleveraging_stress", "stressed": DesignTokens.Colors.financialDown
        default: DesignTokens.Colors.techBlue
        }
    }

    private func stanceColor(_ stance: String) -> Color {
        switch stance {
        case "supportive": DesignTokens.Colors.financialUp
        case "headwind": DesignTokens.Colors.financialDown
        default: DesignTokens.Colors.textSecondary
        }
    }

    private func curveStatusLabel(_ raw: String) -> String {
        switch raw {
        case "normal": "曲线正常"
        case "flat": "趋平临界"
        case "inverted_partial": "局部倒挂"
        case "inverted_broad": "全面倒挂"
        case "deeply_inverted": "深度倒挂"
        case "bull_steepening_uninvert": "牛陡解倒挂"
        default: raw
        }
    }

    private func severityPresentation(_ raw: String) -> (label: String, color: Color) {
        switch raw.lowercased() {
        case "critical", "high": ("严重预警", DesignTokens.Colors.financialDown)
        case "alert", "warning", "medium": ("高度关注", DesignTokens.Colors.financialShift)
        case "watch": ("持续观察", DesignTokens.Colors.techBlue)
        default: ("动态", DesignTokens.Colors.textSecondary)
        }
    }
}
