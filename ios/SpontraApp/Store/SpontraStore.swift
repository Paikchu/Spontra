import Foundation
import Observation
import SwiftUI
import UIKit

enum WorkspaceDestination: String, Identifiable {
    case home         // 侧边栏固定项：主页（宏观/行业动态总览与持仓风控入口）
    case portfolio    // 侧边栏固定项：持仓风控（SnapTrade Personal 只读接入）
    case macro        // 侧边栏固定项：宏观
    case industry     // 侧边栏固定项：行业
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
    var portfolioSyncFailed: Bool = false
    private(set) var portfolioLoadedAt: Date?
    private var inFlightPortfolioTask: Task<Void, Never>?
    private var inFlightPortfolioDiagnosisId: String?
    private var inFlightPortfolioRemoteRefresh: Bool = false
    private var portfolioFollowUpTask: Task<Void, Never>?
    private var portfolioFollowUpAttempts: Int = 0
    private var portfolioETag: String?
    private var portfolioRequestToken: Int = 0
    private let portfolioRefreshTTL: TimeInterval = 60
    private let portfolioEmptyRefreshTTL: TimeInterval = 15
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
    private var phases: [String: [CompanyFeed: FeedPhase]] = [:]
    private var filingsByTicker: [String: [PublicFilingDigestDTO]] = [:]
    private var eventsByTicker: [String: [CompanyEventDTO]] = [:]
    private(set) var refreshingCompanyTickers: Set<String> = []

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
        companySubView = .valuation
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

    private func valuationCacheKey(_ ticker: String) -> String { "company_\(ticker)_valuation" }
    private func filingsCacheKey(_ ticker: String) -> String { "company_\(ticker)_filings_v4" }
    private func eventsCacheKey(_ ticker: String) -> String { "company_\(ticker)_events_v2" }
    private func marketDailyCacheKey(_ ticker: String) -> String { "company_\(ticker)_market_daily" }
    private func researchDetailCacheKey(_ id: String) -> String { "research_detail_\(id)" }
    private func filingDetailCacheKey(_ ticker: String, _ accession: String) -> String { "filing_detail_v2_\(ticker)_\(accession)" }

    private func sortedCompanies(_ raw: [HomeCompanyDTO]) -> [HomeCompanyDTO] {
        raw.sorted { lhs, rhs in
            let lWatched = watchlistTickers.contains(lhs.ticker)
            let rWatched = watchlistTickers.contains(rhs.ticker)
            if lWatched != rWatched { return lWatched }
            return lhs.ticker < rhs.ticker
        }
    }

    private func loadPrivateCache<T: Decodable>(_ type: T.Type, forKey key: String) -> (value: T, meta: DiskCacheMeta)? {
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
        defer { isBootstrapping = false }

        let now = Date()
        let homeMeta = diskCache.meta(forKey: homeCacheKey)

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
        streamingClientMessageId = nil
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
            hasPortfolioAccess: agentHasPortfolioAccess,
            lastSeq: agentLastSeq,
            items: Array(agentItems.filter { !$0.itemId.hasPrefix("pending_") }.suffix(80)),
            briefings: agentBriefings,
            guardrails: agentGuardrails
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
        #if DEBUG
        if SpontraAccount.isAgentPreview {
            if agentItems.isEmpty {
                agentItems = AgentPreviewFixtures.initialItems
                agentLastSeq = agentItems.last?.seq ?? 0
                agentHasPortfolioAccess = true
            }
            return
        }
        #endif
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
        let opId = activeOperationId ?? streamingClientMessageId
        activeAgentStreamTask?.cancel()
        activeAgentStreamTask = nil
        resetAgentStreamingState()
        Task {
            if let opId, !opId.isEmpty {
                await account.abortAgentTurn(operationId: opId)
            }
            await loadAgentState(incremental: true)
        }
    }

    /// 一次性清理流式状态：与落库条目写入处于同一主线程周期，保证 SwiftUI 只看到一次「流式 → 落库」替换
    private func resetAgentStreamingState() {
        isAgentStreaming = false
        activeOperationId = nil
        agentActiveToolStatus = nil
        streamingBubbles = []
        streamingCards = []
        streamingClientMessageId = nil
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
        let nowIso = FinanceFormat.isoNow()
        let displayText = trimmed.isEmpty ? attachments.map(\.label).joined(separator: " · ") : trimmed
        let optimisticUser = UserThreadItemDTO(
            seq: agentLastSeq + 1,
            itemId: "pending_\(clientMessageId)",
            clientMessageId: clientMessageId,
            role: "user",
            status: "streaming",
            bubbles: [UserAgentBubbleDTO(bubbleId: "ub_\(clientMessageId)", text: displayText, emphasis: "normal")],
            cards: [],
            attachments: attachments,
            createdAt: nowIso
        )

        agentItems.append(optimisticUser)
        isAgentStreaming = true
        activeOperationId = nil
        agentActiveToolStatus = "正在连接 Spontra…"
        streamingBubbles = []
        streamingCards = []
        streamingClientMessageId = clientMessageId
        agentError = nil
        DesignTokens.lightImpact()

        activeAgentStreamTask = Task<Void, Never> { @MainActor [weak self] in
            guard let self else { return }
            defer {
                if self.streamingClientMessageId == clientMessageId {
                    self.resetAgentStreamingState()
                }
                self.activeAgentStreamTask = nil
            }
            do {
                let stream: AsyncThrowingStream<UserAgentSseEventDTO, Error>
                #if DEBUG
                if SpontraAccount.isAgentPreview {
                    stream = AgentPreviewFixtures.stream(clientMessageId: clientMessageId, text: displayText, lastSeq: self.agentLastSeq)
                } else {
                    stream = try await self.account.streamAgentMessage(
                        clientMessageId: clientMessageId,
                        text: trimmed,
                        attachments: attachments
                    )
                }
                #else
                stream = try await self.account.streamAgentMessage(
                    clientMessageId: clientMessageId,
                    text: trimmed,
                    attachments: attachments
                )
                #endif
                var receivedTerminal = false
                for try await event in stream {
                    switch event {
                    case .ack(let userItem, let opId):
                        if let opId, !opId.isEmpty { self.activeOperationId = opId }
                        self.replaceOrAppendThreadItem(userItem, replacingPendingId: optimisticUser.itemId)
                        self.agentLastSeq = max(self.agentLastSeq, userItem.seq)
                    case .toolStatus(let step):
                        self.agentActiveToolStatus = step.status == "running" ? step.label : nil
                    case .bubbleDelta(let index, let bubbleId, let text):
                        // 收到正文流式片段说明工具阶段已结束，同步清除工具提示避免状态行残留抖动
                        if self.agentActiveToolStatus != nil {
                            self.agentActiveToolStatus = nil
                        }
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
                    case .bubbleDone(let index, let bubble):
                        if let existingIdx = self.streamingBubbles.firstIndex(where: { $0.bubbleId == bubble.bubbleId }) {
                            self.streamingBubbles[existingIdx] = bubble
                        } else if index < self.streamingBubbles.count {
                            self.streamingBubbles[index] = bubble
                        } else {
                            self.streamingBubbles.append(bubble)
                        }
                    case .card(let card):
                        if !self.streamingCards.contains(where: { $0.id == card.id }) {
                            self.streamingCards.append(card)
                        }
                    case .guardBlocked(let assistantItem):
                        receivedTerminal = true
                        self.replaceOrAppendThreadItem(assistantItem)
                        self.resetAgentStreamingState()
                        self.agentLastSeq = max(self.agentLastSeq, assistantItem.seq)
                        self.persistAgentStateToDisk()
                    case .done(let assistantItem, let lastSeq):
                        receivedTerminal = true
                        self.replaceOrAppendThreadItem(assistantItem)
                        self.resetAgentStreamingState()
                        self.agentLastSeq = max(self.agentLastSeq, lastSeq)
                        self.persistAgentStateToDisk()
                        DesignTokens.selectionTick()
                    case .error(let message, let assistantItem):
                        receivedTerminal = true
                        if let assistantItem {
                            self.replaceOrAppendThreadItem(assistantItem)
                            self.agentLastSeq = max(self.agentLastSeq, assistantItem.seq)
                        } else {
                            self.agentError = message
                        }
                        self.resetAgentStreamingState()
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
            agentBriefings[idx].readAt = FinanceFormat.isoNow()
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
        let nowIso = FinanceFormat.isoNow()
        for idx in agentBriefings.indices where agentBriefings[idx].readAt == nil {
            agentBriefings[idx].readAt = nowIso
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
    func saveGuardrail(_ input: UserRiskGuardrailInputDTO) async -> Bool {
        guard account.isSignedIn else { return false }
        do {
            let res = try await account.upsertAgentGuardrail(input)
            agentGuardrails = res.guardrails
            persistAgentStateToDisk()
            DesignTokens.lightImpact()
            return true
        } catch {
            agentError = error.localizedDescription
            return false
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
        case .filing(let ticker, let filingKey, let accessionNumber):
            let normalized = ticker.uppercased()
            let accession = (accessionNumber?.isEmpty == false ? accessionNumber! : filingKey)
            selectedTicker = normalized
            companySubView = .stream
            pendingOpenAccession = PendingFilingTarget(ticker: normalized, accession: accession)
            activeDestination = .company
            isHomeBriefingSheetPresented = false
            Task { await loadCompanyBundle(ticker: normalized, force: false) }
        case .valuation(let ticker):
            selectCompany(ticker.uppercased())
            isHomeBriefingSheetPresented = false
        case .companyStream(let ticker):
            selectCompany(ticker.uppercased())
            companySubView = .stream
            isHomeBriefingSheetPresented = false
        case .marketReport(let researchKind, let reportId):
            isHomeBriefingSheetPresented = false
            // 宏观 / 行业已下沉为底层研报板块：统一以报告阅读器打开，不再跳转独立舞台
            if let match = researchReports.first(where: { $0.reportId == reportId }) {
                homeMarketReportSummary = match
            } else {
                Task {
                    await refreshResearchReports()
                    let kind = PublicResearchKind(rawValue: researchKind.lowercased()) ?? .macro
                    homeMarketReportSummary = researchReports.first(where: { $0.reportId == reportId })
                        ?? latestResearchReport(kind: kind)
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
        portfolioSyncFailed = false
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
        async let refreshPortfolio: Void = account.isSignedIn ? loadPortfolio(force: false) : ()
        async let syncAgent: Void = refreshAgentIfSignedIn()
        _ = await (reloadAccount, refreshPortfolio, syncAgent)
    }

    private func refreshAgentIfSignedIn() async {
        guard account.isSignedIn, !isAgentStreaming else { return }
        await loadAgentState(incremental: !agentItems.isEmpty)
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
           !portfolioSyncFailed,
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
                    let hasServerSyncError = !(dashboard.cache?.lastSyncError?
                        .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
                    self.portfolioSyncFailed = hasServerSyncError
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
                    let hasServerSyncError = !(self.portfolioDashboard?.cache?.lastSyncError?
                        .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
                    self.portfolioSyncFailed = hasServerSyncError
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
                if !self.account.isSignedIn {
                    self.clearPortfolioState()
                } else {
                    // 同步失败时保留已有内存与本地磁盘缓存，不清空持仓数据
                    self.portfolioSyncFailed = true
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
            if var updated = portfolioDashboard {
                updated.retrievedAt = result.retrievedAt
                updated.partialFailures = result.partialFailures
                updated.diagnosis = result.diagnosis
                updated.diagnosisHistory = result.diagnosisHistory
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

    // MARK: 宏观 / 行业底层研报（推送到主页 UserAgent 对话流，不再作为侧边栏舞台）

    /// 主页对话流中以「报告推送」形式展示的最新宏观 / 行业研报（每类取最新若干篇）。
    var pushedResearchReports: [PublicReportSummaryDTO] {
        var result: [PublicReportSummaryDTO] = []
        for kind in PublicResearchKind.allCases {
            let latest = researchReports
                .filter { $0.researchKind == kind }
                .sorted { ($0.asOf ?? $0.publishedAt ?? "") > ($1.asOf ?? $1.publishedAt ?? "") }
                .prefix(2)
            result.append(contentsOf: latest)
        }
        return result
    }

    func latestResearchReport(kind: PublicResearchKind) -> PublicReportSummaryDTO? {
        researchReports
            .filter { $0.researchKind == kind }
            .max { ($0.asOf ?? $0.publishedAt ?? "") < ($1.asOf ?? $1.publishedAt ?? "") }
    }

    /// 打开某一类最新研报（例如估值页「宏观定锚」入口），以全文阅读器呈现。
    func openLatestResearchReport(kind: PublicResearchKind) {
        DesignTokens.selectionTick()
        if let report = latestResearchReport(kind: kind) {
            homeMarketReportSummary = report
            return
        }
        Task {
            await refreshResearchReports()
            homeMarketReportSummary = latestResearchReport(kind: kind)
        }
    }

    func refreshResearchReports() async {
        await loadResearchList(force: true)
    }

    func loadResearchList(force: Bool = false) async {
        let meta = diskCache.meta(forKey: researchListCacheKey)
        if !force,
           !researchReports.isEmpty,
           let meta,
           Date().timeIntervalSince(meta.savedAt) < catalogRefreshTTL {
            return
        }
        if let (research, data) = try? await api.fetchResearchList() {
            researchReports = research.reports
            diskCache.saveRaw(data, forKey: researchListCacheKey)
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
            let (stage, data) = try await api.fetchMacroStage()
            macroStage = stage
            diskCache.saveRaw(data, forKey: macroStageCacheKey)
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
            let (detail, data) = try await api.fetchMacroSeries(seriesId: seriesId, range: range)
            macroSeriesByKey[key] = detail
            diskCache.saveRaw(data, forKey: cacheKey)
            return detail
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
                    guard result.status == "ready", let payload = result.filings else {
                        throw URLError(.badServerResponse)
                    }
                    filingDetailsByKey = filingDetailsByKey.filter { !$0.key.hasPrefix("\(ticker):") }
                    filingsByTicker[ticker] = payload.filings
                    diskCache.saveRaw(data, forKey: key, etag: newETag, revision: rev, config: cfg)
                case .notModified(let newETag):
                    diskCache.touch(forKey: key, etag: newETag, revision: rev, config: cfg)
                }
            case .events:
                let key = eventsCacheKey(ticker)
                let etag = diskCache.meta(forKey: key)?.etag
                switch try await api.fetchEvents(ticker: ticker, rev: rev, cfg: cfg, ifNoneMatch: etag) {
                case .modified(let result, let data, let newETag):
                    guard result.status == "ready", let payload = result.events else {
                        throw URLError(.badServerResponse)
                    }
                    eventsByTicker[ticker] = payload.events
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
        if let (resp, data) = try? await api.fetchResearchDetail(
            reportId: summary.reportId,
            version: summary.version
        ), let detail = resp.report {
            researchDetails[summary.id] = detail
            diskCache.saveRaw(data, forKey: cacheKey)
            return detail
        }
        return nil
    }

    func cachedFilingDetail(ticker: String, accession: String) -> FilingDetailAPIResponse? {
        let memKey = "\(ticker):\(accession)"
        if let cached = filingDetailsByKey[memKey] {
            return cached
        }
        guard let entry = diskCache.load(FilingDetailAPIResponse.self, forKey: filingDetailCacheKey(ticker, accession)) else { return nil }
        let feed = diskCache.meta(forKey: filingsCacheKey(ticker))
        guard (feed?.revision == nil || entry.meta.revision == feed?.revision),
              (feed?.config == nil || entry.meta.config == feed?.config) else { return nil }
        return entry.value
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

        let diskEntry = diskCache.load(FilingDetailAPIResponse.self, forKey: cacheKey)
        if let diskEntry {
            let revMatches = currentFilingsRev == nil || diskEntry.meta.revision == currentFilingsRev
            let cfgMatches = currentCfg == nil || diskEntry.meta.config == currentCfg
            if revMatches && cfgMatches {
                filingDetailsByKey[memKey] = diskEntry.value
                return diskEntry.value
            }
        }

        if let result = try? await api.fetchFilingDetail(
            ticker: ticker,
            accession: accession,
            rev: currentFilingsRev,
            cfg: currentCfg,
            ifNoneMatch: diskEntry?.meta.etag
        ) {
            switch result {
            case .modified(let detail, let data, let etag):
                filingDetailsByKey[memKey] = detail
                diskCache.saveRaw(data, forKey: cacheKey, etag: etag, revision: currentFilingsRev, config: currentCfg)
                return detail
            case .notModified(let etag):
                if let diskEntry {
                    diskCache.touch(forKey: cacheKey, etag: etag, revision: currentFilingsRev, config: currentCfg)
                    filingDetailsByKey[memKey] = diskEntry.value
                    return diskEntry.value
                }
            }
        }

        if let diskEntry {
            filingDetailsByKey[memKey] = diskEntry.value
            return diskEntry.value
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
            let (body, data) = try await api.fetchMarketDaily(ticker: key)
            if body.schemaVersion == "market-daily.v1", !body.bars.isEmpty {
                marketDailyByTicker[key] = body
                marketDailyStatusByTicker[key] = "ready"
                diskCache.saveRaw(data, forKey: cacheKey)
            } else if marketDailyByTicker[key] == nil {
                marketDailyStatusByTicker[key] = "unavailable"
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

        let shared = Dictionary(grouping: earningsFilings.filter { $0.sharedReport == true && $0.topicId != nil }) {
            $0.topicId ?? ""
        }
        // Each filing keeps its own route. Only the first entry repeats all
        // highlights from a shared historical analysis.
        var displayedTopics = Set<String>()
        for f in earningsFilings {
            guard seenAccessions.insert(f.accessionNumber).inserted else { continue }
            guard f.hasReport == true || f.headline.trimmedNonEmpty != nil || !(f.highlights ?? []).isEmpty else { continue }
            let dateStr = f.earningsDay
            let dateLabel = dateStr.isEmpty ? "" : FinanceFormat.dotDate(dateStr)
            let quarter = f.periodLabel.trimmedNonEmpty ?? f.periodEnd.trimmedNonEmpty.map { "截至 " + FinanceFormat.dotDate($0) } ?? ""
            let base = [companyName, quarter].filter { !$0.isEmpty }.joined(separator: " ")
            let title = f.sourceForm == nil ? (f.reportTitle.trimmedNonEmpty ?? base) : base
            let siblings = f.topicId.flatMap { shared[$0] } ?? []
            let peer = siblings.first(where: { $0.accessionNumber != f.accessionNumber && $0.sourceForm != nil })
            let sharedLabel = peer?.sourceForm.map { "与 \($0) 共用研读" } ?? (f.sharedReport == true ? "同季共用研读" : "")
            let repeatArticle = f.sharedReport == true && f.topicId.map { !displayedTopics.insert($0).inserted } == true
            let metaLine = [dateLabel, f.disclosureLabel, sharedLabel].filter { !$0.isEmpty }.joined(separator: " · ")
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
                detailBody: detailBody,
                sourceLabel: dateLabel,
                edgarUrl: f.edgarUrl,
                expectsLongReport: true,
                overallSignal: repeatArticle ? nil : f.overallSignal,
                highlights: repeatArticle ? [] : (f.highlights ?? []),
                fallbackHeadline: f.headline.trimmedNonEmpty,
                filingForm: f.sourceForm,
                filingTopic: f.topicId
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
                    detailBody: detailParts.joined(separator: "\n\n"),
                    sourceLabel: "SEC Form \(e.form) · 披露日 \(e.filedAt)",
                    edgarUrl: e.edgarUrl
                ))
            } else if !seenAccessions.contains(e.id) {
                let matchingFiling = standaloneFilingsByAcc[e.id]
                let headline = e.summary?.headline.trimmedNonEmpty ?? matchingFiling?.headline.trimmedNonEmpty
                guard let headline else { continue }

                seenAccessions.insert(e.id)
                let md = FinanceFormat.shortMonthDay(e.filedAt)
                let isMgmt = e.eventClass == "executive"
                let classWord = eventClassLabel(e.eventClass)
                let quarter = inferQuarterHeading(from: e.eventDate ?? e.filedAt)

                let detailBody: String
                if let view = e.summary?.analystView.trimmedNonEmpty {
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
                    detailBody: detailBody,
                    sourceLabel: "SEC \(e.form) · 披露日 \(e.filedAt)",
                    edgarUrl: e.edgarUrl ?? matchingFiling?.edgarUrl,
                    expectsLongReport: (matchingFiling?.expectsLongReport ?? false) || detailBody.count >= FilingDetailAPIResponse.longReportCharThreshold
                ))
            }
        }

        // 3. 兜底：若 /filings 中有带标题的非财报独立公告未出现在 /events 中，也纳入时间线
        for f in filings where !seenAccessions.contains(f.accessionNumber) {
            guard let headline = f.headline.trimmedNonEmpty else { continue }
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
            if lhs.kind == .earningsReport { return lhs.id > rhs.id }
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

    private static func buildFilingDetailBody(_ f: PublicFilingDigestDTO) -> String {
        var detailLines: [String] = []
        if let view = f.analystView.trimmedNonEmpty { detailLines.append(view) }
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
}
