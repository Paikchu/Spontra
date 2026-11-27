import Foundation

enum SpontraAPIError: LocalizedError {
    case invalidURL
    case httpStatus(Int)
    case decodingFailed(String)

    var errorDescription: String? {
        switch self {
        case .invalidURL: "无效的请求地址"
        case .httpStatus(let code): "服务器返回状态码 \(code)"
        case .decodingFailed(let detail): "数据解析失败：\(detail)"
        }
    }
}

enum ConditionalFetchResult<T> {
    case modified(value: T, data: Data, etag: String?)
    case notModified(etag: String?)
}

extension ConditionalFetchResult: Sendable where T: Sendable {}

actor SpontraAPIClient {
    static let shared = SpontraAPIClient()

    #if DEBUG
    private let baseURL = ProcessInfo.processInfo.environment["SPONTRA_API_ORIGIN"] ?? "https://businessview.info"
    #else
    private let baseURL = "https://businessview.info"
    #endif
    private let readSchema = "artifact-i18n-v2-layers"
    private let locale = "zh-CN"

    private let session: URLSession
    private let decoder: JSONDecoder
    private let diskCache = LocalDiskCache.shared

    init() {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 20
        config.timeoutIntervalForResource = 30
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        self.session = URLSession(configuration: config)
        self.decoder = JSONDecoder()
    }

    func fetchHomeDigest(ifNoneMatch: String? = nil) async throws -> ConditionalFetchResult<HomeDigestResponse> {
        try await requestConditional("/api/business/v1/home?lang=\(locale)", ifNoneMatch: ifNoneMatch)
    }

    func fetchResearchList(ifNoneMatch: String? = nil) async throws -> ConditionalFetchResult<PublicResearchListResponse> {
        try await requestConditional("/api/business/v1/research", ifNoneMatch: ifNoneMatch)
    }

    func fetchResearchDetail(
        reportId: String,
        version: String?,
        ifNoneMatch: String? = nil
    ) async throws -> ConditionalFetchResult<PublicResearchDetailResponse> {
        let encodedId = reportId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? reportId
        var path = "/api/business/v1/research/\(encodedId)"
        if let version, !version.isEmpty {
            path += "?version=\(version)"
        }
        return try await requestConditional(path, ifNoneMatch: ifNoneMatch)
    }

    func fetchRevisions(ticker: String) async throws -> CompanyRevisionsResponse {
        let encoded = ticker.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? ticker
        let result: ConditionalFetchResult<CompanyRevisionsResponse> = try await requestConditional(
            "/api/business/v1/companies/\(encoded)/revision",
            ifNoneMatch: nil
        )
        switch result {
        case .modified(let value, _, _):
            return value
        case .notModified:
            throw SpontraAPIError.httpStatus(304)
        }
    }

    func fetchValuation(
        ticker: String,
        rev: String? = nil,
        cfg: String? = nil,
        ifNoneMatch: String? = nil
    ) async throws -> ConditionalFetchResult<ValuationAPIResponse> {
        try await requestConditional(
            companyPath(ticker, resource: "/valuation", rev: rev, cfg: cfg),
            ifNoneMatch: ifNoneMatch
        )
    }

    func fetchMarketDaily(
        ticker: String,
        ifNoneMatch: String? = nil
    ) async throws -> ConditionalFetchResult<LiveMarketDailyDTO> {
        let encoded = ticker.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? ticker
        return try await requestConditional("/api/business/v1/companies/\(encoded)/market-daily", ifNoneMatch: ifNoneMatch)
    }

    func fetchMarketYearRange(ticker: String) async -> MarketYearRangeDTO? {
        let symbol = ticker.replacingOccurrences(of: ".", with: "-")
        for host in ["query2.finance.yahoo.com", "query1.finance.yahoo.com"] {
            let url = URL(string: "https://\(host)/v8/finance/chart")!
                .appending(component: symbol)
                .appending(queryItems: [
                    URLQueryItem(name: "range", value: "5d"),
                    URLQueryItem(name: "interval", value: "1d")
                ])
            let response: MarketYearRangeResponse? = try? await request(
                url, userAgent: "Mozilla/5.0 (compatible; Spontra/1.0)"
            )
            if let range = response?.chart.result?.first?.meta, range.bounds != nil {
                return range
            }
            if Task.isCancelled { break }
        }
        return nil
    }

    private struct MarketYearRangeResponse: Decodable {
        struct Chart: Decodable {
            struct Result: Decodable { let meta: MarketYearRangeDTO }
            let result: [Result]?
        }
        let chart: Chart
    }

    func fetchBusinessMap(ticker: String) async throws -> CompanyBusinessMap? {
        let publication: BusinessMapPublication = try await fetchCachedCompanyResource(
            ticker: ticker,
            resource: "",
            cacheKey: "company_\(ticker)_publication"
        )
        return publication.businessMap
    }

    func fetchFilings(
        ticker: String,
        rev: String? = nil,
        cfg: String? = nil,
        ifNoneMatch: String? = nil
    ) async throws -> ConditionalFetchResult<FilingDigestsResponse> {
        try await requestConditional(
            companyPath(ticker, resource: "/filings", rev: rev, cfg: cfg),
            ifNoneMatch: ifNoneMatch
        )
    }

    func fetchFilingDetail(
        ticker: String,
        accession: String,
        rev: String? = nil,
        cfg: String? = nil,
        ifNoneMatch: String? = nil
    ) async throws -> ConditionalFetchResult<FilingDetailAPIResponse> {
        let encodedAccession = accession.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? accession
        return try await requestConditional(
            companyPath(ticker, resource: "/filings/\(encodedAccession)", rev: rev, cfg: cfg),
            ifNoneMatch: ifNoneMatch
        )
    }

    func fetchEvents(
        ticker: String,
        rev: String? = nil,
        cfg: String? = nil,
        ifNoneMatch: String? = nil
    ) async throws -> ConditionalFetchResult<EventsAPIResponse> {
        try await requestConditional(
            companyPath(ticker, resource: "/events", rev: rev, cfg: cfg),
            ifNoneMatch: ifNoneMatch
        )
    }

    func fetchCompanyFlow(ticker: String) async throws -> CompanyFlowAPIResponse {
        try await fetchCachedCompanyResource(
            ticker: ticker,
            resource: "",
            cacheKey: "company_\(ticker)_publication"
        )
    }

    func fetchCapitalStructure(ticker: String) async throws -> CapitalAPIResponse {
        try await fetchCachedCompanyResource(
            ticker: ticker,
            resource: "/capital",
            cacheKey: "company_\(ticker)_capital"
        )
    }

    /// Disk-backed conditional GET for company views (`businessMap`, `companyFlow`, `capital`).
    /// Reuses fresh local disk copy within 5 minutes and validates via `If-None-Match` afterwards.
    private func fetchCachedCompanyResource<T: Decodable>(
        ticker: String,
        resource: String,
        cacheKey: String
    ) async throws -> T {
        let cached = diskCache.load(T.self, forKey: cacheKey)
        if let cached, Date().timeIntervalSince(cached.meta.savedAt) < 300 {
            return cached.value
        }

        do {
            let result: ConditionalFetchResult<T> = try await requestConditional(
                companyPath(ticker, resource: resource),
                ifNoneMatch: cached?.meta.etag
            )
            switch result {
            case .modified(let value, let data, let etag):
                diskCache.saveRaw(data, forKey: cacheKey, etag: etag)
                return value
            case .notModified(let etag):
                diskCache.touch(forKey: cacheKey, etag: etag)
                if let cached {
                    return cached.value
                }
                throw SpontraAPIError.httpStatus(304)
            }
        } catch {
            if let cached {
                return cached.value
            }
            throw error
        }
    }

    private func companyPath(
        _ ticker: String,
        resource: String,
        rev: String? = nil,
        cfg: String? = nil
    ) -> String {
        let encoded = ticker.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? ticker
        var query = "schema=\(readSchema)&lang=\(locale)"
        if let rev, !rev.isEmpty,
           let encodedRev = rev.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) {
            query += "&rev=\(encodedRev)"
        }
        if let cfg, !cfg.isEmpty,
           let encodedCfg = cfg.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) {
            query += "&cfg=\(encodedCfg)"
        }
        return "/api/business/v1/companies/\(encoded)\(resource)?\(query)"
    }

    private func requestConditional<T: Decodable>(
        _ path: String,
        ifNoneMatch: String?
    ) async throws -> ConditionalFetchResult<T> {
        guard let url = URL(string: baseURL + path) else {
            throw SpontraAPIError.invalidURL
        }
        var req = URLRequest(url: url)
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("SpontraIOS/1.0", forHTTPHeaderField: "User-Agent")
        if let ifNoneMatch, !ifNoneMatch.isEmpty {
            req.setValue(ifNoneMatch, forHTTPHeaderField: "If-None-Match")
        }

        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw SpontraAPIError.httpStatus(0)
        }
        let responseETag = http.value(forHTTPHeaderField: "ETag")
        if http.statusCode == 304 {
            return .notModified(etag: responseETag ?? ifNoneMatch)
        }
        guard (200...299).contains(http.statusCode) else {
            throw SpontraAPIError.httpStatus(http.statusCode)
        }
        do {
            let value = try decoder.decode(T.self, from: data)
            return .modified(value: value, data: data, etag: responseETag)
        } catch {
            throw SpontraAPIError.decodingFailed(error.localizedDescription)
        }
    }

    private func request<T: Decodable>(_ url: URL, userAgent: String) async throws -> T {
        var req = URLRequest(url: url)
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue(userAgent, forHTTPHeaderField: "User-Agent")

        let (data, response) = try await session.data(for: req)
        if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
            throw SpontraAPIError.httpStatus(http.statusCode)
        }
        do {
            return try decoder.decode(T.self, from: data)
        } catch {
            throw SpontraAPIError.decodingFailed(error.localizedDescription)
        }
    }
}
