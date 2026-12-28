import SwiftUI

struct PortfolioStageView: View {
    private enum ActivityTab: String, CaseIterable, Identifiable {
        case orders = "近期委托"
        case transactions = "交易流水"
        var id: String { rawValue }
    }

    @Environment(SpontraStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var holdingsFilter: PortfolioHoldingsFilter = .all
    @State private var holdingsSort: PortfolioHoldingsSort = .weight
    @State private var selectedAccountId: String = "all"
    @State private var isDiagnosisExpanded: Bool = false
    @State private var activityTab: ActivityTab = .orders

    @Namespace private var filterUnderlineNamespace
    @Namespace private var activityUnderlineNamespace

    var body: some View {
        ScrollView(showsIndicators: false) {
            LazyVStack(alignment: .leading, spacing: 22) {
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
            .padding(.top, DesignTokens.Layout.topSafeClearance + 8)
            .padding(.bottom, DesignTokens.Layout.bottomSafeClearance + 12)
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
    }

    // MARK: - Empty & Auth States (Flat, Zero Card Nesting)

    private var signInPromptSection: some View {
        VStack(alignment: .leading, spacing: 14) {
            Image(systemName: "lock.shield")
                .font(.title2.weight(.semibold))
                .foregroundStyle(DesignTokens.Colors.techBlue)
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 6) {
                Text("登录受邀账号查看持仓")
                    .font(DesignTokens.Typography.reportHeading1)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)

                Text("持仓与风控快照通过 Cloudflare Access 私有网关只读拉取，仅向已授权的持仓所有者开放，不支持任何下单操作。")
                    .font(DesignTokens.Typography.bodyCompact)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .lineSpacing(3)
            }

            Button {
                DesignTokens.lightImpact()
                store.companyLookupSheet = .profile
            } label: {
                Text("前往个人资料登录")
                    .font(DesignTokens.Typography.ctaLabel)
                    .foregroundStyle(.white)
                    .padding(.horizontal, 20)
                    .frame(minHeight: 44)
                    .background(DesignTokens.Colors.techBlue, in: Capsule())
            }
            .buttonStyle(LiquidGlassPressStyle())
        }
        .padding(.top, 20)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func errorEmptySection(_ message: String) -> some View {
        ContentUnavailableView {
            Label("持仓数据加载失败", systemImage: "exclamationmark.triangle")
        } description: {
            Text(message)
        } actions: {
            Button("重新加载") {
                Task { await store.loadPortfolio(force: true) }
            }
            .buttonStyle(.borderedProminent)
            .tint(DesignTokens.Colors.techBlue)
        }
        .padding(.top, 36)
    }

    private var idleEmptySection: some View {
        ContentUnavailableView {
            Label("尚未加载持仓数据", systemImage: "briefcase")
        } description: {
            Text("拉取 SnapTrade 只读账户余额、持仓明细与组合风控快照。")
        } actions: {
            Button("立即加载") {
                Task { await store.loadPortfolio(force: true) }
            }
            .buttonStyle(.borderedProminent)
            .tint(DesignTokens.Colors.techBlue)
        }
        .padding(.top, 36)
    }

    private var unconfiguredSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label("暂未开通只读持仓同步", systemImage: "key.horizontal")
                .font(DesignTokens.Typography.reportHeading2)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
            Text("当前账号尚未启用只读券商同步服务。完成授权配置后，下拉刷新即可查看统一持仓明细、仓位结构与 AI 风控诊断。")
                .font(DesignTokens.Typography.bodyCompact)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .lineSpacing(3)
        }
        .padding(.top, 16)
    }

    // MARK: - Main Dashboard Hierarchy

    @ViewBuilder
    private func dashboardContent(_ dashboard: PortfolioDashboardDTO) -> some View {
        if !dashboard.configured {
            unconfiguredSection
        } else {
            statusNoticesSection(dashboard)

            if dashboard.accounts.isEmpty {
                emptyAccountsSyncSection(dashboard)
            } else {
                let resolvedAccountId = dashboard.accounts.contains(where: { $0.accountId == selectedAccountId })
                    ? selectedAccountId
                    : "all"

                portfolioHeroSection(dashboard)

                if let snapshot = dashboard.snapshot {
                    holdingsLedgerSection(
                        snapshot: snapshot,
                        dashboard: dashboard,
                        activeAccountId: resolvedAccountId
                    )
                }

                Divider().overlay(DesignTokens.Colors.hairline)

                accountsBreakdownSection(
                    dashboard: dashboard,
                    activeAccountId: resolvedAccountId
                )

                if dashboard.diagnosis != nil || !(dashboard.snapshot?.stressTests.isEmpty ?? true) || !(dashboard.snapshot?.positions.isEmpty ?? true) {
                    Divider().overlay(DesignTokens.Colors.hairline)
                    riskAndStressSection(dashboard)
                }

                Divider().overlay(DesignTokens.Colors.hairline)
                activityAndFooterSection(dashboard)
            }
        }
    }

    // MARK: - Inline Status Notices

    @ViewBuilder
    private func statusNoticesSection(_ dashboard: PortfolioDashboardDTO) -> some View {
        let broken = dashboard.connections.filter(\.disabled)
        let stale = dashboard.accounts.filter(\.isStale)
        let hasNotices = store.portfolioError != nil
            || !broken.isEmpty
            || !dashboard.partialFailures.isEmpty
            || !stale.isEmpty

        if hasNotices {
            VStack(alignment: .leading, spacing: 8) {
                if let error = store.portfolioError {
                    inlineNoticeRow(
                        icon: "exclamationmark.triangle.fill",
                        title: "同步提示",
                        detail: error,
                        tint: DesignTokens.Colors.financialDown
                    )
                }

                if !broken.isEmpty {
                    inlineNoticeRow(
                        icon: "link.badge.plus",
                        title: "券商连接已停用",
                        detail: "\(broken.map(\.brokerageName).joined(separator: "、")) 需前往 SnapTrade 重新授权。",
                        tint: DesignTokens.Colors.financialShift
                    )
                }

                if !dashboard.partialFailures.isEmpty {
                    inlineNoticeRow(
                        icon: "exclamationmark.circle.fill",
                        title: "部分数据拉取受限",
                        detail: dashboard.partialFailures
                            .map { "\($0.accountName ?? Self.scopeLabel($0.scope))：\($0.message)" }
                            .joined(separator: "；"),
                        tint: DesignTokens.Colors.financialShift
                    )
                }

                if !dashboard.accounts.isEmpty, !stale.isEmpty {
                    inlineNoticeRow(
                        icon: "clock.badge.exclamationmark",
                        title: "非实时快照",
                        detail: "\(stale.map(\.displayName).joined(separator: "、")) 上游更新时间超过 24 小时。",
                        tint: DesignTokens.Colors.textSecondary
                    )
                }
            }
        }
    }

    private func inlineNoticeRow(icon: String, title: String, detail: String, tint: Color) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: icon)
                .font(DesignTokens.Typography.metaEmphasis)
                .foregroundStyle(tint)
                .accessibilityHidden(true)

            (Text(title).font(DesignTokens.Typography.metaEmphasis).foregroundColor(tint)
             + Text("  ")
             + Text(detail).font(DesignTokens.Typography.meta).foregroundColor(DesignTokens.Colors.textSecondary))
                .lineSpacing(2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tint.opacity(0.08), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .strokeBorder(tint.opacity(0.24), lineWidth: 0.75)
        }
        .accessibilityElement(children: .combine)
    }

    // MARK: - Waiting for Initial Broker Sync (Flat Editorial Layout)

    private func emptyAccountsSyncSection(_ dashboard: PortfolioDashboardDTO) -> some View {
        let activeConnections = dashboard.connections.filter { !$0.disabled }
        let hasConnections = !dashboard.connections.isEmpty
        let hasActiveConnection = !activeConnections.isEmpty
        let brokerageNames = (hasActiveConnection ? activeConnections : dashboard.connections)
            .map(\.brokerageName)
            .joined(separator: "、")

        let statusBadge: (text: String, tint: Color, icon: String)
        let headline: String
        let detail: String
        let buttonTitle: String

        if hasActiveConnection {
            statusBadge = ("只读通道已打通", DesignTokens.Colors.techCyan, "arrow.triangle.2.circlepath")
            headline = "券商已连接，等待首次持仓回传"
            detail = "已接入 \(brokerageNames) 只读连接，正在等待上游生成并同步账户与持仓明细（如 IBKR Flex 首次报表生成）。同步完成后将自动展示持仓结构。"
            buttonTitle = "立即检查同步"
        } else if hasConnections {
            statusBadge = ("需要重新授权", DesignTokens.Colors.financialShift, "exclamationmark.triangle")
            headline = "券商连接已停用"
            detail = "\(brokerageNames) 当前处于停用状态，请在 SnapTrade 完成重新授权后刷新。"
            buttonTitle = "重新检查连接"
        } else {
            statusBadge = ("尚未绑定券商", DesignTokens.Colors.textSecondary, "link.badge.plus")
            headline = "尚未关联只读券商账户"
            detail = "SnapTrade 通道已配置完成，绑定只读券商账户后即可在此查看统一持仓明细、仓位结构与风险敞口。"
            buttonTitle = "重新检查连接"
        }

        let previewItems: [(icon: String, title: String, subtitle: String)] = [
            ("list.bullet.rectangle.portrait", "多账户统一持仓账本", "汇总个股、ETF 与期权头寸，直观对比市值、成本、浮盈与仓位占比"),
            ("chart.bar.xaxis", "资产结构与集中度", "一屏查看总净值、现金储备、杠杆边际及单票叠加敞口"),
            ("sparkles", "AI 风控与压力情景", "结合宏观体制检验组合回撤敏感度并定位集中风险"),
        ]

        return VStack(alignment: .leading, spacing: 20) {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 6) {
                    Image(systemName: statusBadge.icon)
                        .font(DesignTokens.Typography.badge)
                    Text(statusBadge.text)
                        .font(DesignTokens.Typography.badge)
                }
                .foregroundStyle(statusBadge.tint)
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(statusBadge.tint.opacity(0.14), in: Capsule())

                Text(headline)
                    .font(DesignTokens.Typography.reportTitle)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)

                Text(detail)
                    .font(DesignTokens.Typography.bodyCompact)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .lineSpacing(3)

                HStack(spacing: 12) {
                    Button {
                        DesignTokens.selectionTick()
                        Task { await store.loadPortfolio(force: true) }
                    } label: {
                        HStack(spacing: 7) {
                            if store.isLoadingPortfolio {
                                ProgressView().controlSize(.small).tint(.white)
                            } else {
                                Image(systemName: "arrow.clockwise")
                                    .font(DesignTokens.Typography.ctaLabel)
                            }
                            Text(store.isLoadingPortfolio ? "正在检查…" : buttonTitle)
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

                    Text("最近检查 \(FinanceFormat.monthDayTime(dashboard.retrievedAt))")
                        .font(DesignTokens.Typography.microNumeric)
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                }
                .padding(.top, 2)
            }

            if !dashboard.connections.isEmpty {
                Divider().overlay(DesignTokens.Colors.hairline)

                VStack(alignment: .leading, spacing: 10) {
                    Text("已接入连接")
                        .font(DesignTokens.Typography.sectionEyebrow)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)

                    VStack(spacing: 0) {
                        ForEach(Array(dashboard.connections.enumerated()), id: \.element.id) { index, conn in
                            let (statusText, statusColor): (String, Color) = if conn.disabled {
                                ("已停用", DesignTokens.Colors.financialShift)
                            } else if conn.accountsCount == 0 {
                                ("等待同步", DesignTokens.Colors.techCyan)
                            } else {
                                ("\(conn.accountsCount) 个账户", DesignTokens.Colors.financialUp)
                            }

                            HStack(spacing: 10) {
                                Circle()
                                    .fill(statusColor)
                                    .frame(width: 7, height: 7)
                                    .accessibilityHidden(true)

                                VStack(alignment: .leading, spacing: 2) {
                                    Text(conn.brokerageName)
                                        .font(DesignTokens.Typography.rowTitleStrong)
                                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                                    Text("\(conn.connectionType == "read" ? "只读授权" : conn.connectionType) · \(conn.brokerageSlug)")
                                        .font(DesignTokens.Typography.meta)
                                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                                        .lineLimit(1)
                                }

                                Spacer()

                                Text(statusText)
                                    .font(DesignTokens.Typography.metaEmphasis)
                                    .foregroundStyle(statusColor)
                            }
                            .padding(.vertical, 10)
                            .accessibilityElement(children: .combine)

                            if index < dashboard.connections.count - 1 {
                                Divider().overlay(DesignTokens.Colors.hairline)
                            }
                        }
                    }
                }
            }

            Divider().overlay(DesignTokens.Colors.hairline)

            VStack(alignment: .leading, spacing: 12) {
                Text("同步完成后将展示")
                    .font(DesignTokens.Typography.sectionEyebrow)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)

                ForEach(previewItems, id: \.title) { item in
                    HStack(alignment: .top, spacing: 12) {
                        Image(systemName: item.icon)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.techBlue)
                            .frame(width: 22, alignment: .center)
                            .padding(.top, 2)
                            .accessibilityHidden(true)

                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.title)
                                .font(DesignTokens.Typography.rowTitleStrong)
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                            Text(item.subtitle)
                                .font(DesignTokens.Typography.meta)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .lineSpacing(2)
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
        .padding(.top, 8)
    }

    // MARK: - Layer 1: Open-Canvas Portfolio Hero & Asset Structure

    private func portfolioHeroSection(_ dashboard: PortfolioDashboardDTO) -> some View {
        let snapshot = dashboard.snapshot
        let exposure = snapshot?.exposure
        let margin = snapshot?.margin
        let base = dashboard.baseCurrency
        let dayChange = resolvedPortfolioDayChange(snapshot: snapshot, currency: base)
        let unrealized = snapshot.flatMap { PortfolioHoldingsMetrics.portfolioUnrealizedSummary(positions: $0.positions) }
        let buckets = snapshot.map {
            PortfolioHoldingsMetrics.allocationBuckets(
                snapshot: $0,
                excludedStockTickers: store.nonIndividualStockTickersInPortfolio
            )
        } ?? []

        return VStack(alignment: .leading, spacing: 16) {
            // Top Eyebrow + Refresh Action
            HStack(alignment: .center, spacing: 8) {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 6) {
                        Text("总净资产 (\(base))")
                            .font(DesignTokens.Typography.sectionEyebrow)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)

                        Text("·")
                            .font(DesignTokens.Typography.meta)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                            .accessibilityHidden(true)

                        Text(FinanceFormat.monthDayTime(dashboard.cache?.syncedAt ?? dashboard.retrievedAt))
                            .font(DesignTokens.Typography.metaNumeric)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)

                        if store.isRefreshingPortfolioInBackground && !store.isLoadingPortfolio {
                            HStack(spacing: 4) {
                                ProgressView().controlSize(.mini)
                                Text("同步中")
                                    .font(DesignTokens.Typography.badge)
                            }
                            .foregroundStyle(DesignTokens.Colors.techCyan)
                        } else if let syncErr = dashboard.cache?.lastSyncError, !syncErr.trimmedNonEmpty.isNil {
                            Text("缓存快照")
                                .font(DesignTokens.Typography.badge)
                                .foregroundStyle(DesignTokens.Colors.financialShift)
                        }
                    }

                    // Primary Net Equity Figure
                    Text(FinanceFormat.currency(exposure?.netEquity, code: base))
                        .heroMetricStyle(size: 38, tracking: -1.0)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                        .minimumScaleFactor(0.70)
                        .contentTransition(.numericText(value: exposure?.netEquity ?? 0))
                }

                Spacer(minLength: 8)

                Button {
                    DesignTokens.selectionTick()
                    Task { await store.loadPortfolio(force: true) }
                } label: {
                    Group {
                        if store.isLoadingPortfolio {
                            ProgressView().controlSize(.small)
                        } else {
                            Image(systemName: "arrow.clockwise")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }
                    }
                    .frame(width: 44, height: 44, alignment: .trailing)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(store.isLoadingPortfolio)
                .accessibilityLabel("刷新持仓快照")
                .accessibilityHint("从 SnapTrade 重新同步账户余额与持仓头寸")
            }

            // Today's Change & Total Unrealized P&L
            if dayChange != nil || unrealized != nil {
                AdaptiveRow(spacing: 8, verticalSpacing: 6, horizontalAlignment: .firstTextBaseline) {
                    if let dayChange {
                        HStack(spacing: 4) {
                            Image(systemName: dayChange.isPositive ? "arrow.up.right" : "arrow.down.right")
                                .font(DesignTokens.Typography.badge)
                            Text(dayChange.text)
                                .font(DesignTokens.Typography.compactValue)
                            Text("今日")
                                .font(DesignTokens.Typography.micro)
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                        }
                        .lineLimit(1)
                        .minimumScaleFactor(0.72)
                        .fixedSize(horizontal: !typeSize.isAccessibilitySize, vertical: false)
                        .foregroundStyle(dayChange.isPositive ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                        .accessibilityElement(children: .combine)
                        .accessibilityLabel("今日盈亏 \(dayChange.text)")
                    }

                    if dayChange != nil && unrealized != nil && !typeSize.isAccessibilitySize {
                        Text("·")
                            .font(DesignTokens.Typography.meta)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                            .accessibilityHidden(true)
                    }

                    if let unrealized {
                        let isGain = unrealized.basePnl >= 0
                        let pnlText = FinanceFormat.signedCurrency(unrealized.basePnl, code: base)
                        let pctText = unrealized.pnlPct.map { " (\(FinanceFormat.signedPct($0, digits: 1)))" } ?? ""
                        HStack(spacing: 4) {
                            Text("总浮\(isGain ? "盈" : "亏")")
                                .font(DesignTokens.Typography.micro)
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                            Text("\(pnlText)\(pctText)")
                                .font(DesignTokens.Typography.compactValue)
                                .foregroundStyle(isGain ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                        }
                        .lineLimit(1)
                        .minimumScaleFactor(0.82)
                        .accessibilityElement(children: .combine)
                        .accessibilityLabel("持仓总浮动盈亏 \(pnlText)\(pctText)")
                    }
                }
                .padding(.top, -6)
            }

            // Visual Asset Allocation Bar (Flat on Canvas)
            if !buckets.isEmpty {
                assetAllocationBar(buckets: buckets, baseCurrency: base)
            }

            // Flat 4-Column Key Metric Strip (No pill boxes)
            if exposure != nil || margin != nil {
                flatKeyMetricsStrip(exposure: exposure, margin: margin, baseCurrency: base)
            }
        }
    }

    private func assetAllocationBar(buckets: [PortfolioAllocationBucket], baseCurrency: String) -> some View {
        let totalWeight = max(buckets.reduce(0) { $0 + max($1.weightPct, 0) }, 1)

        return VStack(alignment: .leading, spacing: 8) {
            GeometryReader { geo in
                let gap: CGFloat = 2.5
                let totalGaps = gap * CGFloat(max(0, buckets.count - 1))
                let usableWidth = max(0, geo.size.width - totalGaps)

                HStack(spacing: gap) {
                    ForEach(buckets) { bucket in
                        let ratio = CGFloat(max(bucket.weightPct, 0) / totalWeight)
                        Capsule()
                            .fill(allocationColor(for: bucket.kind))
                            .frame(width: max(4, usableWidth * ratio), height: 6)
                    }
                }
            }
            .frame(height: 6)
            .accessibilityHidden(true)

            AdaptiveRow(spacing: 14, verticalSpacing: 6, horizontalAlignment: .center) {
                ForEach(buckets) { bucket in
                    HStack(spacing: 5) {
                        Circle()
                            .fill(allocationColor(for: bucket.kind))
                            .frame(width: 6, height: 6)
                            .accessibilityHidden(true)
                        Text(bucket.label)
                            .font(DesignTokens.Typography.meta)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                        Text(String(format: "%.1f%%", bucket.weightPct))
                            .font(DesignTokens.Typography.metaNumeric)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel("\(bucket.label)占比 \(String(format: "%.1f%%", bucket.weightPct))，约 \(FinanceFormat.currency(bucket.baseAmount, code: baseCurrency))")
                }
            }
        }
    }

    private func allocationColor(for kind: PortfolioAllocationBucket.Kind) -> Color {
        switch kind {
        case .stock: DesignTokens.Colors.techBlue
        case .etf: DesignTokens.Colors.techCyan
        case .option: DesignTokens.Colors.financialShift
        case .other: DesignTokens.Colors.chartMaLong
        case .cash: DesignTokens.Colors.financialUp.opacity(0.72)
        }
    }

    private func flatKeyMetricsStrip(
        exposure: PortfolioExposureDTO?,
        margin: PortfolioMarginDTO?,
        baseCurrency: String
    ) -> some View {
        var items: [(label: String, value: String, statusColor: Color?)] = []
        if let exposure {
            items.append((
                label: "总敞口",
                value: formattedMetricMoney(exposure.grossExposure, currency: baseCurrency),
                statusColor: nil
            ))
        }
        if let margin {
            let statusColor: Color = switch margin.status {
            case "healthy": DesignTokens.Colors.financialUp
            case "watch": DesignTokens.Colors.financialShift
            default: DesignTokens.Colors.financialDown
            }
            items.append((
                label: "杠杆 · \(marginStatusShortLabel(margin.status))",
                value: String(format: "%.2fx", margin.leverageRatio),
                statusColor: statusColor
            ))
        } else if let exposure {
            items.append((
                label: "现金储备",
                value: String(format: "%.1f%%", exposure.cashWeightPct),
                statusColor: nil
            ))
        }
        if let exposure {
            items.append((
                label: "Top1 / Top5",
                value: String(format: "%.0f%% / %.0f%%", exposure.top1WeightPct, exposure.top5WeightPct),
                statusColor: exposure.top1WeightPct >= 30 ? DesignTokens.Colors.financialShift : nil
            ))
        }
        if let beta = exposure?.factorExposures["portfolio_beta"], beta.isFinite {
            items.append((
                label: "组合 Beta",
                value: String(format: "%.2f", beta),
                statusColor: nil
            ))
        } else if let margin {
            items.append((
                label: "安全边际",
                value: formattedMetricMoney(margin.excessLiquidity, currency: baseCurrency),
                statusColor: nil
            ))
        }

        return VStack(spacing: 12) {
            Divider().overlay(DesignTokens.Colors.hairline)

            if typeSize.isAccessibilitySize {
                LazyVGrid(
                    columns: [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)],
                    alignment: .leading,
                    spacing: 12
                ) {
                    ForEach(items, id: \.label) { item in
                        flatMetricColumn(item)
                    }
                }
            } else {
                HStack(alignment: .top, spacing: 0) {
                    ForEach(Array(items.enumerated()), id: \.element.label) { index, item in
                        flatMetricColumn(item)
                            .frame(maxWidth: .infinity, alignment: .leading)

                        if index < items.count - 1 {
                            Rectangle()
                                .fill(DesignTokens.Colors.hairline)
                                .frame(width: 1, height: 30)
                                .padding(.horizontal, 10)
                                .accessibilityHidden(true)
                        }
                    }
                }
            }

            Divider().overlay(DesignTokens.Colors.hairline)
        }
    }

    private func flatMetricColumn(_ item: (label: String, value: String, statusColor: Color?)) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 4) {
                if let dotColor = item.statusColor {
                    Circle()
                        .fill(dotColor)
                        .frame(width: 5.5, height: 5.5)
                        .accessibilityHidden(true)
                }
                Text(item.label)
                    .font(DesignTokens.Typography.micro)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
            }
            Text(item.value)
                .font(DesignTokens.Typography.rowValue)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .lineLimit(1)
                .minimumScaleFactor(0.78)
        }
        .accessibilityElement(children: .combine)
    }

    // MARK: - Layer 2: Primary Focus — Unified Holdings Ledger (Single Flat Surface)

    private func holdingsLedgerSection(
        snapshot: PortfolioRiskSnapshotDTO,
        dashboard: PortfolioDashboardDTO,
        activeAccountId: String
    ) -> some View {
        let excludedStockTickers = store.nonIndividualStockTickersInPortfolio
        let accountScopedPositions = snapshot.positions.filter { pos in
            activeAccountId == "all" || pos.accountId == activeAccountId
        }
        let filteredPositions = PortfolioHoldingsMetrics.sortedPositions(
            accountScopedPositions.filter {
                PortfolioHoldingsMetrics.matchesFilter($0, filter: holdingsFilter, excludedStockTickers: excludedStockTickers)
            },
            by: holdingsSort,
            marketDailyByTicker: store.marketDailyByTicker
        )
        let companyMap = Dictionary(uniqueKeysWithValues: store.companies.map { ($0.ticker.uppercased(), $0) })
        let underlyingGroups = holdingsFilter == .grouped
            ? PortfolioHoldingsMetrics.groupedByUnderlying(
                positions: accountScopedPositions,
                sort: holdingsSort,
                companiesByTicker: companyMap,
                excludedStockTickers: excludedStockTickers,
                marketDailyByTicker: store.marketDailyByTicker
            )
            : []

        let displayCount = holdingsFilter == .grouped ? underlyingGroups.count : filteredPositions.count
        let maxPositionWeight = max(
            accountScopedPositions.map { abs(SpontraStore.signedWeightPct(for: $0)) }.max() ?? 1,
            underlyingGroups.map { abs($0.netWeightPct) }.max() ?? 1,
            1
        )
        let hasMultiAccountPositions = Set(snapshot.positions.map(\.accountId)).count > 1
        let activeAccountName = activeAccountId == "all"
            ? nil
            : dashboard.accounts.first(where: { $0.accountId == activeAccountId })?.displayName

        return VStack(alignment: .leading, spacing: 10) {
            // Section Title + Account & Sort Menus
            AdaptiveRow(spacing: 8, verticalSpacing: 4, horizontalAlignment: .center) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("持仓明细")
                        .font(DesignTokens.Typography.sectionTitle)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)

                    Text("\(displayCount)")
                        .font(DesignTokens.Typography.bodyCompactNumeric)
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                }

                if !typeSize.isAccessibilitySize {
                    Spacer(minLength: 4)
                }

                HStack(spacing: 10) {
                    if dashboard.accounts.count > 1 {
                        Menu {
                            Button {
                                DesignTokens.selectionTick()
                                selectedAccountId = "all"
                            } label: {
                                if activeAccountId == "all" {
                                    Label("全部账户", systemImage: "checkmark")
                                } else {
                                    Text("全部账户")
                                }
                            }
                            Divider()
                            ForEach(dashboard.accounts) { acct in
                                Button {
                                    DesignTokens.selectionTick()
                                    selectedAccountId = acct.accountId
                                } label: {
                                    if activeAccountId == acct.accountId {
                                        Label("\(acct.displayName) (\(acct.positionsCount))", systemImage: "checkmark")
                                    } else {
                                        Text("\(acct.displayName) (\(acct.positionsCount))")
                                    }
                                }
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Text(activeAccountName ?? "全部账户")
                                    .lineLimit(1)
                                Image(systemName: "chevron.up.chevron.down")
                                    .font(.system(size: 10, weight: .semibold))
                            }
                            .font(activeAccountName != nil ? DesignTokens.Typography.pillLabelSelected : DesignTokens.Typography.pillLabel)
                            .foregroundStyle(activeAccountName != nil ? DesignTokens.Colors.techBlue : DesignTokens.Colors.textSecondary)
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .accessibilityLabel("账户筛选：\(activeAccountName ?? "全部账户")")
                    }

                    Menu {
                        ForEach(PortfolioHoldingsSort.allCases) { option in
                            Button {
                                DesignTokens.selectionTick()
                                withAnimation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion)) {
                                    holdingsSort = option
                                }
                            } label: {
                                if holdingsSort == option {
                                    Label(option.rawValue, systemImage: "checkmark")
                                } else {
                                    Text(option.rawValue)
                                }
                            }
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "arrow.up.arrow.down")
                                .font(.system(size: 11, weight: .semibold))
                            Text(holdingsSort.rawValue)
                        }
                        .font(DesignTokens.Typography.pillLabel)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .accessibilityLabel("排序方式：\(holdingsSort.rawValue)")
                }
            }

            // Underline Filter Tabs (Matches ValuationStageView Navigation)
            holdingsFilterTabs(
                positions: accountScopedPositions,
                excludedStockTickers: excludedStockTickers
            )

            // Single Flat Holdings Table Surface (Zero Inner Cards)
            if snapshot.positions.isEmpty {
                emptyHoldingsLedgerState(
                    title: "当前账户暂无持仓头寸",
                    subtitle: "现金余额已同步；建仓或下一次券商同步后下拉刷新即可查看持仓明细。"
                )
            } else if displayCount == 0 {
                emptyHoldingsLedgerState(
                    title: "当前筛选下暂无持仓",
                    subtitle: activeAccountName != nil
                        ? "「\(activeAccountName!)」在此分类下没有头寸，可切换回全部账户或全部分类。"
                        : "当前组合在此资产分类下没有头寸。"
                )
            } else {
                VStack(spacing: 0) {
                    // Column Header Row
                    HStack {
                        Text(holdingsFilter == .grouped ? "标的 / 仓位构成" : "标的 / 数量与均价")
                        Spacer()
                        Text(holdingsSort == .dayChange ? "市值 / 今日盈亏" : "市值 / 浮动盈亏")
                    }
                    .font(DesignTokens.Typography.micro)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)

                    Divider().overlay(DesignTokens.Colors.hairline)

                    if holdingsFilter == .grouped {
                        ForEach(Array(underlyingGroups.enumerated()), id: \.element.id) { index, group in
                            underlyingGroupRow(
                                group,
                                baseCurrency: dashboard.baseCurrency,
                                maxWeight: maxPositionWeight
                            )
                            if index < underlyingGroups.count - 1 {
                                Divider()
                                    .overlay(DesignTokens.Colors.hairline)
                                    .padding(.leading, 58)
                            }
                        }
                    } else {
                        ForEach(Array(filteredPositions.enumerated()), id: \.element.id) { index, pos in
                            positionLedgerRow(
                                pos,
                                showAccountTag: activeAccountId == "all" && hasMultiAccountPositions,
                                maxWeight: maxPositionWeight,
                                companyMap: companyMap
                            )
                            if index < filteredPositions.count - 1 {
                                Divider()
                                    .overlay(DesignTokens.Colors.hairline)
                                    .padding(.leading, 58)
                            }
                        }
                    }
                }
                .cardSurface(lineWidth: 0.5)
            }
        }
    }

    private func holdingsFilterTabs(
        positions: [PortfolioPositionDTO],
        excludedStockTickers: Set<String>
    ) -> some View {
        let counts: [PortfolioHoldingsFilter: Int] = [
            .all: positions.count,
            .stock: positions.count { PortfolioHoldingsMetrics.matchesFilter($0, filter: .stock, excludedStockTickers: excludedStockTickers) },
            .etf: positions.count { PortfolioHoldingsMetrics.matchesFilter($0, filter: .etf, excludedStockTickers: excludedStockTickers) },
            .option: positions.count { PortfolioHoldingsMetrics.matchesFilter($0, filter: .option, excludedStockTickers: excludedStockTickers) },
            .grouped: Set(positions.map(SpontraStore.resolvedPositionTicker)).count,
        ]
        let visibleTabs = PortfolioHoldingsFilter.allCases.filter { tab in
            if tab == .all || tab == holdingsFilter { return true }
            if tab == .grouped {
                return positions.count > 1 && (counts[.grouped] ?? 0) < positions.count
            }
            return (counts[tab] ?? 0) > 0
        }

        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 20) {
                ForEach(visibleTabs) { tab in
                    let isSelected = holdingsFilter == tab
                    let count = counts[tab] ?? 0
                    Button {
                        guard holdingsFilter != tab else { return }
                        DesignTokens.selectionTick()
                        withAnimation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion)) {
                            holdingsFilter = tab
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Text(tab.rawValue)
                                .font(isSelected ? DesignTokens.Typography.rowTitleStrong : DesignTokens.Typography.rowTitle)
                                .foregroundStyle(isSelected ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
                            Text("\(count)")
                                .font(DesignTokens.Typography.metaNumeric)
                                .foregroundStyle(isSelected ? DesignTokens.Colors.techBlue : DesignTokens.Colors.textTertiary)
                        }
                        .padding(.bottom, 7)
                        .frame(minHeight: 44, alignment: .bottom)
                        .overlay(alignment: .bottom) {
                            if isSelected {
                                Capsule()
                                    .fill(DesignTokens.Colors.techBlue)
                                    .frame(height: 2.5)
                                    .matchedGeometryEffect(id: "portfolioHoldingsFilterUnderline", in: filterUnderlineNamespace)
                            }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                }
            }
        }
        .scrollClipDisabled()
        .overlay(alignment: .bottom) {
            Rectangle()
                .fill(DesignTokens.Colors.hairline)
                .frame(height: 0.75)
                .allowsHitTesting(false)
        }
    }

    private func emptyHoldingsLedgerState(title: String, subtitle: String) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title)
                .font(DesignTokens.Typography.rowTitleStrong)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
            Text(subtitle)
                .font(DesignTokens.Typography.bodyCompact)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .lineSpacing(2)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface(lineWidth: 0.5)
    }

    private func positionLedgerRow(
        _ pos: PortfolioPositionDTO,
        showAccountTag: Bool,
        maxWeight: Double,
        companyMap: [String: HomeCompanyDTO]
    ) -> some View {
        let symbol = SpontraStore.resolvedPositionTicker(pos)
        let isOption = PortfolioHoldingsMetrics.isOption(pos)
        let isETF = !isOption && SpontraStore.isETFPosition(pos)
        let isShort = PortfolioHoldingsMetrics.isShort(pos)
        let covered = pos.researchLink?.covered == true || store.isCoveredCompany(symbol)
        let canOpen = covered || store.isIndividualStockPosition(pos)
        let signedWeight = SpontraStore.signedWeightPct(for: pos)

        let rowContent = HStack(alignment: .center, spacing: 10) {
            CompanyLogoView(ticker: symbol, size: 34, cornerRadius: 9)

            VStack(alignment: .leading, spacing: 6) {
                AdaptiveRow(spacing: 8, verticalSpacing: 4, horizontalAlignment: .firstTextBaseline) {
                    // Left Identity & Position Quantity/Cost
                    VStack(alignment: .leading, spacing: 2.5) {
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text(isOption ? symbol : pos.displaySymbol)
                                .font(DesignTokens.Typography.ticker)
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                                .fixedSize()

                            if let opt = pos.optionDetails {
                                Text(PortfolioHoldingsMetrics.optionContractLabel(opt))
                                    .font(DesignTokens.Typography.compactValue)
                                    .foregroundStyle(isShort ? DesignTokens.Colors.financialDown : DesignTokens.Colors.techBlue)
                                    .lineLimit(1)
                                if isShort {
                                    compactTag("空", tint: DesignTokens.Colors.financialDown)
                                }
                            } else if isShort {
                                compactTag("空", tint: DesignTokens.Colors.financialDown)
                            } else if pos.cashEquivalent {
                                compactTag("现金等价", tint: DesignTokens.Colors.textSecondary)
                            } else if let valBadge = researchValuationTag(pos.researchLink) {
                                compactTag(valBadge.label, tint: valBadge.tint)
                            } else if let name = resolvedShortAssetName(for: pos, symbol: symbol, companyMap: companyMap) {
                                Text(name)
                                    .font(DesignTokens.Typography.meta)
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                                    .lineLimit(1)
                            }
                        }

                        Text(positionSubtitleLine(pos: pos, showAccountTag: showAccountTag))
                            .font(DesignTokens.Typography.metaNumeric)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                            .minimumScaleFactor(0.75)
                    }

                    if !typeSize.isAccessibilitySize {
                        Spacer(minLength: 4)
                    }

                    // Right Market Value & P&L
                    VStack(alignment: typeSize.isAccessibilitySize ? .leading : .trailing, spacing: 2.5) {
                        Text(FinanceFormat.currency(pos.marketValue, code: pos.currency))
                            .font(DesignTokens.Typography.rowValue)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .fixedSize()

                        secondaryMetricView(for: pos)
                    }
                }

                // Proportional Weight Bar + Weight Percentage
                weightBarRow(
                    signedWeightPct: signedWeight,
                    maxWeight: maxWeight,
                    isETF: isETF,
                    isOption: isOption
                )
            }

            Image(systemName: "chevron.right")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(DesignTokens.Colors.textTertiary)
                .opacity(canOpen ? 1 : 0)
                .frame(width: 8)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .contentShape(Rectangle())

        return Group {
            if canOpen {
                Button {
                    DesignTokens.selectionTick()
                    store.selectCompany(symbol)
                } label: {
                    rowContent
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .combine)
                .accessibilityHint(covered ? "查看 \(symbol) 估值、财报动态与技术面" : "查看 \(symbol) 持仓概览与技术面")
            } else {
                rowContent
                    .accessibilityElement(children: .combine)
            }
        }
        .contextMenu {
            if canOpen {
                Button {
                    store.selectCompany(symbol)
                } label: {
                    Label("查看 \(symbol) 研究与技术面", systemImage: "chart.xyaxis.line")
                }
            }
            Button {
                store.askAgent(
                    prompt: "请结合我持有的 \(pos.displaySymbol)（仓位占比 \(PositionWeightIndicator.format(signedWeight))），评估核心风险与后续观察重点。",
                    attachments: [
                        .init(kind: "ticker", ticker: symbol, label: symbol),
                        .init(kind: "portfolio_snapshot", ticker: nil, label: "当前持仓快照")
                    ]
                )
            } label: {
                Label("让 Spontra 分析此持仓", systemImage: "sparkles")
            }
            Button {
                store.askAgent(
                    prompt: "如果我对 \(symbol) 分批减仓 25%，请帮我做一次只读调仓压测，看看单票集中度和回撤变化。",
                    attachments: [
                        .init(kind: "ticker", ticker: symbol, label: symbol),
                        .init(kind: "rebalance_request", ticker: nil, label: "调仓压测推演")
                    ]
                )
            } label: {
                Label("发起 \(symbol) 调仓压测", systemImage: "slider.horizontal.3")
            }
        }
    }

    private func underlyingGroupRow(
        _ group: PortfolioUnderlyingGroup,
        baseCurrency: String,
        maxWeight: Double
    ) -> some View {
        let covered = group.researchLink?.covered == true || store.isCoveredCompany(group.ticker)
        let canOpen = covered || group.isIndividualStock

        let rowContent = HStack(alignment: .center, spacing: 10) {
            CompanyLogoView(ticker: group.ticker, size: 34, cornerRadius: 9)

            VStack(alignment: .leading, spacing: 6) {
                AdaptiveRow(spacing: 8, verticalSpacing: 4, horizontalAlignment: .firstTextBaseline) {
                    VStack(alignment: .leading, spacing: 2.5) {
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text(group.ticker)
                                .font(DesignTokens.Typography.ticker)
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                                .fixedSize()

                            if group.legs.count > 1 {
                                compactTag("\(group.legs.count) 笔合并", tint: DesignTokens.Colors.techBlue)
                            } else if group.isShort {
                                compactTag("空", tint: DesignTokens.Colors.financialDown)
                            } else if let valBadge = researchValuationTag(group.researchLink) {
                                compactTag(valBadge.label, tint: valBadge.tint)
                            } else if let name = group.displayName, name.caseInsensitiveCompare(group.ticker) != .orderedSame {
                                Text(name)
                                    .font(DesignTokens.Typography.meta)
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                                    .lineLimit(1)
                            }
                        }

                        Text(underlyingGroupSubtitle(group, baseCurrency: baseCurrency))
                            .font(DesignTokens.Typography.metaNumeric)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                            .minimumScaleFactor(0.85)
                    }

                    if !typeSize.isAccessibilitySize {
                        Spacer(minLength: 6)
                    }

                    VStack(alignment: typeSize.isAccessibilitySize ? .leading : .trailing, spacing: 2.5) {
                        Text(FinanceFormat.currency(group.netBaseMarketValue, code: baseCurrency))
                            .font(DesignTokens.Typography.rowValue)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .fixedSize()

                        groupSecondaryMetricView(group, baseCurrency: baseCurrency)
                    }
                }

                weightBarRow(
                    signedWeightPct: group.netWeightPct,
                    maxWeight: maxWeight,
                    isETF: group.isETF,
                    isOption: abs(group.equityShares) < 1e-9 && group.optionLegsCount > 0
                )
            }

            Image(systemName: "chevron.right")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(DesignTokens.Colors.textTertiary)
                .opacity(canOpen ? 1 : 0)
                .frame(width: 8)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .contentShape(Rectangle())

        return Group {
            if canOpen {
                Button {
                    DesignTokens.selectionTick()
                    store.selectCompany(group.ticker)
                } label: {
                    rowContent
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .combine)
                .accessibilityHint("查看 \(group.ticker) 详情与分笔持仓")
            } else {
                rowContent
                    .accessibilityElement(children: .combine)
            }
        }
        .contextMenu {
            if canOpen {
                Button {
                    store.selectCompany(group.ticker)
                } label: {
                    Label("查看 \(group.ticker) 研究与技术面", systemImage: "chart.xyaxis.line")
                }
            }
            Button {
                store.askAgent(
                    prompt: "请结合我合计持有的 \(group.ticker)（含期权净占比 \(PositionWeightIndicator.format(group.netWeightPct))），评估叠加集中度与主要风险。",
                    attachments: [
                        .init(kind: "ticker", ticker: group.ticker, label: group.ticker),
                        .init(kind: "portfolio_snapshot", ticker: nil, label: "当前持仓快照")
                    ]
                )
            } label: {
                Label("让 Spontra 分析 \(group.ticker) 敞口", systemImage: "sparkles")
            }
            Button {
                store.askAgent(
                    prompt: "如果我想降低 \(group.ticker) 的叠加仓位，请帮我做一次只读调仓压测推演。",
                    attachments: [
                        .init(kind: "ticker", ticker: group.ticker, label: group.ticker),
                        .init(kind: "rebalance_request", ticker: nil, label: "调仓压测推演")
                    ]
                )
            } label: {
                Label("发起 \(group.ticker) 调仓压测", systemImage: "slider.horizontal.3")
            }
        }
    }

    private func weightBarRow(
        signedWeightPct: Double,
        maxWeight: Double,
        isETF: Bool,
        isOption: Bool
    ) -> some View {
        let magnitude = abs(signedWeightPct)
        let isShort = signedWeightPct < -0.05
        let isConcentrated = !isETF && magnitude >= PositionWeightIndicator.concentrationThreshold
        let barColor: Color = if isShort {
            DesignTokens.Colors.financialDown
        } else if isConcentrated {
            DesignTokens.Colors.financialShift
        } else if isOption {
            DesignTokens.Colors.financialShift.opacity(0.85)
        } else if isETF {
            DesignTokens.Colors.techCyan
        } else {
            DesignTokens.Colors.techBlue
        }
        let labelColor: Color = if isShort {
            DesignTokens.Colors.financialDown
        } else if isConcentrated {
            DesignTokens.Colors.financialShift
        } else {
            DesignTokens.Colors.textTertiary
        }
        let ratio = min(max(magnitude / max(maxWeight, 1), 0.03), 1.0)

        return HStack(spacing: 8) {
            GeometryReader { geo in
                Capsule()
                    .fill(DesignTokens.Colors.weightRingTrack)
                    .overlay(alignment: .leading) {
                        Capsule()
                            .fill(barColor.opacity(0.86))
                            .frame(width: max(6, geo.size.width * ratio))
                    }
            }
            .frame(height: 3.5)
            .accessibilityHidden(true)

            Text("占比 \(PositionWeightIndicator.format(signedWeightPct))")
                .font(DesignTokens.Typography.microNumeric)
                .foregroundStyle(labelColor)
                .fixedSize()
        }
    }

    @ViewBuilder
    private func secondaryMetricView(for pos: PortfolioPositionDTO) -> some View {
        if holdingsSort == .dayChange {
            let day = PortfolioHoldingsMetrics.resolvedPositionDayChange(
                for: pos,
                marketDailyByTicker: store.marketDailyByTicker
            )
            if day.nativePnl != nil || day.changePct != nil {
                let isGain = (day.nativePnl ?? day.changePct ?? 0) >= 0
                let parts = [
                    day.nativePnl.map { FinanceFormat.signedCurrency($0, code: pos.currency) },
                    day.changePct.map { "(\(FinanceFormat.signedPct($0, digits: 2)))" },
                ].compactMap { $0 }
                Text(parts.joined(separator: " "))
                    .font(DesignTokens.Typography.metaNumeric)
                    .foregroundStyle(isGain ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                    .fixedSize()
            } else {
                Text("今日 —")
                    .font(DesignTokens.Typography.metaNumeric)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                    .fixedSize()
            }
        } else if let pnl = pos.unrealizedPnl, pnl.isFinite {
            let isGain = pnl >= 0
            let pct = PortfolioHoldingsMetrics.resolvedUnrealizedPnlPct(for: pos)
            let pctPart = pct.map { " (\(FinanceFormat.signedPct($0, digits: 1)))" } ?? ""
            Text("\(formattedSignedPnl(pnl, code: pos.currency))\(pctPart)")
                .font(DesignTokens.Typography.metaNumeric)
                .foregroundStyle(isGain ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                .fixedSize()
        } else {
            Text("—")
                .font(DesignTokens.Typography.metaNumeric)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
        }
    }

    @ViewBuilder
    private func groupSecondaryMetricView(_ group: PortfolioUnderlyingGroup, baseCurrency: String) -> some View {
        if holdingsSort == .dayChange {
            if let dayPnl = group.totalBaseDayPnl {
                let isGain = dayPnl >= 0
                let pctPart = group.weightedDayChangePct.map { " (\(FinanceFormat.signedPct($0, digits: 2)))" } ?? ""
                Text("\(FinanceFormat.signedCurrency(dayPnl, code: baseCurrency))\(pctPart)")
                    .font(DesignTokens.Typography.metaNumeric)
                    .foregroundStyle(isGain ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                    .fixedSize()
            } else {
                Text("今日 —")
                    .font(DesignTokens.Typography.metaNumeric)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
            }
        } else if let pnl = group.totalBaseUnrealizedPnl {
            let isGain = pnl >= 0
            let pctPart = group.totalBaseUnrealizedPnlPct.map { " (\(FinanceFormat.signedPct($0, digits: 1)))" } ?? ""
            Text("\(FinanceFormat.signedCurrency(pnl, code: baseCurrency))\(pctPart)")
                .font(DesignTokens.Typography.metaNumeric)
                .foregroundStyle(isGain ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                .fixedSize()
        } else {
            Text("—")
                .font(DesignTokens.Typography.metaNumeric)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
        }
    }

    private func compactTag(_ text: String, tint: Color) -> some View {
        Text(text)
            .font(DesignTokens.Typography.badge)
            .foregroundStyle(tint)
            .padding(.horizontal, 5.5)
            .padding(.vertical, 1.5)
            .background(tint.opacity(0.13), in: Capsule())
            .fixedSize()
    }

    private func resolvedShortAssetName(
        for pos: PortfolioPositionDTO,
        symbol: String,
        companyMap: [String: HomeCompanyDTO]
    ) -> String? {
        let candidate = companyMap[symbol]?.displayName
            ?? pos.description?.trimmedNonEmpty
            ?? HomeCompanyDTO.fallbackDisplayName(for: symbol)
        guard let candidate, candidate.caseInsensitiveCompare(symbol) != .orderedSame else {
            return nil
        }
        return candidate
    }

    private func researchValuationTag(_ link: PortfolioResearchLinkDTO?) -> (label: String, tint: Color)? {
        guard let link, link.covered else { return nil }
        switch link.pricePosition {
        case "below":
            return ("低于估值区间", DesignTokens.Colors.financialUp)
        case "above":
            return ("高于估值区间", DesignTokens.Colors.financialShift)
        case "within":
            return ("估值区间内", DesignTokens.Colors.techCyan)
        default:
            return ("研究覆盖", DesignTokens.Colors.techBlue)
        }
    }

    private func positionSubtitleLine(pos: PortfolioPositionDTO, showAccountTag: Bool) -> String {
        var parts: [String] = []
        if let opt = pos.optionDetails {
            let contracts = FinanceFormat.quantity(abs(pos.quantity))
            parts.append("\(pos.quantity < 0 ? "卖 " : "")\(contracts) 张")
            if !opt.expirationDate.isEmpty {
                parts.append(shortExpiryDate(opt.expirationDate))
            }
            if let notional = opt.notionalValue, notional.isFinite, abs(notional) > 1 {
                parts.append("名义 \(FinanceFormat.compactMoney(abs(notional), currency: pos.currency, compactThousands: true))")
            }
        } else {
            parts.append("\(FinanceFormat.quantity(pos.quantity)) 股")
            let unitCost = PortfolioHoldingsMetrics.resolvedCostBasisUnit(for: pos)
            let unitPrice = PortfolioHoldingsMetrics.resolvedUnitPrice(for: pos)
            if let unitCost, let unitPrice, abs(unitCost - unitPrice) > 0.005 {
                parts.append("\(formattedUnitPrice(unitCost, currency: pos.currency)) → \(formattedUnitPrice(unitPrice, currency: pos.currency))")
            } else if let unitPrice {
                parts.append("现价 \(formattedUnitPrice(unitPrice, currency: pos.currency))")
            }
        }
        if showAccountTag, let shortAcct = pos.accountName.trimmedNonEmpty {
            parts.append(shortAcct)
        }
        return parts.joined(separator: " · ")
    }

    private func shortExpiryDate(_ isoDate: String) -> String {
        let trimmed = FinanceFormat.isoDay(isoDate)
        if trimmed.count == 10 {
            let idx = trimmed.index(trimmed.startIndex, offsetBy: 2)
            return trimmed[idx...].replacingOccurrences(of: "-", with: ".")
        }
        return FinanceFormat.dotDate(isoDate)
    }

    private func formattedMetricMoney(_ amount: Double, currency: String) -> String {
        if abs(amount) >= 1_000_000 {
            return FinanceFormat.compactMoney(amount, currency: currency, compactThousands: true)
        }
        return FinanceFormat.currency(amount, code: currency)
    }

    private func formattedUnitPrice(_ value: Double, currency: String) -> String {
        let symbol = FinanceFormat.currencySymbol(for: currency)
        if abs(value.rounded() - value) < 0.005 && abs(value) >= 10 {
            return String(format: "%@%.0f", symbol, value)
        }
        return String(format: "%@%.2f", symbol, value)
    }

    private func formattedSignedPnl(_ value: Double, code: String) -> String {
        if abs(value) >= 100 {
            let rounded = value.rounded()
            let sign = rounded > 0 ? "+" : (rounded < 0 ? "−" : "")
            let absInt = Int(abs(rounded))
            let grouped = absInt.formatted(.number.grouping(.automatic))
            return "\(sign)\(FinanceFormat.currencySymbol(for: code))\(grouped)"
        }
        return FinanceFormat.signedCurrency(value, code: code)
    }

    private func underlyingGroupSubtitle(_ group: PortfolioUnderlyingGroup, baseCurrency: String) -> String {
        var parts: [String] = []
        if abs(group.equityShares) > 1e-9 {
            parts.append("正股 \(FinanceFormat.quantity(group.equityShares)) 股")
        }
        if group.optionLegsCount > 0 {
            let contractsText = FinanceFormat.quantity(abs(group.netOptionContracts))
            if group.optionLegsCount == 1 {
                parts.append("期权 \(group.netOptionContracts < 0 ? "−" : "+")\(contractsText) 张")
            } else {
                parts.append("期权 \(group.optionLegsCount) 笔")
            }
            if let notional = group.totalOptionNotionalBase, abs(notional) > 1 {
                parts.append("名义 \(FinanceFormat.compactMoney(notional, currency: baseCurrency, compactThousands: true))")
            }
        }
        if parts.isEmpty {
            return "\(group.legs.count) 笔头寸"
        }
        return parts.joined(separator: " · ")
    }

    // MARK: - Layer 3A: Broker Accounts Breakdown (Flat Rows on Canvas)

    private func accountsBreakdownSection(
        dashboard: PortfolioDashboardDTO,
        activeAccountId: String
    ) -> some View {
        let canFilter = dashboard.accounts.count > 1

        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("券商账户")
                        .font(DesignTokens.Typography.sectionTitle)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                    Text("\(dashboard.accounts.count)")
                        .font(DesignTokens.Typography.bodyCompactNumeric)
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                }

                Spacer()

                if canFilter && activeAccountId != "all" {
                    Button("显示全部持仓") {
                        DesignTokens.selectionTick()
                        selectedAccountId = "all"
                    }
                    .font(DesignTokens.Typography.metaEmphasis)
                    .foregroundStyle(DesignTokens.Colors.techBlue)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                } else if let macro = dashboard.marketContext.macroRegime {
                    Text("宏观：\(macroLabel(macro)) · 流动性：\(liquidityLabel(dashboard.marketContext.liquidityRegime))")
                        .font(DesignTokens.Typography.micro)
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                }
            }

            VStack(spacing: 0) {
                ForEach(Array(dashboard.accounts.enumerated()), id: \.element.id) { index, acct in
                    let isSelected = canFilter && activeAccountId == acct.accountId
                    let rowBody = VStack(alignment: .leading, spacing: 5) {
                        HStack(alignment: .firstTextBaseline) {
                            HStack(spacing: 6) {
                                Text(acct.displayName)
                                    .font(DesignTokens.Typography.rowTitleStrong)
                                    .foregroundStyle(isSelected ? DesignTokens.Colors.techBlue : DesignTokens.Colors.textPrimary)

                                Text("\(acct.maskedNumber.isEmpty ? acct.brokerageName : acct.maskedNumber) · \(accountTypeLabel(acct.cashOrMargin))")
                                    .font(DesignTokens.Typography.meta)
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                                    .lineLimit(1)
                            }

                            Spacer(minLength: 8)

                            Text(
                                acct.reportedNetValue.map { FinanceFormat.currency($0.amount, code: $0.currency) }
                                    ?? FinanceFormat.currency(acct.estimatedBaseNetValue, code: dashboard.baseCurrency)
                            )
                            .font(DesignTokens.Typography.rowValue)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .fixedSize()
                        }

                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(accountBalanceSummary(acct))
                                .font(DesignTokens.Typography.microNumeric)
                                .foregroundStyle(
                                    (acct.marginLoans?.isEmpty == false)
                                        ? DesignTokens.Colors.financialShift
                                        : DesignTokens.Colors.textSecondary
                                )
                                .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)

                            Spacer(minLength: 6)

                            if let pct = acct.allocationPct {
                                Text(String(format: "占比 %.1f%% · %d 笔", pct, acct.positionsCount))
                                    .font(DesignTokens.Typography.microNumeric)
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                                    .fixedSize()
                            }
                        }
                    }
                    .padding(.vertical, 10)
                    .contentShape(Rectangle())

                    if canFilter {
                        Button {
                            DesignTokens.selectionTick()
                            selectedAccountId = isSelected ? "all" : acct.accountId
                        } label: {
                            rowBody
                        }
                        .buttonStyle(.plain)
                        .accessibilityElement(children: .combine)
                        .accessibilityAddTraits(isSelected ? .isSelected : [])
                        .accessibilityHint(isSelected ? "轻点恢复查看全部账户持仓" : "轻点仅筛选该账户下的持仓")
                    } else {
                        rowBody
                            .accessibilityElement(children: .combine)
                    }

                    if index < dashboard.accounts.count - 1 {
                        Divider().overlay(DesignTokens.Colors.hairline)
                    }
                }
            }
        }
    }

    private func accountBalanceSummary(_ acct: PortfolioAccountDTO) -> String {
        var parts: [String] = []
        if !acct.cashBalances.isEmpty {
            let cash = acct.cashBalances
                .map { FinanceFormat.currency($0.amount, code: $0.currency) }
                .joined(separator: " / ")
            parts.append("现金 \(cash)")
        }
        if let bp = acct.buyingPower, !bp.isEmpty {
            let power = bp
                .map { FinanceFormat.currency($0.amount, code: $0.currency) }
                .joined(separator: " / ")
            parts.append("买力 \(power)")
        }
        if let loans = acct.marginLoans, !loans.isEmpty {
            let debt = loans
                .map { FinanceFormat.currency($0.amount, code: $0.currency) }
                .joined(separator: " / ")
            parts.append("融资 \(debt)")
        }
        if parts.isEmpty {
            return "同步于 \(FinanceFormat.monthDayTime(acct.balancesAsOf ?? acct.positionsAsOf))"
        }
        return parts.joined(separator: " · ")
    }

    // MARK: - Layer 3B: AI Risk Diagnosis & Stress Tests (Flat Editorial Layout)

    private func riskAndStressSection(_ dashboard: PortfolioDashboardDTO) -> some View {
        let snapshot = dashboard.snapshot
        let stressTests = snapshot?.stressTests ?? []
        let canDiagnose = !(snapshot?.positions.isEmpty ?? true)

        return VStack(alignment: .leading, spacing: 18) {
            // AI Diagnosis Header & Trigger
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .center, spacing: 8) {
                    Text("组合风控与诊断")
                        .font(DesignTokens.Typography.sectionTitle)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)

                    if let rating = dashboard.diagnosis?.riskRating {
                        riskRatingBadge(rating)
                    }

                    Spacer(minLength: 4)

                    if canDiagnose {
                        Button {
                            DesignTokens.lightImpact()
                            Task { await store.diagnosePortfolio() }
                        } label: {
                            HStack(spacing: 5) {
                                if store.isDiagnosingPortfolio {
                                    ProgressView().controlSize(.mini)
                                } else {
                                    Image(systemName: "sparkles")
                                        .font(DesignTokens.Typography.metaEmphasis)
                                }
                                Text(store.isDiagnosingPortfolio ? "诊断中…" : (dashboard.diagnosis == nil ? "AI 诊断" : "重新诊断"))
                                    .font(DesignTokens.Typography.metaEmphasis)
                            }
                            .foregroundStyle(DesignTokens.Colors.techBlue)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .background(DesignTokens.Colors.techBlue.opacity(0.12), in: Capsule())
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(store.isDiagnosingPortfolio)
                        .accessibilityLabel("生成 AI 组合风控诊断")
                    }
                }

                if let diagnosis = dashboard.diagnosis {
                    Text(diagnosis.headline)
                        .font(DesignTokens.Typography.cardTitle)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)

                    Text(diagnosis.summary)
                        .font(DesignTokens.Typography.bodyCompact)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .lineSpacing(3)
                        .fixedSize(horizontal: false, vertical: true)

                    if !diagnosis.topRisks.isEmpty || !diagnosis.suggestedActions.isEmpty || !diagnosis.optionAndMarginReview.isEmpty {
                        DisclosureGroup(isExpanded: $isDiagnosisExpanded) {
                            VStack(alignment: .leading, spacing: 14) {
                                if !diagnosis.topRisks.isEmpty {
                                    VStack(alignment: .leading, spacing: 10) {
                                        Text("核心风险项")
                                            .font(DesignTokens.Typography.sectionEyebrow)
                                            .foregroundStyle(DesignTokens.Colors.textSecondary)

                                        ForEach(diagnosis.topRisks) { risk in
                                            let sev = riskSeverityPresentation(risk.severity)
                                            HStack(alignment: .top, spacing: 10) {
                                                Rectangle()
                                                    .fill(sev.color)
                                                    .frame(width: 2.5)
                                                    .clipShape(Capsule())
                                                    .padding(.vertical, 2)
                                                    .accessibilityHidden(true)

                                                VStack(alignment: .leading, spacing: 3) {
                                                    HStack(spacing: 6) {
                                                        Text(sev.label)
                                                            .font(DesignTokens.Typography.badge)
                                                            .foregroundStyle(sev.color)
                                                        Text(risk.title)
                                                            .font(DesignTokens.Typography.bodyCompactEmphasis)
                                                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                                                    }
                                                    Text(risk.detail)
                                                        .font(DesignTokens.Typography.bodyCompact)
                                                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                                                        .lineSpacing(2.5)
                                                }
                                            }
                                            .accessibilityElement(children: .combine)
                                        }
                                    }
                                }

                                if !diagnosis.optionAndMarginReview.isEmpty {
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text("期权与保证金审查")
                                            .font(DesignTokens.Typography.sectionEyebrow)
                                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                                        Text(diagnosis.optionAndMarginReview)
                                            .font(DesignTokens.Typography.bodyCompact)
                                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                                            .lineSpacing(2.5)
                                    }
                                }

                                if !diagnosis.suggestedActions.isEmpty {
                                    VStack(alignment: .leading, spacing: 10) {
                                        Text("研究参考建议")
                                            .font(DesignTokens.Typography.sectionEyebrow)
                                            .foregroundStyle(DesignTokens.Colors.textSecondary)

                                        ForEach(diagnosis.suggestedActions) { act in
                                            let prio = actionPriorityPresentation(act.priority)
                                            HStack(alignment: .top, spacing: 10) {
                                                Rectangle()
                                                    .fill(prio.color)
                                                    .frame(width: 2.5)
                                                    .clipShape(Capsule())
                                                    .padding(.vertical, 2)
                                                    .accessibilityHidden(true)

                                                VStack(alignment: .leading, spacing: 3) {
                                                    HStack(spacing: 6) {
                                                        Text(prio.label)
                                                            .font(DesignTokens.Typography.badge)
                                                            .foregroundStyle(prio.color)
                                                        Text(act.action)
                                                            .font(DesignTokens.Typography.bodyCompactEmphasis)
                                                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                                                    }
                                                    Text(act.rationale)
                                                        .font(DesignTokens.Typography.bodyCompact)
                                                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                                                        .lineSpacing(2.5)
                                                }
                                            }
                                            .accessibilityElement(children: .combine)
                                        }
                                    }
                                }
                            }
                            .padding(.top, 10)
                        } label: {
                            Text(isDiagnosisExpanded ? "收起风险清单与研究建议" : "展开风险清单与研究建议")
                                .font(DesignTokens.Typography.bodyCompactEmphasis)
                                .foregroundStyle(DesignTokens.Colors.techBlue)
                                .frame(minHeight: 44, alignment: .leading)
                        }
                        .tint(DesignTokens.Colors.techBlue)
                    }

                    Button {
                        store.askAgent(
                            prompt: "针对最新组合风控诊断「\(diagnosis.headline)」，请帮我梳理优先处理顺序并做一次只读调仓压测。",
                            attachments: [
                                .init(kind: "portfolio_snapshot", ticker: nil, label: "当前持仓快照"),
                                .init(kind: "rebalance_request", ticker: nil, label: "调仓压测推演")
                            ]
                        )
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "bubble.left.and.text.bubble.right")
                                .font(DesignTokens.Typography.badge)
                            Text("在对话中追问并推演调仓")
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

                    HStack {
                        Text("\(diagnosis.model) · \(FinanceFormat.monthDayTime(diagnosis.createdAt))")
                            .font(DesignTokens.Typography.microNumeric)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                        Spacer()
                        if dashboard.diagnosisHistory.count > 1 {
                            Menu("历史诊断 (\(dashboard.diagnosisHistory.count))") {
                                ForEach(dashboard.diagnosisHistory) { item in
                                    Button("\(FinanceFormat.monthDayTime(item.createdAt)) · \(item.headline)") {
                                        Task { await store.loadPortfolio(force: false, diagnosisId: item.diagnosisId) }
                                    }
                                }
                            }
                            .font(DesignTokens.Typography.metaEmphasis)
                            .foregroundStyle(DesignTokens.Colors.techBlue)
                        }
                    }
                } else {
                    Text("结合当前各账户仓位权重、期权名义敞口与宏观体制，按需生成组合风险诊断。")
                        .font(DesignTokens.Typography.bodyCompact)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
            }

            // Flat Stress Tests (Matches ValuationStageView PriceHurdle Bars)
            if !stressTests.isEmpty {
                let maxAbsPct = max(stressTests.map { abs($0.estimatedDrawdownPct) }.max() ?? 1, 1)

                VStack(alignment: .leading, spacing: 11) {
                    Text("情景压力测试")
                        .font(DesignTokens.Typography.subSectionTitle)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)

                    ForEach(stressTests) { item in
                        let isPositive = item.estimatedDrawdownPct >= 0
                        let tone = isPositive ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown
                        let ratio = min(max(abs(item.estimatedDrawdownPct) / maxAbsPct, 0.05), 1.0)

                        VStack(alignment: .leading, spacing: 5) {
                            HStack(alignment: .firstTextBaseline) {
                                Text(item.label)
                                    .font(DesignTokens.Typography.bodyCompact)
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                                Spacer(minLength: 8)
                                HStack(spacing: 8) {
                                    Text(FinanceFormat.signedCurrency(item.estimatedPnl, code: dashboard.baseCurrency))
                                        .font(DesignTokens.Typography.metaNumeric)
                                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                                    Text(String(format: "%+.2f%%", item.estimatedDrawdownPct))
                                        .font(DesignTokens.Typography.rowValue)
                                        .foregroundStyle(tone)
                                        .frame(minWidth: 66, alignment: .trailing)
                                }
                            }

                            GeometryReader { geo in
                                Capsule()
                                    .fill(DesignTokens.Colors.elevated)
                                    .overlay(alignment: .leading) {
                                        Capsule()
                                            .fill(tone.opacity(0.76))
                                            .frame(width: geo.size.width * ratio)
                                    }
                            }
                            .frame(height: 4.5)
                            .accessibilityHidden(true)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
            }
        }
    }

    // MARK: - Layer 3C: Recent Orders, Transactions & Quiet Footer

    private func activityAndFooterSection(_ dashboard: PortfolioDashboardDTO) -> some View {
        let hasOrders = !dashboard.recentOrders.isEmpty
        let hasTransactions = !dashboard.transactions.isEmpty
        let effectiveTab: ActivityTab = if hasOrders && hasTransactions {
            activityTab
        } else if hasOrders {
            .orders
        } else {
            .transactions
        }

        return VStack(alignment: .leading, spacing: 12) {
            if !hasOrders && !hasTransactions {
                Text("近 24 小时无委托记录 · 近 30 天无资金与交易流水")
                    .font(DesignTokens.Typography.meta)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
            } else {
                HStack(alignment: .center, spacing: 18) {
                    if hasOrders && hasTransactions {
                        ForEach(ActivityTab.allCases) { tab in
                            let count = tab == .orders ? dashboard.recentOrders.count : dashboard.transactions.count
                            let active = effectiveTab == tab
                            Button {
                                guard activityTab != tab else { return }
                                DesignTokens.selectionTick()
                                withAnimation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion)) {
                                    activityTab = tab
                                }
                            } label: {
                                HStack(spacing: 4) {
                                    Text(tab.rawValue)
                                        .font(active ? DesignTokens.Typography.rowTitleStrong : DesignTokens.Typography.rowTitle)
                                        .foregroundStyle(active ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
                                    Text("\(count)")
                                        .font(DesignTokens.Typography.metaNumeric)
                                        .foregroundStyle(active ? DesignTokens.Colors.techBlue : DesignTokens.Colors.textTertiary)
                                }
                                .padding(.bottom, 6)
                                .frame(minHeight: 44, alignment: .bottom)
                                .overlay(alignment: .bottom) {
                                    if active {
                                        Capsule()
                                            .fill(DesignTokens.Colors.techBlue)
                                            .frame(height: 2.5)
                                            .matchedGeometryEffect(id: "portfolioActivityTabUnderline", in: activityUnderlineNamespace)
                                    }
                                }
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(active ? .isSelected : [])
                        }
                    } else {
                        Text(hasOrders ? "近 24 小时委托 (\(dashboard.recentOrders.count))" : "近期交易流水 (\(dashboard.transactions.count))")
                            .font(DesignTokens.Typography.sectionTitle)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                    }
                    Spacer()
                }

                if effectiveTab == .orders {
                    let orders = Array(dashboard.recentOrders.prefix(15))
                    VStack(spacing: 0) {
                        ForEach(Array(orders.enumerated()), id: \.element.id) { index, order in
                            HStack(alignment: .firstTextBaseline, spacing: 10) {
                                VStack(alignment: .leading, spacing: 2) {
                                    HStack(spacing: 6) {
                                        Text(order.symbol)
                                            .font(DesignTokens.Typography.ticker)
                                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                                        compactTag(
                                            orderActionLabel(order.action),
                                            tint: orderActionTint(order.action)
                                        )
                                    }
                                    Text("\(order.accountName) · \(orderTypeLabel(order.orderType)) · \(orderStatusLabel(order.status))")
                                        .font(DesignTokens.Typography.micro)
                                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                                        .lineLimit(1)
                                }

                                Spacer(minLength: 8)

                                VStack(alignment: .trailing, spacing: 2) {
                                    Text("\(FinanceFormat.quantity(order.filledQuantity ?? 0)) / \(order.totalQuantity.map(FinanceFormat.quantity) ?? "—")")
                                        .font(DesignTokens.Typography.rowValue)
                                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                                    Text(FinanceFormat.monthDayTime(order.timePlaced))
                                        .font(DesignTokens.Typography.microNumeric)
                                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                                }
                            }
                            .padding(.vertical, 9)
                            .accessibilityElement(children: .combine)

                            if index < orders.count - 1 {
                                Divider().overlay(DesignTokens.Colors.hairline)
                            }
                        }
                    }
                } else {
                    let txs = Array(dashboard.transactions.prefix(20))
                    VStack(spacing: 0) {
                        ForEach(Array(txs.enumerated()), id: \.element.id) { index, tx in
                            HStack(alignment: .firstTextBaseline, spacing: 10) {
                                VStack(alignment: .leading, spacing: 2) {
                                    HStack(spacing: 6) {
                                        Text(tx.symbol ?? orderActionLabel(tx.type))
                                            .font(DesignTokens.Typography.rowTitleStrong)
                                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                                        if tx.symbol != nil {
                                            compactTag(
                                                orderActionLabel(tx.type),
                                                tint: orderActionTint(tx.type)
                                            )
                                        }
                                    }
                                    Text(tx.description.trimmedNonEmpty ?? tx.accountName)
                                        .font(DesignTokens.Typography.micro)
                                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                                        .lineLimit(1)
                                }

                                Spacer(minLength: 8)

                                VStack(alignment: .trailing, spacing: 2) {
                                    Text(FinanceFormat.signedCurrency(tx.amount, code: tx.currency ?? dashboard.baseCurrency))
                                        .font(DesignTokens.Typography.rowValue)
                                        .foregroundStyle((tx.amount ?? 0) > 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.textPrimary)
                                    Text(FinanceFormat.monthDayTime(tx.date))
                                        .font(DesignTokens.Typography.microNumeric)
                                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                                }
                            }
                            .padding(.vertical, 9)
                            .accessibilityElement(children: .combine)

                            if index < txs.count - 1 {
                                Divider().overlay(DesignTokens.Colors.hairline)
                            }
                        }
                    }
                }
            }

            if !dashboard.fxNote.isEmpty {
                Text(dashboard.fxNote)
                    .font(DesignTokens.Typography.micro)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                    .padding(.top, 2)
            }
        }
    }

    // MARK: - Formatting & Semantic Mapping Helpers

    private func resolvedPortfolioDayChange(
        snapshot: PortfolioRiskSnapshotDTO?,
        currency: String
    ) -> (text: String, isPositive: Bool)? {
        guard let snapshot else { return nil }
        var pnl = snapshot.exposure.dayPnl
        var pct = snapshot.exposure.dayChangePct

        if pnl == nil && pct == nil {
            var daySum: Double = 0
            var hasComputed = false
            for pos in snapshot.positions where !pos.cashEquivalent && !PortfolioHoldingsMetrics.isOption(pos) {
                let day = PortfolioHoldingsMetrics.resolvedPositionDayChange(
                    for: pos,
                    marketDailyByTicker: store.marketDailyByTicker
                )
                if let baseDay = day.basePnl, baseDay.isFinite {
                    daySum += baseDay
                    hasComputed = true
                }
            }
            if hasComputed {
                pnl = daySum
                let priorClose = snapshot.exposure.netEquity - daySum
                if priorClose > 0.01 {
                    pct = (daySum / priorClose) * 100
                }
            }
        }

        guard (pnl?.isFinite == true) || (pct?.isFinite == true) else { return nil }
        let isPositive = (pnl ?? pct ?? 0) >= 0
        var parts: [String] = []
        if let pnl, pnl.isFinite {
            parts.append(FinanceFormat.signedCurrency(pnl, code: currency))
        }
        if let pct, pct.isFinite {
            let formatted = FinanceFormat.signedPct(pct, digits: 2)
            parts.append(parts.isEmpty ? formatted : "(\(formatted))")
        }
        return (parts.joined(separator: " "), isPositive)
    }

    private func marginStatusShortLabel(_ status: String) -> String {
        switch status {
        case "healthy": "充足"
        case "watch": "关注"
        default: "预警"
        }
    }

    private func riskRatingBadge(_ rating: String) -> some View {
        let (label, color): (String, Color) = switch rating {
        case "low": ("低风险", DesignTokens.Colors.financialUp)
        case "moderate": ("中等风险", DesignTokens.Colors.techBlue)
        case "elevated": ("偏高风险", DesignTokens.Colors.financialShift)
        default: ("高风险", DesignTokens.Colors.financialDown)
        }
        return Text(label)
            .font(DesignTokens.Typography.badge)
            .foregroundStyle(color)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(color.opacity(0.14), in: Capsule())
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

    private func riskSeverityPresentation(_ raw: String) -> (label: String, color: Color) {
        switch raw.lowercased() {
        case "critical", "high": ("高风险", DesignTokens.Colors.financialDown)
        case "medium", "moderate", "elevated": ("中风险", DesignTokens.Colors.financialShift)
        default: ("低风险", DesignTokens.Colors.financialUp)
        }
    }

    private func actionPriorityPresentation(_ raw: String) -> (label: String, color: Color) {
        switch raw.lowercased() {
        case "p0", "p1", "high": ("优先", DesignTokens.Colors.financialDown)
        case "p2", "medium": ("次优先", DesignTokens.Colors.financialShift)
        default: ("建议", DesignTokens.Colors.techBlue)
        }
    }

    private func accountTypeLabel(_ raw: String) -> String {
        switch raw.lowercased() {
        case "margin": "融资账户"
        case "cash": "现金账户"
        default: raw
        }
    }

    private func orderActionLabel(_ raw: String) -> String {
        switch raw.uppercased() {
        case "BUY": "买入"
        case "SELL": "卖出"
        case "DIVIDEND": "股息"
        case "DEPOSIT", "CONTRIBUTION": "入金"
        case "WITHDRAWAL": "出金"
        case "FEE": "费用"
        case "INTEREST": "利息"
        default: raw.uppercased()
        }
    }

    private func orderActionTint(_ raw: String) -> Color {
        switch raw.uppercased() {
        case "BUY", "DIVIDEND", "DEPOSIT", "CONTRIBUTION":
            DesignTokens.Colors.financialUp
        case "SELL", "WITHDRAWAL", "FEE":
            DesignTokens.Colors.financialDown
        default:
            DesignTokens.Colors.textSecondary
        }
    }

    private func orderTypeLabel(_ raw: String) -> String {
        switch raw.uppercased() {
        case "LIMIT": "限价"
        case "MARKET": "市价"
        case "STOP": "止损"
        case "STOP_LIMIT": "止损限价"
        default: raw.uppercased()
        }
    }

    private func orderStatusLabel(_ raw: String) -> String {
        switch raw.uppercased() {
        case "EXECUTED", "FILLED": "已成交"
        case "OPEN", "PENDING", "SUBMITTED": "挂单中"
        case "CANCELLED", "CANCELED": "已撤单"
        case "PARTIAL": "部分成交"
        default: raw.uppercased()
        }
    }

    private func macroLabel(_ raw: String) -> String {
        switch raw {
        case "goldilocks": "温和增长"
        case "reflation": "再通胀"
        case "stagflation": "滞胀压力"
        case "recession_risk": "衰退防御"
        default: "中性换挡"
        }
    }

    private func liquidityLabel(_ raw: String?) -> String {
        switch raw {
        case "risk_on_easing": "宽松"
        case "neutral_mixed": "中性"
        case "tightening_fragile": "收紧"
        case "deleveraging_stress": "去杠杆"
        default: "—"
        }
    }
}

private extension Optional where Wrapped == String {
    var isNil: Bool { self == nil }
}

#if DEBUG
#Preview("完整持仓 · 深色") {
    let store = SpontraStore()
    store.activeDestination = .portfolio
    store.debugPortfolioDashboard = PortfolioPreviewFixtures.populated
    return PortfolioStageView()
        .environment(store)
        .preferredColorScheme(.dark)
}

#Preview("完整持仓 · 浅色") {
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
