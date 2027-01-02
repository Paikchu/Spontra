import SwiftUI
import UIKit

struct RootWorkspaceView: View {
    private struct AccountSession: Equatable {
        let signedIn: Bool
        let generation: Int
    }

    @Environment(SpontraStore.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var dragTranslation: CGFloat = 0
    @State private var isDockedSidebarOpen = true

    var body: some View {
        @Bindable var bindableStore = store

        ZStack {
            if store.account.isSignedIn {
                signedInWorkspace(companySubView: $bindableStore.companySubView)
            } else if store.activeDestination == .home {
                LoginView(presentation: .welcome)
            } else {
                mainContentLayer(docked: false, companySubView: $bindableStore.companySubView)
            }
        }
        .allowsHitTesting(store.briefingAnalysis == nil)
        .accessibilityElement(children: .contain)
        .accessibilityHidden(store.briefingAnalysis != nil)
        .overlay {
            if let route = store.briefingAnalysis, store.isCurrentAnalysis(route) {
                BriefingAnalysisDetailView(route: route)
                    .id(route.id)
                    .accessibilityAddTraits(.isModal)
            }
        }
        .overlay(alignment: .top) {
            VStack(spacing: 8) {
                if !store.network.isConnected {
                    OfflineStatusBanner()
                        .transition(reduceMotion ? .opacity : .move(edge: .top).combined(with: .opacity))
                }
                if let toast = store.activeToast {
                    FeedbackToastBanner(toast: toast)
                        .transition(reduceMotion ? .opacity : .move(edge: .top).combined(with: .opacity))
                }
            }
            .padding(.top, 58)
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .allowsHitTesting(false)
            .animation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion), value: store.network.isConnected)
            .animation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion), value: store.activeToast?.id)
        }
        .background {
            // 硬件键盘快捷键（iPadOS / 外接键盘）
            Group {
                Button("") { store.selectDestination(.home) }
                    .keyboardShortcut("1", modifiers: .command)
                if store.account.isSignedIn {
                    Button("") { store.selectDestination(.portfolio) }
                        .keyboardShortcut("2", modifiers: .command)
                    Button("") { store.companyLookupSheet = .search }
                        .keyboardShortcut("k", modifiers: .command)
                }
            }
            .frame(width: 0, height: 0)
            .opacity(0)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
        .onChange(of: store.normalizedAccountOwner) { _, owner in
            store.loadSidebarOrder()
            if let route = store.briefingAnalysis, route.owner != owner {
                store.briefingAnalysis = nil
            }
            if owner != nil, store.account.macroPush.enabled {
                Task { await store.account.macroPush.refresh(account: store.account) }
            }
        }
        .task(id: store.activeDestination == .company ? store.selectedTicker : nil) {
            let ticker = store.selectedTicker
            guard store.activeDestination == .company, store.isCoveredCompany(ticker) else { return }
            do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
            await store.researchPage(.business(ticker)).load()
        }
        .task {
            await store.bootstrap()
            #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-openAccountLogin") {
                store.presentLogin()
            }
            #endif
        }
        .onChange(of: scenePhase, initial: true) { _, phase in
            if phase == .active {
                Task { await store.handleSceneDidBecomeActive() }
            }
        }
        .onChange(of: AccountSession(signedIn: store.account.isSignedIn, generation: store.account.sessionGeneration)) { old, new in
            if old.signedIn != new.signedIn {
                dragTranslation = 0
                store.isMenuOpen = false
                store.companyLookupSheet = nil
                store.cancelAiConsentPrompt()
                store.activeResearchPublicationId = nil
                store.activeDestination = .home
                if new.signedIn { DesignTokens.notifySuccess() }
            }
            // 多次状态变化可能合并成同一帧，此时两个账号都显示为已登录。
            if old.signedIn && new.signedIn {
                store.clearPortfolioState()
                store.clearAgentState()
            }
            store.handleAccountSignInChanged(new.signedIn)
        }
        .onChange(of: store.account.watchlist) { _, watchlist in
            store.handleWatchlistUpdated(watchlist)
        }
        .sheet(item: $bindableStore.companyLookupSheet) { mode in
            switch mode {
            case .login:
                LoginView()
                    .environment(store)
                    .presentationDragIndicator(.hidden)
            case .profile:
                AccountProfileSheet()
                    .environment(store)
                    .presentationDragIndicator(.visible)
            case .manage, .search:
                TickerWatchlistManagerSheet(mode: mode)
                    .environment(store)
                    .presentationDetents(mode == .search ? [.large] : [.medium, .large])
                    .presentationDragIndicator(.visible)
            }
        }
        .sheet(isPresented: Binding(
            get: { store.activeResearchPublicationId != nil },
            set: { if !$0 { store.activeResearchPublicationId = nil } }
        )) {
            if let pubId = store.activeResearchPublicationId {
                ResearchPublicationLoaderView(publicationId: pubId)
                    .environment(store)
                    .presentationDragIndicator(.visible)
            }
        }
        .sheet(item: $bindableStore.privateResearch) { route in
            PrivateResearchView(route: route)
                .environment(store)
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: Binding(
            get: { store.showsAiConsentSheet },
            set: { if !$0 { store.cancelAiConsentPrompt() } }
        )) {
            AiDataConsentSheet(
                onAllow: { store.completeAiConsentGrant() },
                onDecline: { store.cancelAiConsentPrompt() }
            )
            .environment(store)
            .presentationDragIndicator(.visible)
        }
        .alert("历史报告已清理", isPresented: Binding(
            get: { store.archivedReportAlertMessage != nil },
            set: { if !$0 { store.archivedReportAlertMessage = nil } }
        )) {
            Button("知道了", role: .cancel) { store.archivedReportAlertMessage = nil }
        } message: {
            Text(store.archivedReportAlertMessage ?? "")
        }
    }

    // 仅在登录后创建侧边栏、背景遮罩和拖动手势。
    private func signedInWorkspace(companySubView: Binding<CompanySubView>) -> some View {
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
                        .transition(reduceMotion ? .opacity : .move(edge: .leading).combined(with: .opacity))
                }

                mainContentLayer(docked: usesSplitLayout, companySubView: companySubView)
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
    }

    private func drawerBackdrop(width: CGFloat) -> some View {
        ZStack(alignment: .leading) {
            if reduceTransparency {
                DesignTokens.Colors.canvas
            } else {
                Rectangle()
                    .fill(.regularMaterial)
                DesignTokens.Colors.menuBackdropMask
                LinearGradient(
                    stops: [
                        .init(color: DesignTokens.Colors.sidebarReadingTint, location: 0),
                        .init(color: DesignTokens.Colors.sidebarReadingTint.opacity(0.92), location: 1)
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
            withAnimation(drawerAnimation) {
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

    private func mainContentLayer(docked: Bool, companySubView: Binding<CompanySubView>) -> some View {
        ZStack(alignment: .top) {
            DesignTokens.Colors.canvas.ignoresSafeArea()

            // Keep the chat's native scroll position, including offsets inside long messages.
            let home = store.activeDestination == .home
            if store.account.isSignedIn {
                HomeStageView(header: Group {
                    if home {
                        topFloatingHeader(docked: docked)
                    } else {
                        Color.clear.frame(height: DesignTokens.Layout.floatingButtonSize + (docked ? 4 : 2))
                    }
                })
                .opacity(home ? 1 : 0)
                .allowsHitTesting(home)
                .accessibilityElement(children: .contain)
                .accessibilityHidden(!home)
            }

            Group {
                switch store.activeDestination {
                case .home:
                    EmptyView()
                case .portfolio:
                    PortfolioStageView()
                case .company:
                    TabView(selection: companySubView) {
                        if store.isCoveredCompany(store.selectedTicker) {
                            Tab(value: CompanySubView.valuation) {
                                ValuationStageView(ticker: store.selectedTicker)
                                    .id(store.selectedTicker)
                            } label: {
                                Label {
                                    Text("估值")
                                } icon: {
                                    Image(store.companySubView == .valuation ? "dock-valuation-solid" : "dock-valuation-outline")
                                        .renderingMode(.template)
                                }
                            }
                            Tab(value: CompanySubView.stream) {
                                CompanyStreamStageView()
                            } label: {
                                Label {
                                    Text("动态")
                                } icon: {
                                    Image(store.companySubView == .stream ? "dock-stream-solid" : "dock-stream-outline")
                                        .renderingMode(.template)
                                }
                            }
                            Tab(value: CompanySubView.businessMap) {
                                CompanyBusinessMapStageView(ticker: store.selectedTicker)
                                    .id(store.selectedTicker)
                            } label: {
                                Label {
                                    Text("业务")
                                } icon: {
                                    Image(store.companySubView == .businessMap ? "dock-business-solid" : "dock-business-outline")
                                        .renderingMode(.template)
                                }
                            }
                        } else {
                            Tab(value: CompanySubView.stream) {
                                HoldingAssetStageView(ticker: store.selectedTicker)
                                    .id(store.selectedTicker)
                            } label: {
                                Label("概览", systemImage: store.companySubView == .stream ? "briefcase.fill" : "briefcase")
                            }
                        }
                        Tab(value: CompanySubView.technical) {
                            TechnicalStageView(ticker: store.selectedTicker)
                                .id(store.selectedTicker)
                        } label: {
                            Label {
                                Text("技术面")
                            } icon: {
                                Image(store.companySubView == .technical ? "dock-technical-solid" : "dock-technical-outline")
                                    .renderingMode(.template)
                            }
                        }
                    }
                    .tabViewStyle(.tabBarOnly)
                    .modifier(NativeTabBarMinimizeModifier())
                    .tint(DesignTokens.Colors.techBlue)
                    .sensoryFeedback(.selection, trigger: store.companySubView)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            // 主页由滚动视图统一管理顶栏和渐变，避免叠加两层遮罩。
            if store.activeDestination != .home {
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
    }

    private func topFloatingHeader(docked: Bool) -> some View {
        let isCompany = store.activeDestination == .company
        let currentTicker = store.selectedTicker
        let isCovered = store.isCoveredCompany(currentTicker)
        let canRefreshCompany = isCompany && (!isCovered || store.companySubView != .businessMap)
        let portraitTopPadding: CGFloat = 2

        return HStack(alignment: .center) {
            Button {
                if store.account.isSignedIn {
                    toggleSidebar(docked: docked)
                } else {
                    store.selectDestination(.home)
                }
            } label: {
                Group {
                    if store.account.isSignedIn {
                        VStack(alignment: .leading, spacing: 6) {
                            Capsule().frame(width: 20, height: 2)
                            Capsule().frame(width: 14, height: 2)
                        }
                    } else {
                        Image(systemName: "chevron.left")
                            .font(.system(size: 17, weight: .semibold))
                    }
                }
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .frame(width: DesignTokens.Layout.floatingButtonSize,
                       height: DesignTokens.Layout.floatingButtonSize)
                .liquidGlass(Circle())
                .contentShape(Circle())
            }
            .buttonStyle(LiquidGlassPressStyle())
            .accessibilityIdentifier(store.account.isSignedIn ? "workspace.sidebar" : "workspace.backToLogin")
            .accessibilityLabel(store.account.isSignedIn
                ? (docked && isDockedSidebarOpen ? "收起侧边栏" : "打开侧边栏")
                : "返回登录页")

            Spacer()

            switch store.activeDestination {
            case .home:
                HomeAgentHeader()

            case .company:
                companyHeaderLabel(ticker: currentTicker).contextMenu {
                    Button {
                        let name = store.selectedCompany?.displayName ?? currentTicker
                        store.askAgent(
                            prompt: "帮我梳理 \(currentTicker)（\(name)）的最新财务进展、估值区间与核心风险。",
                            attachments: [.init(kind: "ticker", ticker: currentTicker, label: currentTicker)]
                        )
                    } label: {
                        Label("让 Spontra 解读 \(currentTicker)", systemImage: "sparkles")
                    }

                    if canRefreshCompany {
                        Button {
                            DesignTokens.lightImpact()
                            if store.companySubView == .technical {
                                Task { await store.loadMarketDaily(ticker: currentTicker, force: true) }
                            } else if store.isCoveredCompany(currentTicker) {
                                store.refreshCompany(ticker: currentTicker)
                            } else {
                                Task {
                                    await store.loadMarketDaily(ticker: currentTicker, force: true)
                                    await store.loadPortfolio(force: true)
                                }
                            }
                        } label: {
                            Label(
                                store.companySubView == .technical ? "刷新技术面行情" :
                                    (isCovered ? "刷新当前公司" : "刷新行情与持仓"),
                                systemImage: "arrow.clockwise"
                            )
                        }
                    }
                }

            case .portfolio:
                if store.account.isSignedIn {
                    portfolioHeaderButton(docked: docked)
                } else {
                    Text("持仓").pageHeaderTitleStyle()
                }
            }

            Spacer()

            if store.activeDestination == .home {
                Button {
                    store.companyLookupSheet = .profile
                } label: {
                    ProfileAvatar(profile: store.account.profile, size: 38)
                        .frame(width: DesignTokens.Layout.floatingButtonSize,
                               height: DesignTokens.Layout.floatingButtonSize)
                        .contentShape(Circle())
                }
                .buttonStyle(LiquidGlassPressStyle())
                .accessibilityLabel("设置")
                .accessibilityValue(store.account.profile?.name ?? "")
                .accessibilityIdentifier("account-profile")
            } else if isCompany {
                Button {
                    store.toggleWatchlist(currentTicker)
                } label: {
                    let starred = store.isWatched(currentTicker)
                    Image(systemName: starred ? "star.fill" : "star")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(starred ? DesignTokens.Colors.techCyan : DesignTokens.Colors.textPrimary)
                        .frame(
                            width: DesignTokens.Layout.floatingButtonSize,
                            height: DesignTokens.Layout.floatingButtonSize
                        )
                        .liquidGlass(Circle())
                }
                .buttonStyle(LiquidGlassPressStyle())
                .disabled(store.account.isBusy)
                .accessibilityLabel(store.watchlistActionLabel(ticker: currentTicker, name: store.selectedCompany?.displayName ?? currentTicker))
            } else {
                Color.clear
                    .frame(
                        width: DesignTokens.Layout.floatingButtonSize,
                        height: DesignTokens.Layout.floatingButtonSize
                    )
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
        .padding(.top, docked ? 4 : portraitTopPadding)
    }

    private func companyHeaderLabel(ticker: String) -> some View {
        HStack(spacing: 8) {
            CompanyLogoView(ticker: ticker, size: 34, cornerRadius: 10)

            Text(ticker)
                .pageHeaderTitleStyle()
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .lineLimit(1)
        }
        .padding(.horizontal, 12)
        .frame(height: DesignTokens.Layout.floatingButtonSize)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("当前公司：\(ticker)")
        .accessibilityAddTraits(.isHeader)
    }

    private func portfolioHeaderButton(docked: Bool) -> some View {
        Button {
            toggleSidebar(docked: docked)
        } label: {
            Text("持仓")
                .pageHeaderTitleStyle()
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .lineLimit(1)
                .padding(.horizontal, 12)
                .frame(height: DesignTokens.Layout.floatingButtonSize)
                .contentShape(Rectangle())
        }
        .buttonStyle(LiquidGlassPressStyle())
        .accessibilityLabel("当前页面：持仓")
        .accessibilityHint("切换侧边栏")
    }

    private var drawerAnimation: Animation {
        reduceMotion ? .easeInOut(duration: 0.18) : DesignTokens.Motion.transitionSpring
    }

    private func toggleSidebar(docked: Bool) {
        if docked {
            withAnimation(DesignTokens.Motion.spatial(DesignTokens.Motion.transitionSpring, reduceMotion: reduceMotion)) {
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

struct CompanyLogoView: View {
    let ticker: String
    var size: CGFloat = 28
    var cornerRadius: CGFloat = 8

    @State private var loadedAsset: TickerIconAsset?
    @State private var loadedTicker: String?

    private var normalizedTicker: String {
        TickerIconCache.normalizedKey(ticker)
    }

    init(ticker: String, size: CGFloat = 28, cornerRadius: CGFloat = 8) {
        self.ticker = ticker
        self.size = size
        self.cornerRadius = cornerRadius
        let key = TickerIconCache.normalizedKey(ticker)
        if let cached = TickerIconCache.shared.cachedAsset(for: key) {
            self._loadedAsset = State(initialValue: cached)
            self._loadedTicker = State(initialValue: key)
        }
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        let resolvedAsset: TickerIconAsset? = (loadedTicker == normalizedTicker ? loadedAsset : nil)
            ?? TickerIconCache.shared.cachedAsset(for: normalizedTicker)

        ZStack {
            if let asset = resolvedAsset {
                switch asset.presentation {
                case .fullBleed:
                    Image(uiImage: asset.image)
                        .resizable()
                        .scaledToFill()
                        .frame(width: size, height: size)
                        .clipShape(shape)
                case .lightSurface:
                    shape
                        .fill(Color.white)
                        .frame(width: size, height: size)
                    Image(uiImage: asset.image)
                        .resizable()
                        .scaledToFit()
                        .padding(size * 0.14)
                case .darkSurface:
                    shape
                        .fill(DesignTokens.Colors.logoDarkPlate)
                        .frame(width: size, height: size)
                    Image(uiImage: asset.image)
                        .resizable()
                        .scaledToFit()
                        .padding(size * 0.14)
                }
            } else {
                monogramFallback(shape: shape)
            }
        }
        .frame(width: size, height: size)
        .clipShape(shape)
        .overlay(
            shape
                .strokeBorder(DesignTokens.Colors.glassBorder, lineWidth: 0.75)
        )
        .task(id: normalizedTicker) {
            guard !normalizedTicker.isEmpty else { return }
            if let cached = TickerIconCache.shared.cachedAsset(for: normalizedTicker) {
                loadedAsset = cached
                loadedTicker = normalizedTicker
                return
            }
            let fetched = await TickerIconCache.shared.asset(for: normalizedTicker)
            if !Task.isCancelled {
                loadedAsset = fetched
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
            Text(String(normalizedTicker.prefix(2)))
                .font(.system(size: max(9, size * 0.34), weight: .bold).monospacedDigit())
                .foregroundStyle(.white)
        }
    }
}

private struct NativeTabBarMinimizeModifier: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            content.tabBarMinimizeBehavior(.onScrollDown)
        } else {
            content
        }
    }
}

private struct HoldingAssetStageView: View {
    @Environment(SpontraStore.self) private var store

    let ticker: String

    private var normalizedTicker: String {
        ticker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
    }

    private var market: LiveMarketDailyDTO? {
        store.marketDailyByTicker[normalizedTicker]
    }

    private var legs: [PortfolioPositionDTO] {
        store.positionsForTicker(normalizedTicker)
    }

    private var displayTitle: String {
        if let name = store.selectedCompany?.displayName, !name.isEmpty {
            return name
        }
        if let desc = legs.compactMap({ $0.description?.trimmingCharacters(in: .whitespacesAndNewlines) }).first(where: { !$0.isEmpty }) {
            return desc
        }
        return HomeCompanyDTO.fallbackDisplayName(for: normalizedTicker) ?? normalizedTicker
    }

    private var resolvedPriceAndCurrency: (price: Double?, currency: String) {
        if let live = market?.livePrice ?? market?.bars.last?.close, live.isFinite {
            return (live, market?.currency ?? legs.first?.currency ?? "USD")
        }
        if let equityLeg = legs.first(where: {
            $0.assetType.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() != "option" && abs($0.quantity) > 1e-9
        }) {
            return (abs(equityLeg.marketValue / equityLeg.quantity), equityLeg.currency)
        }
        return (nil, legs.first?.currency ?? "USD")
    }

    private var dailyChangeFraction: Double? {
        guard let close = market?.livePrice ?? market?.bars.last?.close,
              let prev = market?.previousClose,
              close.isFinite, prev.isFinite, prev > 0 else {
            return nil
        }
        return (close - prev) / prev
    }

    private var totalSignedWeight: Double {
        store.portfolioWeightByTicker[normalizedTicker]
            ?? legs.reduce(0) { $0 + SpontraStore.signedWeightPct(for: $1) }
    }

    private var totalBaseMarketValue: Double {
        legs.reduce(0) { $0 + $1.estimatedBaseMarketValue }
    }

    private var totalUnrealizedPnl: Double? {
        PortfolioHoldingsMetrics.totalUnrealizedPnl(legs, base: baseCurrency)
    }

    private var baseCurrency: String {
        let code = store.displayPortfolioDashboard?.baseCurrency.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() ?? "USD"
        return code.isEmpty ? "USD" : code
    }

    var body: some View {
        ScrollView(showsIndicators: false) {
            VStack(alignment: .leading, spacing: 20) {
                priceHeader

                if let market, market.bars.count >= 2 {
                    trendSection(market: market)
                }

                if !legs.isEmpty {
                    holdingsSummarySection
                } else if store.portfolioDenied {
                    Label("暂无持仓访问权限", systemImage: "lock.shield")
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                } else if store.portfolioDashboard != nil {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("当前账户暂未持有 \(normalizedTicker)")
                            .font(DesignTokens.Typography.cardTitle)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)

                    }
                    .padding(16)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .cardSurface(radius: DesignTokens.Layout.subCardRadius)
                }

                Button {
                    DesignTokens.selectionTick()
                    store.selectDestination(.portfolio)
                } label: {
                    HStack {
                        Label("查看完整持仓与风控", systemImage: "briefcase.fill")
                            .font(DesignTokens.Typography.ctaLabel)
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(DesignTokens.Typography.metaEmphasis)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                    }
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .padding(14)
                    .frame(minHeight: 48)
                    .cardSurface(radius: DesignTokens.Layout.subCardRadius)
                }
                .buttonStyle(LiquidGlassPressStyle())
            }
            .frame(maxWidth: DesignTokens.Layout.readingWidth, alignment: .leading)
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .padding(.top, DesignTokens.Layout.topSafeClearance)
            .padding(.bottom, DesignTokens.Layout.bottomSafeClearance)
            .frame(maxWidth: .infinity)
        }
        .refreshable {
            async let marketTask: Void = store.loadMarketDaily(ticker: normalizedTicker, force: true)
            async let portfolioTask: Void = store.loadPortfolio(force: true)
            _ = await (marketTask, portfolioTask)
        }
        .task(id: normalizedTicker) {
            await store.loadMarketDaily(ticker: normalizedTicker)
        }
    }

    private var priceHeader: some View {
        let priceInfo = resolvedPriceAndCurrency
        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .center, spacing: 8) {
                Text(displayTitle)
                    .font(DesignTokens.Typography.rowTitle)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                if store.catalogPhase == .ready && store.catalogComplete && !store.isCoveredCompany(normalizedTicker) {
                    Text("深度研究未覆盖")
                        .font(DesignTokens.Typography.metaEmphasis)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 4)
                        .background(DesignTokens.Colors.elevated, in: Capsule())
                        .accessibilityIdentifier("research.notCovered")
                } else if store.catalogPhase == .failed {
                    Button("重新加载研究目录") { Task { await store.loadCatalog(force: true) } }
                        .font(.footnote)
                }
            }

            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(Self.formatPerShare(priceInfo.price, currency: priceInfo.currency))
                    .heroMetricStyle()
                    .foregroundStyle(DesignTokens.Colors.textPrimary)

                if let change = dailyChangeFraction {
                    Text(Self.formatSignedPct(change))
                        .font(DesignTokens.Typography.heroDelta)
                        .foregroundStyle(
                            change > 0 ? DesignTokens.Colors.financialUp :
                            change < 0 ? DesignTokens.Colors.financialDown : DesignTokens.Colors.textSecondary
                        )
                }
            }

            if let bounds = market?.fiftyTwoWeekBounds {
                let currency = market?.currency ?? priceInfo.currency
                Text("52 周区间 \(Self.formatPerShare(bounds.lowerBound, currency: currency)) – \(Self.formatPerShare(bounds.upperBound, currency: currency))")
                    .font(DesignTokens.Typography.metaNumeric)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
            }
        }
    }

    private static func formatPerShare(_ value: Double?, currency: String) -> String {
        guard let value, value.isFinite else { return "—" }
        let code = currency.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        let prefix: String
        switch code {
        case "", "USD": prefix = "$"
        case "EUR": prefix = "€"
        case "GBP": prefix = "£"
        case "JPY", "CNY": prefix = "¥"
        default: prefix = "\(code) "
        }
        return String(format: "%@%.2f", prefix, value)
    }

    private static func formatSignedPct(_ fraction: Double) -> String {
        String(format: "%+.2f%%", fraction * 100)
    }

    private func trendSection(market: LiveMarketDailyDTO) -> some View {
        let start = TradingDay.offset(market.bars.last?.time ?? "", .month, by: -6) ?? ""
        let bars = market.bars.drop { $0.time < start }
        let closes = bars.map(\.close)
        let minClose = closes.min() ?? 0
        let maxClose = closes.max() ?? 0
        let currency = market.currency ?? resolvedPriceAndCurrency.currency
        let trendUp = (bars.last?.close ?? 0) >= (bars.first?.close ?? 0)
        let strokeColor = trendUp ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown

        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("近 6 个月走势")
                    .font(DesignTokens.Typography.sectionTitle)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Spacer()
                Text("\(Self.formatPerShare(minClose, currency: currency)) – \(Self.formatPerShare(maxClose, currency: currency))")
                    .font(DesignTokens.Typography.microNumeric)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
            }

            GeometryReader { geo in
                let width = geo.size.width
                let height = geo.size.height
                let span = max(maxClose - minClose, 1e-6)
                let points: [CGPoint] = bars.enumerated().map { idx, bar in
                    let x = bars.count > 1 ? width * CGFloat(idx) / CGFloat(bars.count - 1) : 0
                    let y = height - ((CGFloat(bar.close - minClose) / CGFloat(span)) * (height - 10) + 5)
                    return CGPoint(x: x, y: y)
                }

                ZStack {
                    Path { path in
                        guard let first = points.first, let last = points.last else { return }
                        path.move(to: CGPoint(x: first.x, y: height))
                        for pt in points { path.addLine(to: pt) }
                        path.addLine(to: CGPoint(x: last.x, y: height))
                        path.closeSubpath()
                    }
                    .fill(
                        LinearGradient(
                            colors: [strokeColor.opacity(0.18), strokeColor.opacity(0.0)],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    )

                    Path { path in
                        for (idx, pt) in points.enumerated() {
                            if idx == 0 {
                                path.move(to: pt)
                            } else {
                                path.addLine(to: pt)
                            }
                        }
                    }
                    .stroke(strokeColor, style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))

                    if let last = points.last {
                        Circle()
                            .fill(strokeColor)
                            .frame(width: 7, height: 7)
                            .overlay(Circle().stroke(DesignTokens.Colors.card, lineWidth: 1.5))
                            .position(last)
                    }
                }
            }
            .frame(height: 118)

            if let firstTime = bars.first?.time, let lastTime = bars.last?.time {
                HStack {
                    Text(firstTime)
                    Spacer()
                    Text(lastTime)
                }
                .font(DesignTokens.Typography.microNumeric)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
            }
        }
        .padding(14)
        .cardSurface(radius: DesignTokens.Layout.subCardRadius)
    }

    private var holdingsSummarySection: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center) {
                Text("你的持仓")
                    .font(DesignTokens.Typography.sectionTitle)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Spacer()
                PositionWeightIndicator(weightPct: totalSignedWeight)
            }

            HStack(spacing: 16) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("持仓市值")
                        .font(DesignTokens.Typography.meta)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                    Text(FinanceFormat.currency(totalBaseMarketValue, code: baseCurrency))
                        .font(DesignTokens.Typography.metricValue)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                }

                Spacer()

                if let pnl = totalUnrealizedPnl {
                    VStack(alignment: .trailing, spacing: 3) {
                        Text("未实现盈亏")
                            .font(DesignTokens.Typography.meta)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                        Text(FinanceFormat.signedCurrency(pnl, code: baseCurrency))
                            .font(DesignTokens.Typography.rowValue)
                            .foregroundStyle(pnl >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                    }
                } else {
                    Text("未实现盈亏 —").foregroundStyle(DesignTokens.Colors.textSecondary)
                }
            }
            .padding(14)
            .cardSurface(radius: DesignTokens.Layout.subCardRadius)

            VStack(spacing: 0) {
                ForEach(Array(legs.enumerated()), id: \.element.id) { idx, pos in
                    HStack(spacing: 10) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(pos.displaySymbol)
                                .font(DesignTokens.Typography.ticker)
                                .foregroundStyle(DesignTokens.Colors.textPrimary)

                            if let opt = pos.optionDetails {
                                Text("\(pos.accountName) · \(opt.optionType.uppercased()) \(opt.strikePrice.map { String(format: "%.1f", $0) } ?? "—") · \(opt.expirationDate)")
                                    .font(DesignTokens.Typography.micro)
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                            } else {
                                Text("\(pos.accountName) · 数量 \(FinanceFormat.quantity(pos.quantity))")
                                    .font(DesignTokens.Typography.micro)
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                            }
                        }

                        Spacer()

                        VStack(alignment: .trailing, spacing: 2) {
                            Text(FinanceFormat.currency(pos.marketValue, code: pos.currency))
                                .font(DesignTokens.Typography.rowValue)
                                .foregroundStyle(DesignTokens.Colors.textPrimary)

                            HStack(spacing: 6) {
                                if let pnl = pos.unrealizedPnl {
                                    Text(FinanceFormat.signedCurrency(pnl, code: pos.currency))
                                        .font(DesignTokens.Typography.microNumeric)
                                        .foregroundStyle(pnl >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                                }
                                Text(PositionWeightIndicator.format(SpontraStore.signedWeightPct(for: pos)))
                                    .font(DesignTokens.Typography.microNumeric)
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                            }
                        }
                    }
                    .padding(.vertical, 10)
                    .padding(.horizontal, 14)

                    if idx < legs.count - 1 {
                        Divider().overlay(DesignTokens.Colors.hairline)
                    }
                }
            }
            .cardSurface(radius: DesignTokens.Layout.subCardRadius)
        }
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

private struct HomeAgentHeader: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let activity = store.agentActivity
        let size = DesignTokens.Layout.floatingButtonSize
        Button {
            DesignTokens.selectionTick()
            store.homeSheet = .scheduledTasks
        } label: {
            HStack(spacing: 0) {
                Image("SpontraAvatar")
                    .resizable()
                    .scaledToFill()
                    .frame(width: 34, height: 34)
                    .clipShape(Circle())
                    .overlay {
                        Circle().strokeBorder(
                            colorScheme == .dark ? Color.white.opacity(0.22) : DesignTokens.Colors.glassBorder,
                            lineWidth: 0.75
                        )
                        if activity != nil {
                            AgentActivityRing(animated: !reduceMotion && scenePhase == .active)
                                .frame(width: 40, height: 40)
                        }
                    }
                    .frame(width: size, height: size)

                if let activity {
                    ViewThatFits(in: .horizontal) {
                        Text(activity.title).fixedSize()
                        Text(activity.compactTitle)
                            .minimumScaleFactor(0.72)
                            .truncationMode(.tail)
                    }
                    .font(DesignTokens.Typography.bodyCompactEmphasis)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .lineLimit(1)
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    .contentTransition(.opacity)
                    .padding(.leading, 5)
                    .padding(.trailing, 15)
                    .transition(.opacity.combined(with: .scale(scale: 0.85, anchor: .leading)))
                }
            }
            .frame(height: size)
            .clipShape(Capsule())
            .liquidGlass(Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(LiquidGlassPressStyle())
        .accessibilityLabel("Spontra 金融智能体")
        .accessibilityValue(activity?.title ?? "")
        .accessibilityIdentifier("home.scheduledTasks")
        .accessibilityHint("查看定时任务")
        .animation(reduceMotion ? nil : .smooth(duration: 0.25), value: activity)
    }
}

private struct AgentActivityRing: View {
    let animated: Bool
    @State private var rotating = false

    var body: some View {
        let cyan = DesignTokens.Colors.techCyan
        Circle()
            .stroke(cyan.opacity(0.16), lineWidth: 2)
            .overlay {
                Circle()
                    .trim(from: 0.06, to: 0.84)
                    .stroke(
                        AngularGradient(colors: [cyan.opacity(0), cyan, DesignTokens.Colors.techBlue],
                                        center: .center, startAngle: .degrees(22), endAngle: .degrees(302)),
                        style: StrokeStyle(lineWidth: 2.5, lineCap: .round)
                    )
                    .rotationEffect(.degrees(rotating ? 360 : 0))
                    .animation(animated ? .linear(duration: 1.5).repeatForever(autoreverses: false) : nil,
                               value: rotating)
            }
            .onChange(of: animated, initial: true) { _, enabled in rotating = enabled }
            .accessibilityHidden(true)
    }
}
