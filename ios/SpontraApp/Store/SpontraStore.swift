import Foundation
import Observation
import SwiftUI
import UIKit

enum WorkspaceDestination: String, Identifiable {
    case home         // 侧边栏固定项：主页（宏观/行业动态总览与持仓风控入口）
    case portfolio    // 侧边栏固定项：持仓风控（SnapTrade Personal 只读接入）
    case macro        // 侧边栏固定项：宏观
    case company      // 侧边栏自选公司
    var id: String { rawValue }
}

enum CompanySubView: Hashable {
    case valuation  // 公司估值
    case stream     // 公司动态（财报 + 管理层动态）
    case businessMap
}

struct SidebarCompanyItem: Identifiable, Hashable {
    let company: HomeCompanyDTO
    let isWatched: Bool
    let isHeld: Bool
    var isETF: Bool = false
    var isCoveredResearch: Bool = true

    var id: String { company.ticker }
}

enum ColorSchemePreference: String, CaseIterable, Identifiable {
    case system, light, dark

    var id: Self { self }

    var colorScheme: ColorScheme? {
        switch self {
        case .system: nil
        case .light: .light
        case .dark: .dark
        }
    }

    var interfaceStyle: UIUserInterfaceStyle {
        switch self {
        case .system: .unspecified
        case .light: .light
        case .dark: .dark
        }
    }

    var label: String {
        switch self {
        case .system: "跟随系统"
        case .light: "浅色"
        case .dark: "深色"
        }
    }

    var icon: String {
        switch self {
        case .system: "circle.lefthalf.filled"
        case .light: "sun.max"
        case .dark: "moon.stars"
        }
    }
}

enum CompanyLookupSheet: Identifiable {
    case manage, search, profile

    var id: Self { self }
}

enum CompanyFeed: String {
    case valuation = "估值"
    case filings = "财报"
    case events = "事件"
}

enum FeedPhase {
    case loading, ready, failed
}

@Observable
@MainActor
final class SpontraStore {
    // MARK: 导航与菜单浮层状态
    var activeDestination: WorkspaceDestination = .home
    var companySubView: CompanySubView = .stream
    var isMenuOpen: Bool = false
    var companyLookupSheet: CompanyLookupSheet?
    var colorSchemePreference: ColorSchemePreference = .system
    var sidebarCompanyOrder: [String] = []

    // MARK: 公司目录与账号
    var companies: [HomeCompanyDTO] = []
    var selectedTicker: String = ""
    let account = SpontraAccount()
    var watchlistTickers: [String] { account.watchlist }

    // MARK: 宏观 / 行业研报与信号舞台
    var researchReports: [PublicReportSummaryDTO] = []
    var researchDetails: [String: PublicReportDetailDTO] = [:]

    var macroStage: MacroStageResponseDTO?
    var macroSeriesByKey: [String: MacroSeriesDetailResponseDTO] = [:]
    var isLoadingMacroStage: Bool = false
    var macroStageError: String?
    var loadingMacroSeriesKeys: Set<String> = []
    var macroSeriesErrors: [String: String] = [:]

    // MARK: 持仓风控（SnapTrade Personal 后端 D1 缓存 + 本地磁盘缓存）
    static let portfolioCacheKey = "portfolio_dashboard_v1"
    static let agentStateCacheKey = "user_agent_state_v1"

    // MARK: 主页 UserAgent 对话流、离线简报与风控红线
    var agentItems: [UserThreadItemDTO] = []
    var agentBriefings: [UserBriefingItemDTO] = []
    var agentGuardrails: [UserRiskGuardrailDTO] = []
    var agentLastSeq: Int = 0
    var agentHasPortfolioAccess: Bool = false
    var isLoadingAgentState: Bool = false
    var isAgentStreaming: Bool = false
    var agentActiveToolStatus: String?
    var streamingBubbles: [UserAgentBubbleDTO] = []
    var streamingCards: [UserAgentCardDTO] = []
    /// 当前流式回复对应的客户端消息 ID：对话流用它给「流式气泡 → 落库气泡」保持同一视图身份，避免完成瞬间闪烁跳动
    var streamingClientMessageId: String?
    var agentError: String?
    var scrollToThreadItemId: String?
    var isHomeBriefingSheetPresented: Bool = false
    var activeResearchPublicationId: String?
    var archivedReportAlertMessage: String?
    var pendingOpenAccession: PendingFilingTarget?
    var guardrailCardDecisions: [String: String] = [:]
    var activeAgentStreamTask: Task<Void, Never>?
    var activeOperationId: String?
    var inFlightAgentSyncTask: Task<Void, Never>?
    var inFlightAgentSyncIncremental: Bool = true
    var briefingMutationRevision: Int = 0

    var unreadAgentBriefings: [UserBriefingItemDTO] {
        agentBriefings.filter { $0.isUnread && $0.dismissedAt == nil }
    }

    var breachedGuardrailsCount: Int {
        agentGuardrails.filter(\.isBreached).count
    }

    var homeHeaderBadgeCount: Int {
        unreadAgentBriefings.count + breachedGuardrailsCount
    }
    var portfolioDashboard: PortfolioDashboardDTO?
    var isLoadingPortfolio: Bool = false
    var isRefreshingPortfolioInBackground: Bool = false
    var isDiagnosingPortfolio: Bool = false
    var portfolioError: String?
    var portfolioSyncFailed: Bool = false
    var inFlightPortfolioTask: Task<Void, Never>?
    var inFlightPortfolioDiagnosisId: String?
    var inFlightPortfolioRemoteRefresh: Bool = false
    var portfolioFollowUpTask: Task<Void, Never>?
    var portfolioFollowUpAttempts: Int = 0
    var portfolioLoadedAt: Date?
    var portfolioETag: String?
    var portfolioRequestToken: Int = 0
    let portfolioRefreshTTL: TimeInterval = 60
    let portfolioEmptyRefreshTTL: TimeInterval = 15
    #if DEBUG
    var debugPortfolioDashboard: PortfolioDashboardDTO?
    #endif

    var displayPortfolioDashboard: PortfolioDashboardDTO? {
        #if DEBUG
        debugPortfolioDashboard ?? portfolioDashboard
        #else
        portfolioDashboard
        #endif
    }

    var isPortfolioPreviewActive: Bool {
        #if DEBUG
        debugPortfolioDashboard != nil
        #else
        false
        #endif
    }

    // MARK: 当前公司的估值与动态流缓存
    var valuationsByTicker: [String: ValuationAPIResponse] = [:]
    var marketDailyByTicker: [String: LiveMarketDailyDTO] = [:]
    var marketDailyStatusByTicker: [String: String] = [:]
    var streamBlocksByTicker: [String: [CompanyStreamBlock]] = [:]
    var filingDetailsByKey: [String: FilingDetailAPIResponse] = [:]

    // MARK: 加载与错误状态
    var isBootstrapping: Bool = false
    var phases: [String: [CompanyFeed: FeedPhase]] = [:]
    var filingsByTicker: [String: [PublicFilingDigestDTO]] = [:]
    var eventsByTicker: [String: [CompanyEventDTO]] = [:]
    var refreshingCompanyTickers: Set<String> = []

    private let themeKey = "spontra.ios.theme.v1"
    private let sidebarOrderKey = "spontra.ios.sidebarCompanyOrder.v1"
    private let homeCacheKey = "home_zh-CN"
    let researchListCacheKey = "research_list_v2"
    let macroStageCacheKey = "macro_stage_zh-CN"
    let catalogRefreshTTL: TimeInterval = 5 * 60
    let marketDailyTTL: TimeInterval = 5 * 60
    let revisionCheckCooldown: TimeInterval = 60
    var lastRevisionCheckByTicker: [String: Date] = [:]

    let api = SpontraAPIClient.shared
    let diskCache = LocalDiskCache.shared
    let privateCache = LocalDiskCache.privateAccount

    var normalizedAccountOwner: String? {
        let email = account.profile?.email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return (email?.isEmpty == false) ? email : nil
    }

    init() {
        loadLocalPreferences()
        #if DEBUG
        applyLaunchArgumentsIfPresent()
        #endif
        hydrateFromDisk()
        let initialTickers = selectedTicker.isEmpty ? watchlistTickers : watchlistTickers + [selectedTicker]
        if !initialTickers.isEmpty {
            TickerIconCache.shared.prefetch(tickers: initialTickers)
        }
    }

    var selectedCompany: HomeCompanyDTO? {
        let normalized = selectedTicker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard !normalized.isEmpty else { return nil }
        return companies.first(where: { $0.ticker.uppercased() == normalized })
            ?? sidebarCompanies.first(where: { $0.company.ticker.uppercased() == normalized })?.company
    }

    func isCoveredCompany(_ ticker: String) -> Bool {
        let normalized = ticker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard !normalized.isEmpty else { return false }
        return companies.contains { $0.ticker.uppercased() == normalized }
    }

    func positionsForTicker(_ ticker: String) -> [PortfolioPositionDTO] {
        let normalized = ticker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard !normalized.isEmpty else { return [] }
        let positions = displayPortfolioDashboard?.snapshot?.positions ?? []
        return positions
            .filter {
                Self.resolvedPositionTicker($0) == normalized
                    && (abs($0.quantity) > 1e-9 || abs($0.estimatedBaseMarketValue) > 1e-6)
            }
            .sorted { abs($0.estimatedBaseMarketValue) > abs($1.estimatedBaseMarketValue) }
    }

    /// 解析持仓对应的标的代码；期权优先使用 underlyingTicker。
    static func resolvedPositionTicker(_ pos: PortfolioPositionDTO) -> String {
        if pos.assetType.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "option",
           let underlying = pos.optionDetails?.underlyingTicker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased(),
           !underlying.isEmpty {
            return underlying
        }
        return pos.ticker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
    }

    /// 返回带方向的持仓占比（买入为正，卖出/空头为负）。
    static func signedWeightPct(for pos: PortfolioPositionDTO) -> Double {
        let magnitude = abs(pos.weightPct)
        let isShort = pos.quantity < 0 || pos.estimatedBaseMarketValue < 0 || pos.weightPct < 0
        return isShort ? -magnitude : magnitude
    }

    static func isETFPosition(_ pos: PortfolioPositionDTO) -> Bool {
        if pos.assetType.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "etf" {
            return true
        }
        let descriptor = [pos.sector, pos.description].compactMap { $0 }.joined(separator: " ")
        guard !descriptor.isEmpty else { return false }
        return descriptor.range(
            of: #"(^|[\s(/\-,])(etf|etn|etp|exchange[\s-]+traded[\s-]+fund)($|[\s)/\-,])|指数与\s*etf"#,
            options: [.regularExpression, .caseInsensitive]
        ) != nil
    }

    /// 过滤掉现金、货币基金、债券、数字资产等，保留个股正股、ETF 及对应期权（按多账户合并后总市值降序）。
    static func isSidebarHeldPosition(_ pos: PortfolioPositionDTO) -> Bool {
        let ticker = resolvedPositionTicker(pos)
        guard !ticker.isEmpty else { return false }
        guard !pos.cashEquivalent else { return false }
        guard abs(pos.quantity) > 1e-9 || abs(pos.estimatedBaseMarketValue) > 1e-6 else {
            return false
        }
        let descriptor = [pos.sector, pos.description].compactMap { $0 }.joined(separator: " ")
        if !descriptor.isEmpty,
           descriptor.range(
               of: #"(^|[\s(/\-,])(money\s+market|treasury\s+bill|cash\s+equivalent)($|[\s)/\-,])|货币基金|现金等价"#,
               options: [.regularExpression, .caseInsensitive]
           ) != nil {
            return false
        }
        let normalizedAssetType = pos.assetType.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if normalizedAssetType == "equity" || normalizedAssetType == "etf" || normalizedAssetType == "option" {
            return true
        }
        if normalizedAssetType == "other" {
            return isETFPosition(pos) || HomeCompanyDTO.fallbackDisplayName(for: ticker) != nil
        }
        return false
    }

    var portfolioEquityTickers: [String] {
        let positions = displayPortfolioDashboard?.snapshot?.positions ?? []
        var totalsByTicker: [String: Double] = [:]
        for pos in positions where Self.isSidebarHeldPosition(pos) {
            let ticker = Self.resolvedPositionTicker(pos)
            totalsByTicker[ticker, default: 0] += abs(pos.estimatedBaseMarketValue)
        }
        return totalsByTicker
            .sorted { lhs, rhs in
                if lhs.value != rhs.value { return lhs.value > rhs.value }
                return lhs.key < rhs.key
            }
            .map(\.key)
    }

    /// 标的仓位占比（按 ticker 合并多账户正股、ETF 与期权净权重，买入为正、卖出为负，单位 %）。
    var portfolioWeightByTicker: [String: Double] {
        let positions = displayPortfolioDashboard?.snapshot?.positions ?? []
        var weights: [String: Double] = [:]
        for pos in positions where Self.isSidebarHeldPosition(pos) {
            let ticker = Self.resolvedPositionTicker(pos)
            weights[ticker, default: 0] += Self.signedWeightPct(for: pos)
        }
        return weights
    }

    /// 侧边栏标的列表：默认合并自选标的与用户持仓（个股、ETF、期权），去重，自选优先，持仓按市值降序。
    var sidebarCompanies: [SidebarCompanyItem] {
        let companyMap = Dictionary(
            uniqueKeysWithValues: companies.map { ($0.ticker.uppercased(), $0) }
        )
        let positions = displayPortfolioDashboard?.snapshot?.positions ?? []
        let heldLegsByTicker = Dictionary(grouping: positions.filter { Self.isSidebarHeldPosition($0) }) {
            Self.resolvedPositionTicker($0)
        }

        func synthesizedItem(for ticker: String, isWatched: Bool, isHeld: Bool) -> SidebarCompanyItem? {
            let legs = heldLegsByTicker[ticker] ?? []
            if let covered = companyMap[ticker] {
                return SidebarCompanyItem(
                    company: covered,
                    isWatched: isWatched,
                    isHeld: isHeld,
                    isETF: legs.contains(where: Self.isETFPosition),
                    isCoveredResearch: true
                )
            }
            if !legs.isEmpty {
                let nonOptionDesc = legs
                    .first(where: { $0.assetType.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() != "option" })?
                    .description?
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                let anyDesc = legs
                    .compactMap { $0.description?.trimmingCharacters(in: .whitespacesAndNewlines) }
                    .first(where: { !$0.isEmpty })
                let bestName = (nonOptionDesc?.isEmpty == false ? nonOptionDesc! : nil)
                    ?? anyDesc
                    ?? ticker
                let dto = HomeCompanyDTO(
                    ticker: ticker,
                    name: bestName,
                    nameZh: nil,
                    aliases: nil,
                    latestPeriod: nil,
                    revenue: nil
                )
                return SidebarCompanyItem(
                    company: dto,
                    isWatched: isWatched,
                    isHeld: isHeld,
                    isETF: legs.contains(where: Self.isETFPosition),
                    isCoveredResearch: false
                )
            }
            if let fallbackName = HomeCompanyDTO.fallbackDisplayName(for: ticker) {
                let dto = HomeCompanyDTO(
                    ticker: ticker,
                    name: fallbackName,
                    nameZh: fallbackName,
                    aliases: nil,
                    latestPeriod: nil,
                    revenue: nil
                )
                return SidebarCompanyItem(
                    company: dto,
                    isWatched: isWatched,
                    isHeld: isHeld,
                    isETF: fallbackName.localizedCaseInsensitiveContains("ETF") || fallbackName.contains("纳指"),
                    isCoveredResearch: false
                )
            }
            return nil
        }

        let watchedOrder = watchlistTickers.map {
            $0.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        }
        let heldOrder = portfolioEquityTickers
        let heldSet = Set(heldOrder)

        var seen: Set<String> = []
        var result: [SidebarCompanyItem] = []

        for ticker in watchedOrder {
            guard !seen.contains(ticker),
                  let item = synthesizedItem(for: ticker, isWatched: true, isHeld: heldSet.contains(ticker)) else {
                continue
            }
            seen.insert(ticker)
            result.append(item)
        }

        for ticker in heldOrder {
            guard !seen.contains(ticker),
                  let item = synthesizedItem(for: ticker, isWatched: false, isHeld: true) else {
                continue
            }
            seen.insert(ticker)
            result.append(item)
        }

        guard !sidebarCompanyOrder.isEmpty else {
            return result
        }

        var rankByTicker: [String: Int] = [:]
        for (idx, ticker) in sidebarCompanyOrder.enumerated() where rankByTicker[ticker] == nil {
            rankByTicker[ticker] = idx
        }
        let orderedPart = result
            .filter { rankByTicker[$0.company.ticker.uppercased()] != nil }
            .sorted {
                (rankByTicker[$0.company.ticker.uppercased()] ?? Int.max)
                    < (rankByTicker[$1.company.ticker.uppercased()] ?? Int.max)
            }
        let unorderedPart = result.filter { rankByTicker[$0.company.ticker.uppercased()] == nil }
        return orderedPart + unorderedPart
    }

    var allSearchableCompanies: [HomeCompanyDTO] {
        let coveredSet = Set(companies.map { $0.ticker.uppercased() })
        let extras = sidebarCompanies
            .map(\.company)
            .filter { !coveredSet.contains($0.ticker.uppercased()) }
        return companies + extras
    }

    func moveSidebarCompanies(from source: IndexSet, to destination: Int) {
        var ordered = sidebarCompanies.map { $0.company.ticker.uppercased() }
        guard !ordered.isEmpty else { return }
        ordered.move(fromOffsets: source, toOffset: destination)
        let visibleSet = Set(ordered)
        let trailingUnseen = sidebarCompanyOrder.filter { !visibleSet.contains($0) }
        sidebarCompanyOrder = ordered + trailingUnseen
        UserDefaults.standard.set(sidebarCompanyOrder, forKey: sidebarOrderKey)
        DesignTokens.selectionTick()
    }

    var currentValuation: ValuationAPIResponse? {
        valuationsByTicker[selectedTicker]
    }

    var currentStreamBlocks: [CompanyStreamBlock] {
        streamBlocksByTicker[selectedTicker] ?? []
    }

    func watchlistActionLabel(ticker: String, name: String) -> String {
        isWatched(ticker) ? "将\(name)移出自选" : "将\(name)加入自选"
    }

    func isWatched(_ ticker: String) -> Bool {
        watchlistTickers.contains(ticker)
    }

    // MARK: 本机外观偏好

    private func loadLocalPreferences() {
        if let rawTheme = UserDefaults.standard.string(forKey: themeKey),
           let pref = ColorSchemePreference(rawValue: rawTheme) {
            colorSchemePreference = pref
        }
        if let savedOrder = UserDefaults.standard.stringArray(forKey: sidebarOrderKey) {
            var seen: Set<String> = []
            sidebarCompanyOrder = savedOrder.compactMap { raw in
                let ticker = raw.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
                guard !ticker.isEmpty, !seen.contains(ticker) else { return nil }
                seen.insert(ticker)
                return ticker
            }
        }
    }

    #if DEBUG
    private func applyLaunchArgumentsIfPresent() {
        let args = ProcessInfo.processInfo.arguments
        if let idx = args.firstIndex(of: "-tab"), idx + 1 < args.count {
            switch args[idx + 1] {
            case "home":
                activeDestination = .home
            case "portfolio":
                activeDestination = .portfolio
            case "macro", "research":
                activeDestination = .macro
            case "company", "valuation":
                activeDestination = .company
            case "stream":
                activeDestination = .company
                companySubView = .stream
            default:
                break
            }
        }
        if let idx = args.firstIndex(of: "-subview"), idx + 1 < args.count {
            switch args[idx + 1] {
            case "valuation":
                activeDestination = .company
                companySubView = .valuation
            case "stream":
                activeDestination = .company
                companySubView = .stream
            case "businessMap":
                activeDestination = .company
                companySubView = .businessMap
            default:
                break
            }
        }
        if let idx = args.firstIndex(of: "-ticker"), idx + 1 < args.count {
            selectedTicker = args[idx + 1].uppercased()
        }
        if let idx = args.firstIndex(of: "-theme"), idx + 1 < args.count,
           let pref = ColorSchemePreference(rawValue: args[idx + 1]) {
            colorSchemePreference = pref
        }
        if args.contains("-openMenu") {
            isMenuOpen = true
        }
        if let idx = args.firstIndex(of: "-portfolioPreview"), idx + 1 < args.count {
            debugPortfolioDashboard = PortfolioPreviewFixtures.dashboard(named: args[idx + 1])
        }
    }
    #endif

    func toggleWatchlist(_ ticker: String) {
        guard account.isSignedIn else {
            companyLookupSheet = .profile
            return
        }
        Task {
            await account.toggle(ticker)
            if account.error != nil, companyLookupSheet == nil {
                companyLookupSheet = .profile
            }
            if account.error == nil { DesignTokens.lightImpact() }
        }
    }

    func setColorSchemePreference(_ preference: ColorSchemePreference) {
        guard colorSchemePreference != preference else { return }
        colorSchemePreference = preference
        UserDefaults.standard.set(preference.rawValue, forKey: themeKey)
        applyInterfaceStyle()
        DesignTokens.lightImpact()
    }

    func applyInterfaceStyle() {
        let style = colorSchemePreference.interfaceStyle
        for scene in UIApplication.shared.connectedScenes {
            guard let windowScene = scene as? UIWindowScene else { continue }
            for window in windowScene.windows {
                window.overrideUserInterfaceStyle = style
            }
        }
    }

    func handleWatchlistUpdated(_ tickers: [String]) {
        companies = sortedCompanies(companies)
        if !tickers.isEmpty {
            TickerIconCache.shared.prefetch(tickers: tickers)
        }
    }

    func selectDestination(_ destination: WorkspaceDestination) {
        if destination == .company, selectedTicker.isEmpty {
            guard let fallback = sidebarCompanies.first?.company.ticker ?? companies.first?.ticker else { return }
            selectedTicker = fallback
        }
        activeDestination = destination
        withAnimation(DesignTokens.Motion.transitionSpring) {
            isMenuOpen = false
        }
        if destination == .company, !selectedTicker.isEmpty {
            Task {
                if isCoveredCompany(selectedTicker) {
                    await loadCompanyBundle(ticker: selectedTicker, force: false)
                } else {
                    await loadMarketDaily(ticker: selectedTicker, force: false)
                }
            }
        } else if destination == .macro {
            Task {
                await loadMacroStage(force: false)
            }
        } else if destination == .portfolio {
            Task {
                await loadPortfolio(force: false)
            }
        } else if destination == .home, account.isSignedIn {
            Task {
                await loadAgentState(incremental: !agentItems.isEmpty)
            }
        }
    }

    func selectCompany(_ ticker: String) {
        selectedTicker = ticker
        companySubView = .stream
        activeDestination = .company
        withAnimation(DesignTokens.Motion.transitionSpring) {
            isMenuOpen = false
        }
        Task {
            if isCoveredCompany(ticker) {
                await loadCompanyBundle(ticker: ticker, force: false)
            } else {
                await loadMarketDaily(ticker: ticker, force: false)
            }
        }
    }

    // MARK: 本地磁盘缓存读写

    func valuationCacheKey(_ ticker: String) -> String { "company_\(ticker)_valuation" }
    func filingsCacheKey(_ ticker: String) -> String { "company_\(ticker)_filings_v4" }
    func eventsCacheKey(_ ticker: String) -> String { "company_\(ticker)_events_v2" }
    func marketDailyCacheKey(_ ticker: String) -> String { "company_\(ticker)_market_daily" }
    func researchDetailCacheKey(_ id: String) -> String { "research_detail_\(id)" }
    func filingDetailCacheKey(_ ticker: String, _ accession: String) -> String { "filing_detail_v2_\(ticker)_\(accession)" }

    func sortedCompanies(_ raw: [HomeCompanyDTO]) -> [HomeCompanyDTO] {
        raw.sorted { lhs, rhs in
            let lWatched = watchlistTickers.contains(lhs.ticker)
            let rWatched = watchlistTickers.contains(rhs.ticker)
            if lWatched != rWatched { return lWatched }
            return lhs.ticker < rhs.ticker
        }
    }

    func loadPrivateCache<T: Decodable>(_ type: T.Type, forKey key: String) -> (value: T, meta: DiskCacheMeta)? {
        guard let cached = privateCache.load(type, forKey: key) else { return nil }
        let cachedOwner = cached.meta.owner?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if let cachedOwner, !cachedOwner.isEmpty,
           let currentOwner = normalizedAccountOwner,
           cachedOwner != currentOwner {
            privateCache.remove(forKey: key)
            return nil
        }
        return cached
    }

    private func hydrateFromDisk() {
        if let cachedHome = diskCache.load(HomeDigestResponse.self, forKey: homeCacheKey) {
            companies = sortedCompanies(cachedHome.value.companies)
            if activeDestination == .company,
               selectedTicker.isEmpty
               || (!isCoveredCompany(selectedTicker)
                   && !sidebarCompanies.contains(where: { $0.company.ticker.caseInsensitiveCompare(selectedTicker) == .orderedSame })),
               let fallback = sidebarCompanies.first?.company.ticker ?? companies.first?.ticker {
                selectedTicker = fallback
            }
        }
        if let cachedResearch = diskCache.load(PublicResearchListResponse.self, forKey: researchListCacheKey) {
            researchReports = cachedResearch.value.reports
        }
        if !selectedTicker.isEmpty {
            hydrateCompanyFromDisk(ticker: selectedTicker)
        }
        if !account.isSignedIn {
            privateCache.remove(forKey: Self.portfolioCacheKey)
            privateCache.remove(forKey: Self.agentStateCacheKey)
        } else {
            if let cachedPortfolio = loadPrivateCache(PortfolioDashboardDTO.self, forKey: Self.portfolioCacheKey) {
                portfolioDashboard = cachedPortfolio.value
                portfolioLoadedAt = cachedPortfolio.meta.savedAt
                portfolioETag = cachedPortfolio.meta.etag
                let hasServerSyncError = !(cachedPortfolio.value.cache?.lastSyncError?
                    .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
                portfolioSyncFailed = hasServerSyncError
                let tickers = cachedPortfolio.value.snapshot?.positions.map(\.ticker) ?? []
                if !tickers.isEmpty {
                    TickerIconCache.shared.prefetch(tickers: tickers)
                }
            }
            if let cachedAgent = loadPrivateCache(UserAgentStateResponseDTO.self, forKey: Self.agentStateCacheKey) {
                agentItems = cachedAgent.value.items.filter { !$0.itemId.hasPrefix("pending_") }
                agentBriefings = cachedAgent.value.briefings
                agentGuardrails = cachedAgent.value.guardrails
                agentLastSeq = cachedAgent.value.lastSeq
                agentHasPortfolioAccess = cachedAgent.value.hasPortfolioAccess
            }
        }
    }

    func hydrateCompanyFromDisk(ticker: String) {
        if valuationsByTicker[ticker] == nil,
           let cachedVal = diskCache.load(ValuationAPIResponse.self, forKey: valuationCacheKey(ticker)) {
            valuationsByTicker[ticker] = cachedVal.value
            if phases[ticker]?[.valuation] == nil {
                phases[ticker, default: [:]][.valuation] = .ready
            }
        }
        var streamHydrated = false
        if filingsByTicker[ticker] == nil,
           let cachedFilings = diskCache.load(FilingDigestsResponse.self, forKey: filingsCacheKey(ticker)) {
            filingsByTicker[ticker] = cachedFilings.value.filings?.filings ?? []
            if phases[ticker]?[.filings] == nil {
                phases[ticker, default: [:]][.filings] = .ready
            }
            streamHydrated = true
        }
        if eventsByTicker[ticker] == nil,
           let cachedEvents = diskCache.load(EventsAPIResponse.self, forKey: eventsCacheKey(ticker)) {
            eventsByTicker[ticker] = cachedEvents.value.events?.events ?? []
            if phases[ticker]?[.events] == nil {
                phases[ticker, default: [:]][.events] = .ready
            }
            streamHydrated = true
        }
        if streamHydrated || streamBlocksByTicker[ticker] == nil {
            let filings = filingsByTicker[ticker] ?? []
            let events = eventsByTicker[ticker] ?? []
            if !filings.isEmpty || !events.isEmpty {
                streamBlocksByTicker[ticker] = Self.buildStreamBlocks(
                    filings: filings,
                    events: events,
                    companyName: streamCompanyName(for: ticker)
                )
            }
        }
        let upper = ticker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        if marketDailyByTicker[upper] == nil,
           let cachedDaily = diskCache.load(LiveMarketDailyDTO.self, forKey: marketDailyCacheKey(upper)),
           cachedDaily.value.schemaVersion == "market-daily.v1",
           !cachedDaily.value.bars.isEmpty {
            marketDailyByTicker[upper] = cachedDaily.value
            marketDailyStatusByTicker[upper] = "ready"
        }
    }

    // MARK: 后台 API 加载（带 ETag 条件请求 + Revision 增量检查）

    func bootstrap() async {
        guard !isBootstrapping else { return }
        isBootstrapping = true
        defer { isBootstrapping = false }

        let now = Date()
        let homeMeta = await diskCache.metaAsync(forKey: homeCacheKey)

        let shouldFetchHome = companies.isEmpty
            || homeMeta == nil
            || now.timeIntervalSince(homeMeta!.savedAt) >= catalogRefreshTTL

        async let homeTask: ConditionalFetchResult<HomeDigestResponse>? = shouldFetchHome
            ? (try await api.fetchHomeDigest(ifNoneMatch: homeMeta?.etag))
            : nil
        async let researchTask: Void = loadResearchList(force: false)

        do {
            if let result = try await homeTask {
                switch result {
                case .modified(let home, let data, let etag):
                    companies = sortedCompanies(home.companies)
                    diskCache.saveRaw(data, forKey: homeCacheKey, etag: etag)
                    if activeDestination == .company,
                       selectedTicker.isEmpty
                       || (!isCoveredCompany(selectedTicker)
                           && !sidebarCompanies.contains(where: { $0.company.ticker.caseInsensitiveCompare(selectedTicker) == .orderedSame })),
                       let fallback = sidebarCompanies.first?.company.ticker ?? companies.first?.ticker {
                        selectedTicker = fallback
                        TickerIconCache.shared.prefetch(tickers: [fallback])
                    }
                case .notModified(let etag):
                    diskCache.touch(forKey: homeCacheKey, etag: etag)
                }
            }
        } catch {
            // 启动列表拉取失败时保留已缓存数据，避免阻断其余阶段加载
        }

        _ = await researchTask

        if activeDestination == .company, !selectedTicker.isEmpty {
            if isCoveredCompany(selectedTicker) {
                await loadCompanyBundle(ticker: selectedTicker, force: false)
            } else {
                await loadMarketDaily(ticker: selectedTicker, force: false)
            }
        } else if activeDestination == .macro {
            await loadMacroStage(force: false)
        } else if activeDestination == .portfolio {
            await loadPortfolio(force: false)
        }
        if account.isSignedIn, !isPortfolioPreviewActive, activeDestination != .portfolio {
            Task { await loadPortfolio(force: false) }
        }
        if account.isSignedIn {
            // 冷启动在展示本地缓存后做一次权威窗口同步，确保旧缓存气泡与服务端最新规范保持一致
            Task { await loadAgentState(incremental: false) }
        }
    }

}
