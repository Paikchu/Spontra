import SwiftUI
import UniformTypeIdentifiers

struct WorkspaceSidebar: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @State private var pullDownOffset: CGFloat = 0
    @State private var draggingTicker: String?

    var isDocked = false
    var topSafeAreaInset: CGFloat = 0
    var bottomSafeAreaInset: CGFloat = 0

    private static let scrollCoordinateSpace = "workspaceSidebarScroll"

    private var outerHorizontalInset: CGFloat { isDocked ? 6 : 14 }
    private var rowInset: CGFloat { isDocked ? 10 : 14 }
    private var contentLeadingInset: CGFloat { outerHorizontalInset + rowInset }

    private var topRestInset: CGFloat {
        topSafeAreaInset + DesignTokens.Layout.drawerSidebarTopOffset
    }

    private var bottomRestInset: CGFloat {
        bottomSafeAreaInset + DesignTokens.Layout.menuBottomClearance
    }

    private var topFadeHeight: CGFloat {
        max(28, topSafeAreaInset + 18)
    }

    private var topBlurStartY: CGFloat {
        max(30, topSafeAreaInset + 22)
    }

    private var bottomFadeHeight: CGFloat {
        bottomSafeAreaInset + 64
    }

    private var pullDownExtraGap: CGFloat {
        guard !reduceMotion, pullDownOffset > 0.5 else { return 0 }
        let maxGapPerItem: CGFloat = 14
        let damping: CGFloat = 70
        return (maxGapPerItem * pullDownOffset) / (pullDownOffset + damping)
    }

    private var rowHighlightFill: Color {
        if isDocked || reduceTransparency {
            return DesignTokens.Colors.elevated
        }
        return colorScheme == .dark ? Color.white.opacity(0.10) : Color.black.opacity(0.06)
    }

    var body: some View {
        if isDocked {
            VStack(spacing: 0) {
                sidebarScrollView
                    .contentMargins(.top, DesignTokens.Layout.dockedSidebarTopOffset, for: .scrollContent)
                    .contentMargins(.bottom, 16, for: .scrollContent)

                Divider().overlay(DesignTokens.Colors.hairline)

                MenuBottomFloatingBar(isCompact: true)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
            }
            .background(DesignTokens.Colors.canvas)
        } else {
            sidebarScrollView
                .contentMargins(.top, topRestInset, for: .scrollContent)
                .contentMargins(.bottom, bottomRestInset, for: .scrollContent)
                .mask { drawerEdgeFadeMask }
                .ignoresSafeArea(edges: [.top, .bottom])
                .onChange(of: store.isMenuOpen) { _, isOpen in
                    if !isOpen {
                        pullDownOffset = 0
                        draggingTicker = nil
                    }
                }
        }
    }

    private var drawerEdgeFadeMask: some View {
        VStack(spacing: 0) {
            LinearGradient(
                stops: [
                    .init(color: .clear, location: 0.0),
                    .init(color: .black.opacity(0.18), location: 0.22),
                    .init(color: .black.opacity(0.62), location: 0.56),
                    .init(color: .black.opacity(0.94), location: 0.84),
                    .init(color: .black, location: 1.0)
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: topFadeHeight)

            Color.black

            LinearGradient(
                stops: [
                    .init(color: .black, location: 0.0),
                    .init(color: .black.opacity(0.84), location: 0.36),
                    .init(color: .black.opacity(0.34), location: 0.76),
                    .init(color: .clear, location: 1.0)
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: bottomFadeHeight)
        }
    }

    private static let integerDecimalFormatter: NumberFormatter = {
        let f = NumberFormatter()
        f.numberStyle = .decimal
        f.maximumFractionDigits = 0
        f.minimumFractionDigits = 0
        return f
    }()

    private static let fractionalDecimalFormatter: NumberFormatter = {
        let f = NumberFormatter()
        f.numberStyle = .decimal
        f.maximumFractionDigits = 2
        f.minimumFractionDigits = 2
        return f
    }()

    private var portfolioHeroState: SidebarPortfolioHeroState? {
        if let dashboard = store.displayPortfolioDashboard {
            if dashboard.configured, !dashboard.accounts.isEmpty, let snapshot = dashboard.snapshot {
                let base = dashboard.baseCurrency.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
                let resolvedBase = base.isEmpty ? "USD" : base

                var resolvedDayPnl = snapshot.exposure.dayPnl
                var resolvedDayChangePct = snapshot.exposure.dayChangePct

                if resolvedDayPnl == nil && resolvedDayChangePct == nil {
                    var daySum: Double = 0
                    var hasComputed = false
                    for pos in snapshot.positions where !pos.cashEquivalent {
                        let type = pos.assetType.lowercased()
                        guard type == "equity" || type == "etf" || type == "crypto" else { continue }
                        let ticker = pos.ticker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
                        guard let daily = store.marketDailyByTicker[ticker],
                              let live = daily.livePrice,
                              let prev = daily.previousClose,
                              live.isFinite, prev.isFinite, live > 0, prev > 0 else {
                            continue
                        }
                        let r = (live - prev) / prev
                        guard 1 + r > 0.01 else { continue }
                        daySum += pos.estimatedBaseMarketValue * (r / (1 + r))
                        hasComputed = true
                    }
                    if hasComputed {
                        resolvedDayPnl = daySum
                        let priorCloseEquity = snapshot.exposure.netEquity - daySum
                        if priorCloseEquity > 0.01 {
                            resolvedDayChangePct = (daySum / priorCloseEquity) * 100
                        }
                    }
                }

                let hasServerSyncError = !(dashboard.cache?.lastSyncError?
                    .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
                let syncFailureDateText: String? = if store.portfolioSyncFailed || hasServerSyncError {
                    formattedSyncDate(for: dashboard)
                } else {
                    nil
                }

                return .populated(.init(
                    baseCurrency: resolvedBase,
                    netEquity: snapshot.exposure.netEquity,
                    dayPnl: resolvedDayPnl,
                    dayChangePct: resolvedDayChangePct,
                    syncFailureDateText: syncFailureDateText
                ))
            }
            if dashboard.configured, dashboard.accounts.isEmpty, !dashboard.connections.isEmpty,
               dashboard.brokerDisconnectionLabel == nil {
                return .syncing(detail: "等待券商回传账户数据")
            }
            return nil
        }

        if store.account.isSignedIn, store.isLoadingPortfolio {
            return .syncing(detail: "正在拉取持仓快照…")
        }
        return nil
    }

    private func formattedSyncDate(for dashboard: PortfolioDashboardDTO) -> String {
        if let raw = dashboard.cache?.syncedAt?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty {
            return FinanceFormat.monthDayTime(raw)
        }
        let retrieved = dashboard.retrievedAt.trimmingCharacters(in: .whitespacesAndNewlines)
        if !retrieved.isEmpty {
            return FinanceFormat.monthDayTime(retrieved)
        }
        if let loadedAt = store.portfolioLoadedAt {
            return FinanceFormat.monthDayTime(loadedAt)
        }
        return "未知时间"
    }
    private func formattedDecimalMagnitude(_ amount: Double) -> String {
        let absVal = abs(amount)
        let formatter = absVal >= 1000 ? Self.integerDecimalFormatter : Self.fractionalDecimalFormatter
        return formatter.string(from: NSNumber(value: absVal)) ?? String(format: absVal >= 1000 ? "%.0f" : "%.2f", absVal)
    }

    private func formattedSignedDayChange(dayPnl: Double?, dayChangePct: Double?, currencyCode: String) -> String {
        if let dayPnl, dayPnl.isFinite {
            let sign = dayPnl > 0 ? "+" : (dayPnl < 0 ? "−" : "")
            let amountPart = "\(sign)\(FinanceFormat.currencySymbol(for: currencyCode))\(formattedDecimalMagnitude(dayPnl))"
            guard let pct = dayChangePct, pct.isFinite else { return amountPart }
            let pctSign = pct > 0 ? "+" : (pct < 0 ? "−" : "")
            return "\(amountPart) (\(pctSign)\(String(format: "%.2f", abs(pct)))%)"
        }
        if let pct = dayChangePct, pct.isFinite {
            let pctSign = pct > 0 ? "+" : (pct < 0 ? "−" : "")
            return "\(pctSign)\(String(format: "%.2f", abs(pct)))%"
        }
        return ""
    }

    private var sidebarScrollView: some View {
        let heroState = portfolioHeroState
        let hasHero = heroState != nil
        let brokerBadge = store.displayPortfolioDashboard?.brokerDisconnectionLabel
        let showsFallbackPortfolioRow = !hasHero && (brokerBadge != nil || (!store.portfolioSyncFailed && store.portfolioError == nil))
        let slotShift: CGFloat = hasHero ? 1.15 : 0
        let macroSlot: CGFloat = slotShift + 1.0
        let portfolioSlot: CGFloat = macroSlot + 1.0
        let watchlistTitleSlot: CGFloat = (showsFallbackPortfolioRow ? portfolioSlot : macroSlot) + 1.1
        let watchlistRowsSlot: CGFloat = watchlistTitleSlot + 1.0

        return ScrollView(.vertical) {
            VStack(alignment: .leading, spacing: 0) {
                if let heroState {
                    portfolioHeroHeader(heroState, brokerBadge: brokerBadge)
                        .modifier(sidebarRowScrollEffect(stretchSlot: 0))
                }

                VStack(alignment: .leading, spacing: 3) {
                    primaryEntryRow(
                        icon: store.activeDestination == .home ? "house.fill" : "house",
                        title: "主页",
                        unreadCount: store.homeHeaderBadgeCount,
                        hasBreach: store.breachedGuardrailsCount > 0,
                        isSelected: store.activeDestination == .home,
                        stretchSlot: slotShift
                    ) {
                        DesignTokens.selectionTick()
                        store.selectDestination(.home)
                    }

                    primaryEntryRow(
                        icon: store.activeDestination == .macro ? "globe.asia.australia.fill" : "globe.asia.australia",
                        title: "宏观",
                        isSelected: store.activeDestination == .macro,
                        stretchSlot: macroSlot
                    ) {
                        DesignTokens.selectionTick()
                        store.selectDestination(.macro)
                    }

                    if showsFallbackPortfolioRow {
                        primaryEntryRow(
                            icon: store.activeDestination == .portfolio ? "briefcase.fill" : "briefcase",
                            title: "持仓",
                            brokerBadge: brokerBadge,
                            isSelected: store.activeDestination == .portfolio,
                            stretchSlot: portfolioSlot
                        ) {
                            DesignTokens.selectionTick()
                            store.selectDestination(.portfolio)
                        }
                    }

                }

                watchlistTitle
                    .padding(.top, isDocked ? 18 : 26)
                    .padding(.bottom, isDocked ? 6 : 10)
                    .modifier(sidebarRowScrollEffect(stretchSlot: watchlistTitleSlot))

                watchlistRows(baseStretchSlot: watchlistRowsSlot)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.always, axes: .vertical)
        .modifier(SidebarScrollEdgeEffectHiddenModifier())
        .coordinateSpace(name: Self.scrollCoordinateSpace)
        .onScrollGeometryChange(for: CGFloat.self) { geo in
            max(0, -(geo.contentOffset.y + geo.contentInsets.top))
        } action: { _, newValue in
            pullDownOffset = newValue
        }
    }

    @ViewBuilder
    private func portfolioHeroHeader(_ state: SidebarPortfolioHeroState, brokerBadge: String?) -> some View {
        switch state {
        case .populated(let summary):
            let symbol = FinanceFormat.currencySymbol(for: summary.baseCurrency)
            let amountPrefix = summary.netEquity < 0 ? "−\(symbol)" : symbol
            let accessibilityAmount = "\(amountPrefix)\(formattedDecimalMagnitude(summary.netEquity))"
            let dayChangeText = formattedSignedDayChange(
                dayPnl: summary.dayPnl,
                dayChangePct: summary.dayChangePct,
                currencyCode: summary.baseCurrency
            )
            let accessibilityDayChange = dayChangeText.isEmpty ? "" : "，今日涨跌 \(dayChangeText)"
            let accessibilitySyncHint = summary.syncFailureDateText.map { "，同步失败，数据同步于 \($0)" } ?? ""
            let accessibilityConnection = brokerBadge.map { "，券商连接\($0)" } ?? ""

            Button {
                DesignTokens.selectionTick()
                store.selectDestination(.portfolio)
            } label: {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 6) {
                        Text("总净资产")
                            .font(DesignTokens.Typography.sectionEyebrow)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                        if let syncFailureDateText = summary.syncFailureDateText {
                            HStack(spacing: 4) {
                                Image(systemName: "exclamationmark.circle.fill")
                                    .font(DesignTokens.Typography.badge)
                                Text("同步失败 · \(syncFailureDateText)")
                                    .font(DesignTokens.Typography.badgeNumeric)
                            }
                            .foregroundStyle(DesignTokens.Colors.financialShift)
                            .lineLimit(1)
                            .minimumScaleFactor(0.82)
                        }
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.right")
                            .font(DesignTokens.Typography.badge)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                            .accessibilityHidden(true)
                    }
                    .padding(.bottom, 4)

                    HStack(alignment: .firstTextBaseline, spacing: 2) {
                        Text(amountPrefix)
                            .scaledFont(size: isDocked ? 18 : 24, relativeTo: .title2, weight: .semibold)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)

                        Text(formattedDecimalMagnitude(summary.netEquity))
                            .heroMetricStyle(size: isDocked ? 30 : 42, tracking: -1.0)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .contentTransition(.numericText(value: summary.netEquity))

                        if let brokerBadge {
                            brokerDisconnectionBadge(brokerBadge)
                                .padding(.leading, 6)
                        }
                    }
                    .lineLimit(1)
                    .minimumScaleFactor(0.72)

                    if summary.dayPnl != nil || summary.dayChangePct != nil {
                        let isPositive = (summary.dayPnl ?? summary.dayChangePct ?? 0) >= 0
                        Text(dayChangeText)
                            .font(DesignTokens.Typography.rowValue)
                            .foregroundStyle(isPositive ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                            .lineLimit(1)
                            .minimumScaleFactor(0.85)
                            .padding(.top, 5)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(SidebarHeroPressStyle())
            .padding(.horizontal, contentLeadingInset)
            .padding(.bottom, isDocked ? 16 : 22)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("总净资产 \(accessibilityAmount)\(accessibilityConnection)\(accessibilityDayChange)\(accessibilitySyncHint)")
            .accessibilityHint("打开持仓详情")

        case .syncing(let detail):
            Button {
                DesignTokens.selectionTick()
                store.selectDestination(.portfolio)
            } label: {
                VStack(alignment: .leading, spacing: 0) {
                    Text("同步持仓中…")
                        .scaledFont(size: isDocked ? 20 : 26, relativeTo: .title2, weight: .bold)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)

                    Text(detail)
                        .font(DesignTokens.Typography.bodyCompact)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                        .padding(.top, 4)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(SidebarHeroPressStyle())
            .padding(.horizontal, contentLeadingInset)
            .padding(.bottom, isDocked ? 16 : 22)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("总净资产，同步持仓中，\(detail)")
            .accessibilityHint("打开持仓详情")
        }
    }

    private func sidebarRowScrollEffect(stretchSlot: CGFloat) -> SidebarRowScrollEffect {
        SidebarRowScrollEffect(
            stretchOffset: stretchSlot * pullDownExtraGap,
            blurStartY: topBlurStartY,
            scrollSpace: Self.scrollCoordinateSpace,
            enableTopBlur: !isDocked && !reduceMotion
        )
    }

    private var watchlistTitle: some View {
        let items = store.sidebarCompanies
        let hasWatched = items.contains(where: \.isWatched)
        let hasHeldOnly = items.contains(where: { $0.isHeld && !$0.isWatched })
        let title = if hasWatched && hasHeldOnly {
            "自选与持仓"
        } else if !hasWatched && hasHeldOnly {
            "持仓个股"
        } else {
            "自选公司"
        }

        return Text(title)
            .font(DesignTokens.Typography.sectionEyebrow)
            .foregroundStyle(DesignTokens.Colors.textSecondary)
            .textCase(nil)
            .padding(.leading, contentLeadingInset)
            .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder
    private func watchlistRows(baseStretchSlot: CGFloat) -> some View {
        let items = store.sidebarCompanies
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: 3) {
                ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                    companyRow(item, stretchSlot: baseStretchSlot + CGFloat(index))
                }
            }
        } else if store.isBootstrapping || (store.account.isSignedIn && ((store.account.profile == nil && store.account.isBusy) || (store.isLoadingPortfolio && store.displayPortfolioDashboard == nil))) {
            StageLoadingRow("加载公司…", verticalPadding: 4)
                .padding(.leading, contentLeadingInset)
                .modifier(sidebarRowScrollEffect(stretchSlot: baseStretchSlot))
        } else {
            sidebarRow(isSelected: false, minHeight: 44, stretchSlot: baseStretchSlot) {
                store.companyLookupSheet = .profile
            } label: {
                Text(store.account.isSignedIn ? "在个人资料中添加自选" : "登录后查看自选")
                    .font(DesignTokens.Typography.bodyCompact)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
            }
        }
    }

    private func companyRow(_ item: SidebarCompanyItem, stretchSlot: CGFloat) -> some View {
        let company = item.company
        let isSelected = store.activeDestination == .company && company.ticker == store.selectedTicker
        let weight = item.isHeld ? store.portfolioWeightByTicker[company.ticker.uppercased()] : nil
        let normalizedTicker = company.ticker.uppercased()

        return sidebarRow(isSelected: isSelected, minHeight: isDocked ? 46 : 52, stretchSlot: stretchSlot) {
            DesignTokens.selectionTick()
            store.selectCompany(company.ticker)
        } label: {
            HStack(spacing: 12) {
                CompanyLogoView(ticker: company.ticker, size: isDocked ? 22 : 25, cornerRadius: 7)

                AdaptiveRow(spacing: 10, verticalSpacing: 2, horizontalAlignment: .center, forceVertical: isDocked) {
                    Text(company.ticker)
                        .scaledFont(size: 17, relativeTo: .callout, weight: .semibold, monospacedDigit: true)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .fixedSize(horizontal: true, vertical: false)

                    Text(company.displayName)
                        .font(isDocked ? DesignTokens.Typography.meta : DesignTokens.Typography.bodyCompact)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .lineLimit(2)
                }

                if item.isHeld, let weight {
                    Spacer(minLength: 4)
                    PositionWeightIndicator(weightPct: weight, isCompact: isDocked)
                }
            }
        }
        .accessibilityLabel(
            weight.map { "\(company.ticker) \(company.displayName)，\(PositionWeightIndicator.accessibilityDescription($0))" }
                ?? "\(company.ticker) \(company.displayName)"
        )
        .accessibilityAction(named: item.isWatched ? "移出自选" : "加入自选") {
            store.toggleWatchlist(company.ticker)
        }
        .contextMenu {
            Button {
                store.askAgent(
                    prompt: "帮我梳理 \(company.ticker)（\(company.displayName)）的最新财报重点、估值位置与风险。",
                    attachments: [.init(kind: "ticker", ticker: company.ticker, label: company.ticker)]
                )
            } label: {
                Label("让 Spontra 解读 \(company.ticker)", systemImage: "sparkles")
            }

            Button {
                store.toggleWatchlist(company.ticker)
            } label: {
                Label(
                    item.isWatched ? "移出自选" : "加入自选",
                    systemImage: item.isWatched ? "star.slash" : "star"
                )
            }
        }
        .onDrag {
            DesignTokens.lightImpact()
            draggingTicker = normalizedTicker
            return NSItemProvider(object: company.ticker as NSString)
        } preview: {
            HStack(spacing: 10) {
                CompanyLogoView(ticker: company.ticker, size: isDocked ? 22 : 25, cornerRadius: 7)
                Text(company.ticker)
                    .scaledFont(size: 17, relativeTo: .callout, weight: .semibold, monospacedDigit: true)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Text(company.displayName)
                    .font(isDocked ? DesignTokens.Typography.meta : DesignTokens.Typography.bodyCompact)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .lineLimit(1)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(
                DesignTokens.Colors.elevated,
                in: RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous)
            )
        }
        .onDrop(
            of: [.plainText],
            delegate: SidebarCompanyDropDelegate(
                targetTicker: normalizedTicker,
                draggingTicker: $draggingTicker,
                store: store
            )
        )
    }

    private func brokerDisconnectionBadge(_ label: String) -> some View {
        Text(label)
            .font(DesignTokens.Typography.badge)
            .foregroundStyle(DesignTokens.Colors.financialShift)
            .padding(.horizontal, 6)
            .padding(.vertical, 3)
            .background(DesignTokens.Colors.financialShift.opacity(0.12), in: Capsule())
            .fixedSize()
            .accessibilityLabel("券商连接\(label)")
    }

    private func primaryEntryRow(
        icon: String,
        title: String,
        brokerBadge: String? = nil,
        unreadCount: Int = 0,
        hasBreach: Bool = false,
        isSelected: Bool,
        stretchSlot: CGFloat,
        action: @escaping () -> Void
    ) -> some View {
        sidebarRow(isSelected: isSelected, minHeight: isDocked ? 50 : 54, stretchSlot: stretchSlot, action: action) {
            HStack(spacing: isDocked ? 12 : 15) {
                Image(systemName: icon)
                    .scaledFont(size: isDocked ? 18 : 21, relativeTo: .title3, weight: isSelected ? .semibold : .medium)
                    .foregroundStyle(isSelected ? DesignTokens.Colors.techBlue : DesignTokens.Colors.textPrimary)
                    .frame(width: 26, height: 26, alignment: .center)

                Text(title)
                    .scaledFont(size: isDocked ? 18 : 21, relativeTo: .title3, weight: isSelected ? .bold : .semibold)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)

                if let brokerBadge {
                    brokerDisconnectionBadge(brokerBadge)
                }

                Spacer(minLength: 4)

                if unreadCount > 0 {
                    Text(unreadCount > 9 ? "9+" : "\(unreadCount)")
                        .font(DesignTokens.Typography.badgeNumeric)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 6)
                        .frame(minWidth: 20, minHeight: 20)
                        .background(
                            hasBreach ? DesignTokens.Colors.financialDown : DesignTokens.Colors.techBlue,
                            in: Capsule()
                        )
                }
            }
        }
    }

    private func sidebarRow<Label: View>(
        isSelected: Bool,
        minHeight: CGFloat,
        stretchSlot: CGFloat,
        action: @escaping () -> Void,
        @ViewBuilder label: () -> Label
    ) -> some View {
        Button(action: action) {
            label()
                .padding(.horizontal, rowInset)
                .padding(.vertical, 6)
                .frame(maxWidth: .infinity, minHeight: minHeight, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(SidebarRowPressStyle(
            highlightFill: rowHighlightFill,
            selectedFill: DesignTokens.Colors.sidebarSelectedFill,
            isSelected: isSelected
        ))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .padding(.horizontal, outerHorizontalInset)
        .modifier(sidebarRowScrollEffect(stretchSlot: stretchSlot))
    }
}

private struct SidebarScrollEdgeEffectHiddenModifier: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            content.scrollEdgeEffectHidden(true, for: .all)
        } else {
            content
        }
    }
}

private struct SidebarRowScrollEffect: ViewModifier {
    let stretchOffset: CGFloat
    let blurStartY: CGFloat
    let scrollSpace: String
    let enableTopBlur: Bool

    func body(content: Content) -> some View {
        let localBlurStartY = blurStartY
        let localScrollSpace = scrollSpace
        let localEnableTopBlur = enableTopBlur

        content
            .offset(y: stretchOffset)
            .visualEffect { effect, proxy in
                guard localEnableTopBlur, localBlurStartY > 0 else {
                    return effect.blur(radius: 0)
                }
                let frame = proxy.frame(in: .named(localScrollSpace))
                let anchorY = frame.minY + min(frame.height * 0.35, 18)
                let progress = min(max((localBlurStartY - anchorY) / localBlurStartY, 0), 1)
                let blurRadius = pow(progress, 1.25) * 6.5
                return effect.blur(radius: blurRadius)
            }
    }
}

private struct SidebarCompanyDropDelegate: DropDelegate {
    let targetTicker: String
    @Binding var draggingTicker: String?
    let store: SpontraStore

    func dropUpdated(info: DropInfo) -> DropProposal? {
        DropProposal(operation: .move)
    }

    func dropEntered(info: DropInfo) {
        guard let draggingTicker, draggingTicker != targetTicker else { return }
        let items = store.sidebarCompanies
        guard let fromIndex = items.firstIndex(where: { $0.company.ticker.uppercased() == draggingTicker }),
              let toIndex = items.firstIndex(where: { $0.company.ticker.uppercased() == targetTicker }),
              fromIndex != toIndex else {
            return
        }
        withAnimation(.snappy(duration: 0.25)) {
            store.moveSidebarCompanies(
                from: IndexSet(integer: fromIndex),
                to: toIndex > fromIndex ? toIndex + 1 : toIndex
            )
        }
    }

    func performDrop(info: DropInfo) -> Bool {
        draggingTicker = nil
        return true
    }
}

struct PositionWeightIndicator: View {
    let weightPct: Double
    var isCompact = false

    static let concentrationThreshold: Double = 20

    static func format(_ value: Double) -> String {
        let magnitude = abs(value)
        if magnitude < 0.05 { return "0%" }
        let number = magnitude >= 10 ? String(format: "%.0f%%", magnitude) : String(format: "%.1f%%", magnitude)
        return value < 0 ? "−\(number)" : number
    }

    static func accessibilityDescription(_ value: Double) -> String {
        value < -0.05 ? "空头仓位占比 \(format(value))" : "仓位占比 \(format(value))"
    }

    private var isShort: Bool {
        weightPct < -0.05
    }

    private var tint: Color {
        if isShort {
            return DesignTokens.Colors.financialDown
        }
        return abs(weightPct) >= Self.concentrationThreshold
            ? DesignTokens.Colors.financialShift
            : DesignTokens.Colors.techCyan
    }

    var body: some View {
        let ringSize: CGFloat = isCompact ? 14 : 19
        let fraction = min(max(abs(weightPct) / 100, 0), 1)
        let arc = max(fraction, 0.02)

        HStack(spacing: 5) {
            Text(Self.format(weightPct))
                .font(DesignTokens.Typography.tickerCompact)
                .foregroundStyle(isShort ? DesignTokens.Colors.financialDown : DesignTokens.Colors.textSecondary)
                .contentTransition(.numericText(value: weightPct))
                .fixedSize()

            ZStack {
                Circle()
                    .stroke(DesignTokens.Colors.weightRingTrack, lineWidth: 3)
                Circle()
                    .trim(from: isShort ? 1 - arc : 0, to: isShort ? 1 : arc)
                    .stroke(tint, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            }
            .frame(width: ringSize, height: ringSize)
        }
        .animation(.smooth(duration: 0.35), value: weightPct)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Self.accessibilityDescription(weightPct))
    }
}

private enum SidebarPortfolioHeroState {
    struct Summary {
        let baseCurrency: String
        let netEquity: Double
        let dayPnl: Double?
        let dayChangePct: Double?
        let syncFailureDateText: String?
    }

    case populated(Summary)
    case syncing(detail: String)
}

private struct SidebarHeroPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.72 : 1.0)
            .animation(.easeOut(duration: 0.14), value: configuration.isPressed)
    }
}

private struct SidebarRowPressStyle: ButtonStyle {
    let highlightFill: Color
    var selectedFill: Color = DesignTokens.Colors.sidebarSelectedFill
    var isSelected: Bool = false

    func makeBody(configuration: Configuration) -> some View {
        SidebarRowPressBody(
            configuration: configuration,
            highlightFill: highlightFill,
            selectedFill: selectedFill,
            isSelected: isSelected
        )
    }

    private struct SidebarRowPressBody: View {
        let configuration: Configuration
        let highlightFill: Color
        let selectedFill: Color
        let isSelected: Bool
        @State private var isHovered = false

        private var isHighlighted: Bool {
            configuration.isPressed || isHovered
        }

        var body: some View {
            configuration.label
                .background {
                    let shape = RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous)
                    if isHighlighted {
                        shape.fill(highlightFill)
                    } else if isSelected {
                        shape
                            .fill(selectedFill)
                            .overlay {
                                shape.strokeBorder(DesignTokens.Colors.hairline, lineWidth: 0.75)
                            }
                    }
                }
                .animation(.easeOut(duration: 0.14), value: isHighlighted)
                .animation(.easeOut(duration: 0.18), value: isSelected)
                .onHover { hovering in
                    isHovered = hovering
                }
        }
    }
}

struct MenuBottomFloatingBar: View {
    @Environment(SpontraStore.self) private var store
    var isCompact = false

    var body: some View {
        HStack(spacing: isCompact ? 6 : 10) {
            Button {
                store.companyLookupSheet = .profile
            } label: {
                HStack(spacing: 8) {
                    ProfileAvatar(profile: store.account.profile, size: 28)
                    if !isCompact {
                        Text(store.account.profile?.name ?? (store.account.isSignedIn ? "已登录" : "个人资料"))
                            .font(DesignTokens.Typography.ctaLabel)
                            .lineLimit(1)
                    }
                }
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .padding(.horizontal, isCompact ? 8 : 12)
                .frame(height: DesignTokens.Layout.floatingButtonSize)
                .liquidGlass(Capsule())
            }
            .buttonStyle(LiquidGlassPressStyle())
            .accessibilityLabel("个人资料")
            .accessibilityIdentifier("account-profile")

            Spacer(minLength: 0)

            Button {
                store.companyLookupSheet = .manage
            } label: {
                Image(systemName: "plus")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(
                        width: DesignTokens.Layout.floatingButtonSize,
                        height: DesignTokens.Layout.floatingButtonSize
                    )
                    .liquidGlass(Circle(), tint: DesignTokens.Colors.techBlue)
            }
            .buttonStyle(LiquidGlassPressStyle())
            .accessibilityLabel("添加个股")
            .accessibilityIdentifier("sidebar-add-stock")
        }
    }
}

struct TickerWatchlistManagerSheet: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var remoteHits: [CatalogSearchHitDTO] = []
    @State private var isSearchingRemote = false
    @FocusState private var isSearchFieldFocused: Bool
    let mode: CompanyLookupSheet

    init(mode: CompanyLookupSheet) {
        self.mode = mode
    }

    private var filteredCompanies: [HomeCompanyDTO] {
        store.allSearchableCompanies.filter { $0.matches(query) }
    }

    private var remoteOnlyHits: [CatalogSearchHitDTO] {
        let existing = Set(filteredCompanies.map { $0.ticker.uppercased() })
        return remoteHits.filter {
            !$0.isEtf && !existing.contains($0.ticker.uppercased()) && !store.isExcludedFromStockLists($0.ticker)
        }
    }

    var body: some View {
        NavigationStack {
            List {
                if let error = store.account.error {
                    Text(error).font(DesignTokens.Typography.bodyCompact).foregroundStyle(DesignTokens.Colors.financialDown)
                }
                if filteredCompanies.isEmpty && remoteOnlyHits.isEmpty && !isSearchingRemote {
                    ContentUnavailableView.search(text: query)
                        .listRowBackground(Color.clear)
                } else {
                    ForEach(filteredCompanies) { company in
                        HStack(spacing: 12) {
                            Button {
                                store.selectCompany(company.ticker)
                                dismiss()
                            } label: {
                                HStack(spacing: 10) {
                                    CompanyLogoView(ticker: company.ticker, size: 30)
                                    VStack(alignment: .leading, spacing: 2) {
                                        HStack(spacing: 6) {
                                            Text(company.ticker)
                                                .font(DesignTokens.Typography.ticker)
                                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                                            Text(company.displayName)
                                                .font(DesignTokens.Typography.bodyCompact)
                                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                        }
                                        Text(
                                            company.latestPeriod == nil && company.revenue == nil
                                                ? (store.portfolioWeightByTicker[company.ticker.uppercased()] != nil
                                                    ? "持仓个股 · 实时行情"
                                                    : "自选个股 · 实时行情")
                                                : "\(company.formattedFiscalLabel) · 营收 \(FinanceFormat.compactMoney(company.revenue?.value, currency: company.revenue?.currency ?? "USD"))"
                                        )
                                            .font(DesignTokens.Typography.microNumeric)
                                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                                    }
                                }
                            }
                            .buttonStyle(.plain)

                            Spacer()

                            Button {
                                store.toggleWatchlist(company.ticker)
                            } label: {
                                Image(systemName: store.isWatched(company.ticker) ? "star.fill" : "star")
                                    .font(.system(size: 16))
                                    .foregroundStyle(
                                        store.isWatched(company.ticker)
                                            ? DesignTokens.Colors.techCyan
                                            : DesignTokens.Colors.textSecondary
                                    )
                                    .frame(width: 44, height: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .disabled(store.account.isBusy)
                            .accessibilityLabel(store.watchlistActionLabel(ticker: company.ticker, name: company.displayName))
                            .accessibilityIdentifier("watchlist-toggle-\(company.ticker)")
                        }
                        .listRowBackground(DesignTokens.Colors.card)
                    }
                    if !remoteOnlyHits.isEmpty {
                        Section("全美股个股目录") {
                            ForEach(remoteOnlyHits) { hit in
                                HStack(spacing: 12) {
                                    CompanyLogoView(ticker: hit.ticker, size: 30)
                                    VStack(alignment: .leading, spacing: 2) {
                                        HStack(spacing: 6) {
                                            Text(hit.ticker)
                                                .font(DesignTokens.Typography.ticker)
                                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                                            Text(hit.coverageTier == "full_research" ? "深度覆盖" : "行情/提醒")
                                                .font(DesignTokens.Typography.micro.weight(.semibold))
                                                .foregroundStyle(hit.coverageTier == "full_research" ? DesignTokens.Colors.techCyan : DesignTokens.Colors.textSecondary)
                                                .padding(.horizontal, 6)
                                                .padding(.vertical, 2)
                                                .background(DesignTokens.Colors.elevated, in: Capsule())
                                        }
                                        Text(hit.name)
                                            .font(DesignTokens.Typography.bodyCompact)
                                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                                            .lineLimit(1)
                                    }
                                    Spacer()
                                    Button {
                                        store.toggleWatchlist(hit.ticker)
                                    } label: {
                                        Image(systemName: store.isWatched(hit.ticker) ? "star.fill" : "star")
                                            .font(.system(size: 16))
                                            .foregroundStyle(
                                                store.isWatched(hit.ticker)
                                                    ? DesignTokens.Colors.techCyan
                                                    : DesignTokens.Colors.textSecondary
                                            )
                                            .frame(width: 44, height: 44)
                                            .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .disabled(store.account.isBusy)
                                    .accessibilityLabel(store.watchlistActionLabel(ticker: hit.ticker, name: hit.name))
                                }
                                .listRowBackground(DesignTokens.Colors.card)
                            }
                        }
                    }
                    if isSearchingRemote {
                        HStack {
                            Spacer()
                            ProgressView().controlSize(.small)
                            Spacer()
                        }
                        .listRowBackground(Color.clear)
                    }
                }
            }
            .task(id: query) {
                let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !trimmed.isEmpty else {
                    remoteHits = []
                    isSearchingRemote = false
                    return
                }
                try? await Task.sleep(for: .milliseconds(250))
                guard !Task.isCancelled else { return }
                isSearchingRemote = true
                let hits = (try? await SpontraAPIClient.shared.searchCatalog(query: trimmed, limit: 20)) ?? []
                guard !Task.isCancelled else { return }
                remoteHits = hits
                isSearchingRemote = false
            }
            .scrollContentBackground(.hidden)
            .scrollDismissesKeyboard(.interactively)
            .contentMargins(.top, 4, for: .scrollContent)
            .safeAreaInset(edge: .top, spacing: 0) {
                searchBar
            }
            .background(DesignTokens.Colors.canvas.ignoresSafeArea())
            .navigationTitle(mode == .search ? "搜索公司" : "添加个股")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    SheetCloseButton(fallbackColor: DesignTokens.Colors.textSecondary) {
                        dismiss()
                    }
                    .accessibilityIdentifier("company-search-close")
                }
            }
        }
    }

    private var searchBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.callout.weight(.medium))
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .accessibilityHidden(true)
                .onTapGesture {
                    isSearchFieldFocused = true
                }

            TextField("输入 Ticker 或公司名", text: $query)
                .font(DesignTokens.Typography.reportBody)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled(true)
                .submitLabel(.search)
                .focused($isSearchFieldFocused)
                .accessibilityIdentifier("company-search-field")

            if !query.isEmpty {
                Button {
                    query = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.callout)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.trailing, -10)
                .accessibilityLabel("清空搜索")
                .accessibilityIdentifier("company-search-clear")
            }
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 44)
        .liquidGlass(Capsule(), interactive: false)
        .padding(.horizontal, 16)
        .padding(.top, 4)
        .padding(.bottom, 10)
    }
}
