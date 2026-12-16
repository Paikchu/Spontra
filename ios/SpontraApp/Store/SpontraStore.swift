import Foundation
import Observation
import SwiftUI
import UIKit

enum WorkspaceDestination: String, CaseIterable, Identifiable {
    case home         // 侧边栏固定项：主页（宏观/行业动态总览与持仓风控入口）
    case portfolio    // 侧边栏固定项：持仓风控（SnapTrade Personal 只读接入）
    case macro        // 侧边栏固定项：宏观
    case industry     // 侧边栏固定项：行业
    case company      // 侧边栏自选公司
    var id: String { rawValue }
}

enum CompanySubView: CaseIterable, Identifiable, Hashable {
    case valuation  // 公司估值
    case stream     // 公司动态（财报 + 管理层动态）
    case businessMap

    var id: Self { self }

    var label: String {
        switch self {
        case .valuation: "估值"
        case .stream: "动态"
        case .businessMap: "业务地图"
        }
    }
}

struct SidebarCompanyItem: Identifiable, Hashable {
    let company: HomeCompanyDTO
    let isWatched: Bool
    let isHeld: Bool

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

enum CompanyFeed: String, CaseIterable {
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
    var companySubView: CompanySubView = .valuation
    var isMenuOpen: Bool = false
    var companyLookupSheet: CompanyLookupSheet?
    var colorSchemePreference: ColorSchemePreference = .system
    var sidebarCompanyOrder: [String] = []

    // MARK: 公司目录与账号
    var companies: [HomeCompanyDTO] = []
    var selectedTicker: String = ""
    let account = SpontraAccount()
    var watchlistTickers: [String] { account.watchlist }
    var legacyWatchlist: [String] = UserDefaults.standard.stringArray(forKey: "spontra.ios.watchlist.v1") ?? []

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
    var agentError: String?
    var scrollToThreadItemId: String?
    var isHomeBriefingSheetPresented: Bool = false
    var homeMarketReportSummary: PublicReportSummaryDTO?
    var pendingOpenAccession: PendingFilingTarget?
    var guardrailCardDecisions: [String: String] = [:]
    private var activeAgentStreamTask: Task<Void, Never>?
    private var activeOperationId: String?
    private var inFlightAgentSyncTask: Task<Void, Never>?
    private var inFlightAgentSyncIncremental: Bool = true
    private var briefingMutationRevision: Int = 0
    private static let isoFormatter: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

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
    private var inFlightPortfolioTask: Task<Void, Never>?
    private var inFlightPortfolioDiagnosisId: String?
    private var inFlightPortfolioRemoteRefresh: Bool = false
    private var portfolioFollowUpTask: Task<Void, Never>?
    private var portfolioFollowUpAttempts: Int = 0
    private var portfolioLoadedAt: Date?
    private var portfolioETag: String?
    private var portfolioRequestToken: Int = 0
    private let portfolioRefreshTTL: TimeInterval = 60
    private let portfolioEmptyRefreshTTL: TimeInterval = 15
    #if DEBUG
    var debugPortfolioDashboard: PortfolioDashboardDTO?
    var hasHandledLaunchArticle: Bool = false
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
    private var phases: [String: [CompanyFeed: FeedPhase]] = [:]
    private var filingsByTicker: [String: [PublicFilingDigestDTO]] = [:]
    private var eventsByTicker: [String: [CompanyEventDTO]] = [:]
    var isLoadingResearch: Bool = false
    private(set) var refreshingCompanyTickers: Set<String> = []
    var globalError: String?

    private let watchlistKey = "spontra.ios.watchlist.v1"
    private let themeKey = "spontra.ios.theme.v1"
    private let sidebarOrderKey = "spontra.ios.sidebarCompanyOrder.v1"
    private let homeCacheKey = "home_zh-CN"
    private let researchListCacheKey = "research_list_v2"
    private let macroStageCacheKey = "macro_stage_zh-CN"
    private let catalogRefreshTTL: TimeInterval = 5 * 60
    private let marketDailyTTL: TimeInterval = 5 * 60
    private let revisionCheckCooldown: TimeInterval = 60
    private var lastRevisionCheckByTicker: [String: Date] = [:]

    private let api = SpontraAPIClient.shared
    private let diskCache = LocalDiskCache.shared
    private let privateCache = LocalDiskCache.privateAccount

    private var normalizedAccountOwner: String? {
        let email = account.profile?.email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return (email?.isEmpty == false) ? email : nil
    }

    init() {
        loadLocalPreferences()
        applyLaunchArgumentsIfPresent()
        hydrateFromDisk()
        let initialTickers = selectedTicker.isEmpty ? watchlistTickers : watchlistTickers + [selectedTicker]
        if !initialTickers.isEmpty {
            TickerIconCache.shared.prefetch(tickers: initialTickers)
        }
    }

    var selectedCompany: HomeCompanyDTO? {
        companies.first(where: { $0.ticker == selectedTicker })
    }

    var watchlistCompanies: [HomeCompanyDTO] {
        let map = Dictionary(uniqueKeysWithValues: companies.map { ($0.ticker, $0) })
        return watchlistTickers.compactMap { map[$0] }
    }

    var otherCoveredCompanies: [HomeCompanyDTO] {
        let watched = Set(watchlistTickers)
        return companies.filter { !watched.contains($0.ticker) }
    }

    /// 过滤掉 ETF、期权、现金、债券、数字资产等非个股持仓，仅保留个股代码（按多账户合并后总市值降序）。
    static func isIndividualStockPosition(_ pos: PortfolioPositionDTO) -> Bool {
        let ticker = pos.ticker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard !ticker.isEmpty else { return false }
        guard !pos.cashEquivalent else { return false }
        guard pos.assetType.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "equity" else {
            return false
        }
        guard abs(pos.quantity) > 1e-9 || abs(pos.estimatedBaseMarketValue) > 1e-6 else {
            return false
        }
        let descriptor = [pos.sector, pos.description].compactMap { $0 }.joined(separator: " ")
        if !descriptor.isEmpty,
           descriptor.range(
               of: #"(^|[\s(/\-,])(etf|etn|etp|index\s+fund|mutual\s+fund|money\s+market|treasury\s+bill)($|[\s)/\-,])|指数与\s*etf"#,
               options: [.regularExpression, .caseInsensitive]
           ) != nil {
            return false
        }
        return true
    }

    var portfolioEquityTickers: [String] {
        let positions = displayPortfolioDashboard?.snapshot?.positions ?? []
        var totalsByTicker: [String: Double] = [:]
        for pos in positions where Self.isIndividualStockPosition(pos) {
            let ticker = pos.ticker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
            totalsByTicker[ticker, default: 0] += abs(pos.estimatedBaseMarketValue)
        }
        return totalsByTicker
            .sorted { lhs, rhs in
                if lhs.value != rhs.value { return lhs.value > rhs.value }
                return lhs.key < rhs.key
            }
            .map(\.key)
    }

    /// 侧边栏公司列表：默认合并自选公司与用户持仓中的个股（去重，自选优先，持仓按市值降序）。
    var sidebarCompanies: [SidebarCompanyItem] {
        let companyMap = Dictionary(
            uniqueKeysWithValues: companies.map { ($0.ticker.uppercased(), $0) }
        )
        let watchedOrder = watchlistTickers.map {
            $0.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        }
        let watchedSet = Set(watchedOrder)
        let heldOrder = portfolioEquityTickers
        let heldSet = Set(heldOrder)

        var seen: Set<String> = []
        var result: [SidebarCompanyItem] = []

        for ticker in watchedOrder {
            guard !seen.contains(ticker), let company = companyMap[ticker] else { continue }
            seen.insert(ticker)
            result.append(SidebarCompanyItem(company: company, isWatched: true, isHeld: heldSet.contains(ticker)))
        }

        for ticker in heldOrder {
            guard !seen.contains(ticker), let company = companyMap[ticker] else { continue }
            seen.insert(ticker)
            result.append(SidebarCompanyItem(company: company, isWatched: false, isHeld: true))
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
            case "industry":
                activeDestination = .industry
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
        #if DEBUG
        if let idx = args.firstIndex(of: "-portfolioPreview"), idx + 1 < args.count {
            debugPortfolioDashboard = PortfolioPreviewFixtures.dashboard(named: args[idx + 1])
        }
        #endif
    }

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
            if account.watchlist.contains(ticker) {
                TickerIconCache.shared.prefetch(tickers: [ticker])
            }
            if account.error == nil { DesignTokens.lightImpact() }
        }
    }

    func importLegacyWatchlist() async {
        guard !legacyWatchlist.isEmpty, await account.importWatchlist(legacyWatchlist) else { return }
        UserDefaults.standard.removeObject(forKey: watchlistKey)
        legacyWatchlist = []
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
                await loadCompanyBundle(ticker: selectedTicker, force: false)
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
        companySubView = .valuation
        activeDestination = .company
        withAnimation(DesignTokens.Motion.transitionSpring) {
            isMenuOpen = false
        }
        Task {
            await loadCompanyBundle(ticker: ticker, force: false)
        }
    }

    // MARK: 本地磁盘缓存读写

    private func valuationCacheKey(_ ticker: String) -> String { "company_\(ticker)_valuation" }
    private func filingsCacheKey(_ ticker: String) -> String { "company_\(ticker)_filings_v2" }
    private func eventsCacheKey(_ ticker: String) -> String { "company_\(ticker)_events_v2" }
    private func marketDailyCacheKey(_ ticker: String) -> String { "company_\(ticker)_market_daily" }
    private func researchDetailCacheKey(_ id: String) -> String { "research_detail_\(id)" }
    private func filingDetailCacheKey(_ ticker: String, _ accession: String) -> String { "filing_detail_\(ticker)_\(accession)" }

    private func sortedCompanies(_ raw: [HomeCompanyDTO]) -> [HomeCompanyDTO] {
        raw.sorted { lhs, rhs in
            let lWatched = watchlistTickers.contains(lhs.ticker)
            let rWatched = watchlistTickers.contains(rhs.ticker)
            if lWatched != rWatched { return lWatched }
            return lhs.ticker < rhs.ticker
        }
    }

    private func hydrateFromDisk() {
        if let cachedHome = diskCache.load(HomeDigestResponse.self, forKey: homeCacheKey) {
            companies = sortedCompanies(cachedHome.value.companies)
            if activeDestination == .company,
               selectedTicker.isEmpty || !companies.contains(where: { $0.ticker == selectedTicker }),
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
            if let cachedPortfolio = privateCache.load(PortfolioDashboardDTO.self, forKey: Self.portfolioCacheKey) {
                let cachedOwner = cachedPortfolio.meta.owner?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                let currentOwner = normalizedAccountOwner
                if let cachedOwner, !cachedOwner.isEmpty,
                   let currentOwner, !currentOwner.isEmpty,
                   cachedOwner != currentOwner {
                    privateCache.remove(forKey: Self.portfolioCacheKey)
                } else {
                    portfolioDashboard = cachedPortfolio.value
                    portfolioLoadedAt = cachedPortfolio.meta.savedAt
                    portfolioETag = cachedPortfolio.meta.etag
                    let tickers = cachedPortfolio.value.snapshot?.positions.map(\.ticker) ?? []
                    if !tickers.isEmpty {
                        TickerIconCache.shared.prefetch(tickers: tickers)
                    }
                }
            }
            if let cachedAgent = privateCache.load(UserAgentStateResponseDTO.self, forKey: Self.agentStateCacheKey) {
                let cachedOwner = cachedAgent.meta.owner?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                let currentOwner = normalizedAccountOwner
                if let cachedOwner, !cachedOwner.isEmpty,
                   let currentOwner, !currentOwner.isEmpty,
                   cachedOwner != currentOwner {
                    privateCache.remove(forKey: Self.agentStateCacheKey)
                } else {
                    agentItems = cachedAgent.value.items.filter { !$0.itemId.hasPrefix("pending_") }
                    agentBriefings = cachedAgent.value.briefings
                    agentGuardrails = cachedAgent.value.guardrails
                    agentLastSeq = cachedAgent.value.lastSeq
                    agentHasPortfolioAccess = cachedAgent.value.hasPortfolioAccess
                }
            }
        }
    }

    private func hydrateCompanyFromDisk(ticker: String) {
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
        globalError = nil
        defer { isBootstrapping = false }

        let now = Date()
        let homeMeta = diskCache.meta(forKey: homeCacheKey)
        let researchMeta = diskCache.meta(forKey: researchListCacheKey)

        let shouldFetchHome = companies.isEmpty
            || homeMeta == nil
            || now.timeIntervalSince(homeMeta!.savedAt) >= catalogRefreshTTL
        let shouldFetchResearch = researchReports.isEmpty
            || researchMeta == nil
            || now.timeIntervalSince(researchMeta!.savedAt) >= catalogRefreshTTL

        async let homeTask: ConditionalFetchResult<HomeDigestResponse>? = shouldFetchHome
            ? (try await api.fetchHomeDigest(ifNoneMatch: homeMeta?.etag))
            : nil
        async let researchTask: ConditionalFetchResult<PublicResearchListResponse>? = shouldFetchResearch
            ? (try await api.fetchResearchList(ifNoneMatch: researchMeta?.etag))
            : nil

        do {
            if let result = try await homeTask {
                switch result {
                case .modified(let home, let data, let etag):
                    companies = sortedCompanies(home.companies)
                    diskCache.saveRaw(data, forKey: homeCacheKey, etag: etag)
                    if activeDestination == .company,
                       selectedTicker.isEmpty || !companies.contains(where: { $0.ticker == selectedTicker }),
                       let fallback = sidebarCompanies.first?.company.ticker ?? companies.first?.ticker {
                        selectedTicker = fallback
                    }
                case .notModified(let etag):
                    diskCache.touch(forKey: homeCacheKey, etag: etag)
                }
            }
        } catch {
            if companies.isEmpty {
                globalError = "加载公司列表失败：\(error.localizedDescription)"
            }
        }

        do {
            if let result = try await researchTask {
                switch result {
                case .modified(let research, let data, let etag):
                    researchReports = research.reports
                    diskCache.saveRaw(data, forKey: researchListCacheKey, etag: etag)
                case .notModified(let etag):
                    diskCache.touch(forKey: researchListCacheKey, etag: etag)
                }
            }
        } catch {
            // 宏观/行业失败不阻断公司研究主链路
        }

        let prefetchTickers = selectedTicker.isEmpty ? watchlistTickers : watchlistTickers + [selectedTicker]
        if !prefetchTickers.isEmpty {
            TickerIconCache.shared.prefetch(tickers: prefetchTickers)
        }
        if activeDestination == .company, !selectedTicker.isEmpty {
            await loadCompanyBundle(ticker: selectedTicker, force: false)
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

    func clearAgentState() {
        activeAgentStreamTask?.cancel()
        activeAgentStreamTask = nil
        activeOperationId = nil
        inFlightAgentSyncTask?.cancel()
        inFlightAgentSyncTask = nil
        isLoadingAgentState = false
        isAgentStreaming = false
        agentActiveToolStatus = nil
        streamingBubbles = []
        streamingCards = []
        guardrailCardDecisions = [:]
        agentItems = []
        agentBriefings = []
        agentGuardrails = []
        agentLastSeq = 0
        agentHasPortfolioAccess = false
        agentError = nil
        privateCache.remove(forKey: Self.agentStateCacheKey)
    }

    private func persistAgentStateToDisk() {
        guard account.isSignedIn else { return }
        let snapshot = UserAgentStateResponseDTO(
            schemaVersion: "user-agent-state.v1",
            userId: account.profile?.email ?? "",
            displayName: account.profile?.name ?? "",
            hasPortfolioAccess: agentHasPortfolioAccess,
            lastSeq: agentLastSeq,
            activeOperationId: nil,
            items: Array(agentItems.filter { !$0.itemId.hasPrefix("pending_") }.suffix(80)),
            briefings: agentBriefings,
            unreadBriefingsCount: unreadAgentBriefings.count,
            guardrails: agentGuardrails,
            syncedAt: Self.isoFormatter.string(from: Date())
        )
        privateCache.saveValue(
            snapshot,
            forKey: Self.agentStateCacheKey,
            etag: nil,
            owner: normalizedAccountOwner
        )
    }

    func loadAgentState(incremental: Bool = true) async {
        guard account.isSignedIn else {
            clearAgentState()
            return
        }
        if let existing = inFlightAgentSyncTask {
            if incremental || !inFlightAgentSyncIncremental {
                await existing.value
                return
            }
            existing.cancel()
        }
        let afterSeq = incremental ? agentLastSeq : 0
        inFlightAgentSyncIncremental = incremental
        let task = Task<Void, Never> { @MainActor [weak self] in
            guard let self else { return }
            if self.agentItems.isEmpty {
                self.isLoadingAgentState = true
            }
            defer {
                self.isLoadingAgentState = false
                self.inFlightAgentSyncTask = nil
            }
            do {
                let pageSize = 60
                let firstPage = try await self.account.fetchAgentState(afterSeq: afterSeq, limit: pageSize)
                guard !Task.isCancelled else { return }
                var latestState = firstPage
                var collectedItems = firstPage.items
                if afterSeq > 0 {
                    var cursor = firstPage.items.map(\.seq).max() ?? afterSeq
                    var pages = 1
                    while latestState.items.count == pageSize && cursor < latestState.lastSeq && pages < 6 {
                        let nextPage = try await self.account.fetchAgentState(afterSeq: cursor, limit: pageSize)
                        guard !Task.isCancelled else { return }
                        latestState = nextPage
                        guard !nextPage.items.isEmpty else { break }
                        collectedItems.append(contentsOf: nextPage.items)
                        let nextCursor = nextPage.items.map(\.seq).max() ?? cursor
                        guard nextCursor > cursor else { break }
                        cursor = nextCursor
                        pages += 1
                    }
                    var byId = Dictionary(uniqueKeysWithValues: self.agentItems.map { ($0.itemId, $0) })
                    for item in collectedItems {
                        if item.role == "user", let clientId = item.clientMessageId, !clientId.isEmpty {
                            byId.removeValue(forKey: "pending_\(clientId)")
                        }
                        byId[item.itemId] = item
                    }
                    self.agentItems = byId.values.sorted { lhs, rhs in
                        if lhs.seq != rhs.seq { return lhs.seq < rhs.seq }
                        return lhs.createdAt < rhs.createdAt
                    }
                } else {
                    self.agentItems = collectedItems.sorted { lhs, rhs in
                        if lhs.seq != rhs.seq { return lhs.seq < rhs.seq }
                        return lhs.createdAt < rhs.createdAt
                    }
                }
                self.agentLastSeq = max(self.agentLastSeq, latestState.lastSeq)
                self.agentBriefings = latestState.briefings
                self.agentGuardrails = latestState.guardrails
                self.agentHasPortfolioAccess = latestState.hasPortfolioAccess
                self.agentError = nil
                self.persistAgentStateToDisk()
            } catch is CancellationError {
                return
            } catch let error as URLError where error.code == .cancelled {
                return
            } catch {
                if self.agentItems.isEmpty {
                    self.agentError = error.localizedDescription
                }
            }
        }
        inFlightAgentSyncTask = task
        await task.value
    }

    func cancelAgentStream() {
        let opId = activeOperationId
        activeAgentStreamTask?.cancel()
        activeAgentStreamTask = nil
        activeOperationId = nil
        isAgentStreaming = false
        agentActiveToolStatus = nil
        streamingBubbles = []
        streamingCards = []
        Task {
            if let opId, !opId.isEmpty {
                await account.abortAgentTurn(operationId: opId)
            }
            await loadAgentState(incremental: true)
        }
    }

    func sendAgentMessage(text: String, attachments: [UserChatAttachmentDTO] = []) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !attachments.isEmpty else { return }
        guard account.isSignedIn else {
            companyLookupSheet = .profile
            return
        }
        guard !isAgentStreaming else { return }

        let clientMessageId = "ios_\(UUID().uuidString.lowercased())"
        let nowIso = Self.isoFormatter.string(from: Date())
        let displayText = trimmed.isEmpty ? attachments.map(\.label).joined(separator: " · ") : trimmed
        let optimisticUser = UserThreadItemDTO(
            seq: agentLastSeq + 1,
            itemId: "pending_\(clientMessageId)",
            clientMessageId: clientMessageId,
            role: "user",
            origin: "chat",
            status: "streaming",
            bubbles: [UserAgentBubbleDTO(bubbleId: "ub_\(clientMessageId)", text: displayText, emphasis: "normal")],
            cards: [],
            toolSteps: [],
            attachments: attachments,
            createdAt: nowIso
        )

        agentItems.append(optimisticUser)
        isAgentStreaming = true
        activeOperationId = nil
        agentActiveToolStatus = "正在连接 Spontra…"
        streamingBubbles = []
        streamingCards = []
        agentError = nil
        DesignTokens.lightImpact()

        activeAgentStreamTask = Task<Void, Never> { @MainActor [weak self] in
            guard let self else { return }
            defer {
                self.isAgentStreaming = false
                self.activeOperationId = nil
                self.agentActiveToolStatus = nil
                self.streamingBubbles = []
                self.streamingCards = []
                self.activeAgentStreamTask = nil
            }
            do {
                let stream = try await self.account.streamAgentMessage(
                    clientMessageId: clientMessageId,
                    text: trimmed,
                    attachments: attachments
                )
                var receivedTerminal = false
                for try await event in stream {
                    switch event {
                    case .ack(let userItem, let opId):
                        if !opId.isEmpty { self.activeOperationId = opId }
                        self.replaceOrAppendThreadItem(userItem, replacingPendingId: optimisticUser.itemId)
                        self.agentLastSeq = max(self.agentLastSeq, userItem.seq)
                    case .toolStatus(let opId, let step):
                        if !opId.isEmpty { self.activeOperationId = opId }
                        self.agentActiveToolStatus = step.status == "running" ? step.label : nil
                    case .bubbleDelta(let opId, let index, let bubbleId, let text):
                        if !opId.isEmpty { self.activeOperationId = opId }
                        let nextBubble = UserAgentBubbleDTO(bubbleId: bubbleId, text: text, emphasis: "normal")
                        if let existingIdx = self.streamingBubbles.firstIndex(where: { $0.bubbleId == bubbleId }) {
                            self.streamingBubbles[existingIdx] = nextBubble
                            if index == 0, self.streamingBubbles.count > 1, existingIdx == 0 {
                                self.streamingBubbles.removeSubrange(1...)
                            }
                        } else if index < self.streamingBubbles.count {
                            self.streamingBubbles[index] = nextBubble
                            if index == 0, self.streamingBubbles.count > 1 {
                                self.streamingBubbles.removeSubrange(1...)
                            }
                        } else {
                            self.streamingBubbles.append(nextBubble)
                        }
                    case .bubbleDone(let opId, let index, let bubble):
                        if !opId.isEmpty { self.activeOperationId = opId }
                        if let existingIdx = self.streamingBubbles.firstIndex(where: { $0.bubbleId == bubble.bubbleId }) {
                            self.streamingBubbles[existingIdx] = bubble
                        } else if index < self.streamingBubbles.count {
                            self.streamingBubbles[index] = bubble
                        } else {
                            self.streamingBubbles.append(bubble)
                        }
                    case .card(let opId, let card):
                        if !opId.isEmpty { self.activeOperationId = opId }
                        if !self.streamingCards.contains(where: { $0.id == card.id }) {
                            self.streamingCards.append(card)
                        }
                    case .guardBlocked(_, _, let assistantItem):
                        receivedTerminal = true
                        self.replaceOrAppendThreadItem(assistantItem)
                        self.agentLastSeq = max(self.agentLastSeq, assistantItem.seq)
                        self.persistAgentStateToDisk()
                    case .done(_, let assistantItem, let lastSeq):
                        receivedTerminal = true
                        self.replaceOrAppendThreadItem(assistantItem)
                        self.agentLastSeq = max(self.agentLastSeq, lastSeq)
                        self.persistAgentStateToDisk()
                        DesignTokens.selectionTick()
                    case .error(_, let message, let assistantItem):
                        receivedTerminal = true
                        if let assistantItem {
                            self.replaceOrAppendThreadItem(assistantItem)
                            self.agentLastSeq = max(self.agentLastSeq, assistantItem.seq)
                        } else {
                            self.agentError = message
                        }
                    }
                }
                if !receivedTerminal {
                    await self.loadAgentState(incremental: true)
                }
            } catch is CancellationError {
                return
            } catch {
                self.agentError = error.localizedDescription
                await self.loadAgentState(incremental: true)
                if self.agentItems.contains(where: { $0.itemId == optimisticUser.itemId }),
                   let opId = self.activeOperationId, opId.isEmpty {
                    self.agentItems.removeAll { $0.itemId == optimisticUser.itemId }
                } else if self.activeOperationId == nil {
                    self.agentItems.removeAll { $0.itemId == optimisticUser.itemId }
                }
            }
        }
    }

    private func replaceOrAppendThreadItem(_ item: UserThreadItemDTO, replacingPendingId: String? = nil) {
        if let pendingId = replacingPendingId,
           let idx = agentItems.firstIndex(where: { $0.itemId == pendingId }) {
            agentItems[idx] = item
            return
        }
        if item.role == "user",
           let clientId = item.clientMessageId, !clientId.isEmpty,
           let pendingIdx = agentItems.firstIndex(where: { $0.itemId == "pending_\(clientId)" }) {
            agentItems[pendingIdx] = item
            return
        }
        if let idx = agentItems.firstIndex(where: { $0.itemId == item.itemId }) {
            agentItems[idx] = item
        } else {
            agentItems.append(item)
            agentItems.sort { lhs, rhs in
                if lhs.seq != rhs.seq { return lhs.seq < rhs.seq }
                return lhs.createdAt < rhs.createdAt
            }
        }
    }

    func markBriefingRead(_ briefing: UserBriefingItemDTO, dismiss: Bool = false) {
        guard account.isSignedIn else { return }
        briefingMutationRevision += 1
        let rev = briefingMutationRevision
        if dismiss {
            agentBriefings.removeAll { $0.briefingId == briefing.briefingId }
        } else if let idx = agentBriefings.firstIndex(where: { $0.briefingId == briefing.briefingId }) {
            let b = agentBriefings[idx]
            agentBriefings[idx] = UserBriefingItemDTO(
                briefingId: b.briefingId,
                eventKey: b.eventKey,
                category: b.category,
                severity: b.severity,
                title: b.title,
                summary: b.summary,
                ticker: b.ticker,
                target: b.target,
                threadItemId: b.threadItemId,
                readAt: Self.isoFormatter.string(from: Date()),
                dismissedAt: b.dismissedAt,
                createdAt: b.createdAt
            )
        }
        persistAgentStateToDisk()
        Task {
            if let res = try? await account.updateAgentBriefing(
                briefingId: briefing.briefingId,
                read: true,
                dismiss: dismiss
            ), self.briefingMutationRevision == rev {
                agentBriefings = res.briefings
                persistAgentStateToDisk()
            }
        }
    }

    func markAllBriefingsRead() {
        guard account.isSignedIn else { return }
        briefingMutationRevision += 1
        let rev = briefingMutationRevision
        let nowIso = Self.isoFormatter.string(from: Date())
        agentBriefings = agentBriefings.map { b in
            UserBriefingItemDTO(
                briefingId: b.briefingId,
                eventKey: b.eventKey,
                category: b.category,
                severity: b.severity,
                title: b.title,
                summary: b.summary,
                ticker: b.ticker,
                target: b.target,
                threadItemId: b.threadItemId,
                readAt: b.readAt ?? nowIso,
                dismissedAt: b.dismissedAt,
                createdAt: b.createdAt
            )
        }
        persistAgentStateToDisk()
        Task {
            if let res = try? await account.markAllAgentBriefingsRead(),
               self.briefingMutationRevision == rev {
                agentBriefings = res.briefings
                persistAgentStateToDisk()
            }
        }
    }

    @discardableResult
    func saveGuardrail(_ input: UserRiskGuardrailInputDTO) async -> UserRiskGuardrailDTO? {
        guard account.isSignedIn else { return nil }
        do {
            let res = try await account.upsertAgentGuardrail(input)
            agentGuardrails = res.guardrails
            persistAgentStateToDisk()
            DesignTokens.lightImpact()
            return res.guardrail
        } catch {
            agentError = error.localizedDescription
            return nil
        }
    }

    func deleteGuardrail(_ ruleId: String) async {
        guard account.isSignedIn else { return }
        do {
            let res = try await account.deleteAgentGuardrail(ruleId: ruleId)
            agentGuardrails = res.guardrails
            persistAgentStateToDisk()
            DesignTokens.lightImpact()
        } catch {
            agentError = error.localizedDescription
        }
    }

    func simulateRebalance(actions: [RebalanceActionInputDTO]) async -> RebalanceSimulationResultDTO? {
        guard account.isSignedIn else { return nil }
        do {
            return try await account.simulateAgentRebalance(actions: actions)
        } catch {
            agentError = error.localizedDescription
            return nil
        }
    }

    func openBriefingTarget(_ target: UserBriefingTargetDTO) {
        DesignTokens.selectionTick()
        switch target {
        case .filing(let ticker, let filingKey, let accessionNumber, _, _):
            let normalized = ticker.uppercased()
            let accession = (accessionNumber?.isEmpty == false ? accessionNumber! : filingKey)
            selectedTicker = normalized
            companySubView = .stream
            pendingOpenAccession = PendingFilingTarget(ticker: normalized, accession: accession)
            activeDestination = .company
            isHomeBriefingSheetPresented = false
            Task { await loadCompanyBundle(ticker: normalized, force: false) }
        case .valuation(let ticker):
            let normalized = ticker.uppercased()
            selectCompany(normalized)
            companySubView = .valuation
            isHomeBriefingSheetPresented = false
        case .companyStream(let ticker):
            let normalized = ticker.uppercased()
            selectCompany(normalized)
            companySubView = .stream
            isHomeBriefingSheetPresented = false
        case .marketReport(let researchKind, let reportId, _):
            isHomeBriefingSheetPresented = false
            if let match = researchReports.first(where: { $0.reportId == reportId }) {
                homeMarketReportSummary = match
            } else {
                switch researchKind {
                case "industry": selectDestination(.industry)
                default: selectDestination(.macro)
                }
            }
        case .macroStage(_, let seriesId, _):
            isHomeBriefingSheetPresented = false
            selectDestination(.macro)
            if let seriesId, !seriesId.isEmpty {
                Task { await loadMacroSeries(seriesId: seriesId) }
            }
        case .portfolio:
            isHomeBriefingSheetPresented = false
            selectDestination(.portfolio)
        case .threadItem(let threadItemId):
            isHomeBriefingSheetPresented = false
            activeDestination = .home
            scrollToThreadItemId = threadItemId
        }
    }

    func clearPortfolioState() {
        inFlightPortfolioTask?.cancel()
        inFlightPortfolioTask = nil
        inFlightPortfolioDiagnosisId = nil
        inFlightPortfolioRemoteRefresh = false
        portfolioFollowUpTask?.cancel()
        portfolioFollowUpTask = nil
        portfolioFollowUpAttempts = 0
        portfolioRequestToken += 1
        isLoadingPortfolio = false
        isRefreshingPortfolioInBackground = false
        portfolioDashboard = nil
        portfolioError = nil
        portfolioLoadedAt = nil
        portfolioETag = nil
        privateCache.remove(forKey: Self.portfolioCacheKey)
    }

    func handleAccountSignInChanged(_ signedIn: Bool) {
        if !signedIn {
            clearPortfolioState()
            clearAgentState()
        } else {
            Task { await loadPortfolio(force: false) }
            Task { await loadAgentState(incremental: false) }
        }
    }

    func handleSceneDidBecomeActive() async {
        async let reloadAccount: Void = account.reload()
        async let refreshPortfolio: Void = refreshPortfolioIfVisible()
        async let syncAgent: Void = refreshAgentIfSignedIn()
        _ = await (reloadAccount, refreshPortfolio, syncAgent)
    }

    private func refreshAgentIfSignedIn() async {
        guard account.isSignedIn, !isAgentStreaming else { return }
        await loadAgentState(incremental: !agentItems.isEmpty)
    }

    private func refreshPortfolioIfVisible() async {
        guard account.isSignedIn else {
            return
        }
        await loadPortfolio(force: false)
    }

    func loadPortfolio(
        force: Bool = false,
        diagnosisId: String? = nil,
        bypassLocalTTLOnly: Bool = false
    ) async {
        guard !isPortfolioPreviewActive else { return }
        guard account.isSignedIn else {
            clearPortfolioState()
            return
        }

        let shouldRequestRemoteRefresh = force && !bypassLocalTTLOnly && diagnosisId == nil
        if shouldRequestRemoteRefresh || !bypassLocalTTLOnly {
            portfolioFollowUpAttempts = 0
        }
        if shouldRequestRemoteRefresh {
            portfolioFollowUpTask?.cancel()
            portfolioFollowUpTask = nil
            isRefreshingPortfolioInBackground = false
        }

        if let existing = inFlightPortfolioTask {
            if !shouldRequestRemoteRefresh && diagnosisId == inFlightPortfolioDiagnosisId {
                await existing.value
                return
            }
            if shouldRequestRemoteRefresh && inFlightPortfolioRemoteRefresh && diagnosisId == nil {
                await existing.value
                return
            }
            existing.cancel()
        }

        if !force,
           !bypassLocalTTLOnly,
           diagnosisId == nil,
           let existing = portfolioDashboard,
           let loadedAt = portfolioLoadedAt {
            let ttl = existing.accounts.isEmpty ? portfolioEmptyRefreshTTL : portfolioRefreshTTL
            if Date().timeIntervalSince(loadedAt) < ttl {
                return
            }
        }

        let isForegroundLoad = portfolioDashboard == nil || shouldRequestRemoteRefresh || diagnosisId != nil
        let previousETag = (!shouldRequestRemoteRefresh && diagnosisId == nil) ? portfolioETag : nil

        portfolioRequestToken += 1
        let token = portfolioRequestToken
        if isForegroundLoad {
            isLoadingPortfolio = true
            portfolioError = nil
        } else {
            isRefreshingPortfolioInBackground = true
        }
        inFlightPortfolioDiagnosisId = diagnosisId
        inFlightPortfolioRemoteRefresh = shouldRequestRemoteRefresh

        let task = Task<Void, Never> { @MainActor [weak self] in
            guard let self else { return }
            defer {
                if self.portfolioRequestToken == token {
                    self.isLoadingPortfolio = false
                    self.inFlightPortfolioTask = nil
                    self.inFlightPortfolioDiagnosisId = nil
                    self.inFlightPortfolioRemoteRefresh = false
                    if self.portfolioFollowUpTask == nil {
                        self.isRefreshingPortfolioInBackground = false
                    }
                }
            }
            do {
                let result = try await self.account.fetchPortfolio(
                    diagnosisId: diagnosisId,
                    refresh: shouldRequestRemoteRefresh,
                    ifNoneMatch: previousETag
                )
                guard self.portfolioRequestToken == token, self.account.isSignedIn else { return }
                switch result {
                case .modified(let dashboard, let rawData, let etag, let serverRefreshing):
                    self.portfolioDashboard = dashboard
                    self.portfolioLoadedAt = Date()
                    self.portfolioError = nil
                    if diagnosisId == nil {
                        self.portfolioETag = etag
                        self.privateCache.saveRaw(
                            rawData,
                            forKey: Self.portfolioCacheKey,
                            etag: etag,
                            owner: self.normalizedAccountOwner
                        )
                        let tickers = dashboard.snapshot?.positions.map(\.ticker) ?? []
                        if !tickers.isEmpty {
                            TickerIconCache.shared.prefetch(tickers: tickers)
                        }
                        if serverRefreshing {
                            self.schedulePortfolioSWRFollowUp()
                        } else {
                            self.portfolioFollowUpTask?.cancel()
                            self.portfolioFollowUpTask = nil
                            self.portfolioFollowUpAttempts = 0
                            self.isRefreshingPortfolioInBackground = false
                        }
                    } else {
                        self.portfolioFollowUpTask?.cancel()
                        self.portfolioFollowUpTask = nil
                        self.portfolioFollowUpAttempts = 0
                        self.isRefreshingPortfolioInBackground = false
                    }
                case .notModified(let etag, let serverRefreshing):
                    self.portfolioLoadedAt = Date()
                    self.portfolioError = nil
                    if let etag {
                        self.portfolioETag = etag
                    }
                    self.privateCache.touch(
                        forKey: Self.portfolioCacheKey,
                        etag: etag,
                        owner: self.normalizedAccountOwner
                    )
                    if serverRefreshing && diagnosisId == nil {
                        self.schedulePortfolioSWRFollowUp()
                    } else {
                        self.portfolioFollowUpTask?.cancel()
                        self.portfolioFollowUpTask = nil
                        self.portfolioFollowUpAttempts = 0
                        self.isRefreshingPortfolioInBackground = false
                    }
                }
            } catch is CancellationError {
                return
            } catch let error as URLError where error.code == .cancelled {
                return
            } catch {
                guard self.portfolioRequestToken == token else { return }
                if case ProfileLoginError.forbidden = error {
                    self.clearPortfolioState()
                    self.portfolioError = error.localizedDescription
                } else if !self.account.isSignedIn {
                    self.clearPortfolioState()
                } else if isForegroundLoad {
                    self.portfolioError = error.localizedDescription
                }
            }
        }
        inFlightPortfolioTask = task
        await task.value
    }

    private func schedulePortfolioSWRFollowUp() {
        guard portfolioFollowUpAttempts < 2 else {
            portfolioFollowUpTask = nil
            isRefreshingPortfolioInBackground = false
            return
        }
        portfolioFollowUpAttempts += 1
        let delaySeconds: TimeInterval = portfolioFollowUpAttempts == 1 ? 3.5 : 5.0
        portfolioFollowUpTask?.cancel()
        isRefreshingPortfolioInBackground = true
        portfolioFollowUpTask = Task<Void, Never> { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(delaySeconds))
            guard let self, !Task.isCancelled else { return }
            self.portfolioFollowUpTask = nil
            guard self.account.isSignedIn,
                  self.activeDestination == .portfolio || self.activeDestination == .home else {
                self.portfolioFollowUpAttempts = 0
                self.isRefreshingPortfolioInBackground = false
                return
            }
            await self.loadPortfolio(force: false, diagnosisId: nil, bypassLocalTTLOnly: true)
        }
    }

    func diagnosePortfolio() async {
        guard account.isSignedIn, !isDiagnosingPortfolio else { return }
        isDiagnosingPortfolio = true
        portfolioError = nil
        defer { isDiagnosingPortfolio = false }
        do {
            let result = try await account.diagnosePortfolio()
            if let existing = portfolioDashboard {
                let updated = PortfolioDashboardDTO(
                    schemaVersion: existing.schemaVersion,
                    configured: existing.configured,
                    retrievedAt: result.retrievedAt,
                    baseCurrency: existing.baseCurrency,
                    fxNote: existing.fxNote,
                    partialFailures: result.partialFailures,
                    connections: existing.connections,
                    accounts: existing.accounts,
                    snapshot: existing.snapshot,
                    recentOrders: existing.recentOrders,
                    transactions: existing.transactions,
                    transactionsTotalCount: existing.transactionsTotalCount,
                    diagnosis: result.diagnosis,
                    diagnosisHistory: result.diagnosisHistory,
                    marketContext: existing.marketContext,
                    cache: existing.cache
                )
                portfolioDashboard = updated
                portfolioLoadedAt = Date()
                portfolioETag = nil
                privateCache.saveValue(
                    updated,
                    forKey: Self.portfolioCacheKey,
                    etag: nil,
                    owner: normalizedAccountOwner
                )
            } else {
                await loadPortfolio(force: true)
            }
            DesignTokens.lightImpact()
        } catch is CancellationError {
            return
        } catch let error as URLError where error.code == .cancelled {
            return
        } catch {
            portfolioError = error.localizedDescription
        }
    }

    func refreshAll() async {
        isLoadingResearch = true
        defer { isLoadingResearch = false }

        let homeETag = diskCache.meta(forKey: homeCacheKey)?.etag
        let researchETag = diskCache.meta(forKey: researchListCacheKey)?.etag
        let shouldRefreshCompany = activeDestination == .company && !selectedTicker.isEmpty
        let shouldRefreshPortfolio = account.isSignedIn && (activeDestination == .portfolio || activeDestination == .home)
        let shouldRefreshAgent = account.isSignedIn && activeDestination == .home
        let tickerToRefresh = selectedTicker

        async let homeTask = try? api.fetchHomeDigest(ifNoneMatch: homeETag)
        async let researchTask = try? api.fetchResearchList(ifNoneMatch: researchETag)
        async let macroTask: Void = loadMacroStage(force: true)
        async let companyTask: Void = shouldRefreshCompany
            ? loadCompanyBundle(ticker: tickerToRefresh, force: true)
            : ()
        async let accountTask: Void = account.isSignedIn ? account.reload() : ()
        async let portfolioTask: Void = shouldRefreshPortfolio
            ? loadPortfolio(force: true)
            : ()
        async let agentTask: Void = shouldRefreshAgent
            ? loadAgentState(incremental: true)
            : ()

        let (homeRes, researchRes, _, _, _, _, _) = await (homeTask, researchTask, macroTask, companyTask, accountTask, portfolioTask, agentTask)
        if let homeRes {
            switch homeRes {
            case .modified(let home, let data, let etag):
                companies = sortedCompanies(home.companies)
                diskCache.saveRaw(data, forKey: homeCacheKey, etag: etag)
            case .notModified(let etag):
                diskCache.touch(forKey: homeCacheKey, etag: etag)
            }
        }
        if let researchRes {
            switch researchRes {
            case .modified(let res, let data, let etag):
                researchReports = res.reports
                diskCache.saveRaw(data, forKey: researchListCacheKey, etag: etag)
            case .notModified(let etag):
                diskCache.touch(forKey: researchListCacheKey, etag: etag)
            }
        }
    }

    func macroSeriesKey(seriesId: String, range: MacroSeriesRange) -> String {
        "\(seriesId)__\(range.rawValue)"
    }

    func loadMacroStage(force: Bool = false) async {
        if macroStage == nil,
           let cached = diskCache.load(MacroStageResponseDTO.self, forKey: macroStageCacheKey) {
            macroStage = cached.value
        }

        let meta = diskCache.meta(forKey: macroStageCacheKey)
        if !force,
           macroStage != nil,
           let meta,
           Date().timeIntervalSince(meta.savedAt) < catalogRefreshTTL {
            return
        }

        guard !isLoadingMacroStage else { return }
        isLoadingMacroStage = true
        macroStageError = nil
        defer { isLoadingMacroStage = false }

        do {
            switch try await api.fetchMacroStage(ifNoneMatch: meta?.etag) {
            case .modified(let stage, let data, let etag):
                macroStage = stage
                diskCache.saveRaw(data, forKey: macroStageCacheKey, etag: etag, revision: stage.snapshotId)
            case .notModified(let etag):
                diskCache.touch(forKey: macroStageCacheKey, etag: etag)
            }
        } catch {
            if macroStage == nil {
                macroStageError = "加载宏观数据失败：\(error.localizedDescription)"
            }
        }
    }

    @discardableResult
    func loadMacroSeries(
        seriesId: String,
        range: MacroSeriesRange = .m3,
        force: Bool = false
    ) async -> MacroSeriesDetailResponseDTO? {
        let key = macroSeriesKey(seriesId: seriesId, range: range)
        let cacheKey = "macro_series_\(key)"

        if macroSeriesByKey[key] == nil,
           let cached = diskCache.load(MacroSeriesDetailResponseDTO.self, forKey: cacheKey) {
            macroSeriesByKey[key] = cached.value
        }

        let meta = diskCache.meta(forKey: cacheKey)
        if !force,
           let existing = macroSeriesByKey[key],
           let meta,
           Date().timeIntervalSince(meta.savedAt) < catalogRefreshTTL {
            return existing
        }

        loadingMacroSeriesKeys.insert(key)
        macroSeriesErrors[key] = nil
        defer { loadingMacroSeriesKeys.remove(key) }

        do {
            switch try await api.fetchMacroSeries(seriesId: seriesId, range: range, ifNoneMatch: meta?.etag) {
            case .modified(let detail, let data, let etag):
                macroSeriesByKey[key] = detail
                diskCache.saveRaw(data, forKey: cacheKey, etag: etag)
                return detail
            case .notModified(let etag):
                diskCache.touch(forKey: cacheKey, etag: etag)
                return macroSeriesByKey[key]
            }
        } catch {
            if macroSeriesByKey[key] == nil {
                macroSeriesErrors[key] = "加载序列失败：\(error.localizedDescription)"
            }
            return macroSeriesByKey[key]
        }
    }

    func refreshCompany(ticker: String) {
        guard !ticker.isEmpty, refreshingCompanyTickers.insert(ticker).inserted else { return }
        let refreshMarketDaily = companySubView == .valuation
        let clock = ContinuousClock()
        let hideAfter = clock.now + .milliseconds(600)
        Task {
            await loadCompanyBundle(ticker: ticker, force: true)
            if refreshMarketDaily { await loadMarketDaily(ticker: ticker, force: true) }
            try? await clock.sleep(until: hideAfter)
            refreshingCompanyTickers.remove(ticker)
        }
    }

    func loadCompanyBundle(ticker: String, force: Bool) async {
        guard !ticker.isEmpty else { return }
        hydrateCompanyFromDisk(ticker: ticker)

        if !force,
           valuationsByTicker[ticker] != nil,
           filingsByTicker[ticker] != nil,
           eventsByTicker[ticker] != nil,
           let lastCheck = lastRevisionCheckByTicker[ticker],
           Date().timeIntervalSince(lastCheck) < revisionCheckCooldown {
            return
        }

        // 先请求轻量级 /revision（~200 字节），仅对版本号或配置发生变化的资源发起网络拉取
        let revResp = try? await api.fetchRevisions(ticker: ticker)
        if revResp != nil {
            lastRevisionCheckByTicker[ticker] = Date()
        }

        let remoteValRev = revResp?.revisions?["valuation"]
        let remoteFilingsRev = revResp?.revisions?["filings"]
        let remoteEventsRev = revResp?.revisions?["events"]
        let remoteCfg = revResp?.config

        func shouldRefresh(hasLocal: Bool, cacheKey: String, remoteRev: String?) -> Bool {
            if force || !hasLocal { return true }
            guard revResp != nil else { return false }
            let meta = diskCache.meta(forKey: cacheKey)
            if let remoteCfg, meta?.config != remoteCfg { return true }
            if let remoteRev, meta?.revision != remoteRev { return true }
            return false
        }

        let fetchVal = shouldRefresh(hasLocal: valuationsByTicker[ticker] != nil, cacheKey: valuationCacheKey(ticker), remoteRev: remoteValRev)
        let fetchFilings = shouldRefresh(hasLocal: filingsByTicker[ticker] != nil, cacheKey: filingsCacheKey(ticker), remoteRev: remoteFilingsRev)
        let fetchEvents = shouldRefresh(hasLocal: eventsByTicker[ticker] != nil, cacheKey: eventsCacheKey(ticker), remoteRev: remoteEventsRev)

        async let valuation: Void = fetchVal
            ? loadFeed(.valuation, ticker: ticker, force: true, rev: remoteValRev, cfg: remoteCfg)
            : ()
        async let filings: Void = fetchFilings
            ? loadFeed(.filings, ticker: ticker, force: true, rev: remoteFilingsRev, cfg: remoteCfg)
            : ()
        async let events: Void = fetchEvents
            ? loadFeed(.events, ticker: ticker, force: true, rev: remoteEventsRev, cfg: remoteCfg)
            : ()
        _ = await (valuation, filings, events)
    }

    func phase(_ feed: CompanyFeed) -> FeedPhase? {
        phases[selectedTicker]?[feed]
    }

    func hasCachedData(_ feed: CompanyFeed) -> Bool {
        switch feed {
        case .valuation: currentValuation != nil
        case .filings: filingsByTicker[selectedTicker]?.isEmpty == false
        case .events: eventsByTicker[selectedTicker]?.isEmpty == false
        }
    }

    func loadFeed(
        _ feed: CompanyFeed,
        ticker: String,
        force: Bool = true,
        rev: String? = nil,
        cfg: String? = nil
    ) async {
        let phase = phases[ticker]?[feed]
        guard phase != .loading, force || phase != .ready else { return }
        phases[ticker, default: [:]][feed] = .loading
        do {
            switch feed {
            case .valuation:
                let key = valuationCacheKey(ticker)
                let etag = diskCache.meta(forKey: key)?.etag
                switch try await api.fetchValuation(ticker: ticker, rev: rev, cfg: cfg, ifNoneMatch: etag) {
                case .modified(let result, let data, let newETag):
                    valuationsByTicker[ticker] = result
                    diskCache.saveRaw(data, forKey: key, etag: newETag, revision: rev, config: cfg)
                case .notModified(let newETag):
                    diskCache.touch(forKey: key, etag: newETag, revision: rev, config: cfg)
                }
            case .filings:
                let key = filingsCacheKey(ticker)
                let etag = diskCache.meta(forKey: key)?.etag
                switch try await api.fetchFilings(ticker: ticker, rev: rev, cfg: cfg, ifNoneMatch: etag) {
                case .modified(let result, let data, let newETag):
                    guard result.status != "failed" else { throw URLError(.badServerResponse) }
                    filingsByTicker[ticker] = result.filings?.filings ?? []
                    diskCache.saveRaw(data, forKey: key, etag: newETag, revision: rev, config: cfg)
                case .notModified(let newETag):
                    diskCache.touch(forKey: key, etag: newETag, revision: rev, config: cfg)
                }
            case .events:
                let key = eventsCacheKey(ticker)
                let etag = diskCache.meta(forKey: key)?.etag
                switch try await api.fetchEvents(ticker: ticker, rev: rev, cfg: cfg, ifNoneMatch: etag) {
                case .modified(let result, let data, let newETag):
                    guard result.status != "failed" else { throw URLError(.badServerResponse) }
                    eventsByTicker[ticker] = result.events?.events ?? []
                    diskCache.saveRaw(data, forKey: key, etag: newETag, revision: rev, config: cfg)
                case .notModified(let newETag):
                    diskCache.touch(forKey: key, etag: newETag, revision: rev, config: cfg)
                }
            }
            if feed != .valuation {
                streamBlocksByTicker[ticker] = Self.buildStreamBlocks(
                    filings: filingsByTicker[ticker] ?? [],
                    events: eventsByTicker[ticker] ?? [],
                    companyName: streamCompanyName(for: ticker)
                )
            }
            phases[ticker, default: [:]][feed] = .ready
        } catch {
            phases[ticker, default: [:]][feed] = .failed
        }
    }

    func loadResearchDetail(for summary: PublicReportSummaryDTO) async -> PublicReportDetailDTO? {
        if let cached = researchDetails[summary.id] {
            return cached
        }
        let cacheKey = researchDetailCacheKey(summary.id)
        if let diskEntry = diskCache.load(PublicResearchDetailResponse.self, forKey: cacheKey),
           let detail = diskEntry.value.report {
            researchDetails[summary.id] = detail
            return detail
        }
        if let result = try? await api.fetchResearchDetail(
            reportId: summary.reportId,
            version: summary.version,
            ifNoneMatch: nil
        ) {
            if case .modified(let resp, let data, let etag) = result,
               let detail = resp.report {
                researchDetails[summary.id] = detail
                diskCache.saveRaw(data, forKey: cacheKey, etag: etag)
                return detail
            }
        }
        return nil
    }

    func cachedFilingDetail(ticker: String, accession: String) -> FilingDetailAPIResponse? {
        let memKey = "\(ticker):\(accession)"
        if let cached = filingDetailsByKey[memKey] {
            return cached
        }
        return diskCache.load(FilingDetailAPIResponse.self, forKey: filingDetailCacheKey(ticker, accession))?.value
    }

    func loadFilingDetail(ticker: String, accession: String) async -> FilingDetailAPIResponse? {
        let memKey = "\(ticker):\(accession)"
        if let cached = filingDetailsByKey[memKey] {
            return cached
        }

        let cacheKey = filingDetailCacheKey(ticker, accession)
        let currentFilingsMeta = diskCache.meta(forKey: filingsCacheKey(ticker))
        let currentFilingsRev = currentFilingsMeta?.revision
        let currentCfg = currentFilingsMeta?.config

        if let diskEntry = diskCache.load(FilingDetailAPIResponse.self, forKey: cacheKey) {
            let revMatches = currentFilingsRev == nil || diskEntry.meta.revision == currentFilingsRev
            let cfgMatches = currentCfg == nil || diskEntry.meta.config == currentCfg
            if revMatches && cfgMatches {
                filingDetailsByKey[memKey] = diskEntry.value
                return diskEntry.value
            }

            if let result = try? await api.fetchFilingDetail(
                ticker: ticker,
                accession: accession,
                rev: currentFilingsRev,
                cfg: currentCfg,
                ifNoneMatch: diskEntry.meta.etag
            ) {
                switch result {
                case .modified(let detail, let data, let etag):
                    filingDetailsByKey[memKey] = detail
                    diskCache.saveRaw(data, forKey: cacheKey, etag: etag, revision: currentFilingsRev, config: currentCfg)
                    return detail
                case .notModified(let etag):
                    diskCache.touch(forKey: cacheKey, etag: etag, revision: currentFilingsRev, config: currentCfg)
                    filingDetailsByKey[memKey] = diskEntry.value
                    return diskEntry.value
                }
            }

            filingDetailsByKey[memKey] = diskEntry.value
            return diskEntry.value
        }

        if let result = try? await api.fetchFilingDetail(
            ticker: ticker,
            accession: accession,
            rev: currentFilingsRev,
            cfg: currentCfg,
            ifNoneMatch: nil
        ) {
            if case .modified(let detail, let data, let etag) = result {
                filingDetailsByKey[memKey] = detail
                diskCache.saveRaw(data, forKey: cacheKey, etag: etag, revision: currentFilingsRev, config: currentCfg)
                return detail
            }
        }
        return nil
    }

    func loadMarketDaily(ticker: String, force: Bool = false) async {
        let key = ticker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard !key.isEmpty else { return }

        let cacheKey = marketDailyCacheKey(key)
        if marketDailyByTicker[key] == nil,
           let cached = diskCache.load(LiveMarketDailyDTO.self, forKey: cacheKey),
           cached.value.schemaVersion == "market-daily.v1",
           !cached.value.bars.isEmpty {
            marketDailyByTicker[key] = cached.value
            marketDailyStatusByTicker[key] = "ready"
        }

        let cachedMeta = diskCache.meta(forKey: cacheKey)
        if !force,
           marketDailyByTicker[key] != nil,
           let cachedMeta,
           Date().timeIntervalSince(cachedMeta.savedAt) < marketDailyTTL {
            return
        }

        if marketDailyByTicker[key] == nil {
            marketDailyStatusByTicker[key] = "loading"
        }
        do {
            switch try await api.fetchMarketDaily(ticker: key, ifNoneMatch: cachedMeta?.etag) {
            case .modified(let body, let data, let etag):
                if body.schemaVersion == "market-daily.v1", !body.bars.isEmpty {
                    marketDailyByTicker[key] = body
                    marketDailyStatusByTicker[key] = "ready"
                    diskCache.saveRaw(data, forKey: cacheKey, etag: etag)
                } else if marketDailyByTicker[key] == nil {
                    marketDailyStatusByTicker[key] = "unavailable"
                }
            case .notModified(let etag):
                diskCache.touch(forKey: cacheKey, etag: etag)
                if marketDailyByTicker[key] != nil {
                    marketDailyStatusByTicker[key] = "ready"
                }
            }
        } catch {
            if marketDailyByTicker[key] == nil {
                marketDailyStatusByTicker[key] = "unavailable"
            }
        }
    }

    // MARK: 消费后端已合并的 /filings 与 /events，仅做时间倒序与同日内部人买入折叠（不在客户端做财报合并）

    private func streamCompanyName(for ticker: String) -> String {
        companies.first(where: { $0.ticker == ticker })?.displayName ?? ticker
    }

    private static func buildStreamBlocks(
        filings: [PublicFilingDigestDTO],
        events: [CompanyEventDTO],
        companyName: String
    ) -> [CompanyStreamBlock] {
        let earningsFilings = filings.filter {
            $0.isEarningsReport == true || ($0.periodEnd != nil && !($0.periodEnd?.isEmpty ?? true))
        }
        var standaloneFilingsByAcc: [String: PublicFilingDigestDTO] = [:]
        for f in filings where f.isEarningsReport != true && (f.periodEnd == nil || f.periodEnd?.isEmpty == true) {
            standaloneFilingsByAcc[f.accessionNumber] = f
        }

        var entries: [CompanyStreamItem] = []
        var seenAccessions = Set<String>()

        // 1. 后端合并后的季度/年度财报研读（前端不区分具体底层文件）
        for f in earningsFilings.prefix(40) {
            seenAccessions.insert(f.accessionNumber)
            let periodEnd = f.periodEnd ?? f.reportDate ?? f.filingDate
            let dateStr = f.date ?? f.filingDate
            let md = FinanceFormat.shortMonthDay(dateStr)
            let quarter = trimmedNonEmpty(f.periodLabel) ?? inferQuarterHeading(from: periodEnd)
            let periodEndLabel = FinanceFormat.dotDate(periodEnd)
            let title = trimmedNonEmpty(f.reportTitle) ?? "\(companyName) \(quarter) 财报研读"
            let metaLine = [md, "财报研读", quarter].filter { !$0.isEmpty }.joined(separator: " · ")
            let detailBody = buildFilingDetailBody(f)

            entries.append(CompanyStreamItem(
                id: "filing-\(f.accessionNumber)",
                kind: .earningsReport,
                accessionNumber: f.accessionNumber,
                category: .reports,
                iconName: "doc.on.doc.fill",
                isNegativeSignal: false,
                title: title,
                metaLine: metaLine,
                sortDate: dateStr,
                quarterHeading: quarter,
                periodEndLabel: periodEndLabel,
                detailBody: detailBody,
                sourceLabel: "财报研读 · 披露日 \(dateStr)",
                edgarUrl: nil,
                expectsLongReport: true,
                overallSignal: f.overallSignal,
                highlights: f.highlights ?? [],
                fallbackHeadline: trimmedNonEmpty(f.headline),
                periodEnd: trimmedNonEmpty(f.periodEnd) ?? trimmedNonEmpty(f.reportDate),
                fiscalYear: f.fiscalYear,
                fiscalQuarter: f.fiscalQuarter
            ))
        }

        // 2. 非财报事件（重大公告 / 高管变动 / Form 4 内部人交易；业绩 8-K 已在后端吸收）
        for e in events.prefix(120) {
            if let insider = e.insider {
                let soldShares = insider.sold?.shares ?? 0
                let boughtShares = insider.bought?.shares ?? 0
                // 过滤掉无买卖方向的纯授股/行权噪音，聚焦真实卖出或买入
                guard soldShares > 0 || boughtShares > 0 else { continue }

                let isSell = soldShares >= boughtShares
                let actionWord = isSell ? "卖出" : "买入"
                let md = FinanceFormat.shortMonthDay(e.filedAt)
                let roleText = insider.title ?? (insider.isDirector == true ? "董事" : "内部人")
                let metaLine = "\(md) · 内部人交易 · \(roleText) · Form \(e.form)"
                let quarter = inferQuarterHeading(from: e.eventDate ?? e.filedAt)
                let periodEnd = inferQuarterEnd(from: e.eventDate ?? e.filedAt)

                var detailParts: [String] = ["申报人：\(insider.ownerName)（\(roleText)）"]
                if isSell {
                    var line = "公开市场卖出：\(Int(soldShares).formatted()) 股"
                    if let avg = insider.sold?.averagePrice {
                        line += "，均价 \(FinanceFormat.price(avg))"
                    }
                    if let proceeds = insider.sold?.proceeds {
                        line += "，金额约 \(FinanceFormat.compactMoney(proceeds))"
                    }
                    detailParts.append(line)
                } else {
                    var line = "公开市场买入：\(Int(boughtShares).formatted()) 股"
                    if let avg = insider.bought?.averagePrice {
                        line += "，均价 \(FinanceFormat.price(avg))"
                    }
                    if let cost = insider.bought?.cost {
                        line += "，金额约 \(FinanceFormat.compactMoney(cost))"
                    }
                    detailParts.append(line)
                }
                if insider.rule10b51 == true {
                    detailParts.append("交易计划：依据 Rule 10b5-1 预设交易计划执行。")
                }

                entries.append(CompanyStreamItem(
                    id: "event-\(e.id)",
                    kind: soldShares == 0 ? .insiderPurchase : .other,
                    accessionNumber: nil,
                    category: .management,
                    iconName: isSell ? "arrow.down.right.circle" : "arrow.up.right.circle",
                    isNegativeSignal: isSell,
                    title: "\(insider.ownerName) \(actionWord)",
                    metaLine: metaLine,
                    sortDate: e.filedAt,
                    quarterHeading: quarter,
                    periodEndLabel: periodEnd,
                    detailBody: detailParts.joined(separator: "\n\n"),
                    sourceLabel: "SEC Form \(e.form) · 披露日 \(e.filedAt)",
                    edgarUrl: e.edgarUrl
                ))
            } else if !seenAccessions.contains(e.id) {
                let matchingFiling = standaloneFilingsByAcc[e.id]
                let headline = trimmedNonEmpty(e.summary?.headline) ?? trimmedNonEmpty(matchingFiling?.headline)
                guard let headline else { continue }

                seenAccessions.insert(e.id)
                let md = FinanceFormat.shortMonthDay(e.filedAt)
                let isMgmt = e.eventClass == "executive"
                let classWord = eventClassLabel(e.eventClass)
                let quarter = inferQuarterHeading(from: e.eventDate ?? e.filedAt)
                let periodEndLabel = FinanceFormat.dotDate(e.eventDate ?? e.filedAt)

                let detailBody: String
                if let view = trimmedNonEmpty(e.summary?.analystView) {
                    detailBody = view
                } else if let matchingFiling {
                    detailBody = buildFilingDetailBody(matchingFiling)
                } else {
                    detailBody = headline
                }

                entries.append(CompanyStreamItem(
                    id: "event-\(e.id)",
                    accessionNumber: e.id,
                    category: isMgmt ? .management : .reports,
                    iconName: isMgmt ? "person.badge.clock" : "doc.text",
                    isNegativeSignal: false,
                    title: headline,
                    metaLine: "\(md) · \(classWord) · \(e.form)",
                    sortDate: e.filedAt,
                    quarterHeading: quarter,
                    periodEndLabel: periodEndLabel,
                    detailBody: detailBody,
                    sourceLabel: "SEC \(e.form) · 披露日 \(e.filedAt)",
                    edgarUrl: e.edgarUrl ?? matchingFiling?.edgarUrl,
                    expectsLongReport: (matchingFiling?.expectsLongReport ?? false) || detailBody.count >= FilingDetailAPIResponse.longReportCharThreshold
                ))
            }
        }

        // 3. 兜底：若 /filings 中有带标题的非财报独立公告未出现在 /events 中，也纳入时间线
        for f in filings where !seenAccessions.contains(f.accessionNumber) {
            guard let headline = trimmedNonEmpty(f.headline) else { continue }
            seenAccessions.insert(f.accessionNumber)
            let dateStr = f.date ?? f.filingDate
            let md = FinanceFormat.shortMonthDay(dateStr)
            let detailBody = buildFilingDetailBody(f)
            entries.append(CompanyStreamItem(
                id: "filing-\(f.accessionNumber)",
                accessionNumber: f.accessionNumber,
                category: .reports,
                iconName: "doc.text",
                isNegativeSignal: false,
                title: headline,
                metaLine: "\(md) · 公告 · \(f.form)",
                sortDate: dateStr,
                quarterHeading: inferQuarterHeading(from: dateStr),
                periodEndLabel: FinanceFormat.dotDate(dateStr),
                detailBody: detailBody,
                sourceLabel: "SEC \(f.form) · 披露日 \(dateStr)",
                edgarUrl: f.edgarUrl,
                expectsLongReport: f.expectsLongReport || detailBody.count >= FilingDetailAPIResponse.longReportCharThreshold
            ))
        }

        // 4. 按披露日期倒序排列（同日财报研读优先），同日多条内部人买入折叠为一组
        let sorted = entries.sorted { lhs, rhs in
            if lhs.sortDate != rhs.sortDate {
                return lhs.sortDate > rhs.sortDate
            }
            if (lhs.kind == .earningsReport) != (rhs.kind == .earningsReport) {
                return lhs.kind == .earningsReport
            }
            return lhs.id < rhs.id
        }

        var blocks: [CompanyStreamBlock] = []
        let purchasesByDay = Dictionary(grouping: sorted.filter { $0.kind == .insiderPurchase }) {
            String($0.sortDate.prefix(10))
        }
        for item in sorted {
            if item.kind == .insiderPurchase {
                let day = String(item.sortDate.prefix(10))
                if let trades = purchasesByDay[day], trades.count > 1 {
                    if trades.first?.id == item.id {
                        blocks.append(.insiderDay(day, trades))
                    }
                    continue
                }
            }
            blocks.append(.standalone(item))
        }

        return blocks
    }

    private static func trimmedNonEmpty(_ raw: String?) -> String? {
        guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        return trimmed
    }

    private static func buildFilingDetailBody(_ f: PublicFilingDigestDTO) -> String {
        var detailLines: [String] = []
        if let view = trimmedNonEmpty(f.analystView) { detailLines.append(view) }
        if let risks = f.risks, !risks.isEmpty {
            detailLines.append("主要风险：\n" + risks.map { "• \($0)" }.joined(separator: "\n"))
        }
        if let guidance = f.guidance, !guidance.isEmpty {
            detailLines.append("指引要点：\n" + guidance.map { "• \($0)" }.joined(separator: "\n"))
        }
        if detailLines.isEmpty {
            detailLines.append("该份财报研读已收录，点击可查看完整分析与底层数据源。")
        }
        return detailLines.joined(separator: "\n\n")
    }

    private static func eventClassLabel(_ raw: String?) -> String {
        switch raw {
        case "earnings": "业绩"
        case "guidance": "指引"
        case "executive": "高管变动"
        case "financing": "融资"
        case "deal": "交易合作"
        case "capital_return": "资本回报"
        case "legal": "法律事项"
        default: "公告"
        }
    }

    private static func inferQuarterHeading(from iso: String) -> String {
        guard iso.count >= 7,
              let year = Int(iso.prefix(4)),
              let month = Int(iso.dropFirst(5).prefix(2)) else {
            return "近期动态"
        }
        let q = ((month - 1) / 3) + 1
        return "\(year) 财年 Q\(q)"
    }

    private static func inferQuarterEnd(from iso: String) -> String {
        guard iso.count >= 7,
              let year = Int(iso.prefix(4)),
              let month = Int(iso.dropFirst(5).prefix(2)) else {
            return FinanceFormat.dotDate(iso)
        }
        switch ((month - 1) / 3) + 1 {
        case 1: return "\(year).03.31"
        case 2: return "\(year).06.30"
        case 3: return "\(year).09.30"
        default: return "\(year).12.31"
        }
    }
}
