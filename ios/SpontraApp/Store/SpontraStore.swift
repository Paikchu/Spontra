import Foundation
import Observation
import SwiftUI
import UIKit

enum WorkspaceDestination: String, CaseIterable, Identifiable {
    case macro      // 侧边栏固定项：宏观
    case industry   // 侧边栏固定项：行业
    case company    // 侧边栏自选公司
    var id: String { rawValue }
}

enum CompanyStatement: String, CaseIterable {
    case profit, cash, balance

    var label: String {
        switch self {
        case .profit: "利润表"
        case .cash: "现金流"
        case .balance: "资产负债表"
        }
    }
}

enum StatementComparison: Int, CaseIterable {
    case yearOverYear = 4
    case quarterOverQuarter = 1

    var label: String {
        switch self {
        case .yearOverYear: "同比"
        case .quarterOverQuarter: "环比"
        }
    }
}

enum CompanySubView: CaseIterable, Identifiable, Hashable {
    case valuation  // 公司估值
    case stream     // 公司动态（财报 + 管理层动态）
    case businessMap
    case statements

    var id: Self { self }

    var label: String {
        switch self {
        case .valuation: "估值"
        case .stream: "动态"
        case .businessMap: "业务地图"
        case .statements: "财务报表"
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
    case manage, search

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
    var activeDestination: WorkspaceDestination = .company
    var companySubView: CompanySubView = .valuation
    var companyStatement: CompanyStatement = .profit
    var statementComparison: StatementComparison?
    var isMenuOpen: Bool = false
    var companyLookupSheet: CompanyLookupSheet?
    var colorSchemePreference: ColorSchemePreference = .system

    // MARK: 公司目录 & 本地自选（UserDefaults）
    var companies: [HomeCompanyDTO] = []
    var selectedTicker: String = "CRWV"
    var watchlistTickers: [String] = []

    // MARK: 宏观 / 行业研报
    var researchReports: [PublicReportSummaryDTO] = []
    var researchDetails: [String: PublicReportDetailDTO] = [:]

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
    private let homeCacheKey = "home_zh-CN"
    private let researchListCacheKey = "research_list"
    private let catalogRefreshTTL: TimeInterval = 5 * 60
    private let marketDailyTTL: TimeInterval = 5 * 60
    private let revisionCheckCooldown: TimeInterval = 60
    private var lastRevisionCheckByTicker: [String: Date] = [:]

    private let api = SpontraAPIClient.shared
    private let diskCache = LocalDiskCache.shared

    init() {
        loadLocalPreferences()
        applyLaunchArgumentsIfPresent()
        hydrateFromDisk()
        TickerIconCache.shared.prefetch(tickers: watchlistTickers + [selectedTicker])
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

    // MARK: 本地自选读写

    private func loadLocalPreferences() {
        if let saved = UserDefaults.standard.stringArray(forKey: watchlistKey) {
            watchlistTickers = saved
        } else {
            watchlistTickers = ["CRWV", "NVDA", "MSFT", "GOOGL"]
            UserDefaults.standard.set(watchlistTickers, forKey: watchlistKey)
        }
        if let rawTheme = UserDefaults.standard.string(forKey: themeKey),
           let pref = ColorSchemePreference(rawValue: rawTheme) {
            colorSchemePreference = pref
        }
    }

    private func applyLaunchArgumentsIfPresent() {
        let args = ProcessInfo.processInfo.arguments
        if let idx = args.firstIndex(of: "-tab"), idx + 1 < args.count {
            switch args[idx + 1] {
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
    }

    func toggleWatchlist(_ ticker: String) {
        if let idx = watchlistTickers.firstIndex(of: ticker) {
            watchlistTickers.remove(at: idx)
        } else {
            watchlistTickers.insert(ticker, at: 0)
            TickerIconCache.shared.prefetch(tickers: [ticker])
        }
        UserDefaults.standard.set(watchlistTickers, forKey: watchlistKey)
        DesignTokens.lightImpact()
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

    func selectDestination(_ destination: WorkspaceDestination) {
        activeDestination = destination
        withAnimation(DesignTokens.Motion.transitionSpring) {
            isMenuOpen = false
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
    private func filingsCacheKey(_ ticker: String) -> String { "company_\(ticker)_filings" }
    private func eventsCacheKey(_ ticker: String) -> String { "company_\(ticker)_events" }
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
            if !companies.contains(where: { $0.ticker == selectedTicker }),
               let fallback = companies.first?.ticker {
                selectedTicker = fallback
            }
        }
        if let cachedResearch = diskCache.load(PublicResearchListResponse.self, forKey: researchListCacheKey) {
            researchReports = cachedResearch.value.reports
        }
        hydrateCompanyFromDisk(ticker: selectedTicker)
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
                streamBlocksByTicker[ticker] = Self.buildStreamBlocks(filings: filings, events: events)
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
                    if !companies.contains(where: { $0.ticker == selectedTicker }),
                       let fallback = companies.first?.ticker {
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

        TickerIconCache.shared.prefetch(tickers: watchlistTickers + [selectedTicker])
        await loadCompanyBundle(ticker: selectedTicker, force: false)
    }

    func refreshAll() async {
        isLoadingResearch = true
        defer { isLoadingResearch = false }

        let homeETag = diskCache.meta(forKey: homeCacheKey)?.etag
        let researchETag = diskCache.meta(forKey: researchListCacheKey)?.etag

        async let homeTask = try? api.fetchHomeDigest(ifNoneMatch: homeETag)
        async let researchTask = try? api.fetchResearchList(ifNoneMatch: researchETag)
        async let companyTask: Void = loadCompanyBundle(ticker: selectedTicker, force: true)

        let (homeRes, researchRes, _) = await (homeTask, researchTask, companyTask)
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

    func refreshCompany(ticker: String) {
        guard refreshingCompanyTickers.insert(ticker).inserted else { return }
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
                    filings: filingsByTicker[ticker] ?? [], events: eventsByTicker[ticker] ?? []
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

    // MARK: 将 /filings 与 /events 合并为网页同款时间线（仅财报与业绩 8-K 归入财季框，其余按时间倒序独立排列）

    private struct RawStreamEntry {
        let item: CompanyStreamItem
        var isPeriodicReport: Bool { item.kind == .periodicReport }
        let periodEnd: String?
        let explicitQuarterHeading: String?
    }

    private static func buildStreamBlocks(
        filings: [PublicFilingDigestDTO],
        events: [CompanyEventDTO]
    ) -> [CompanyStreamBlock] {
        let periodicFilings = filings.filter { $0.periodEnd != nil && !($0.periodEnd?.isEmpty ?? true) }
        var nonPeriodicByAcc: [String: PublicFilingDigestDTO] = [:]
        for f in filings where f.periodEnd == nil || f.periodEnd?.isEmpty == true {
            nonPeriodicByAcc[f.accessionNumber] = f
        }

        let reportPeriodEnds = periodicFilings.compactMap(\.periodEnd)
        let anchorPeriodEnd = reportPeriodEnds.max()

        // 预先收集所有业绩公告的披露日，用于 releasedPeriod 去重判断（对齐 Web event-noise.ts）
        let earningsReleaseDates: [(id: String, date: String)] = events.compactMap { e in
            guard isEarningsRelease(e) else { return nil }
            return (e.id, e.filedAt)
        }

        var entries: [RawStreamEntry] = []
        var seenAccessions = Set<String>()

        // 1. 定期财报（10-Q / 10-K / 20-F / 40-F）
        for f in periodicFilings.prefix(40) {
            seenAccessions.insert(f.accessionNumber)
            let periodEnd = f.periodEnd!
            let headline = trimmedNonEmpty(f.headline) ?? "\(f.form) 申报文件"
            let dateStr = f.date ?? f.filingDate
            let md = FinanceFormat.shortMonthDay(dateStr)
            let quarter = trimmedNonEmpty(f.periodLabel) ?? inferQuarterHeading(from: periodEnd)
            let periodEndLabel = FinanceFormat.dotDate(periodEnd)
            let metaParts = [md, "财报", f.periodLabel, f.form].compactMap { $0 }.filter { !$0.isEmpty }
            let detailBody = buildFilingDetailBody(f)

            let item = CompanyStreamItem(
                id: "filing-\(f.accessionNumber)",
                kind: .periodicReport,
                accessionNumber: f.accessionNumber,
                category: .reports,
                iconName: "doc.text",
                isNegativeSignal: false,
                title: headline,
                metaLine: metaParts.joined(separator: " · "),
                sortDate: dateStr,
                quarterHeading: quarter,
                periodEndLabel: periodEndLabel,
                detailBody: detailBody,
                sourceLabel: "SEC \(f.form) · 披露日 \(dateStr)",
                edgarUrl: f.edgarUrl,
                expectsLongReport: f.expectsLongReport || detailBody.count >= FilingDetailAPIResponse.longReportCharThreshold
            )
            entries.append(RawStreamEntry(
                item: item,
                periodEnd: periodEnd,
                explicitQuarterHeading: quarter
            ))
        }

        // 2. 事件（8-K 业绩公告 / 重大公告 / Form 4 内部人交易）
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

                let item = CompanyStreamItem(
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
                )
                entries.append(RawStreamEntry(
                    item: item,
                    periodEnd: nil,
                    explicitQuarterHeading: nil
                ))
            } else if !seenAccessions.contains(e.id) {
                let matchingFiling = nonPeriodicByAcc[e.id]
                let earnings = isEarningsRelease(e)
                let headline = trimmedNonEmpty(e.summary?.headline)
                    ?? trimmedNonEmpty(matchingFiling?.headline)
                    ?? (earnings ? "\(e.form) 业绩公告" : nil)
                guard let headline else { continue }

                seenAccessions.insert(e.id)
                let md = FinanceFormat.shortMonthDay(e.filedAt)
                // 对齐 Web event-noise.ts：仅 executive 与 insider 归入管理层动态，其余归入财报/公告
                let isMgmt = e.eventClass == "executive"
                let classWord = eventClassLabel(e.eventClass)
                let matchedPeriod = earnings
                    ? releasedPeriod(
                        filed: e.filedAt,
                        eventId: e.id,
                        reportPeriodEnds: reportPeriodEnds,
                        anchor: anchorPeriodEnd,
                        earningsReleaseDates: earningsReleaseDates
                    )
                    : nil
                let quarter = matchedPeriod.map(inferQuarterHeading(from:))
                    ?? inferQuarterHeading(from: e.eventDate ?? e.filedAt)
                let periodEndLabel = matchedPeriod.map(FinanceFormat.dotDate)
                    ?? FinanceFormat.dotDate(e.eventDate ?? e.filedAt)

                let detailBody: String
                if let view = trimmedNonEmpty(e.summary?.analystView) {
                    detailBody = view
                } else if let matchingFiling {
                    detailBody = buildFilingDetailBody(matchingFiling)
                } else {
                    detailBody = headline
                }

                let item = CompanyStreamItem(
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
                )
                entries.append(RawStreamEntry(
                    item: item,
                    periodEnd: matchedPeriod,
                    explicitQuarterHeading: nil
                ))
            }
        }

        // 3. 兜底：若 /filings 中有带标题的非定期报告未出现在 /events 中，也纳入时间线
        for f in filings where !seenAccessions.contains(f.accessionNumber) {
            guard let headline = trimmedNonEmpty(f.headline) else { continue }
            seenAccessions.insert(f.accessionNumber)
            let dateStr = f.date ?? f.filingDate
            let md = FinanceFormat.shortMonthDay(dateStr)
            let detailBody = buildFilingDetailBody(f)
            let item = CompanyStreamItem(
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
            )
            entries.append(RawStreamEntry(
                item: item,
                periodEnd: nil,
                explicitQuarterHeading: nil
            ))
        }

        // 4. 按披露日期倒序排列（同日定期财报优先），对齐 Web streamBlocks()：
        //    仅同一财季的定期财报与业绩 8-K 合并进财季框，其余条目保持在各自披露日期位置
        let sorted = entries.sorted { lhs, rhs in
            if lhs.item.sortDate != rhs.item.sortDate {
                return lhs.item.sortDate > rhs.item.sortDate
            }
            if lhs.isPeriodicReport != rhs.isPeriodicReport {
                return lhs.isPeriodicReport
            }
            return lhs.item.id < rhs.item.id
        }

        var blocks: [CompanyStreamBlock] = []
        var quarterIndices: [(periodEnd: String, blockIndex: Int)] = []

        let purchasesByDay = Dictionary(grouping: sorted.map(\.item).filter { $0.kind == .insiderPurchase }) {
            String($0.sortDate.prefix(10))
        }
        for entry in sorted {
            if entry.item.kind == .insiderPurchase {
                let day = String(entry.item.sortDate.prefix(10))
                if let trades = purchasesByDay[day], trades.count > 1 {
                    if trades.first?.id == entry.item.id {
                        blocks.append(.insiderDay(day, trades))
                    }
                    continue
                }
            }
            guard let periodEnd = entry.periodEnd else {
                blocks.append(.standalone(entry.item))
                continue
            }

            if let match = quarterIndices.first(where: { sameQuarter($0.periodEnd, periodEnd) }),
               case .quarter(let id, let existingHeading, let existingPeriodLabel, var existingItems) = blocks[match.blockIndex] {
                existingItems.append(entry.item)
                let resolvedHeading = entry.explicitQuarterHeading ?? existingHeading
                blocks[match.blockIndex] = .quarter(
                    id: id,
                    quarterHeading: resolvedHeading,
                    periodEndLabel: existingPeriodLabel,
                    items: existingItems
                )
            } else {
                let heading = entry.explicitQuarterHeading ?? inferQuarterHeading(from: periodEnd)
                let periodLabel = FinanceFormat.dotDate(periodEnd)
                let blockIndex = blocks.count
                blocks.append(.quarter(
                    id: "quarter-\(periodEnd)",
                    quarterHeading: heading,
                    periodEndLabel: periodLabel,
                    items: [entry.item]
                ))
                quarterIndices.append((periodEnd, blockIndex))
            }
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
            detailLines.append("该份 SEC \(f.form) 文件已收录，完整原始文本可通过 EDGAR 链接核验。")
        }
        return detailLines.joined(separator: "\n\n")
    }

    private static func isEarningsRelease(_ e: CompanyEventDTO) -> Bool {
        guard e.eventClass == "earnings" else { return false }
        return (e.items ?? []).contains("2.02") || !e.form.hasPrefix("8-K")
    }

    /// 对齐 Web event-noise.ts 的 releasedPeriod()：业绩 8-K 归属到披露日之前最近结束的财季
    private static func releasedPeriod(
        filed: String,
        eventId: String,
        reportPeriodEnds: [String],
        anchor: String?,
        earningsReleaseDates: [(id: String, date: String)]
    ) -> String? {
        var ends = reportPeriodEnds.filter { $0 < filed }
        if let anchor {
            var step = 0
            while let candidate = addMonths(anchor, months: 3 * step), candidate >= filed, step > -400 {
                step -= 1
            }
            while let candidate = addMonths(anchor, months: 3 * (step + 1)), candidate < filed, step < 400 {
                step += 1
            }
            if let candidate = addMonths(anchor, months: 3 * step), candidate < filed {
                ends.append(candidate)
            }
        }
        guard let quarter = ends.max() else { return nil }
        let hasEarlierRelease = earningsReleaseDates.contains { other in
            other.id != eventId && other.date > quarter && other.date < filed
        }
        return hasEarlierRelease ? nil : quarter
    }

    private static func sameQuarter(_ a: String, _ b: String) -> Bool {
        guard let dateA = parseISODate(a), let dateB = parseISODate(b) else {
            return a == b
        }
        return abs(dateA.timeIntervalSince(dateB)) <= 10 * 86_400
    }

    private static func addMonths(_ iso: String, months: Int) -> String? {
        let parts = iso.prefix(10).split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: 0) ?? .gmt
        guard let base = cal.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])),
              let rangeBase = cal.range(of: .day, in: .month, for: base),
              let shiftedFirst = cal.date(byAdding: .month, value: months, to: cal.date(from: DateComponents(year: parts[0], month: parts[1], day: 1))!),
              let rangeTarget = cal.range(of: .day, in: .month, for: shiftedFirst) else {
            return nil
        }
        let targetComps = cal.dateComponents([.year, .month], from: shiftedFirst)
        let isLastDay = parts[2] == rangeBase.count
        let targetDay = isLastDay ? rangeTarget.count : min(parts[2], rangeTarget.count)
        guard let y = targetComps.year, let m = targetComps.month else { return nil }
        return String(format: "%04d-%02d-%02d", y, m, targetDay)
    }

    private static func parseISODate(_ iso: String) -> Date? {
        let parts = iso.prefix(10).split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: 0) ?? .gmt
        return cal.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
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
