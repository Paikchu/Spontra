import SwiftUI

struct PortfolioStageView: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var holdingsFilter: PortfolioHoldingsFilter = .all
    @State private var selectedAccountId: String = "all"

    var body: some View {
        ScrollViewReader { scrollProxy in
            ScrollView(showsIndicators: false) {
                VStack(alignment: .leading, spacing: 16) {
                    if let previewDashboard = store.displayPortfolioDashboard, store.isPortfolioPreviewActive {
                        dashboardContent(previewDashboard)
                    } else if !store.account.isSignedIn {
                        signInPromptSection
                    } else if store.isLoadingPortfolio && store.portfolioDashboard == nil {
                        StageSkeletonList(rowCount: 6)
                    } else if let error = store.portfolioError, store.portfolioDashboard == nil {
                        errorEmptySection(error)
                    } else if let dashboard = store.portfolioDashboard {
                        dashboardContent(dashboard)
                    } else {
                        idleEmptySection
                    }
                }
                .frame(maxWidth: DesignTokens.Layout.readingWidth, alignment: .leading)
                .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
                .frame(maxWidth: .infinity)
                .padding(.top, DesignTokens.Layout.topSafeClearance + 4)
                .padding(.bottom, DesignTokens.Layout.bottomSafeClearance + 16)
            }
            .background(DesignTokens.Colors.canvas.ignoresSafeArea())
            .refreshable {
                await store.loadPortfolio(force: true)
            }
            .task {
                if !store.isPortfolioPreviewActive, store.account.isSignedIn {
                    await store.loadPortfolio(force: false)
                }
            }
            #if DEBUG
            .onAppear {
                if ProcessInfo.processInfo.arguments.contains("-portfolioScrollRisk") {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                        scrollProxy.scrollTo("portfolio-liquidity-anchor", anchor: .bottom)
                    }
                }
            }
            #endif
        }
    }

    // MARK: - Minimalist Empty & Auth States (Pure Open Canvas)

    private var signInPromptSection: some View {
        VStack(alignment: .leading, spacing: 16) {
            Image(systemName: "lock.shield")
                .font(.title2.weight(.semibold))
                .foregroundStyle(DesignTokens.Colors.techBlue)
                .accessibilityHidden(true)

            Text("登录后同步只读风控快照")
                .font(DesignTokens.Typography.reportHeading1)
                .foregroundStyle(DesignTokens.Colors.textPrimary)

            Button {
                DesignTokens.lightImpact()
                store.companyLookupSheet = .profile
            } label: {
                Text("前往登录")
                    .font(DesignTokens.Typography.ctaLabel)
                    .foregroundStyle(.white)
                    .padding(.horizontal, 20)
                    .frame(minHeight: 44)
                    .background(DesignTokens.Colors.techBlue, in: Capsule())
            }
            .buttonStyle(LiquidGlassPressStyle())
        }
        .padding(.top, 28)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func errorEmptySection(_ message: String) -> some View {
        ContentUnavailableView {
            Label("风控快照同步失败", systemImage: "exclamationmark.triangle")
        } description: {
            Text(message)
        } actions: {
            Button("重试") {
                Task { await store.loadPortfolio(force: true) }
            }
            .buttonStyle(.borderedProminent)
            .tint(DesignTokens.Colors.techBlue)
        }
        .padding(.top, 36)
    }

    private var idleEmptySection: some View {
        ContentUnavailableView {
            Label("暂无组合风控快照", systemImage: "shield.lefthalf.filled")
        } actions: {
            Button("同步持仓") {
                Task { await store.loadPortfolio(force: true) }
            }
            .buttonStyle(.borderedProminent)
            .tint(DesignTokens.Colors.techBlue)
        }
        .padding(.top, 36)
    }

    private var unconfiguredSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label("未启用券商只读同步", systemImage: "key.horizontal")
                .font(DesignTokens.Typography.reportHeading2)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
            Text("完成授权配置后下拉即可刷新。")
                .font(DesignTokens.Typography.bodyCompact)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
        }
        .padding(.top, 24)
    }

    // MARK: - Risk-First Pure-Canvas Hierarchy

    @ViewBuilder
    private func dashboardContent(_ dashboard: PortfolioDashboardDTO) -> some View {
        if !dashboard.configured {
            unconfiguredSection
        } else {
            compactStatusChips(dashboard)

            if dashboard.accounts.isEmpty {
                emptyAccountsSyncSection(dashboard)
            } else {
                let resolvedAccountId = dashboard.accounts.contains(where: { $0.accountId == selectedAccountId })
                    ? selectedAccountId
                    : "all"

                // 1. HOT ZONE: Net Equity + Notional Exposure Hero & Cropped Quantitative Risk / Stress Block
                riskHeroAndStressSection(dashboard)

                // 2. STRUCTURE ZONE: Leaderless 56-Tick Asset Spectrum (ETF / 个股 / 现金 / 期权)
                if let snapshot = dashboard.snapshot {
                    let buckets = PortfolioHoldingsMetrics.allocationBuckets(
                        snapshot: snapshot,
                        excludedStockTickers: store.nonIndividualStockTickersInPortfolio
                    )
                    .sorted { $0.weightPct > $1.weightPct }

                    if !buckets.isEmpty {
                        Divider().overlay(DesignTokens.Colors.hairline)
                        cardlessAllocationSpectrum(buckets: buckets, baseCurrency: dashboard.baseCurrency)
                    }
                }

                // 3. LOOKTHROUGH ZONE: Underlying Potential Risk Penetration Ledger (Dual-Layer Notional Bars)
                if let snapshot = dashboard.snapshot {
                    riskLookthroughLedgerSection(
                        snapshot: snapshot,
                        dashboard: dashboard,
                        activeAccountId: resolvedAccountId
                    )
                }

                // 4. LIQUIDITY ZONE: Minimalist Margin Debt & Cash Cushion Accounts
                if !dashboard.accounts.isEmpty {
                    liquidityAccountsSection(dashboard: dashboard, activeAccountId: resolvedAccountId)
                        .id("portfolio-liquidity-anchor")
                }
            }
        }
    }

    // MARK: - Compact Status Chips

    @ViewBuilder
    private func compactStatusChips(_ dashboard: PortfolioDashboardDTO) -> some View {
        let broken = dashboard.connections.filter(\.disabled)
        let stale = dashboard.accounts.filter(\.isStale)
        let hasAlerts = store.portfolioError != nil
            || !broken.isEmpty
            || !dashboard.partialFailures.isEmpty
            || (!dashboard.accounts.isEmpty && !stale.isEmpty)

        if hasAlerts {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    if let error = store.portfolioError {
                        statusChip(icon: "exclamationmark.triangle.fill", text: error, tint: DesignTokens.Colors.financialDown)
                    }
                    if !broken.isEmpty {
                        statusChip(
                            icon: "link.badge.plus",
                            text: "\(broken.map(\.brokerageName).joined(separator: "、")) 已断开",
                            tint: DesignTokens.Colors.financialShift
                        )
                    }
                    ForEach(Array(dashboard.partialFailures.enumerated()), id: \.offset) { _, failure in
                        statusChip(
                            icon: "exclamationmark.circle.fill",
                            text: "\(failure.accountName ?? Self.scopeLabel(failure.scope))受限",
                            tint: DesignTokens.Colors.financialShift
                        )
                    }
                    if !dashboard.accounts.isEmpty, !stale.isEmpty {
                        statusChip(
                            icon: "clock",
                            text: ">24h 快照",
                            tint: DesignTokens.Colors.textSecondary
                        )
                    }
                }
            }
            .scrollClipDisabled()
        }
    }

    private func statusChip(icon: String, text: String, tint: Color) -> some View {
        HStack(spacing: 5) {
            Image(systemName: icon)
                .font(DesignTokens.Typography.badge)
            Text(text)
                .font(DesignTokens.Typography.metaEmphasis)
                .lineLimit(1)
        }
        .foregroundStyle(tint)
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(tint.opacity(0.11), in: Capsule())
        .accessibilityElement(children: .combine)
    }

    // MARK: - Waiting for Initial Broker Sync (Open Canvas)

    private func emptyAccountsSyncSection(_ dashboard: PortfolioDashboardDTO) -> some View {
        let activeConnections = dashboard.connections.filter { !$0.disabled }
        let hasConnections = !dashboard.connections.isEmpty
        let hasActiveConnection = !activeConnections.isEmpty

        let headline: String = if hasActiveConnection {
            "等待券商首次持仓同步"
        } else if hasConnections {
            "券商连接已停用"
        } else {
            "尚未绑定券商连接"
        }
        let statusTint: Color = hasActiveConnection
            ? DesignTokens.Colors.techCyan
            : (hasConnections ? DesignTokens.Colors.financialShift : DesignTokens.Colors.textSecondary)

        return VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 8) {
                Circle()
                    .fill(statusTint)
                    .frame(width: 8, height: 8)
                Text(headline)
                    .font(DesignTokens.Typography.reportHeading1)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
            }

            if !dashboard.connections.isEmpty {
                VStack(spacing: 0) {
                    Divider().overlay(DesignTokens.Colors.hairline)
                    ForEach(Array(dashboard.connections.enumerated()), id: \.element.id) { index, conn in
                        let (label, color): (String, Color) = if conn.disabled {
                            ("已停用", DesignTokens.Colors.financialShift)
                        } else if conn.accountsCount == 0 {
                            ("同步中", DesignTokens.Colors.techCyan)
                        } else {
                            ("\(conn.accountsCount)", DesignTokens.Colors.financialUp)
                        }

                        HStack(spacing: 10) {
                            Image(systemName: conn.disabled ? "exclamationmark.shield" : "checkmark.shield.fill")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(color)
                                .accessibilityHidden(true)

                            Text(conn.brokerageName)
                                .font(DesignTokens.Typography.rowTitleStrong)
                                .foregroundStyle(DesignTokens.Colors.textPrimary)

                            Spacer()

                            Text(label)
                                .font(DesignTokens.Typography.metaEmphasis)
                                .foregroundStyle(color)
                        }
                        .padding(.vertical, 12)
                        .accessibilityElement(children: .combine)

                        if index < dashboard.connections.count - 1 {
                            Divider().overlay(DesignTokens.Colors.hairline).padding(.leading, 28)
                        }
                    }
                    Divider().overlay(DesignTokens.Colors.hairline)
                }
            }

            HStack(spacing: 12) {
                Button {
                    DesignTokens.selectionTick()
                    Task { await store.loadPortfolio(force: true) }
                } label: {
                    HStack(spacing: 6) {
                        if store.isLoadingPortfolio {
                            ProgressView().controlSize(.small).tint(.white)
                        } else {
                            Image(systemName: "arrow.clockwise")
                                .font(DesignTokens.Typography.ctaLabel)
                        }
                        Text(store.isLoadingPortfolio ? "检查中" : "检查同步")
                            .font(DesignTokens.Typography.ctaLabel)
                    }
                    .foregroundStyle(.white)
                    .padding(.horizontal, 18)
                    .frame(minHeight: 44)
                    .background(
                        DesignTokens.Colors.techBlue.opacity(store.isLoadingPortfolio ? 0.72 : 1.0),
                        in: Capsule()
                    )
                }
                .buttonStyle(LiquidGlassPressStyle())
                .disabled(store.isLoadingPortfolio)

                Text(FinanceFormat.monthDayTime(dashboard.retrievedAt))
                    .font(DesignTokens.Typography.microNumeric)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
            }
        }
        .padding(.top, 12)
    }

    // MARK: - 1. Risk-First Hero + Cropped Quantitative Risk & Stress Block

    private func riskHeroAndStressSection(_ dashboard: PortfolioDashboardDTO) -> some View {
        let snapshot = dashboard.snapshot
        let exposure = snapshot?.exposure
        let margin = snapshot?.margin
        let stressTests = snapshot?.stressTests ?? []
        let base = dashboard.baseCurrency
        let notional = snapshot.map { PortfolioHoldingsMetrics.portfolioNotionalSummary(snapshot: $0) }
        let hasSyncError = !(dashboard.cache?.lastSyncError?.trimmedNonEmpty.isNil ?? true)

        return VStack(alignment: .leading, spacing: 14) {
            // Clean Paired Hero Row: Net Equity Anchor Left + Unified Penetrated Notional Readout Right
            AdaptiveRow(spacing: 12, verticalSpacing: 6, horizontalAlignment: .center) {
                HStack(alignment: .firstTextBaseline, spacing: 7) {
                    Text(FinanceFormat.currency(exposure?.netEquity, code: base))
                        .heroMetricStyle(size: 34, tracking: -1.0)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                        .minimumScaleFactor(0.70)
                        .contentTransition(.numericText(value: exposure?.netEquity ?? 0))

                    if store.isRefreshingPortfolioInBackground || store.isLoadingPortfolio {
                        ProgressView().controlSize(.mini)
                    } else if hasSyncError {
                        Circle()
                            .fill(DesignTokens.Colors.financialShift)
                            .frame(width: 6, height: 6)
                            .accessibilityHidden(true)
                    }
                }
                .accessibilityElement(children: .combine)
                .accessibilityLabel("净资产基准 \(FinanceFormat.currency(exposure?.netEquity, code: base))")

                if !typeSize.isAccessibilitySize {
                    Spacer(minLength: 8)
                }

                if let notional {
                    let ratioText = String(format: "%.2fx", notional.grossNotionalRatio)
                    let grossText = FinanceFormat.compactMoney(notional.grossNotionalBase, currency: base, compactThousands: true)
                    let dotColor: Color = if notional.grossNotionalRatio >= 1.85 {
                        DesignTokens.Colors.financialDown
                    } else if notional.grossNotionalRatio >= 1.20 || notional.hasOptionOverlay {
                        DesignTokens.Colors.financialShift
                    } else {
                        DesignTokens.Colors.financialUp
                    }
                    let titleText = notional.hasOptionOverlay ? "穿透敞口" : "总敞口"

                    VStack(alignment: typeSize.isAccessibilitySize ? .leading : .trailing, spacing: 3) {
                        Text(titleText)
                            .font(DesignTokens.Typography.micro)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                            .lineLimit(1)

                        HStack(spacing: 5) {
                            Circle()
                                .fill(dotColor)
                                .frame(width: 5.5, height: 5.5)
                            Text("\(grossText) · \(ratioText)")
                                .font(DesignTokens.Typography.rowValue)
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                                .lineLimit(1)
                                .minimumScaleFactor(0.8)
                        }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel("\(titleText) \(grossText)，等效倍数 \(ratioText)")
                }
            }

            // Pure Quantitative Risk Strip (No Title Header, No Extra Prose)
            if exposure != nil || margin != nil {
                openRiskMetricsStrip(
                    exposure: exposure,
                    margin: margin,
                    baseCurrency: base
                )
            }

            // Bidirectional Zero-Axis Stress Bars
            if !stressTests.isEmpty {
                bidirectionalStressBars(
                    stressTests: stressTests,
                    baseCurrency: base
                )
            }
        }
    }

    private func openRiskMetricsStrip(
        exposure: PortfolioExposureDTO?,
        margin: PortfolioMarginDTO?,
        baseCurrency: String
    ) -> some View {
        var cols: [(label: String, value: String, dot: Color?)] = []
        if let margin {
            cols.append(("杠杆", String(format: "%.2fx", margin.leverageRatio), marginStatusColor(margin.status)))
        }
        if let beta = exposure?.factorExposures["portfolio_beta"], beta.isFinite {
            cols.append(("Beta", String(format: "%.2f", beta), nil))
        }
        if let exposure {
            cols.append((
                "Top1 / 5",
                String(format: "%.0f%% / %.0f%%", exposure.top1WeightPct, exposure.top5WeightPct),
                exposure.top1WeightPct >= 30 ? DesignTokens.Colors.financialShift : nil
            ))
        }
        if let margin {
            cols.append(("安全边际", FinanceFormat.compactMoney(margin.excessLiquidity, currency: baseCurrency, compactThousands: true), nil))
        } else if let exposure {
            cols.append(("总敞口", FinanceFormat.compactMoney(exposure.grossExposure, currency: baseCurrency, compactThousands: true), nil))
        }

        return HStack(alignment: .top, spacing: 0) {
            ForEach(Array(cols.prefix(4).enumerated()), id: \.element.label) { index, col in
                VStack(alignment: .leading, spacing: 3) {
                    Text(col.label)
                        .font(DesignTokens.Typography.micro)
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                        .lineLimit(1)

                    HStack(spacing: 4) {
                        if let dot = col.dot {
                            Circle()
                                .fill(dot)
                                .frame(width: 5.5, height: 5.5)
                        }
                        Text(col.value)
                            .font(DesignTokens.Typography.rowValue)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .lineLimit(1)
                            .minimumScaleFactor(0.75)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                if index < min(cols.count, 4) - 1 {
                    Rectangle()
                        .fill(DesignTokens.Colors.hairline)
                        .frame(width: 1, height: 28)
                        .padding(.horizontal, 8)
                        .accessibilityHidden(true)
                }
            }
        }
    }

    private func bidirectionalStressBars(
        stressTests: [PortfolioStressTestDTO],
        baseCurrency: String
    ) -> some View {
        let maxAbs = max(stressTests.map { abs($0.estimatedDrawdownPct) }.max() ?? 1, 1)
        let hasPositive = stressTests.contains { $0.estimatedDrawdownPct > 0 }

        return VStack(spacing: 9) {
            ForEach(stressTests) { item in
                let val = item.estimatedDrawdownPct
                let isPos = val >= 0
                let tone = isPos ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown
                let ratio = min(max(abs(val) / maxAbs, 0.06), 1.0)

                HStack(spacing: 10) {
                    Text(compactScenarioLabel(for: item))
                        .font(DesignTokens.Typography.metaNumeric)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .frame(width: 84, alignment: .leading)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)

                    GeometryReader { geo in
                        let w = geo.size.width
                        let zeroX = hasPositive ? w * 0.62 : max(0, w - 1)
                        let negSpan = zeroX
                        let posSpan = max(0, w - zeroX)

                        ZStack(alignment: .leading) {
                            Capsule()
                                .fill(DesignTokens.Colors.hairline)
                                .frame(height: 2.5)

                            if isPos {
                                Capsule()
                                    .fill(tone.opacity(0.88))
                                    .frame(width: max(4, posSpan * ratio), height: 3.5)
                                    .offset(x: zeroX)
                            } else {
                                let barW = max(4, negSpan * ratio)
                                Capsule()
                                    .fill(tone.opacity(0.88))
                                    .frame(width: barW, height: 3.5)
                                    .offset(x: max(0, zeroX - barW))
                            }

                            Rectangle()
                                .fill(DesignTokens.Colors.textTertiary.opacity(0.55))
                                .frame(width: 1, height: 9)
                                .offset(x: zeroX)
                        }
                        .frame(maxHeight: .infinity, alignment: .center)
                    }
                    .frame(height: 12)
                    .accessibilityHidden(true)

                    HStack(spacing: 6) {
                        Text(String(format: "%+.1f%%", val))
                            .font(DesignTokens.Typography.compactValue)
                            .foregroundStyle(tone)
                            .frame(minWidth: 48, alignment: .trailing)

                        Text(FinanceFormat.compactMoney(item.estimatedPnl, currency: baseCurrency, compactThousands: true))
                            .font(DesignTokens.Typography.microNumeric)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                            .frame(minWidth: 46, alignment: .trailing)
                    }
                    .fixedSize()
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    private func compactScenarioLabel(for item: PortfolioStressTestDTO) -> String {
        switch item.scenarioId {
        case "market_pullback_15": return "大盘 −15%"
        case "growth_tech_25": return "成长 −25%"
        case "systemic_crash_30": return "流动性 −30%"
        case "rates_up_vol_spike": return "利率 +100bp"
        case "yield_curve_inversion_recession": return "倒挂衰退"
        case "credit_spread_widening_repricing": return "信用利差"
        default:
            return item.label
                .replacingOccurrences(of: "标普急跌 ", with: "标普 ")
                .replacingOccurrences(of: "深度回撤 ", with: "深跌 ")
                .replacingOccurrences(of: "风险偏好回升 ", with: "回升 ")
        }
    }

    // MARK: - 2. Leaderless 56-Tick Asset Structure Spectrum

    @ViewBuilder
    private func cardlessAllocationSpectrum(
        buckets: [PortfolioAllocationBucket],
        baseCurrency: String
    ) -> some View {
        if typeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(buckets) { bucket in
                    let targetFilter = filterForBucket(bucket.kind)
                    let isSelected = targetFilter != nil && holdingsFilter == targetFilter
                    let accent = allocationColor(for: bucket.kind)
                    Button {
                        handleBucketTap(targetFilter: targetFilter, isSelected: isSelected)
                    } label: {
                        HStack {
                            Circle().fill(accent).frame(width: 7, height: 7)
                            Text(bucket.label).font(DesignTokens.Typography.rowTitleStrong)
                            Spacer()
                            Text(PositionWeightIndicator.format(bucket.weightPct))
                                .font(DesignTokens.Typography.metricValue)
                                .foregroundStyle(isSelected ? accent : DesignTokens.Colors.textPrimary)
                        }
                    }
                    .buttonStyle(.plain)
                }
            }
        } else {
            let count = buckets.count
            let rawShares = buckets.map { max($0.weightPct, 0) }
            let rawTotal = max(rawShares.reduce(0, +), 1)
            let clamped = rawShares.map { max($0 / rawTotal, count >= 4 ? 0.10 : 0.14) }
            let clampedSum = max(clamped.reduce(0, +), 1)
            let normalizedShares = clamped.map { $0 / clampedSum }

            VStack(spacing: 10) {
                GeometryReader { geo in
                    let totalWidth = geo.size.width
                    let groupGap: CGFloat = count > 1 ? 6 : 0
                    let usableW = max(0, totalWidth - groupGap * CGFloat(max(0, count - 1)))
                    let spans = Self.computeSpectrumSpans(
                        shares: normalizedShares,
                        usableWidth: usableW,
                        gap: groupGap
                    )

                    ZStack(alignment: .topLeading) {
                        Canvas { context, _ in
                            let tickW: CGFloat = 2.4
                            let pitch: CGFloat = 5.2

                            for (idx, bucket) in buckets.enumerated() {
                                let span = spans[idx]
                                let targetFilter = filterForBucket(bucket.kind)
                                let isSelected = targetFilter != nil && holdingsFilter == targetFilter
                                let isDimmed = holdingsFilter != .all && !isSelected
                                let accent = allocationColor(for: bucket.kind)

                                let spanW = max(tickW, span.end - span.start)
                                let tickCount = max(2, Int((spanW + (pitch - tickW)) / pitch))
                                let actualGridW = CGFloat(tickCount) * tickW + CGFloat(max(0, tickCount - 1)) * (pitch - tickW)
                                let offsetStart = span.start + max(0, (spanW - actualGridW) * 0.5)

                                let barH: CGFloat = isSelected ? 17 : (isDimmed ? 8 : 15)
                                let barY: CGFloat = (18 - barH) * 0.5
                                let tickColor = accent.opacity(isDimmed ? 0.24 : 1.0)

                                for t in 0..<tickCount {
                                    let x = offsetStart + CGFloat(t) * pitch
                                    let rect = CGRect(x: x, y: barY, width: tickW, height: barH)
                                    context.fill(
                                        Path(roundedRect: rect, cornerRadius: tickW * 0.5),
                                        with: .color(tickColor)
                                    )
                                }
                            }
                        }

                        ForEach(Array(buckets.enumerated()), id: \.element.id) { idx, bucket in
                            let span = spans[idx]
                            let targetFilter = filterForBucket(bucket.kind)
                            let isSelected = targetFilter != nil && holdingsFilter == targetFilter
                            Color.clear
                                .frame(width: max(22, span.end - span.start), height: 22)
                                .contentShape(Rectangle())
                                .offset(x: span.start, y: -2)
                                .onTapGesture {
                                    handleBucketTap(targetFilter: targetFilter, isSelected: isSelected)
                                }
                        }
                    }
                }
                .frame(height: 18)
                .accessibilityHidden(true)

                HStack(alignment: .top, spacing: 0) {
                    ForEach(buckets) { bucket in
                        let targetFilter = filterForBucket(bucket.kind)
                        let isSelected = targetFilter != nil && holdingsFilter == targetFilter
                        let isDimmed = holdingsFilter != .all && !isSelected
                        let accent = allocationColor(for: bucket.kind)
                        let pctString = PositionWeightIndicator.format(bucket.weightPct)
                        let amountString = FinanceFormat.compactMoney(bucket.baseAmount, currency: baseCurrency, compactThousands: true)

                        Button {
                            handleBucketTap(targetFilter: targetFilter, isSelected: isSelected)
                        } label: {
                            VStack(spacing: 2.5) {
                                HStack(spacing: 4) {
                                    Circle()
                                        .fill(accent)
                                        .frame(width: 5.5, height: 5.5)
                                    Text(bucket.label)
                                        .font(isSelected ? DesignTokens.Typography.metaEmphasis : DesignTokens.Typography.meta)
                                        .foregroundStyle(isSelected ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
                                        .lineLimit(1)
                                }

                                Text(pctString)
                                    .scaledFont(size: 21, relativeTo: .title3, weight: .bold, monospacedDigit: true, tracking: -0.6)
                                    .foregroundStyle(isSelected ? accent : DesignTokens.Colors.textPrimary)
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.72)

                                Text(amountString)
                                    .font(DesignTokens.Typography.microNumeric)
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.8)

                                Capsule()
                                    .fill(isSelected ? accent : Color.clear)
                                    .frame(width: 18, height: 2)
                                    .padding(.top, 1)
                            }
                            .opacity(isDimmed ? 0.35 : 1.0)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("\(bucket.label) \(pctString)，\(amountString)")
                        .accessibilityHint(targetFilter != nil ? (isSelected ? "轻点恢复显示全部风险敞口" : "轻点筛选\(bucket.label)风险敞口") : "")
                        .accessibilityAddTraits(isSelected ? .isSelected : [])
                    }
                }
            }
        }
    }

    private static func computeSpectrumSpans(
        shares: [Double],
        usableWidth: CGFloat,
        gap: CGFloat
    ) -> [(start: CGFloat, end: CGFloat)] {
        var cursor: CGFloat = 0
        var result: [(start: CGFloat, end: CGFloat)] = []
        for (idx, share) in shares.enumerated() {
            let w = usableWidth * CGFloat(share)
            let start = cursor
            let end = start + w
            result.append((start: start, end: end))
            cursor = end + (idx < shares.count - 1 ? gap : 0)
        }
        return result
    }

    private func handleBucketTap(targetFilter: PortfolioHoldingsFilter?, isSelected: Bool) {
        if let targetFilter {
            DesignTokens.selectionTick()
            withAnimation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion)) {
                holdingsFilter = isSelected ? .all : targetFilter
            }
        } else if holdingsFilter != .all {
            DesignTokens.selectionTick()
            withAnimation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion)) {
                holdingsFilter = .all
            }
        }
    }

    private func filterForBucket(_ kind: PortfolioAllocationBucket.Kind) -> PortfolioHoldingsFilter? {
        switch kind {
        case .stock: .stock
        case .etf: .etf
        case .option: .option
        case .other, .cash: nil
        }
    }

    private func allocationColor(for kind: PortfolioAllocationBucket.Kind) -> Color {
        switch kind {
        case .stock: DesignTokens.Colors.techBlue
        case .etf: DesignTokens.Colors.techCyan
        case .option: DesignTokens.Colors.financialShift
        case .other: DesignTokens.Colors.chartMaLong
        case .cash: DesignTokens.Colors.financialUp
        }
    }

    // MARK: - 3. Open-Canvas Underlying Risk-Lookthrough Ledger (Dual-Layer Notional Bars)

    private func riskLookthroughLedgerSection(
        snapshot: PortfolioRiskSnapshotDTO,
        dashboard: PortfolioDashboardDTO,
        activeAccountId: String
    ) -> some View {
        let excludedStockTickers = store.nonIndividualStockTickersInPortfolio
        let accountScopedPositions = snapshot.positions.filter { pos in
            activeAccountId == "all" || pos.accountId == activeAccountId
        }
        let companyMap = Dictionary(uniqueKeysWithValues: store.companies.map { ($0.ticker.uppercased(), $0) })
        let items = PortfolioHoldingsMetrics.riskLookthroughItems(
            accountPositions: accountScopedPositions,
            filter: holdingsFilter,
            netEquity: snapshot.exposure.netEquity,
            companiesByTicker: companyMap,
            excludedStockTickers: excludedStockTickers
        )
        let maxScalePct = max(items.map(\.effectiveWeightPct).max() ?? 35.0, 45.0)

        return VStack(spacing: 0) {
            Divider().overlay(DesignTokens.Colors.hairline)

            if snapshot.positions.isEmpty {
                HStack(spacing: 8) {
                    Image(systemName: "shield.slash")
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                    Text("暂无风险敞口头寸")
                        .font(DesignTokens.Typography.bodyCompact)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
                .padding(.vertical, 18)
                .frame(maxWidth: .infinity, alignment: .leading)
            } else if items.isEmpty {
                HStack {
                    Text("当前筛选无风险敞口")
                        .font(DesignTokens.Typography.bodyCompact)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                    Spacer()
                    Button("重置") {
                        DesignTokens.selectionTick()
                        holdingsFilter = .all
                        selectedAccountId = "all"
                    }
                    .font(DesignTokens.Typography.metaEmphasis)
                    .foregroundStyle(DesignTokens.Colors.techBlue)
                }
                .padding(.vertical, 16)
                .frame(maxWidth: .infinity)
            } else {
                ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                    riskLookthroughRow(
                        item,
                        baseCurrency: dashboard.baseCurrency,
                        maxScalePct: maxScalePct
                    )

                    if index < items.count - 1 {
                        Divider()
                            .overlay(DesignTokens.Colors.hairline)
                            .padding(.leading, 46)
                    }
                }
            }

            Divider().overlay(DesignTokens.Colors.hairline)
        }
    }

    private func riskLookthroughRow(
        _ item: PortfolioRiskLookthroughItem,
        baseCurrency: String,
        maxScalePct: Double
    ) -> some View {
        let covered = item.researchLink?.covered == true || store.isCoveredCompany(item.ticker)
        let canOpen = covered || item.isIndividualStock
        let leftSubline = derivativeSubline(for: item, baseCurrency: baseCurrency)
        let rightSubline = derivativeRightNote(for: item, baseCurrency: baseCurrency)

        let rowContent = HStack(alignment: .center, spacing: 10) {
            CompanyLogoView(ticker: item.ticker, size: 36, cornerRadius: 10)

            VStack(alignment: .leading, spacing: 6) {
                AdaptiveRow(spacing: 8, verticalSpacing: 4, horizontalAlignment: .firstTextBaseline) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(item.ticker)
                            .font(DesignTokens.Typography.ticker)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .fixedSize()

                        inlineRiskSignalView(for: item)
                    }

                    if !typeSize.isAccessibilitySize {
                        Spacer(minLength: 4)
                    }

                    Text(FinanceFormat.currency(item.effectiveNotionalBase, code: baseCurrency))
                        .font(DesignTokens.Typography.rowValue)
                        .foregroundStyle(item.hasShortOption ? DesignTokens.Colors.financialDown : DesignTokens.Colors.textPrimary)
                        .fixedSize()
                }

                if leftSubline != nil || rightSubline != nil {
                    AdaptiveRow(spacing: 8, verticalSpacing: 2, horizontalAlignment: .firstTextBaseline) {
                        if let leftSubline {
                            Text(leftSubline)
                                .font(DesignTokens.Typography.metaNumeric)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .lineLimit(1)
                                .minimumScaleFactor(0.8)
                        }

                        if !typeSize.isAccessibilitySize {
                            Spacer(minLength: 4)
                        }

                        if let rightSubline {
                            Text(rightSubline.text)
                                .font(DesignTokens.Typography.metaNumeric)
                                .foregroundStyle(rightSubline.color)
                                .fixedSize()
                        }
                    }
                }

                dualLayerRiskBar(for: item, maxScalePct: maxScalePct)
            }

            Image(systemName: "chevron.right")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(DesignTokens.Colors.textTertiary)
                .opacity(canOpen ? 0.85 : 0)
                .frame(width: 8)
                .accessibilityHidden(true)
        }
        .padding(.vertical, item.hasOptionOverlay ? 11 : 10)
        .contentShape(Rectangle())

        return Group {
            if canOpen {
                Button {
                    DesignTokens.selectionTick()
                    store.selectCompany(item.ticker)
                } label: {
                    rowContent
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .combine)
                .accessibilityHint("查看 \(item.ticker) 估值与风险面详情")
            } else {
                rowContent
                    .accessibilityElement(children: .combine)
            }
        }
        .contextMenu {
            if canOpen {
                Button {
                    store.selectCompany(item.ticker)
                } label: {
                    Label("查看 \(item.ticker) 研究与技术面", systemImage: "chart.xyaxis.line")
                }
            }
            Button {
                store.askAgent(
                    prompt: "请穿透分析我持有的 \(item.ticker)（账面占比 \(PositionWeightIndicator.format(item.bookWeightPct))，穿透名义占比 \(PositionWeightIndicator.format(item.effectiveWeightPct))）的核心潜在风险与极端回撤敞口。",
                    attachments: [
                        .init(kind: "ticker", ticker: item.ticker, label: item.ticker),
                        .init(kind: "portfolio_snapshot", ticker: nil, label: "当前持仓快照")
                    ]
                )
            } label: {
                Label("穿透诊断 \(item.ticker) 潜在风险", systemImage: "shield.lefthalf.filled")
            }
            Button {
                store.askAgent(
                    prompt: "如果我将 \(item.ticker) 的等效风险敞口从 \(PositionWeightIndicator.format(item.effectiveWeightPct)) 降至 25% 以内，请做一次只读调仓压测。",
                    attachments: [
                        .init(kind: "ticker", ticker: item.ticker, label: item.ticker),
                        .init(kind: "rebalance_request", ticker: nil, label: "调仓压测推演")
                    ]
                )
            } label: {
                Label("推演 \(item.ticker) 降敞口压测", systemImage: "slider.horizontal.3")
            }
        }
    }

    @ViewBuilder
    private func inlineRiskSignalView(for item: PortfolioRiskLookthroughItem) -> some View {
        let multiLegLabel = item.optionLegsCount > 1 ? "\(item.optionLegsCount)笔期权" : nil
        if item.hasShortOption {
            let contract = multiLegLabel ?? (item.primaryOptionContract ?? "期权")
            Text("\(contract) 卖方")
                .font(DesignTokens.Typography.compactValue)
                .foregroundStyle(DesignTokens.Colors.financialDown)
                .fixedSize()
        } else if item.hasEquityAndOptionStack {
            let contract = multiLegLabel ?? (item.primaryOptionContract ?? "期权")
            Text("+\(contract)")
                .font(DesignTokens.Typography.compactValue)
                .foregroundStyle(DesignTokens.Colors.financialShift)
                .fixedSize()
        } else if item.hasOptionOverlay {
            let contract = multiLegLabel ?? (item.primaryOptionContract ?? "期权")
            Text(contract)
                .font(DesignTokens.Typography.compactValue)
                .foregroundStyle(DesignTokens.Colors.financialShift)
                .fixedSize()
        } else if item.crossCategoryOptionOverlayPct >= 1.0 {
            Text("+期权 \(PositionWeightIndicator.format(item.crossCategoryOptionOverlayPct))")
                .font(DesignTokens.Typography.microNumeric)
                .foregroundStyle(DesignTokens.Colors.financialShift)
                .fixedSize()
        }
    }

    private func derivativeSubline(
        for item: PortfolioRiskLookthroughItem,
        baseCurrency: String
    ) -> String? {
        if item.hasEquityAndOptionStack {
            let eq = FinanceFormat.compactMoney(item.equityBaseAbs, currency: baseCurrency, compactThousands: true)
            let opt = FinanceFormat.compactMoney(item.optionNotionalBaseAbs, currency: baseCurrency, compactThousands: true)
            return "正股 \(eq) + 期权 \(opt)"
        }
        if item.hasOptionOverlay {
            var parts: [String] = []
            if item.optionLegsCount > 1 {
                parts.append("\(item.optionLegsCount)笔合约")
            } else {
                parts.append("×\(FinanceFormat.quantity(abs(item.netOptionContracts)))")
            }
            if let exp = item.nearestExpirationDate {
                parts.append(shortExpiryDate(exp))
            }
            return parts.joined(separator: " · ")
        }
        return nil
    }

    private func derivativeRightNote(
        for item: PortfolioRiskLookthroughItem,
        baseCurrency: String
    ) -> (text: String, color: Color)? {
        if item.hasEquityAndOptionStack {
            return ("账面 \(PositionWeightIndicator.format(item.bookWeightPct))", DesignTokens.Colors.textTertiary)
        }
        if item.hasOptionOverlay {
            let prem = FinanceFormat.compactMoney(item.optionPremiumBaseAbs, currency: baseCurrency, compactThousands: true)
            if item.hasShortOption {
                return ("权利金 \(prem)", DesignTokens.Colors.textTertiary)
            }
            if let lev = item.optionLeverageMultiple {
                return (String(format: "%.0fx · 权利金 %@", lev, prem), DesignTokens.Colors.textSecondary)
            }
            return ("权利金 \(prem)", DesignTokens.Colors.textTertiary)
        }
        return nil
    }

    private func dualLayerRiskBar(
        for item: PortfolioRiskLookthroughItem,
        maxScalePct: Double
    ) -> some View {
        let safeMax = max(maxScalePct, 35.0)
        let bookRatio = min(max(item.bookWeightPct / safeMax, 0.025), 1.0)
        let effectiveRatio = min(max(item.effectiveWeightPct / safeMax, bookRatio), 1.0)
        let thresholdRatio = min(max(30.0 / safeMax, 0), 1.0)
        let hasAmplification = item.effectiveWeightPct > item.bookWeightPct + 0.6

        let primaryTone: Color = if item.hasShortOption || item.hasShortEquity {
            DesignTokens.Colors.financialDown
        } else if item.hasEquityAndOptionStack || (!item.isETF && item.effectiveWeightPct >= PositionWeightIndicator.concentrationThreshold) {
            DesignTokens.Colors.financialShift
        } else if item.hasOptionOverlay {
            DesignTokens.Colors.financialShift
        } else if item.isETF {
            DesignTokens.Colors.techCyan
        } else {
            DesignTokens.Colors.techBlue
        }

        let labelTone: Color = if item.hasShortOption || item.effectiveWeightPct >= 45 {
            DesignTokens.Colors.financialDown
        } else if hasAmplification || (!item.isETF && item.effectiveWeightPct >= PositionWeightIndicator.concentrationThreshold) {
            DesignTokens.Colors.financialShift
        } else {
            DesignTokens.Colors.textTertiary
        }

        return HStack(spacing: 8) {
            GeometryReader { geo in
                let w = geo.size.width
                ZStack(alignment: .leading) {
                    Capsule()
                        .fill(DesignTokens.Colors.hairline)
                        .frame(height: 3)

                    if hasAmplification {
                        Capsule()
                            .fill(primaryTone.opacity(0.34))
                            .frame(width: max(8, w * effectiveRatio), height: 3)

                        Circle()
                            .fill(primaryTone)
                            .frame(width: 5, height: 5)
                            .offset(x: max(5, w * effectiveRatio - 2.5))
                    }

                    Capsule()
                        .fill(primaryTone.opacity(0.92))
                        .frame(width: max(5, w * bookRatio), height: 3)

                    // 30% Single-Name Concentration Reference Tick
                    Rectangle()
                        .fill(DesignTokens.Colors.textTertiary.opacity(0.45))
                        .frame(width: 1, height: 7)
                        .offset(x: w * thresholdRatio)
                }
                .frame(maxHeight: .infinity, alignment: .center)
            }
            .frame(height: 8)
            .accessibilityHidden(true)

            Text(PositionWeightIndicator.format(item.effectiveWeightPct))
                .font(DesignTokens.Typography.microNumeric)
                .foregroundStyle(labelTone)
                .frame(minWidth: 36, alignment: .trailing)
                .fixedSize()
        }
    }

    // MARK: - 5. Minimalist Liquidity & Margin Liability Accounts Section

    private func liquidityAccountsSection(
        dashboard: PortfolioDashboardDTO,
        activeAccountId: String
    ) -> some View {
        let canFilter = dashboard.accounts.count > 1
        let totalDebt = dashboard.snapshot?.margin?.marginDebt
            ?? dashboard.accounts.compactMap { $0.marginLoans?.first?.amount }.reduce(0, +)
        let cashTotal = dashboard.snapshot?.exposure.cashTotal ?? 0

        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("账户")
                        .font(DesignTokens.Typography.sectionTitle)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)

                    Text("\(dashboard.accounts.count)")
                        .font(DesignTokens.Typography.metaNumeric)
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                }

                Spacer()

                if canFilter && activeAccountId != "all" {
                    Button("全部") {
                        DesignTokens.selectionTick()
                        selectedAccountId = "all"
                    }
                    .font(DesignTokens.Typography.metaEmphasis)
                    .foregroundStyle(DesignTokens.Colors.techBlue)
                } else {
                    HStack(spacing: 8) {
                        if totalDebt > 0 {
                            Text("融资负债 \(FinanceFormat.compactMoney(totalDebt, currency: dashboard.baseCurrency, compactThousands: true))")
                                .font(DesignTokens.Typography.metaNumeric)
                                .foregroundStyle(DesignTokens.Colors.financialShift)
                        }
                        if cashTotal > 0 {
                            Text("现金垫 \(FinanceFormat.compactMoney(cashTotal, currency: dashboard.baseCurrency, compactThousands: true))")
                                .font(DesignTokens.Typography.metaNumeric)
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                        }
                    }
                }
            }

            VStack(spacing: 0) {
                ForEach(Array(dashboard.accounts.enumerated()), id: \.element.id) { index, acct in
                    let isSelected = canFilter && activeAccountId == acct.accountId
                    let acctNet = max(acct.reportedNetValue?.amount ?? acct.estimatedBaseNetValue ?? 1, 1)
                    let cashAmt = acct.cashBalances.first?.amount ?? 0
                    let loanAmt = acct.marginLoans?.first?.amount ?? 0
                    let cashRatio = min(max(cashAmt / acctNet, 0.03), 1.0)
                    let debtRatio = loanAmt > 0 ? min(max(loanAmt / acctNet, 0.04), 0.65) : 0
                    let debtPctText = loanAmt > 0
                        ? "负债 \(PositionWeightIndicator.format((loanAmt / acctNet) * 100))"
                        : "零负债"

                    let rowContent = VStack(alignment: .leading, spacing: 6) {
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text(acct.displayName)
                                .font(DesignTokens.Typography.rowTitleStrong)
                                .foregroundStyle(isSelected ? DesignTokens.Colors.techBlue : DesignTokens.Colors.textPrimary)
                                .lineLimit(1)

                            if !acct.maskedNumber.isEmpty {
                                Text(acct.maskedNumber.replacingOccurrences(of: "*", with: ""))
                                    .font(DesignTokens.Typography.microNumeric)
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                            }

                            Spacer(minLength: 6)

                            Text(
                                acct.reportedNetValue.map { FinanceFormat.currency($0.amount, code: $0.currency) }
                                    ?? FinanceFormat.currency(acct.estimatedBaseNetValue, code: dashboard.baseCurrency)
                            )
                            .font(DesignTokens.Typography.rowValue)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .fixedSize()
                        }

                        HStack(alignment: .center, spacing: 10) {
                            Text(compactAccountLiquidityLine(acct))
                                .font(DesignTokens.Typography.microNumeric)
                                .foregroundStyle(
                                    loanAmt > 0
                                        ? DesignTokens.Colors.financialShift
                                        : DesignTokens.Colors.textSecondary
                                )
                                .lineLimit(1)

                            Spacer(minLength: 6)

                            Text(debtPctText)
                                .font(DesignTokens.Typography.microNumeric)
                                .foregroundStyle(loanAmt > 0 ? DesignTokens.Colors.financialShift : DesignTokens.Colors.financialUp)
                                .fixedSize()
                        }

                        GeometryReader { geo in
                            let w = geo.size.width
                            ZStack(alignment: .leading) {
                                Capsule()
                                    .fill(DesignTokens.Colors.hairline)

                                Capsule()
                                    .fill((isSelected ? DesignTokens.Colors.techBlue : DesignTokens.Colors.financialUp).opacity(0.82))
                                    .frame(width: max(6, w * cashRatio))

                                if debtRatio > 0 {
                                    Capsule()
                                        .fill(DesignTokens.Colors.financialShift)
                                        .frame(width: max(6, w * debtRatio))
                                        .frame(maxWidth: .infinity, alignment: .trailing)
                                }
                            }
                        }
                        .frame(height: 2.5)
                        .accessibilityHidden(true)
                    }
                    .padding(.vertical, 10)
                    .contentShape(Rectangle())

                    if canFilter {
                        Button {
                            DesignTokens.selectionTick()
                            withAnimation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion)) {
                                selectedAccountId = isSelected ? "all" : acct.accountId
                            }
                        } label: {
                            rowContent
                        }
                        .buttonStyle(.plain)
                        .accessibilityElement(children: .combine)
                        .accessibilityAddTraits(isSelected ? .isSelected : [])
                        .accessibilityHint(isSelected ? "轻点恢复全部账户风险敞口" : "轻点仅查看此账户风险敞口")
                    } else {
                        rowContent
                            .accessibilityElement(children: .combine)
                    }

                    if index < dashboard.accounts.count - 1 {
                        Divider().overlay(DesignTokens.Colors.hairline)
                    }
                }
            }
        }
    }

    private func compactAccountLiquidityLine(_ acct: PortfolioAccountDTO) -> String {
        var parts: [String] = []
        if let loan = acct.marginLoans?.first, loan.amount > 0 {
            parts.append("融资 \(FinanceFormat.compactMoney(loan.amount, currency: loan.currency, compactThousands: true))")
        }
        if let firstCash = acct.cashBalances.first {
            parts.append("现金 \(FinanceFormat.compactMoney(firstCash.amount, currency: firstCash.currency, compactThousands: true))")
        }
        if let bp = acct.buyingPower?.first, bp.amount > 0, acct.cashOrMargin.lowercased() == "margin" {
            parts.append("缓冲买力 \(FinanceFormat.compactMoney(bp.amount, currency: bp.currency, compactThousands: true))")
        }
        if parts.isEmpty {
            return acct.cashOrMargin.lowercased() == "margin" ? "融资账户" : "现金储备账户"
        }
        return parts.joined(separator: " · ")
    }

    // MARK: - Formatting & Semantic Mapping Helpers

    private func shortExpiryDate(_ isoDate: String) -> String {
        let trimmed = FinanceFormat.isoDay(isoDate)
        if trimmed.count == 10 {
            let idx = trimmed.index(trimmed.startIndex, offsetBy: 2)
            return trimmed[idx...].replacingOccurrences(of: "-", with: ".")
        }
        return FinanceFormat.dotDate(isoDate)
    }

    private func marginStatusColor(_ status: String) -> Color {
        switch status {
        case "healthy": DesignTokens.Colors.financialUp
        case "watch": DesignTokens.Colors.financialShift
        default: DesignTokens.Colors.financialDown
        }
    }

    static func scopeLabel(_ raw: String) -> String {
        switch raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "balances", "balance": "余额"
        case "positions", "position": "持仓"
        case "orders", "order": "订单"
        case "transactions", "transaction", "activities": "流水"
        case "accounts", "account": "账户"
        case "connections", "connection": "连接"
        case "options", "option": "期权"
        default: raw
        }
    }
}

private extension Optional where Wrapped == String {
    var isNil: Bool { self == nil }
}

#if DEBUG
#Preview("纯画布风控穿透 · 深色") {
    let store = SpontraStore()
    store.activeDestination = .portfolio
    store.debugPortfolioDashboard = PortfolioPreviewFixtures.populated
    return PortfolioStageView()
        .environment(store)
        .preferredColorScheme(.dark)
}

#Preview("纯画布风控穿透 · 浅色") {
    let store = SpontraStore()
    store.activeDestination = .portfolio
    store.debugPortfolioDashboard = PortfolioPreviewFixtures.populated
    return PortfolioStageView()
        .environment(store)
        .preferredColorScheme(.light)
}

#Preview("等待同步 · 深色") {
    let store = SpontraStore()
    store.activeDestination = .portfolio
    store.debugPortfolioDashboard = PortfolioPreviewFixtures.syncing
    return PortfolioStageView()
        .environment(store)
        .preferredColorScheme(.dark)
}
#endif
