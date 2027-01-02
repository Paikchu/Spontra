import SwiftUI
import UIKit

@MainActor
private extension Text {
    func sidebarTickerFont(isDocked: Bool) -> some View {
        scaledFont(size: isDocked ? 15 : 16, relativeTo: .callout, weight: .semibold, monospacedDigit: true)
    }
}

struct WorkspaceSidebar: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var pullDownOffset: CGFloat = 0
    @State private var reorder = WatchlistReorder()
    @State private var removalTicker: String?

    var isDocked = false
    var topSafeAreaInset: CGFloat = 0
    var bottomSafeAreaInset: CGFloat = 0

    private static let scrollCoordinateSpace = "workspaceSidebarScroll"

    private var outerHorizontalInset: CGFloat { isDocked ? 6 : 10 }
    private let rowInset: CGFloat = 10
    private var contentLeadingInset: CGFloat { outerHorizontalInset + rowInset }
    private var leadingIconSize: CGFloat { isDocked ? 22 : 26 }
    private var rowIconSpacing: CGFloat { isDocked ? 9 : 12 }

    private var topRestInset: CGFloat {
        topSafeAreaInset + DesignTokens.Layout.drawerSidebarTopOffset
    }

    private var bottomRestInset: CGFloat {
        bottomSafeAreaInset + 16
    }

    private let topFadeHeight: CGFloat = 8
    private let topBlurStartY: CGFloat = 10

    private var bottomFadeHeight: CGFloat {
        bottomSafeAreaInset + 12
    }

    private var pullDownExtraGap: CGFloat {
        guard !reduceMotion, pullDownOffset > 0.5 else { return 0 }
        let maxGapPerItem: CGFloat = 14
        let damping: CGFloat = 70
        return (maxGapPerItem * pullDownOffset) / (pullDownOffset + damping)
    }

    var body: some View {
        VStack(spacing: 0) {
            sidebarHeader
                .padding(.top, isDocked ? DesignTokens.Layout.dockedSidebarTopOffset : topRestInset)
            stockSection
        }
        .background(isDocked ? DesignTokens.Colors.canvas : Color.clear)
        .ignoresSafeArea(edges: isDocked ? [] : [.top, .bottom])
        .onChange(of: store.isMenuOpen) { _, isOpen in
            if !isOpen {
                pullDownOffset = 0
                reorder.reset()
                removalTicker = nil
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

    @ViewBuilder
    private var stockSection: some View {
        let items = store.sidebarCompanies
        let list = store.sidebarListSelection ?? SidebarCompanyList.preferred(for: items)
        let listCounts: [SidebarCompanyList: Int] = [
            .holdings: items.filter(\.isHeld).count,
            .watchlist: items.filter(\.isWatched).count
        ]
        let positions = SidebarPositions(
            weights: store.portfolioWeightByTicker,
            underlyingExposures: store.displayPortfolioDashboard?.snapshot?.exposure.underlyingExposures,
            guardrails: store.agentGuardrails
        )

        SidebarCompanyTabs(selection: list, counts: listCounts, isDocked: isDocked) { newList in
            reorder.reset()
            removalTicker = nil
            store.sidebarListSelection = newList
        }
        .padding(.horizontal, contentLeadingInset)
        .padding(.top, isDocked ? 4 : 10)

        ScrollView(.vertical) {
            companyRows(list.rows(from: items, positions: positions), list: list, positions: positions)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .id(list)
        .contentMargins(.top, topFadeHeight, for: .scrollContent)
        .contentMargins(.bottom, isDocked ? 16 : bottomRestInset, for: .scrollContent)
        .mask { drawerEdgeFadeMask }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.always, axes: .vertical)
        .onScrollPhaseChange { _, phase in
            if phase == .interacting { removalTicker = nil }
        }
        .onChange(of: list) { _, _ in removalTicker = nil }
        .onChange(of: store.account.sessionGeneration) { _, _ in
            reorder.reset()
            removalTicker = nil
        }
        .onDisappear { reorder.reset() }
        .onChange(of: store.companyLookupSheet) { _, _ in removalTicker = nil }
        .onChange(of: store.activeDestination) { _, _ in removalTicker = nil }
        .onChange(of: store.account.watchlist) { _, tickers in
            if let removalTicker, !tickers.contains(removalTicker) { self.removalTicker = nil }
        }
        .modifier(SidebarScrollEdgeEffectHiddenModifier())
        .coordinateSpace(name: Self.scrollCoordinateSpace)
        .onScrollGeometryChange(for: CGFloat.self) { geo in
            max(0, -(geo.contentOffset.y + geo.contentInsets.top))
        } action: { _, newValue in
            pullDownOffset = newValue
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

    @ViewBuilder
    private func companyRows(
        _ items: [SidebarCompanyItem], list: SidebarCompanyList, positions: SidebarPositions
    ) -> some View {
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                    companyRow(item, list: list, positions: positions, stretchSlot: CGFloat(index + 1))
                }
            }
            .coordinateSpace(name: WatchlistReorder.space)
            .animation(reduceMotion || list != .watchlist ? nil : .snappy(duration: 0.2), value: items.map(\.id))
        } else {
            emptyCompanyList(list)
                .padding(.horizontal, contentLeadingInset)
                .modifier(sidebarRowScrollEffect(stretchSlot: 1))
        }
    }

    @ViewBuilder
    private func emptyCompanyList(_ list: SidebarCompanyList) -> some View {
        let signedIn = store.account.isSignedIn
        let dashboard = store.displayPortfolioDashboard
        let loading = list == .holdings
            ? store.isLoadingPortfolio && dashboard == nil
            : store.account.isBusy && store.account.profile == nil
        let hasSnapshot = list == .holdings ? dashboard != nil : store.account.profile != nil
        Group {
            if list == .holdings && store.portfolioDenied {
                Label("暂无持仓访问权限", systemImage: "lock.shield")
            } else if !hasSnapshot && (store.isBootstrapping || loading) {
                StageLoadingRow("加载\(list.rawValue)…", verticalPadding: 4)
            } else if !signedIn && !(list == .holdings && store.isPortfolioPreviewActive) {
                Button {
                    store.companyLookupSheet = .login
                } label: {
                    Label("登录后查看\(list.rawValue)", systemImage: "person.crop.circle")
                }
            } else if list == .watchlist {
                Button {
                    store.companyLookupSheet = .manage
                } label: {
                    Label("添加自选股", systemImage: "plus.circle")
                }
            } else if store.portfolioError != nil || store.portfolioSyncFailed {
                Button {
                    store.selectDestination(.portfolio)
                } label: {
                    Label("持仓加载失败，查看详情", systemImage: "exclamationmark.circle")
                }
            } else if dashboard?.snapshot == nil {
                Button {
                    store.selectDestination(.portfolio)
                } label: {
                    Label("查看持仓同步状态", systemImage: "arrow.triangle.2.circlepath")
                }
            } else {
                Text("暂无个股持仓")
            }
        }
        .buttonStyle(.plain)
        .font(DesignTokens.Typography.bodyCompact)
        .foregroundStyle(DesignTokens.Colors.textSecondary)
        .frame(minHeight: 44)
    }

    @ViewBuilder
    private func companyRow(
        _ item: SidebarCompanyItem, list: SidebarCompanyList, positions: SidebarPositions, stretchSlot: CGFloat
    ) -> some View {
        let company = item.company
        let isSelected = store.activeDestination == .company && company.ticker == store.selectedTicker
        let normalizedTicker = company.ticker.uppercased()
        let position = list == .holdings ? positions.byTicker[normalizedTicker] : nil

        let openCompany: () -> Void = {
            if removalTicker == normalizedTicker {
                removalTicker = nil
                return
            }
            removalTicker = nil
            DesignTokens.selectionTick()
            store.selectCompany(company.ticker)
        }

        let row = sidebarRow(isSelected: isSelected, minHeight: isDocked ? 46 : 48, stretchSlot: stretchSlot, action: openCompany) {
            HStack(spacing: rowIconSpacing) {
                CompanyLogoView(ticker: company.ticker, size: leadingIconSize, cornerRadius: isDocked ? 6 : 7)
                AdaptiveRow(spacing: 6, verticalSpacing: 1, horizontalAlignment: .firstTextBaseline, forceVertical: isDocked) {
                    Text(company.ticker)
                        .sidebarTickerFont(isDocked: isDocked)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                        .layoutPriority(1)
                    Text(company.displayName)
                        .font(isDocked ? DesignTokens.Typography.meta : DesignTokens.Typography.bodyCompact)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
                }
                .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
                if let position {
                    SidebarPositionMeter(position: position, scaleMax: positions.scaleMax, isDocked: isDocked)
                }
            }
        }
        .accessibilityLabel(
            position.map { "\(company.ticker) \(company.displayName)，\($0.accessibilityDescription)" }
                ?? "\(company.ticker) \(company.displayName)"
        )
        .accessibilityAction(named: item.isWatched ? "移出自选" : "加入自选") {
            store.setWatched(!item.isWatched, ticker: normalizedTicker)
        }

        let rowWithMenu = row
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

        if list == .holdings {
            rowWithMenu
        } else {
            HStack(spacing: 0) {
                row
                    .accessibilityIdentifier("sidebar-watchlist-\(normalizedTicker)")
                    .accessibilityHint("长按显示删除按钮，拖动调整顺序")
                    .overlay {
                        WatchlistTouchSurface(tap: openCompany) { state, distance in
                            switch state {
                            case .began:
                                DesignTokens.lightImpact()
                                removalTicker = normalizedTicker
                            case .changed:
                                if reorder.move(normalizedTicker, by: distance) { removalTicker = nil }
                            case .ended:
                                if let target = reorder.destination(for: normalizedTicker) {
                                    store.moveWatchedCompany(normalizedTicker, onto: target)
                                }
                                reorder.reset()
                            case .cancelled, .failed:
                                reorder.reset()
                                removalTicker = nil
                            default: break
                            }
                        }
                        .accessibilityHidden(true)
                    }

                if removalTicker == normalizedTicker {
                    Button(role: .destructive) {
                        removalTicker = nil
                        store.setWatched(false, ticker: normalizedTicker)
                    } label: {
                        Image(systemName: "trash")
                            .font(.body.weight(.medium))
                            .foregroundStyle(Color.red)
                            .frame(width: 36, height: 36)
                            .background(Color.red.opacity(0.12), in: Circle())
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .padding(.trailing, outerHorizontalInset + 4)
                    .accessibilityLabel("将 \(normalizedTicker) 移出自选")
                    .accessibilityIdentifier("sidebar-remove-\(normalizedTicker)")
                    .transition(reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.9)))
                }
            }
            .animation(reduceMotion ? nil : .snappy(duration: 0.2), value: removalTicker == normalizedTicker)
            .background(reorder.dragged == normalizedTicker ? DesignTokens.Colors.elevated : Color.clear,
                        in: RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius))
            .offset(y: reorder.offset(for: normalizedTicker))
            .zIndex(reorder.dragged == normalizedTicker ? 1 : 0)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(WatchlistReorder.space)) } action: { frame in
                reorder.frames[normalizedTicker] = frame
            }
            .onDisappear { reorder.frames[normalizedTicker] = nil }
        }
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

    private var sidebarHeader: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: rowIconSpacing) {
                SidebarBrandMarkIcon(isDocked: isDocked)
                    .frame(width: leadingIconSize)
                    .accessibilityHidden(true)
                Text("Spontra")
                    .scaledFont(size: isDocked ? 21 : 27, relativeTo: .title, weight: .bold, tracking: -0.6)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("sidebar.brand")
            }
            .foregroundStyle(DesignTokens.Colors.textPrimary)
            .frame(minHeight: isDocked ? 44 : 50)
            .padding(.horizontal, contentLeadingInset)
            .padding(.bottom, 6)

            navigationEntry(.home, label: "对话", icon: "bubble.left")
            navigationEntry(.portfolio, label: "持仓概览", icon: "briefcase")
        }
    }

    private func navigationEntry(_ destination: WorkspaceDestination, label: String, icon: String) -> some View {
        let chat = destination == .home
        let unread = chat ? store.unreadConversationShortcut?.count ?? 0 : 0
        return Button {
            DesignTokens.selectionTick()
            removalTicker = nil
            store.selectDestination(destination)
        } label: {
            HStack(spacing: rowIconSpacing) {
                Image(systemName: icon)
                    .scaledFont(size: isDocked ? 18 : 20, relativeTo: .title3, weight: .medium)
                    .frame(width: leadingIconSize)
                    .accessibilityHidden(true)
                Text(label)
                    .scaledFont(size: isDocked ? 17 : 18, relativeTo: .headline, weight: chat ? .semibold : .medium)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
                    .layoutPriority(1)
                Spacer(minLength: 0)
                if unread > 0 {
                    Text(unread > 9 ? "9+" : "\(unread)")
                        .font(DesignTokens.Typography.badgeNumeric)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 6)
                        .frame(minWidth: 20, minHeight: 20)
                        .background(DesignTokens.Colors.techBlue, in: Capsule())
                        .fixedSize()
                        .accessibilityLabel("\(unread) 条未读")
                }
                if !chat {
                    if let badge = store.displayPortfolioDashboard?.brokerDisconnectionLabel {
                        brokerDisconnectionBadge(badge)
                    } else if store.portfolioSyncFailed || store.portfolioError != nil {
                        Image(systemName: "exclamationmark.circle")
                            .foregroundStyle(DesignTokens.Colors.financialShift)
                            .accessibilityLabel("持仓同步失败")
                    }
                }
                Image(systemName: "chevron.right")
                    .font(DesignTokens.Typography.badge)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                    .accessibilityHidden(true)
            }
            .foregroundStyle(DesignTokens.Colors.textPrimary)
            .padding(.horizontal, rowInset)
            .padding(.vertical, 4)
            .frame(maxWidth: .infinity, minHeight: isDocked ? 46 : 50)
            .contentShape(Rectangle())
        }
        .buttonStyle(SidebarRowPressStyle())
        .padding(.horizontal, outerHorizontalInset)
        .accessibilityHint(chat ? "打开主对话" : "打开持仓详情")
        .accessibilityAddTraits(store.activeDestination == destination ? .isSelected : [])
        .accessibilityIdentifier(chat ? "sidebar.chat" : "sidebar.portfolio")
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
        // 当前页面只提供给读屏，行底色只跟随按压。
        .buttonStyle(SidebarRowPressStyle())
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .padding(.horizontal, outerHorizontalInset)
        .modifier(sidebarRowScrollEffect(stretchSlot: stretchSlot))
    }
}

private struct SidebarBrandMarkIcon: View {
    let isDocked: Bool
    @ScaledMetric(relativeTo: .title2) private var drawerSize: CGFloat = 32
    @ScaledMetric(relativeTo: .title3) private var dockedSize: CGFloat = 21

    var body: some View {
        let size = min(isDocked ? dockedSize : drawerSize, isDocked ? 30 : 36)
        Image("SpontraAvatar")
            .resizable()
            .scaledToFit()
            .frame(width: size, height: size)
            .clipShape(RoundedRectangle(cornerRadius: size * 0.225, style: .continuous))
    }
}

private struct SidebarCompanyTabs: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.displayScale) private var displayScale
    @Namespace private var indicator

    let selection: SidebarCompanyList
    let counts: [SidebarCompanyList: Int]
    let isDocked: Bool
    let select: (SidebarCompanyList) -> Void

    var body: some View {
        HStack(spacing: isDocked ? 8 : 20) {
            ForEach(SidebarCompanyList.allCases, id: \.self) { list in
                let active = selection == list
                let count = counts[list] ?? 0
                Button {
                    guard !active else { return }
                    DesignTokens.selectionTick()
                    select(list)
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 4) {
                        Text(list.rawValue)
                            .scaledFont(
                                size: isDocked ? 14 : 16,
                                relativeTo: .callout,
                                weight: active ? .semibold : .regular
                            )
                            .foregroundStyle(active ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
                            .lineLimit(1)
                            .minimumScaleFactor(0.75)

                        if count > 0, !typeSize.isAccessibilitySize {
                            Text("\(count)")
                                .font(DesignTokens.Typography.metaNumeric)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .lineLimit(1)
                        }
                    }
                    .padding(.top, 12)
                    .padding(.bottom, 8)
                    .overlay(alignment: .bottom) {
                        if active {
                            Capsule()
                                .fill(DesignTokens.Colors.sidebarTabIndicator)
                                .frame(height: 2)
                                .matchedGeometryEffect(id: "selection", in: indicator)
                                .allowsHitTesting(false)
                                .accessibilityHidden(true)
                        }
                    }
                    .frame(minWidth: 44, minHeight: 44, alignment: .bottomLeading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(list.rawValue)
                .accessibilityValue(count > 0 ? "\(count) 只" : "")
                .accessibilityAddTraits(active ? .isSelected : [])
            }
            Spacer(minLength: 0)
            if selection == .watchlist {
                Button {
                    store.companyLookupSheet = .manage
                } label: {
                    Image(systemName: "plus")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(DesignTokens.Colors.techBlue)
                        .frame(width: 44, height: 44, alignment: .trailing)
                        .contentShape(Rectangle())
                }
                .buttonStyle(LiquidGlassPressStyle())
                .accessibilityLabel("添加自选股")
                .accessibilityIdentifier("sidebar-add-stock")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(alignment: .bottom) {
            Rectangle().fill(DesignTokens.Colors.hairline).frame(height: 1 / displayScale)
        }
        .animation(reduceMotion ? nil : .snappy(duration: 0.24), value: selection)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("股票列表")
        .accessibilityIdentifier("sidebar-stock-list")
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

// Native tap and hold recognizers let the enclosing scroll view take ordinary vertical swipes.
private struct WatchlistTouchSurface: UIViewRepresentable {
    let tap: () -> Void
    let press: (UIGestureRecognizer.State, CGFloat) -> Void

    func makeUIView(context: Context) -> TouchView { TouchView() }

    func updateUIView(_ view: TouchView, context: Context) {
        view.actions = self
    }

    final class TouchView: UIView {
        var actions: WatchlistTouchSurface?
        private var startY: CGFloat = 0

        init() {
            super.init(frame: .zero)
            let hold = UILongPressGestureRecognizer(target: self, action: #selector(held))
            hold.minimumPressDuration = 0.35
            let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
            tap.require(toFail: hold)
            addGestureRecognizer(hold)
            addGestureRecognizer(tap)
        }

        required init?(coder: NSCoder) { nil }

        @objc private func tapped() { actions?.tap() }

        @objc private func held(_ gesture: UILongPressGestureRecognizer) {
            let y = gesture.location(in: window).y
            if gesture.state == .began { startY = y }
            actions?.press(gesture.state, y - startY)
        }
    }
}

@MainActor @Observable
private final class WatchlistReorder {
    nonisolated static let space = "watchlistRows"
    @ObservationIgnored var frames: [String: CGRect] = [:]
    private(set) var dragged: String?
    private var translation: CGFloat = 0

    func move(_ ticker: String, by distance: CGFloat) -> Bool {
        guard dragged != nil || abs(distance) > 9 else { return false }
        dragged = ticker
        translation = distance
        return true
    }

    func destination(for ticker: String) -> String? {
        guard dragged == ticker, let source = frames[ticker] else { return nil }
        let center = source.midY + translation
        let nearest = frames.min { abs($0.value.midY - center) < abs($1.value.midY - center) }?.key
        return nearest == ticker ? nil : nearest
    }

    func offset(for ticker: String) -> CGFloat {
        guard let dragged else { return 0 }
        if ticker == dragged { return translation }
        guard let source = frames[dragged], let row = frames[ticker] else { return 0 }
        if row.midY > source.midY && translation >= row.midY - source.maxY { return -source.height }
        if row.midY < source.midY && translation <= row.midY - source.minY { return source.height }
        return 0
    }

    func reset() {
        dragged = nil
        translation = 0
    }
}

private struct SidebarPositionMeter: View {
    @ScaledMetric(relativeTo: .footnote) private var labelWidth: CGFloat = 52
    @ScaledMetric(relativeTo: .footnote) private var drawerMeterWidth: CGFloat = 106
    @ScaledMetric(relativeTo: .caption) private var dockedMeterWidth: CGFloat = 62
    let position: SidebarPosition
    let scaleMax: Double
    let isDocked: Bool

    private var meterWidth: CGFloat {
        isDocked ? min(dockedMeterWidth, 78) : min(drawerMeterWidth, 128)
    }

    private var ink: Color {
        position.weightPct < 0 ? DesignTokens.Colors.financialDown : DesignTokens.Colors.sidebarMeterFill
    }

    private var accent: Color {
        position.isOverLimit ? DesignTokens.Colors.adaptive(light: 0xD26018, dark: 0xFFAC5D) : ink
    }

    private var readout: some View {
        Text(SidebarPosition.percent(position.weightPct))
            .font((isDocked ? DesignTokens.Typography.metaNumeric : DesignTokens.Typography.bodyCompactNumeric)
                .weight(position.isOverLimit ? .semibold : .medium))
            .foregroundStyle(position.isOverLimit
                ? DesignTokens.Colors.adaptive(light: 0xAE480D, dark: 0xFFBA77)
                : (position.weightPct < 0 ? ink : DesignTokens.Colors.textSecondary))
            .lineLimit(1)
            .minimumScaleFactor(0.6)
    }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 6) {
                scale.frame(minWidth: 32, maxWidth: .infinity)
                readout.frame(width: labelWidth, alignment: .trailing)
            }
            .padding(.vertical, 4)
            .frame(minHeight: 26)
            VStack(alignment: .trailing, spacing: 3) {
                readout
                scale.frame(maxWidth: .infinity).frame(height: 8)
            }
            .padding(.vertical, 4)
        }
        .frame(width: meterWidth, alignment: .trailing)
        .accessibilityHidden(true)
    }

    private var scale: some View {
        Canvas { context, size in
            let span = max(0, size.width - 2)
            guard span > 0, scaleMax > 0 else { return }
            let mid = size.height / 2
            let height = min(7, size.height * 0.44)
            let weight = span * (abs(position.weightPct) / scaleMax)
            let limit = position.limitPct.map { span * ($0 / scaleMax) }
            let end = max(weight, limit ?? 0)
            let strideWidth = span / max(1, (span / 4.5).rounded())
            func bar(_ x: CGFloat, _ w: CGFloat, _ h: CGFloat) -> Path {
                Path(roundedRect: CGRect(x: x + 1, y: mid - h / 2, width: w, height: h),
                     cornerRadius: min(3, w / 2, h / 2))
            }

            for x in stride(from: span, through: end + 3, by: -strideWidth) {
                context.fill(bar(x - 0.75, 1.5, 2.5), with: .color(DesignTokens.Colors.textTertiary.opacity(0.24)))
            }
            if let limit, limit - weight >= 4 {
                let gap = limit - weight
                let count = max(1, Int((gap / strideWidth).rounded()))
                for index in 0..<count {
                    let x = weight + (CGFloat(index) + 0.5) * gap / CGFloat(count)
                    context.fill(bar(x - 0.85, 1.7, height - 1), with: .color(ink.opacity(0.32)))
                }
            }
            if weight > 0 {
                let fill = bar(0, weight, height)
                context.fill(fill, with: .color(ink))
                if let limit, weight > limit {
                    context.drawLayer { overflow in
                        overflow.clip(to: fill)
                        let rect = CGRect(x: limit + 1, y: 0, width: weight - limit, height: size.height)
                        overflow.clip(to: Path(rect))
                        overflow.fill(fill, with: .color(accent))
                        for x in stride(from: limit - 4, to: weight, by: 4.5) {
                            var slash = Path()
                            slash.move(to: CGPoint(x: x, y: mid + height/2))
                            slash.addLine(to: CGPoint(x: x + 4.5, y: mid - height/2))
                            overflow.stroke(slash, with: .color(.white.opacity(0.55)), lineWidth: 1.3)
                        }
                    }
                }
            }
            if let limit {
                context.fill(
                    bar(limit - 0.75, 1.5, min(height + 5, size.height)),
                    with: .color(position.isOverLimit ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
                )
            }
        }
        .frame(idealHeight: 18, maxHeight: 18)
    }
}

struct PositionWeightIndicator: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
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
        .animation(DesignTokens.Motion.spatial(.smooth(duration: 0.35), reduceMotion: reduceMotion), value: weightPct)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Self.accessibilityDescription(weightPct))
    }
}

private struct SidebarRowPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.background {
            if configuration.isPressed {
                RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous)
                    .fill(Color(uiColor: .quaternarySystemFill))
            }
        }
    }
}

struct TickerWatchlistManagerSheet: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var query = ""
    @State private var searchFailed = false
    @State private var retry = 0
    @State private var remoteHits: [CatalogSearchHitDTO] = []
    @State private var isSearchingRemote = false
    @FocusState private var isSearchFieldFocused: Bool
    let mode: CompanyLookupSheet

    init(mode: CompanyLookupSheet) {
        self.mode = mode
    }

    private var resultLayout: AnyLayout {
        textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 3))
            : AnyLayout(HStackLayout(spacing: 6))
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
                if store.catalogPhase == .failed {
                    Button("公司目录加载失败，重新加载") { Task { await store.loadCatalog(force: true) } }
                        .accessibilityIdentifier("retry-catalog")
                }
                if store.companies.isEmpty && store.catalogPhase == .loading {
                    ProgressView("加载公司目录…")
                } else if filteredCompanies.isEmpty && remoteOnlyHits.isEmpty && !isSearchingRemote && store.catalogPhase != .failed {
                    VStack(spacing: 8) {
                        Image(systemName: searchFailed ? "wifi.exclamationmark" : "magnifyingglass")
                            .font(.title2)
                            .foregroundStyle(.secondary)
                            .accessibilityHidden(true)
                        Text(searchFailed ? "暂时无法搜索" : "未找到匹配的公司")
                            .font(.headline)
                        if searchFailed {
                            Button("重新搜索") { retry += 1 }
                                .buttonStyle(.bordered)
                        } else {
                            Text("请检查股票代码或公司名称")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .multilineTextAlignment(.center)
                    .padding(.vertical, 20)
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
                                        resultLayout {
                                            Text(company.ticker)
                                                .font(DesignTokens.Typography.ticker)
                                                .lineLimit(1)
                                                .minimumScaleFactor(0.65)
                                                .layoutPriority(1)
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
                                        resultLayout {
                                            Text(hit.ticker)
                                                .font(DesignTokens.Typography.ticker)
                                                .lineLimit(1)
                                                .minimumScaleFactor(0.65)
                                                .layoutPriority(1)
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
                    if isSearchingRemote && filteredCompanies.isEmpty && remoteOnlyHits.isEmpty {
                        HStack {
                            Spacer()
                            ProgressView().controlSize(.small)
                            Spacer()
                        }
                        .listRowBackground(Color.clear)
                    }
                }
            }
            .task(id: SearchRequest(query: query, retry: retry)) {
                remoteHits = []
                searchFailed = false
                let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !trimmed.isEmpty else {
                    isSearchingRemote = false
                    return
                }
                isSearchingRemote = true
                do {
                    try await Task.sleep(for: .milliseconds(250))
                    let hits = try await SpontraAPIClient.shared.searchCatalog(query: trimmed, limit: 20)
                    guard !Task.isCancelled else { return }
                    remoteHits = hits
                } catch {
                    guard !Task.isCancelled else { return }
                    searchFailed = true
                }
                isSearchingRemote = false
            }
            .scrollContentBackground(.hidden)
            .scrollDismissesKeyboard(.interactively)
            .contentMargins(.top, 4, for: .scrollContent)
            .safeAreaInset(edge: .top, spacing: 0) {
                searchBar
            }
            .background(DesignTokens.Colors.canvas.ignoresSafeArea())
            .navigationTitle(mode == .search ? "搜索公司" : "添加自选股")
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

    private struct SearchRequest: Equatable {
        let query: String
        let retry: Int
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
