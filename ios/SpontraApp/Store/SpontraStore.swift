import Foundation
import Observation
import SwiftUI
import UIKit

enum WorkspaceDestination: String, Identifiable {
    case home
    case portfolio
    case company
    var id: String { rawValue }
}

enum CompanySubView: Hashable {
    case valuation
    case stream
    case businessMap
    case technical
}

struct SidebarCompanyItem: Identifiable, Hashable {
    let company: HomeCompanyDTO
    let isWatched: Bool
    let isHeld: Bool
    var isCoveredResearch: Bool = true

    var id: String { company.ticker }
}

enum SidebarCompanyList: String, CaseIterable {
    case holdings = "持仓"
    case watchlist = "自选"

    static func preferred(for items: [SidebarCompanyItem]) -> Self {
        items.contains(where: \.isHeld) ? .holdings : .watchlist
    }

    func rows(from items: [SidebarCompanyItem], positions: SidebarPositions) -> [SidebarCompanyItem] {
        switch self {
        case .holdings:
            // 用刻度实际显示的合并仓位排序。空头保留负号，长度按绝对值比较。
            func magnitude(_ item: SidebarCompanyItem) -> Double {
                guard let position = positions.byTicker[item.id.uppercased()] else { return -1 }
                return abs(position.weightPct)
            }
            return items.filter(\.isHeld).sorted {
                let left = magnitude($0)
                let right = magnitude($1)
                return left == right ? $0.id < $1.id : left > right
            }
        case .watchlist:
            return items.filter(\.isWatched)
        }
    }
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
    case manage, search, profile, login

    var id: Self { self }
}

enum HomeSheet: Identifiable {
    case scheduledTasks

    var id: Self { self }
}

enum CompanyFeed: String {
    case filings = "财报"
    case events = "事件"
}

enum FeedPhase {
    case loading, ready, failed
}

@Observable
@MainActor
final class SpontraStore {
    var activeDestination: WorkspaceDestination = .home
    var companySubView: CompanySubView = .stream
    var isMenuOpen: Bool = false
    var companyLookupSheet: CompanyLookupSheet?
    var showsAiConsentSheet: Bool = false
    @ObservationIgnored private var onAiConsentGranted: (() -> Void)?
    @ObservationIgnored private var onAiConsentDeclined: (() -> Void)?
    var colorSchemePreference: ColorSchemePreference = .system

    @discardableResult
    func requestAiConsentIfNeeded(
        onGranted: @escaping () -> Void,
        onDeclined: (() -> Void)? = nil
    ) -> Bool {
        if account.hasActiveAiConsent {
            onGranted()
            return true
        }
        onAiConsentGranted = onGranted
        onAiConsentDeclined = onDeclined
        showsAiConsentSheet = true
        return false
    }

    func completeAiConsentGrant() {
        let action = onAiConsentGranted
        onAiConsentGranted = nil
        onAiConsentDeclined = nil
        showsAiConsentSheet = false
        action?()
    }

    func cancelAiConsentPrompt() {
        let declined = onAiConsentDeclined
        onAiConsentGranted = nil
        onAiConsentDeclined = nil
        showsAiConsentSheet = false
        declined?()
    }
    var sidebarCompanyOrder: [String] = []
    var sidebarListSelection: SidebarCompanyList?

    let network = NetworkMonitor()
    var homeChatDraft = HomeChatDraft()
    var shouldFocusHomeComposer: Bool = false
    var activeToast: FeedbackToast?
    @ObservationIgnored var toastDismissTask: Task<Void, Never>?

    var companies: [HomeCompanyDTO] = []
    var selectedTicker: String = ""
    let account = SpontraAccount()
    private var pendingRemovals: [String: Int] = [:]
    @ObservationIgnored private var watchlistWrite: Task<Void, Never>?

    var watchlistTickers: [String] {
        Self.filterIndividualStockWatchlist(
            account.watchlist,
            coveredTickers: Set(companies.map { $0.ticker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() }),
            excludedPortfolioTickers: nonIndividualStockTickersInPortfolio
        ).filter { pendingRemovals[$0] != account.sessionGeneration }
    }

    static func filterIndividualStockWatchlist(
        _ raw: [String],
        coveredTickers: Set<String> = [],
        excludedPortfolioTickers: Set<String> = []
    ) -> [String] {
        var seen: Set<String> = []
        var filtered: [String] = []
        for entry in raw {
            let ticker = entry.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
            guard !ticker.isEmpty, !seen.contains(ticker) else { continue }
            if !coveredTickers.contains(ticker),
               excludedPortfolioTickers.contains(ticker) || isKnownETFTicker(ticker) {
                continue
            }
            seen.insert(ticker)
            filtered.append(ticker)
        }
        return filtered
    }

    static let portfolioCacheKey = "portfolio_dashboard_v1"
    static let agentStateCacheKey = "user_agent_state_v1"

    var agentItems: [UserThreadItemDTO] = [] {
        didSet {
            if agentItems.count > oldValue.count, !oldValue.isEmpty, agentItems.starts(with: oldValue) {
                agentTimeline = HomeChatTimeline(items: Array(agentItems.dropFirst(oldValue.count)), extending: agentTimeline)
                refreshUnread()
            } else if agentItems != oldValue { refreshAgentTimeline() }
        }
    }
    private(set) var agentTimeline = HomeChatTimeline(items: [])

    func refreshAgentTimeline() {
        agentTimeline = HomeChatTimeline(items: agentItems)
        refreshUnread()
    }
    var agentBriefings: [UserBriefingItemDTO] = [] {
        didSet { refreshUnread() }
    }
    private(set) var homeUnread = HomeUnread(briefings: [], items: [], firstRowIDs: [:])

    private func refreshUnread() {
        homeUnread = HomeUnread(briefings: agentBriefings, items: agentItems, firstRowIDs: agentTimeline.firstRowIDs)
    }

    var failedAutomaticReads: Set<String> = []
    var agentGuardrails: [UserRiskGuardrailDTO] = []
    var agentScheduledTasks: [UserScheduledTaskDTO]?
    var agentTaskSyncFailed = false
    var agentLastSeq: Int = 0
    var agentHasPortfolioAccess: Bool = false
    var isLoadingAgentState: Bool = false
    var isAgentStreaming: Bool = false
    private(set) var pendingResearchCount = 0
    private var pendingResearchProgress: UserAgentProgressDTO?
    @ObservationIgnored private var researchProgressExpiry: Task<Void, Never>?

    func updatePendingResearch(count: Int, progress: UserAgentProgressDTO? = nil) {
        researchProgressExpiry?.cancel()
        researchProgressExpiry = nil
        pendingResearchCount = max(0, count)
        pendingResearchProgress = count == 1 && progress?.phase.isResearch == true ? progress : nil
        guard count > 0 else { return }
        // 正常轮询间隔为 8 或 25 秒。长时间未收到新快照时撤下状态，不推测阶段。
        researchProgressExpiry = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: .seconds(30)) } catch { return }
            guard let self, !Task.isCancelled else { return }
            self.pendingResearchCount = 0
            self.pendingResearchProgress = nil
            self.researchProgressExpiry = nil
        }
    }

    var agentActivities: [UUID: AgentActivity] = [:]
    var agentActivity: AgentActivity? {
        if agentSendQueue.aborting != nil { return .stopping }
        if isAgentStreaming, let active = agentSendQueue.active {
            return agentActivities[active.token] ?? .sending
        }
        if let pendingResearchProgress { return .reported(pendingResearchProgress) }
        if pendingResearchCount > 0 { return .research(pendingResearchCount) }
        return isLoadingAgentState && agentItems.isEmpty ? .syncing : nil
    }
    var streamingBubbles: [UserAgentBubbleDTO] = []
    var streamingCards: [UserAgentCardDTO] = []
    var streamingClientMessageId: String?
    var agentError: String?
    var requestedConversationJump: ConversationJump?
    var briefingAnalysis: BriefingAnalysisRoute?
    var homeSheet: HomeSheet?
    var activeResearchPublicationId: String?
    var lastPrivateReport: (generation: Int, owner: String, report: PrivateResearchReport)?
    var privateResearch: PrivateResearchRoute?
    var archivedReportAlertMessage: String?
    var pendingOpenAccession: PendingFilingTarget?
    var guardrailCardDecisions: [String: String] = [:]
    var agentStreamTasks: [UUID: Task<Void, Never>] = [:]
    var activeAgentStreamTask: Task<Void, Never>? {
        agentSendQueue.active.flatMap { agentStreamTasks[$0.token] }
    }
    var unconfirmedStops: Set<String> = []
    var agentAbortTask: Task<Void, Never>?
    var agentSendQueue = AgentOutbox()
    var agentOutboxGeneration: Int?
    var agentOutbox: [AgentOutgoingMessage] {
        agentOutboxGeneration == account.sessionGeneration ? agentSendQueue.messages : []
    }
    var activeOperationId: String?
    var inFlightAgentSyncTask: Task<Void, Never>?
    var inFlightAgentSyncIncremental: Bool = true
    var agentSyncToken: UUID?
    var restoredAgentOutboxOwner: String?
    var briefingChanges = AgentBriefingChanges()
    var briefingWriter: Task<Void, Never>?

    var unreadAgentBriefings: [UserBriefingItemDTO] {
        agentBriefings.filter { $0.isUnread && $0.dismissedAt == nil }
    }

    var unreadConversationShortcut: HomeUnread.Shortcut? {
        homeUnread.shortcut
    }

    var portfolioDenied = false
    var accessRevision = 0
    var portfolioDashboard: PortfolioDashboardDTO?
    var isLoadingPortfolio: Bool = false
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

    var marketDailyByTicker: [String: LiveMarketDailyDTO] = [:]
    var marketDailyStatusByTicker: [String: FeedPhase] = [:]
    @ObservationIgnored var marketDailyTasks: [String: Task<Void, Never>] = [:]
    var streamBlocksByTicker: [String: [CompanyStreamBlock]] = [:]
    var filingDetailsByKey: [String: FilingDetailAPIResponse] = [:]

    var isBootstrapping: Bool = false
    var catalogPhase: FeedPhase?
    var catalogComplete = false
    @ObservationIgnored private var catalogTask: Task<Void, Never>?
    var phases: [String: [CompanyFeed: FeedPhase]] = [:]
    var filingsByTicker: [String: [PublicFilingDigestDTO]] = [:]
    var eventsByTicker: [String: [CompanyEventDTO]] = [:]
    var refreshingCompanyTickers: Set<String> = []
    @ObservationIgnored var companyBundleLoads: [String: Task<Void, Never>] = [:]
    var valuationRefreshID = UUID()

    private let themeKey = "spontra.ios.theme.v1"
    private var sidebarOrderKey: String? {
        normalizedAccountOwner.map { "spontra.ios.sidebarCompanyOrder.v2." + AgentOutbox.cacheKey(owner: $0) }
    }
    private let homeCacheKey = "home_zh-CN"
    let catalogRefreshTTL: TimeInterval = 5 * 60
    let marketDailyTTL: TimeInterval = 5 * 60
    let revisionCheckCooldown: TimeInterval = 60
    var lastRevisionCheckByTicker: [String: Date] = [:]

    let api = SpontraAPIClient.shared
    @ObservationIgnored var researchPages: [ResearchKey: ResearchPage] = [:]
    @ObservationIgnored var researchPageOrder: [ResearchKey] = []
    var researchCacheGeneration = 0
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
        hydrationTask = Task { [weak self] in await self?.hydrateFromDisk() }
        let initialTickers = selectedTicker.isEmpty ? watchlistTickers : watchlistTickers + [selectedTicker]
        if !initialTickers.isEmpty {
            TickerIconCache.shared.prefetch(tickers: initialTickers)
        }
        network.start { [weak self] in
            guard let self else { return }
            Task { await self.handleSceneDidBecomeActive() }
        }
    }

    func showToast(_ message: String, icon: String = "checkmark.circle.fill") {
        toastDismissTask?.cancel()
        let next = FeedbackToast(message: message, icon: icon)
        withAnimation(DesignTokens.Motion.snappySpring) {
            activeToast = next
        }
        toastDismissTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(2.1))
            guard let self, !Task.isCancelled, self.activeToast?.id == next.id else { return }
            withAnimation(.easeOut(duration: 0.22)) {
                self.activeToast = nil
            }
        }
    }

    func clearPublicDiskCache() async {
        researchPages.values.forEach { $0.cancel() }
        researchPages.removeAll()
        researchPageOrder.removeAll()
        await diskCache.clearAll()
        researchCacheGeneration += 1
        filingDetailsByKey.removeAll()
        lastRevisionCheckByTicker.removeAll()
        showToast("已清理本地研究与行情缓存")
        DesignTokens.notifySuccess()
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

    static func resolvedPositionTicker(_ pos: PortfolioPositionDTO) -> String {
        if pos.assetType.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "option",
           let underlying = pos.optionDetails?.underlyingTicker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased(),
           !underlying.isEmpty {
            return underlying
        }
        return pos.ticker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
    }

    static func signedWeightPct(for pos: PortfolioPositionDTO) -> Double {
        let magnitude = abs(pos.weightPct)
        let isShort = pos.quantity < 0 || pos.estimatedBaseMarketValue < 0 || pos.weightPct < 0
        return isShort ? -magnitude : magnitude
    }

    private static let knownETFTickers: Set<String> = [
        "QQQ", "QQQM", "DRAM", "SLV", "SGOV", "SHV", "BIL", "USFR", "BOXX",
        "SPY", "VOO", "IVV", "VTI", "VT", "VXUS", "IWM", "DIA",
        "SOXX", "SMH", "SMHX", "SOXL", "SOXS",
        "XLK", "XLF", "XLE", "XLV", "XLI", "XLY", "XLP", "XLU", "XLB", "XLRE", "XLC",
        "GLD", "GLDM", "IAU", "GDX", "SIVR", "USO", "UNG",
        "TLT", "IEF", "SHY", "AGG", "BND", "HYG", "LQD", "JNK",
        "IBIT", "FBTC", "GBTC", "ETHA",
        "ARKK", "ARKW", "ARKG",
        "TQQQ", "SQQQ", "QLD", "QID", "UPRO", "SPXU", "UVXY", "SVXY", "VXX",
        "SCHD", "JEPI", "JEPQ", "VUG", "VTV", "VGT",
        "KWEB", "FXI", "EEM", "EFA", "EWJ", "INDA", "MCHI",
        "NVDL", "NVDX", "TSLL", "CONL", "MSTU", "MSTX"
    ]

    private static let etfDescriptorPattern =
        #"(^|[\s(/\-,])(etf|etn|etp|exchange[\s-]+traded[\s-]+(?:fund|product|note)|index[\s-]+fund|mutual[\s-]+fund|closed[\s-]+end[\s-]+fund|ucits|ishares|spdr|proshares|direxion|roundhill|vaneck|wisdomtree|krane\s*shares|yieldmax)($|[\s)/\-,])|指数与\s*etf|\b(?:invesco|vanguard|schwab|fidelity|first\s+trust|global\s+x)\b.*\b(?:trust|fund|shares|etf)\b|\b(?:silver|gold|bitcoin|ether|ethereum|treasury\s+bond)\s+trust\b"#

    private static let cashLikeDescriptorPattern =
        #"(^|[\s(/\-,])(money\s+market|treasury\s+(?:bill|bond)|cash\s+equivalent)($|[\s)/\-,])|货币基金|现金等价"#

    static func isKnownETFTicker(_ ticker: String) -> Bool {
        let normalized = ticker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard !normalized.isEmpty else { return false }
        return knownETFTickers.contains(normalized)
    }

    static func isETFPosition(_ pos: PortfolioPositionDTO) -> Bool {
        if pos.assetType.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "etf" {
            return true
        }
        let ticker = resolvedPositionTicker(pos)
        if isKnownETFTicker(ticker) {
            return true
        }
        let descriptor = [pos.sector, pos.description].compactMap { $0 }.joined(separator: " ")
        guard !descriptor.isEmpty else { return false }
        return descriptor.range(
            of: etfDescriptorPattern,
            options: [.regularExpression, .caseInsensitive]
        ) != nil
    }

    static func nonIndividualStockTickers(in positions: [PortfolioPositionDTO]) -> Set<String> {
        var excluded: Set<String> = []
        for pos in positions {
            let ticker = resolvedPositionTicker(pos)
            guard !ticker.isEmpty else { continue }
            let normalizedAssetType = pos.assetType.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let descriptor = [pos.sector, pos.description].compactMap { $0 }.joined(separator: " ")
            let isCashLikeDescriptor = !descriptor.isEmpty && descriptor.range(
                of: cashLikeDescriptorPattern,
                options: [.regularExpression, .caseInsensitive]
            ) != nil
            if pos.cashEquivalent
                || isETFPosition(pos)
                || isCashLikeDescriptor
                || normalizedAssetType == "etf"
                || normalizedAssetType == "cash"
                || normalizedAssetType == "bond"
                || normalizedAssetType == "crypto" {
                excluded.insert(ticker)
            }
        }
        return excluded
    }

    static func isIndividualStockPosition(
        _ pos: PortfolioPositionDTO,
        excludedTickers: Set<String> = []
    ) -> Bool {
        let ticker = resolvedPositionTicker(pos)
        guard !ticker.isEmpty else { return false }
        guard !pos.cashEquivalent else { return false }
        guard abs(pos.quantity) > 1e-9 || abs(pos.estimatedBaseMarketValue) > 1e-6 else {
            return false
        }
        guard !excludedTickers.contains(ticker) else { return false }
        guard !isETFPosition(pos) else { return false }
        let descriptor = [pos.sector, pos.description].compactMap { $0 }.joined(separator: " ")
        if !descriptor.isEmpty,
           descriptor.range(
               of: cashLikeDescriptorPattern,
               options: [.regularExpression, .caseInsensitive]
           ) != nil {
            return false
        }
        let normalizedAssetType = pos.assetType.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return normalizedAssetType == "equity" || normalizedAssetType == "option"
    }

    var nonIndividualStockTickersInPortfolio: Set<String> {
        Self.nonIndividualStockTickers(in: displayPortfolioDashboard?.snapshot?.positions ?? [])
    }

    func isIndividualStockPosition(_ pos: PortfolioPositionDTO) -> Bool {
        Self.isIndividualStockPosition(pos, excludedTickers: nonIndividualStockTickersInPortfolio)
    }

    func isExcludedFromStockLists(_ ticker: String) -> Bool {
        let normalized = ticker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard !normalized.isEmpty else { return true }
        if isCoveredCompany(normalized) { return false }
        if nonIndividualStockTickersInPortfolio.contains(normalized) { return true }
        return Self.isKnownETFTicker(normalized)
    }

    var portfolioEquityTickers: [String] {
        let positions = displayPortfolioDashboard?.snapshot?.positions ?? []
        let excluded = Self.nonIndividualStockTickers(in: positions)
        var totalsByTicker: [String: Double] = [:]
        for pos in positions where Self.isIndividualStockPosition(pos, excludedTickers: excluded) {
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

    var portfolioWeightByTicker: [String: Double] {
        let positions = displayPortfolioDashboard?.snapshot?.positions ?? []
        let excluded = Self.nonIndividualStockTickers(in: positions)
        var weights: [String: Double] = [:]
        for pos in positions where Self.isIndividualStockPosition(pos, excludedTickers: excluded) {
            let ticker = Self.resolvedPositionTicker(pos)
            weights[ticker, default: 0] += Self.signedWeightPct(for: pos)
        }
        return weights
    }

    var sidebarCompanies: [SidebarCompanyItem] {
        let companyMap = Dictionary(
            uniqueKeysWithValues: companies.map { ($0.ticker.uppercased(), $0) }
        )
        let positions = displayPortfolioDashboard?.snapshot?.positions ?? []
        let excluded = Self.nonIndividualStockTickers(in: positions)
        let heldLegsByTicker = Dictionary(
            grouping: positions.filter { Self.isIndividualStockPosition($0, excludedTickers: excluded) }
        ) {
            Self.resolvedPositionTicker($0)
        }

        func synthesizedItem(for ticker: String, isWatched: Bool, isHeld: Bool) -> SidebarCompanyItem? {
            guard !isExcludedFromStockLists(ticker) else { return nil }
            let legs = heldLegsByTicker[ticker] ?? []
            if let covered = companyMap[ticker] {
                return SidebarCompanyItem(
                    company: covered,
                    isWatched: isWatched,
                    isHeld: isHeld,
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
                    ?? HomeCompanyDTO.fallbackDisplayName(for: ticker)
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
                    isCoveredResearch: false
                )
            }
            if isWatched {
                let meta = account.profile?.watchlistItems?.first(where: { $0.ticker.uppercased() == ticker })
                if meta?.isEtf == true { return nil }
                let fallbackName = HomeCompanyDTO.fallbackDisplayName(for: ticker)
                let dto = HomeCompanyDTO(
                    ticker: ticker,
                    name: meta?.displayName ?? fallbackName ?? ticker,
                    nameZh: fallbackName,
                    aliases: nil,
                    latestPeriod: nil,
                    revenue: nil
                )
                return SidebarCompanyItem(
                    company: dto,
                    isWatched: true,
                    isHeld: isHeld,
                    isCoveredResearch: meta?.coverageTier == "full_research"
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

    func moveWatchedCompany(_ ticker: String, onto target: String) {
        var ordered = sidebarCompanies.filter(\.isWatched).map { $0.id.uppercased() }
        guard ticker != target, let source = ordered.firstIndex(of: ticker),
              let destination = ordered.firstIndex(of: target) else { return }
        ordered.remove(at: source)
        ordered.insert(ticker, at: destination)
        let visibleSet = Set(ordered)
        let trailingUnseen = sidebarCompanyOrder.filter { !visibleSet.contains($0) }
        sidebarCompanyOrder = ordered + trailingUnseen
        if let sidebarOrderKey {
            UserDefaults.standard.set(sidebarCompanyOrder, forKey: sidebarOrderKey)
        }
        DesignTokens.selectionTick()
    }

    var currentStreamBlocks: [CompanyStreamBlock] {
        streamBlocksByTicker[selectedTicker] ?? []
    }

    func watchlistActionLabel(ticker: String, name: String) -> String {
        isWatched(ticker) ? "将\(name)移出自选" : "将\(name)加入自选"
    }

    func isWatched(_ ticker: String) -> Bool {
        let normalized = ticker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard !normalized.isEmpty else { return false }
        return watchlistTickers.contains(normalized)
    }

    private func loadLocalPreferences() {
        if let rawTheme = UserDefaults.standard.string(forKey: themeKey),
           let pref = ColorSchemePreference(rawValue: rawTheme) {
            colorSchemePreference = pref
        }
        UserDefaults.standard.removeObject(forKey: "spontra.ios.sidebarCompanyOrder.v1")
        loadSidebarOrder()
    }

    func loadSidebarOrder() {
        sidebarCompanyOrder = []
        if let sidebarOrderKey, let savedOrder = UserDefaults.standard.stringArray(forKey: sidebarOrderKey) {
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
            case "technical":
                activeDestination = .company
                companySubView = .technical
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
        if account.isSignedIn, args.contains("-openMenu") {
            isMenuOpen = true
        }
        if let idx = args.firstIndex(of: "-portfolioPreview"), idx + 1 < args.count {
            debugPortfolioDashboard = PortfolioPreviewFixtures.dashboard(named: args[idx + 1])
            if SpontraAccount.isAgentPreview && args[idx + 1] == "limits" {
                agentGuardrails = PortfolioPreviewFixtures.positionLimits
            }
        }
    }
    #endif

    func resetWatchlistWrites() {
        watchlistWrite?.cancel()
        watchlistWrite = nil
        pendingRemovals.removeAll()
    }

    func presentLogin() {
        guard !account.isSignedIn else { return }
        if activeDestination == .home {
            // 首页已经是登录引导，收起遮挡它的抽屉或弹层即可。
            companyLookupSheet = nil
            isMenuOpen = false
        } else {
            companyLookupSheet = .login
        }
    }

    func toggleWatchlist(_ ticker: String) {
        setWatched(!isWatched(ticker), ticker: ticker)
    }

    func setWatched(_ adding: Bool, ticker: String) {
        let normalized = ticker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard !normalized.isEmpty, isWatched(normalized) != adding else { return }
        if adding && isExcludedFromStockLists(normalized) {
            return
        }
        guard account.isSignedIn else {
            presentLogin()
            return
        }
        let revealWatchlist = adding && companyLookupSheet == .manage
        let generation = account.sessionGeneration
        guard pendingRemovals[normalized] != generation else { return }
        if !adding {
            pendingRemovals[normalized] = generation
            DesignTokens.lightImpact()
        }
        // The server returns a full watchlist snapshot. Serialize writes while hiding pending removals immediately.
        let previous = watchlistWrite
        watchlistWrite = Task { [weak self] in
            await previous?.value
            guard let self, !Task.isCancelled, generation == self.account.sessionGeneration else { return }
            let saved = await self.account.setWatched(adding, ticker: normalized)
            guard generation == self.account.sessionGeneration else { return }
            self.pendingRemovals[normalized] = nil
            if !saved {
                if self.companyLookupSheet == nil {
                    self.showToast(self.account.error ?? "自选股更新失败，请重试", icon: "exclamationmark.circle")
                }
                return
            }
            if revealWatchlist && self.isWatched(normalized) { self.sidebarListSelection = .watchlist }
            if adding { DesignTokens.lightImpact() }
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
        let keepTechnical = activeDestination == .company && companySubView == .technical
        selectedTicker = ticker
        companySubView = keepTechnical ? .technical : .stream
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

    func filingsCacheKey(_ ticker: String) -> String { "company_\(ticker)_filings_v4" }
    func eventsCacheKey(_ ticker: String) -> String { "company_\(ticker)_events_v2" }
    func marketDailyCacheKey(_ ticker: String) -> String { "company_\(ticker)_market_daily_2y" }
    func filingDetailCacheKey(_ ticker: String, _ accession: String) -> String { "filing_detail_v2_\(ticker)_\(accession)" }

    func sortedCompanies(_ raw: [HomeCompanyDTO]) -> [HomeCompanyDTO] {
        let watched = Set(watchlistTickers)
        return raw.sorted { lhs, rhs in
            let lWatched = watched.contains(lhs.ticker.uppercased())
            let rWatched = watched.contains(rhs.ticker.uppercased())
            if lWatched != rWatched { return lWatched }
            return lhs.ticker < rhs.ticker
        }
    }

    @ObservationIgnored var hydrationTask: Task<Void, Never>?

    func loadPrivateCache<T: Decodable & Sendable>(_ type: T.Type, forKey key: String) async -> (value: T, meta: DiskCacheMeta)? {
        let generation = account.sessionGeneration
        guard let cached = await privateCache.loadAsync(type, forKey: key),
              generation == account.sessionGeneration else { return nil }
        let cachedOwner = cached.meta.owner?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard let currentOwner = normalizedAccountOwner else { return nil }
        guard cachedOwner == currentOwner else {
            privateCache.remove(forKey: key)
            return nil
        }
        return cached
    }

    private func hydrateFromDisk() async {
        defer { hydrationTask = nil }
        let generation = account.sessionGeneration
        let revision = accessRevision
        let cacheGeneration = researchCacheGeneration
        if let cachedHome = await diskCache.loadAsync(HomeDigestResponse.self, forKey: homeCacheKey),
           cacheGeneration == researchCacheGeneration, companies.isEmpty {
            companies = sortedCompanies(cachedHome.value.companies)
            catalogComplete = cachedHome.value.status != "partial"
            catalogPhase = .ready
        }
        guard generation == account.sessionGeneration, revision == accessRevision else { return }
        if !account.isSignedIn {
            resetAgentOutbox()
            privateCache.remove(forKey: Self.portfolioCacheKey)
            privateCache.remove(forKey: Self.agentStateCacheKey)
        } else {
            portfolioDenied = storedPortfolioDenial
            if !portfolioDenied, let cachedPortfolio = await loadPrivateCache(PortfolioDashboardDTO.self, forKey: Self.portfolioCacheKey),
               generation == account.sessionGeneration, revision == accessRevision, portfolioDashboard == nil {
                portfolioDashboard = cachedPortfolio.value
                portfolioLoadedAt = cachedPortfolio.meta.savedAt
                portfolioETag = cachedPortfolio.meta.etag
                let hasServerSyncError = !(cachedPortfolio.value.cache?.lastSyncError?
                    .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
                portfolioSyncFailed = hasServerSyncError
                let tickers = cachedPortfolio.value.snapshot?.positions.map(Self.resolvedPositionTicker) ?? []
                if !tickers.isEmpty {
                    TickerIconCache.shared.prefetch(tickers: tickers)
                }
            }
            guard generation == account.sessionGeneration, revision == accessRevision else { return }
            if let cachedAgent = await loadPrivateCache(UserAgentStateResponseDTO.self, forKey: Self.agentStateCacheKey),
               generation == account.sessionGeneration, revision == accessRevision, agentItems.isEmpty,
               let owner = normalizedAccountOwner, cachedAgent.meta.owner == owner {
                agentItems = cachedAgent.value.items.filter { !$0.itemId.hasPrefix("pending_") }
                // 早期缓存未保存 eventKey，仍可根据关联的单独断连卡片识别旧简报。
                let hiddenIDs = Set(agentItems.filter(\.isBrokerDisconnectionNotice).map(\.itemId))
                agentBriefings = cachedAgent.value.briefings.filter {
                    !$0.isBrokerDisconnectionNotice && !hiddenIDs.contains($0.conversationItemId ?? "")
                }
                agentGuardrails = cachedAgent.value.guardrails
                agentScheduledTasks = cachedAgent.value.currentTasks
                // 兼容早期缓存将服务端最新序号当作已同步进度的情况。
                agentLastSeq = min(cachedAgent.value.lastSeq, agentItems.last?.seq ?? 0)
                agentHasPortfolioAccess = cachedAgent.value.hasPortfolioAccess
                if !agentHasPortfolioAccess && agentItems.contains(where: { $0.itemId.hasPrefix("news_") }) {
                    portfolioDenied = true
                }
            }
            guard generation == account.sessionGeneration, revision == accessRevision else { return }
            restoreAgentOutbox()
            if portfolioDenied { revokePortfolioAccess() }
            restoredAgentOutboxOwner = normalizedAccountOwner
        }
        if activeDestination == .company,
           selectedTicker.isEmpty
           || isExcludedFromStockLists(selectedTicker)
           || (!isCoveredCompany(selectedTicker)
               && !sidebarCompanies.contains(where: { $0.company.ticker.caseInsensitiveCompare(selectedTicker) == .orderedSame })),
           let fallback = sidebarCompanies.first?.company.ticker ?? companies.first?.ticker {
            selectedTicker = fallback
        }
        if !selectedTicker.isEmpty {
            hydrateCompanyFromDisk(ticker: selectedTicker)
        }
        let diskTickers = companies.map(\.ticker) + sidebarCompanies.map(\.company.ticker)
        if !diskTickers.isEmpty {
            TickerIconCache.shared.prefetch(tickers: diskTickers)
        }
    }

    func hydrateCompanyFromDisk(ticker: String) {
        var streamHydrated = false
        if filingsByTicker[ticker] == nil,
           let cachedFilings = diskCache.load(FilingDigestsResponse.self, forKey: filingsCacheKey(ticker)),
           cachedFilings.value.status == "ready", let filings = cachedFilings.value.filings {
            filingsByTicker[ticker] = filings.filings
            if phases[ticker]?[.filings] == nil {
                phases[ticker, default: [:]][.filings] = .ready
            }
            streamHydrated = true
        }
        if eventsByTicker[ticker] == nil,
           let cachedEvents = diskCache.load(EventsAPIResponse.self, forKey: eventsCacheKey(ticker)),
           cachedEvents.value.status == "ready", let events = cachedEvents.value.events {
            eventsByTicker[ticker] = events.events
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
           cachedDaily.value.isValid(for: upper) {
            marketDailyByTicker[upper] = cachedDaily.value
            marketDailyStatusByTicker[upper] = .ready
        }
    }

    func loadCatalog(force: Bool = false) async {
        await hydrationTask?.value
        if let catalogTask { await catalogTask.value; return }
        let task = Task { @MainActor in
            defer { catalogTask = nil }
            let meta = await diskCache.metaAsync(forKey: homeCacheKey)
            if !force, catalogPhase == .ready, !companies.isEmpty, let meta,
               Date().timeIntervalSince(meta.savedAt) < catalogRefreshTTL { return }
            catalogPhase = .loading
            do {
                switch try await api.fetchHomeDigest(ifNoneMatch: companies.isEmpty ? nil : meta?.etag) {
                case .modified(let home, let data, let etag):
                    companies = sortedCompanies(home.companies)
                    catalogComplete = home.status != "partial"
                    diskCache.saveRaw(data, forKey: homeCacheKey, etag: etag)
                    if activeDestination == .company,
                       selectedTicker.isEmpty
                       || isExcludedFromStockLists(selectedTicker)
                       || (!isCoveredCompany(selectedTicker)
                           && !sidebarCompanies.contains(where: { $0.company.ticker.caseInsensitiveCompare(selectedTicker) == .orderedSame })),
                       let fallback = sidebarCompanies.first?.company.ticker ?? companies.first?.ticker {
                        selectedTicker = fallback
                    }
                    let allTickers = companies.map(\.ticker) + sidebarCompanies.map(\.company.ticker)
                    if !allTickers.isEmpty {
                        TickerIconCache.shared.prefetch(tickers: allTickers)
                    }
                case .notModified(let etag):
                    diskCache.touch(forKey: homeCacheKey, etag: etag)
                }
                catalogPhase = .ready
            } catch {
                catalogPhase = .failed
            }
        }
        catalogTask = task
        await task.value
    }

    func bootstrap() async {
        guard !isBootstrapping else { return }
        isBootstrapping = true
        defer { isBootstrapping = false }
        await loadCatalog()

        if activeDestination == .company, !selectedTicker.isEmpty {
            if isCoveredCompany(selectedTicker) {
                await loadCompanyBundle(ticker: selectedTicker, force: false)
            } else {
                await loadMarketDaily(ticker: selectedTicker, force: false)
            }
        } else if activeDestination == .portfolio {
            await loadPortfolio(force: false)
        }
        if account.isSignedIn, !isPortfolioPreviewActive, activeDestination != .portfolio {
            Task { await loadPortfolio(force: false) }
        }
        if account.isSignedIn {
            Task { await loadAgentState(incremental: false) }
        }
    }

}
