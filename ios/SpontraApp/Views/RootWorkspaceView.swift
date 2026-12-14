import SwiftUI
import UIKit

struct RootWorkspaceView: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var dragTranslation: CGFloat = 0
    @State private var isDockedSidebarOpen = true
    @ScaledMetric(relativeTo: .headline) private var headerTitleSize: CGFloat = 18
    @ScaledMetric(relativeTo: .headline) private var companyHeaderTitleSize: CGFloat = 19

    var body: some View {
        @Bindable var bindableStore = store

        GeometryReader { geo in
            let width = geo.size.width
            let dockedWidth = min(max(width * 0.28, 188), 280)
            let usesSplitLayout = width - dockedWidth - 1 >= DesignTokens.Layout.minimumStageWidth
            let drawerWidth = width * DesignTokens.Layout.sidebarWidthRatio
            let progress = usesSplitLayout ? 0 : drawerProgress(width: drawerWidth)
            let isDrawerOpen = !usesSplitLayout && store.isMenuOpen

            HStack(spacing: 0) {
                if usesSplitLayout && isDockedSidebarOpen {
                    WorkspaceSidebar(isDocked: true)
                        .frame(width: dockedWidth)
                        .overlay(alignment: .trailing) {
                            Rectangle()
                                .fill(DesignTokens.Colors.hairline)
                                .frame(width: 1)
                                .allowsHitTesting(false)
                        }
                        .transition(.move(edge: .leading).combined(with: .opacity))
                }

                mainContentLayer(docked: usesSplitLayout, companySubView: $bindableStore.companySubView)
                    .blur(radius: reduceMotion ? 0 : (colorScheme == .dark ? 18 : 14) * progress)
                    .saturation(1 - (reduceMotion ? 0.25 : 0.55) * progress)
                    .allowsHitTesting(!isDrawerOpen)
                    .accessibilityHidden(isDrawerOpen)
            }
            .overlay(alignment: .leading) {
                if !usesSplitLayout {
                    ZStack(alignment: .leading) {
                        drawerBackdrop(width: drawerWidth)
                            .opacity(progress)
                            .contentShape(Rectangle())
                            .onTapGesture { toggleMenu(open: false) }
                            .allowsHitTesting(isDrawerOpen)
                            .accessibilityHidden(true)

                        WorkspaceSidebar(
                            topSafeAreaInset: geo.safeAreaInsets.top,
                            bottomSafeAreaInset: geo.safeAreaInsets.bottom
                        )
                        .frame(width: drawerWidth)
                        .ignoresSafeArea(edges: [.top, .bottom])
                        .offset(x: reduceMotion ? 0 : -drawerWidth * (1 - progress))
                        .blur(radius: reduceMotion ? 0 : DesignTokens.Motion.menuEntryBlurRadius * (1 - progress))
                        .opacity(progress)
                        .allowsHitTesting(isDrawerOpen)
                        .accessibilityHidden(!isDrawerOpen)
                        .accessibilityAction(.escape) { toggleMenu(open: false) }
                    }
                }
            }
            .overlay(alignment: .bottom) {
                if !usesSplitLayout {
                    WorkspaceBottomBar(progress: progress, isDrawerOpen: isDrawerOpen)
                }
            }
            // Leave the first row to iPadOS window controls in a compact window without double-padding safe area insets.
            .padding(.top, UIDevice.current.userInterfaceIdiom == .pad && !usesSplitLayout ? max(0, 32 - geo.safeAreaInsets.top) : 0)
            .background(DesignTokens.Colors.canvas.ignoresSafeArea())
            .onChange(of: usesSplitLayout) { _, _ in
                store.isMenuOpen = false
                dragTranslation = 0
            }
            .gesture(
                DrawerPanGesture(isMenuOpen: store.isMenuOpen, isEnabled: !usesSplitLayout) { pan in
                    updateDrawer(with: pan, width: drawerWidth)
                }
            )
        }
        .task {
            await store.bootstrap()
        }
        .onChange(of: scenePhase, initial: true) { _, phase in
            if phase == .active {
                Task { await store.handleSceneDidBecomeActive() }
            }
        }
        .onChange(of: store.account.isSignedIn) { _, signedIn in
            store.handleAccountSignInChanged(signedIn)
        }
        .onChange(of: store.account.watchlist) { _, watchlist in
            store.handleWatchlistUpdated(watchlist)
        }
        .sheet(item: $bindableStore.companyLookupSheet) { mode in
            if mode == .profile {
                AccountProfileSheet()
                    .environment(store)
                    .presentationDragIndicator(.visible)
            } else {
                TickerWatchlistManagerSheet(mode: mode)
                    .environment(store)
                    .presentationDetents(mode == .search ? [.large] : [.medium, .large])
                    .presentationDragIndicator(.visible)
            }
        }
        // 宏观 / 行业研报已下沉为底层板块：任意页面（主页报告推送、估值页宏观定锚）统一由全文阅读器承接
        .sheet(item: $bindableStore.homeMarketReportSummary) { summary in
            ResearchReader(summary: summary)
                .environment(store)
                .presentationDragIndicator(.visible)
        }
    }

    private func drawerBackdrop(width: CGFloat) -> some View {
        ZStack(alignment: .leading) {
            if reduceTransparency {
                DesignTokens.Colors.canvas
            } else {
                DesignTokens.Colors.menuBackdropMask
                LinearGradient(
                    stops: [
                        .init(color: DesignTokens.Colors.sidebarReadingTint, location: 0),
                        .init(color: DesignTokens.Colors.sidebarReadingTint.opacity(0.88), location: 1)
                    ],
                    startPoint: .leading,
                    endPoint: .trailing
                )
                .frame(width: width)
            }
        }
        .ignoresSafeArea()
    }

    private func drawerProgress(width: CGFloat) -> CGFloat {
        guard width > 0 else { return 0 }
        let base: CGFloat = store.isMenuOpen ? 1.0 : 0.0
        let delta = dragTranslation / width
        return min(max(base + delta, 0.0), 1.0)
    }

    private func updateDrawer(with pan: UIPanGestureRecognizer, width: CGFloat) {
        let translation = pan.translation(in: pan.view).x
        switch pan.state {
        case .began, .changed:
            dragTranslation = translation
        case .ended, .cancelled:
            let direction: CGFloat = store.isMenuOpen ? -1 : 1
            let deceleration = UIScrollView.DecelerationRate.normal.rawValue
            let projected = translation + pan.velocity(in: pan.view).x * deceleration / (1 - deceleration) / 1_000
            withAnimation(DesignTokens.Motion.transitionSpring) {
                if pan.state == .ended,
                   translation * direction > width * 0.22 || projected * direction > width * 0.40 {
                    store.isMenuOpen.toggle()
                    DesignTokens.lightImpact()
                }
                dragTranslation = 0
            }
        default:
            break
        }
    }

    // MARK: - 主视图容器

    private func mainContentLayer(docked: Bool, companySubView: Binding<CompanySubView>) -> some View {
        ZStack(alignment: .top) {
            DesignTokens.Colors.canvas.ignoresSafeArea()

            // 主舞台内容区（根据侧边栏所选：主页 / 宏观 / 行业 / 公司）
            Group {
                switch store.activeDestination {
                case .home:
                    HomeStageView()
                case .portfolio:
                    PortfolioStageView()
                case .macro:
                    MacroStageView()
                case .industry:
                    ResearchStageView()
                case .company:
                    TabView(selection: companySubView) {
                        Tab(value: CompanySubView.valuation) {
                            ValuationStageView()
                        } label: {
                            Image(store.companySubView == .valuation ? "dock-valuation-solid" : "dock-valuation-outline")
                                .renderingMode(.template)
                                .accessibilityLabel("估值")
                        }
                        Tab(value: CompanySubView.stream) {
                            CompanyStreamStageView()
                        } label: {
                            Image(store.companySubView == .stream ? "dock-stream-solid" : "dock-stream-outline")
                                .renderingMode(.template)
                                .accessibilityLabel("动态")
                        }
                        Tab(value: CompanySubView.businessMap) {
                            CompanyBusinessMapStageView(ticker: store.selectedTicker)
                                .id(store.selectedTicker)
                        } label: {
                            Image(store.companySubView == .businessMap ? "dock-business-solid" : "dock-business-outline")
                                .renderingMode(.template)
                                .accessibilityLabel("业务")
                        }
                    }
                    .tabViewStyle(.tabBarOnly)
                    .modifier(NativeTabBarMinimizeModifier())
                    .tint(DesignTokens.Colors.textPrimary)
                    .sensoryFeedback(.selection, trigger: store.companySubView)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            // 上方渐进模糊消失层
            VStack(spacing: 0) {
                ProgressiveEdgeBlurView(
                    height: docked
                        ? DesignTokens.Layout.topSafeClearance
                        : DesignTokens.Layout.topProgressiveBlurHeight
                )
                Spacer()
            }
            .ignoresSafeArea(edges: .top)

            topFloatingHeader(docked: docked)
        }
    }

    private func topFloatingHeader(docked: Bool) -> some View {
        let isHome = store.activeDestination == .home
        let isCompany = store.activeDestination == .company
        let currentTicker = store.selectedTicker
        let canRefreshCompany = isCompany && (store.companySubView == .stream || store.companySubView == .valuation)
        let portraitTopPadding: CGFloat = 2

        return HStack(alignment: isHome ? .top : .center) {
            Button {
                toggleSidebar(docked: docked)
            } label: {
                Image(systemName: "sidebar.left")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .frame(
                        width: DesignTokens.Layout.floatingButtonSize,
                        height: DesignTokens.Layout.floatingButtonSize
                    )
                    .liquidGlass(Circle())
            }
            .buttonStyle(LiquidGlassPressStyle())
            .accessibilityLabel(docked && isDockedSidebarOpen ? "收起侧边栏" : "打开侧边栏")

            Spacer()

            switch store.activeDestination {
            case .home:
                Button {
                    if store.account.isSignedIn {
                        store.isHomeBriefingSheetPresented = true
                    } else {
                        store.companyLookupSheet = .profile
                    }
                } label: {
                    homeDotsAvatarHeader
                }
                .buttonStyle(LiquidGlassPressStyle())
                .accessibilityLabel("Spontra 金融智能体")
                .accessibilityHint("查看离线简报与风控红线")

            case .company:
                Button {
                    store.companyLookupSheet = .search
                } label: {
                    companyHeaderLabel(ticker: currentTicker)
                }
                .buttonStyle(LiquidGlassPressStyle())
                .accessibilityLabel("当前公司：\(currentTicker)")
                .accessibilityHint("搜索并切换公司")
                .contextMenu {
                    if canRefreshCompany {
                        Button {
                            DesignTokens.lightImpact()
                            store.refreshCompany(ticker: currentTicker)
                        } label: {
                            Label("刷新当前公司", systemImage: "arrow.clockwise")
                        }
                    }
                }

            case .portfolio:
                pageHeaderButton(title: "持仓", symbolName: "briefcase.fill", docked: docked)

            case .macro:
                pageHeaderButton(title: "宏观", symbolName: "globe.asia.australia.fill", docked: docked)

            case .industry:
                pageHeaderButton(title: "行业", symbolName: "square.grid.2x2.fill", docked: docked)
            }

            Spacer()

            // 右上：主页简报与红线 / 公司页自选星标 / 其余页搜索公司
            if isHome {
                Button {
                    DesignTokens.selectionTick()
                    if store.account.isSignedIn {
                        store.isHomeBriefingSheetPresented = true
                    } else {
                        store.companyLookupSheet = .profile
                    }
                } label: {
                    let badge = store.homeHeaderBadgeCount
                    ZStack(alignment: .topTrailing) {
                        Image(systemName: badge > 0 ? "bell.badge" : "bell")
                            .font(.system(size: 17, weight: .semibold))
                            .foregroundStyle(
                                badge > 0
                                    ? DesignTokens.Colors.techCyan
                                    : DesignTokens.Colors.textPrimary
                            )
                            .frame(
                                width: DesignTokens.Layout.floatingButtonSize,
                                height: DesignTokens.Layout.floatingButtonSize
                            )
                            .liquidGlass(Circle())

                        if badge > 0 {
                            Text(badge > 9 ? "9+" : "\(badge)")
                                .font(.system(size: 10, weight: .bold).monospacedDigit())
                                .foregroundStyle(.white)
                                .padding(.horizontal, 5)
                                .frame(minWidth: 18, minHeight: 18)
                                .background(
                                    store.breachedGuardrailsCount > 0
                                        ? DesignTokens.Colors.financialDown
                                        : DesignTokens.Colors.techBlue,
                                    in: Capsule()
                                )
                                .offset(x: 2, y: -2)
                        }
                    }
                }
                .buttonStyle(LiquidGlassPressStyle())
                .accessibilityLabel(store.homeHeaderBadgeCount > 0 ? "离线简报与风控红线，\(store.homeHeaderBadgeCount) 项待关注" : "离线简报与风控红线")
            } else {
                Button {
                    if isCompany {
                        store.toggleWatchlist(currentTicker)
                    } else {
                        store.companyLookupSheet = .search
                    }
                } label: {
                    let starred = store.isWatched(currentTicker)
                    Image(systemName: isCompany ? (starred ? "star.fill" : "star") : "magnifyingglass")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(
                            isCompany && starred
                                ? DesignTokens.Colors.techCyan
                                : DesignTokens.Colors.textPrimary
                        )
                        .frame(
                            width: DesignTokens.Layout.floatingButtonSize,
                            height: DesignTokens.Layout.floatingButtonSize
                        )
                        .liquidGlass(Circle())
                }
                .buttonStyle(LiquidGlassPressStyle())
                .disabled(isCompany && store.account.isBusy)
                .accessibilityLabel(isCompany ? store.watchlistActionLabel(ticker: currentTicker, name: store.selectedCompany?.displayName ?? currentTicker) : "搜索公司")
            }
        }
        .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
        .padding(.top, docked ? 4 : portraitTopPadding)
    }

    private var homeDotsAvatarHeader: some View {
        VStack(spacing: -8) {
            ZStack {
                if store.isAgentStreaming {
                    Circle()
                        .fill(
                            RadialGradient(
                                colors: [
                                    DesignTokens.Colors.techCyan.opacity(0.42),
                                    DesignTokens.Colors.techBlue.opacity(0.18),
                                    .clear
                                ],
                                center: .center,
                                startRadius: 12,
                                endRadius: 34
                            )
                        )
                        .frame(width: 62, height: 62)
                        .scaleEffect(reduceMotion ? 1.0 : 1.06)
                        .animation(
                            reduceMotion ? nil : .easeInOut(duration: 1.1).repeatForever(autoreverses: true),
                            value: store.isAgentStreaming
                        )
                }

                Image("SpontraAvatar")
                    .resizable()
                    .scaledToFill()
                    .frame(width: 46, height: 46)
                    .background(
                        Circle()
                            .fill(colorScheme == .dark ? Color.white.opacity(0.10) : Color.clear)
                    )
                    .clipShape(Circle())
                    .overlay {
                        Circle()
                            .strokeBorder(
                                store.isAgentStreaming
                                    ? DesignTokens.Colors.techCyan.opacity(0.85)
                                    : (colorScheme == .dark ? Color.white.opacity(0.24) : DesignTokens.Colors.glassBorder),
                                lineWidth: store.isAgentStreaming ? 1.5 : 1.0
                            )
                    }
                    .shadow(color: DesignTokens.Colors.ambientShadow, radius: 10, x: 0, y: 4)
            }

            Text("Spontra")
                .font(.caption.weight(.bold))
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .padding(.horizontal, 12)
                .padding(.vertical, 4)
                .liquidGlass(Capsule())
        }
        .padding(.top, -2)
        .contentShape(Rectangle())
    }

    private func companyHeaderLabel(ticker: String) -> some View {
        HStack(spacing: 8) {
            CompanyLogoView(ticker: ticker, size: 34, cornerRadius: 10)

            Text(ticker)
                .font(.system(size: companyHeaderTitleSize, weight: .bold).monospacedDigit())
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .lineLimit(1)

            Image(systemName: "chevron.up.chevron.down")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 12)
        .frame(height: DesignTokens.Layout.floatingButtonSize)
        .contentShape(Rectangle())
    }

    private func pageHeaderButton(title: String, symbolName: String, docked: Bool) -> some View {
        Button {
            toggleSidebar(docked: docked)
        } label: {
            HStack(spacing: 8) {
                ZStack {
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(
                            LinearGradient(
                                colors: [
                                    DesignTokens.Colors.techBlue,
                                    DesignTokens.Colors.techCyan.opacity(0.85)
                                ],
                                startPoint: .topLeading,
                                endPoint: .bottomTrailing
                            )
                        )
                        .frame(width: 28, height: 28)

                    Image(systemName: symbolName)
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(.white)
                }

                Text(title)
                    .font(.system(size: headerTitleSize, weight: .bold).monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .lineLimit(1)
            }
            .padding(.horizontal, 12)
            .frame(height: DesignTokens.Layout.floatingButtonSize)
            .contentShape(Rectangle())
        }
        .buttonStyle(LiquidGlassPressStyle())
        .accessibilityLabel("当前页面：\(title)")
        .accessibilityHint("切换侧边栏")
    }

    private var drawerAnimation: Animation {
        reduceMotion ? .easeInOut(duration: 0.18) : DesignTokens.Motion.transitionSpring
    }

    private func toggleSidebar(docked: Bool) {
        if docked {
            withAnimation(drawerAnimation) {
                isDockedSidebarOpen.toggle()
            }
        } else {
            toggleMenu(open: true)
        }
    }

    private func toggleMenu(open: Bool) {
        withAnimation(drawerAnimation) {
            store.isMenuOpen = open
        }
    }
}

private struct DrawerPanGesture: UIGestureRecognizerRepresentable {
    let isMenuOpen: Bool
    let isEnabled: Bool
    let onPan: (UIPanGestureRecognizer) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator {
        Coordinator(isMenuOpen: isMenuOpen)
    }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.delegate = context.coordinator
        pan.isEnabled = isEnabled
        pan.maximumNumberOfTouches = 1
        pan.cancelsTouchesInView = true
        return pan
    }

    func updateUIGestureRecognizer(_ recognizer: UIPanGestureRecognizer, context: Context) {
        context.coordinator.isMenuOpen = isMenuOpen
        recognizer.isEnabled = isEnabled
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        onPan(recognizer)
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var isMenuOpen: Bool

        init(isMenuOpen: Bool) {
            self.isMenuOpen = isMenuOpen
        }

        private static let leadingEdgeWidth: CGFloat = 40

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let pan = gestureRecognizer as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: pan.view)
            let direction: CGFloat = isMenuOpen ? -1 : 1
            guard velocity.x * direction > abs(velocity.y) * 1.15 else { return false }
            if !isMenuOpen, let view = pan.view {
                let location = pan.location(in: view)
                guard location.x <= Self.leadingEdgeWidth,
                      location.y < view.bounds.height - 100 else { return false }
                if let hit = view.hitTest(location, with: nil), hasHorizontalScrollAncestor(from: hit) {
                    return false
                }
            }
            return true
        }

        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldRequireFailureOf otherGestureRecognizer: UIGestureRecognizer
        ) -> Bool {
            guard !isMenuOpen else { return false }
            if otherGestureRecognizer is UIScreenEdgePanGestureRecognizer {
                return true
            }
            if let scrollView = otherGestureRecognizer.view as? UIScrollView,
               otherGestureRecognizer === scrollView.panGestureRecognizer,
               scrollView.contentSize.width > scrollView.bounds.width + 1 {
                return true
            }
            return false
        }

        private func hasHorizontalScrollAncestor(from view: UIView) -> Bool {
            var current: UIView? = view
            while let node = current {
                if let scrollView = node as? UIScrollView,
                   scrollView.isScrollEnabled,
                   scrollView.contentSize.width > scrollView.bounds.width + 1 {
                    return true
                }
                current = node.superview
            }
            return false
        }
    }
}

struct CompanyStageRefresh: ViewModifier {
    @Environment(SpontraStore.self) private var store
    private static let pullThreshold: CGFloat = 64

    func body(content: Content) -> some View {
        let ticker = store.selectedTicker
        content
            .scrollBounceBehavior(.always, axes: .vertical)
            .onScrollPhaseChange { previous, next, context in
                let geometry = context.geometry
                let pull = -(geometry.contentOffset.y + geometry.contentInsets.top)
                if previous == .interacting,
                   next == .decelerating || next == .idle,
                   pull >= Self.pullThreshold {
                    DesignTokens.lightImpact()
                    store.refreshCompany(ticker: ticker)
                }
            }
            .overlay(alignment: .top) {
                if store.refreshingCompanyTickers.contains(ticker) {
                    ProgressView()
                        .controlSize(.mini)
                        .tint(DesignTokens.Colors.textPrimary)
                        .padding(.top, DesignTokens.Layout.topSafeClearance - 14)
                        .accessibilityLabel("正在刷新公司数据")
                        .allowsHitTesting(false)
                }
            }
    }
}

// MARK: - 公司 Logo 图标组件（优先加载本地同名 PNG，新公司回退远端与首字母徽章）

struct CompanyLogoView: View {
    let ticker: String
    var size: CGFloat = 28
    var cornerRadius: CGFloat = 8

    @State private var loadedRemoteImage: UIImage?
    @State private var loadedTicker: String?

    private var normalizedTicker: String {
        ticker.uppercased()
    }

    private var bundledImage: UIImage? {
        UIImage(named: normalizedTicker)
    }

    init(ticker: String, size: CGFloat = 28, cornerRadius: CGFloat = 8) {
        self.ticker = ticker
        self.size = size
        self.cornerRadius = cornerRadius
        let key = ticker.uppercased()
        if UIImage(named: key) == nil, let cached = TickerIconCache.shared.cachedImage(for: key) {
            self._loadedRemoteImage = State(initialValue: cached)
            self._loadedTicker = State(initialValue: key)
        }
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        let remoteImage: UIImage? = (loadedTicker == normalizedTicker ? loadedRemoteImage : nil)
            ?? (bundledImage == nil ? TickerIconCache.shared.cachedImage(for: normalizedTicker) : nil)

        ZStack {
            if let bundledImage {
                Image(uiImage: bundledImage)
                    .resizable()
                    .scaledToFill()
                    .frame(width: size, height: size)
                    .clipShape(shape)
            } else {
                shape
                    .fill(Color.white)
                    .frame(width: size, height: size)

                if let remoteImage {
                    Image(uiImage: remoteImage)
                        .resizable()
                        .scaledToFit()
                        .padding(size * 0.14)
                } else {
                    monogramFallback(shape: shape)
                }
            }
        }
        .frame(width: size, height: size)
        .clipShape(shape)
        .overlay(
            shape
                .strokeBorder(DesignTokens.Colors.glassBorder, lineWidth: 0.75)
        )
        .task(id: normalizedTicker) {
            guard bundledImage == nil else { return }
            if let cached = TickerIconCache.shared.cachedImage(for: normalizedTicker) {
                loadedRemoteImage = cached
                loadedTicker = normalizedTicker
                return
            }
            let fetched = await TickerIconCache.shared.image(for: normalizedTicker)
            if !Task.isCancelled {
                loadedRemoteImage = fetched
                loadedTicker = normalizedTicker
            }
        }
    }

    private func monogramFallback(shape: RoundedRectangle) -> some View {
        ZStack {
            shape
                .fill(
                    LinearGradient(
                        colors: [DesignTokens.Colors.techBlue, DesignTokens.Colors.techCyan.opacity(0.85)],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
            Text(String(ticker.prefix(2)))
                .font(.system(size: max(9, size * 0.34), weight: .bold, design: .rounded).monospacedDigit())
                .foregroundStyle(.white)
        }
    }
}

// MARK: - 原生 Tab Bar 滚动自动缩小（iOS 26+）

private struct NativeTabBarMinimizeModifier: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            content.tabBarMinimizeBehavior(.onScrollDown)
        } else {
            content
        }
    }
}

// MARK: - 抽屉底部操作栏

private struct WorkspaceBottomBar: View, @MainActor Animatable {
    var progress: CGFloat
    let isDrawerOpen: Bool

    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    var body: some View {
        let progress = min(max(progress, 0), 1)
        MenuBottomFloatingBar()
            .padding(.horizontal, 26)
            .opacity(min(1, progress / 0.68))
            .allowsHitTesting(isDrawerOpen)
            .accessibilityHidden(!isDrawerOpen)
    }
}

#Preview("Dark") {
    RootWorkspaceView()
        .environment(SpontraStore())
        .preferredColorScheme(.dark)
}

#Preview("Light") {
    RootWorkspaceView()
        .environment(SpontraStore())
        .preferredColorScheme(.light)
}
