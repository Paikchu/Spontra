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

    func fetchResearchList() async throws -> (value: PublicResearchListResponse, data: Data) {
        try await request("/api/business/v1/research")
    }

    func fetchMacroStage() async throws -> (value: MacroStageResponseDTO, data: Data) {
        try await request("/api/business/v1/macro/stage?lang=\(locale)")
    }

    func fetchMacroSeries(
        seriesId: String,
        range: MacroSeriesRange = .m3
    ) async throws -> (value: MacroSeriesDetailResponseDTO, data: Data) {
        let encodedId = seriesId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? seriesId
        return try await request("/api/business/v1/macro/series/\(encodedId)?range=\(range.rawValue)")
    }

    func fetchResearchDetail(
        reportId: String,
        version: String?
    ) async throws -> (value: PublicResearchDetailResponse, data: Data) {
        let encodedId = reportId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? reportId
        var path = "/api/business/v1/research/\(encodedId)"
        if let version, !version.isEmpty {
            path += "?version=\(version)"
        }
        return try await request(path)
    }

    func fetchRevisions(ticker: String) async throws -> CompanyRevisionsResponse {
        let encoded = ticker.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? ticker
        return try await request("/api/business/v1/companies/\(encoded)/revision").value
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

    func fetchMarketDaily(ticker: String) async throws -> (value: LiveMarketDailyDTO, data: Data) {
        let encoded = ticker.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? ticker
        return try await request("/api/business/v1/companies/\(encoded)/market-daily")
    }

    func businessDirectory(ticker: String) async throws -> BusinessDirectory {
        let key = "business_map_directory_\(ticker)"
        let cached = await diskCache.loadAsync(BusinessDirectory.self, forKey: key)
        do {
            let result: ConditionalFetchResult<BusinessDirectory> = try await requestConditional(
                companyPath(ticker, resource: "/business-map", includeLang: false),
                ifNoneMatch: cached?.meta.etag
            )
            switch result {
            case .modified(let directory, let data, let etag):
                diskCache.saveRaw(data, forKey: key, etag: etag, revision: directory.publicationVersion)
                return directory
            case .notModified(let etag):
                if let cached {
                    diskCache.touch(forKey: key, etag: etag)
                    return cached.value
                }
                throw SpontraAPIError.httpStatus(304)
            }
        } catch SpontraAPIError.httpStatus(404) {
            diskCache.remove(forKey: key)
            throw SpontraAPIError.httpStatus(404)
        } catch {
            if let cached { return cached.value }
            throw error
        }
    }

    func businessDocument(ticker: String, publication: String, documentId: String) async throws -> BusinessGuideDocument {
        let key = "business_map_\(ticker)_\(documentId)"
        if let cached = await diskCache.loadAsync(BusinessGuideDocument.self, forKey: key) {
            return cached.value
        }
        let (document, data): (BusinessGuideDocument, Data) = try await request(
            companyPath(ticker, resource: "/business-map/\(publication)/\(documentId)", includeLang: false)
        )
        diskCache.saveRaw(data, forKey: key)
        return document
    }

    func fetchBusinessMap(ticker: String) async throws -> CompanyBusinessMap? {
        let cacheKey = "company_\(ticker)_publication"
        let cached = await diskCache.loadAsync(BusinessMapPublication.self, forKey: cacheKey)
        if let cached, Date().timeIntervalSince(cached.meta.savedAt) < 300 {
            return cached.value.businessMap
        }
        do {
            let result: ConditionalFetchResult<BusinessMapPublication> = try await requestConditional(
                companyPath(ticker, resource: ""),
                ifNoneMatch: cached?.meta.etag
            )
            switch result {
            case .modified(let publication, let data, let etag):
                diskCache.saveRaw(data, forKey: cacheKey, etag: etag)
                return publication.businessMap
            case .notModified(let etag):
                diskCache.touch(forKey: cacheKey, etag: etag)
                if let cached {
                    return cached.value.businessMap
                }
                throw SpontraAPIError.httpStatus(304)
            }
        } catch {
            if let cached {
                return cached.value.businessMap
            }
            throw error
        }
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

    private func companyPath(
        _ ticker: String,
        resource: String,
        rev: String? = nil,
        cfg: String? = nil,
        includeLang: Bool = true
    ) -> String {
        let encoded = ticker.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? ticker
        var queryItems: [String] = []
        if includeLang {
            queryItems.append("lang=\(locale)")
        }
        if let rev, !rev.isEmpty,
           let encodedRev = rev.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) {
            queryItems.append("rev=\(encodedRev)")
        }
        if let cfg, !cfg.isEmpty,
           let encodedCfg = cfg.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) {
            queryItems.append("cfg=\(encodedCfg)")
        }
        let base = "/api/business/v1/companies/\(encoded)\(resource)"
        return queryItems.isEmpty ? base : "\(base)?\(queryItems.joined(separator: "&"))"
    }

    private func buildRequest(_ path: String, ifNoneMatch: String? = nil) throws -> URLRequest {
        guard let url = URL(string: baseURL + path) else {
            throw SpontraAPIError.invalidURL
        }
        var req = URLRequest(url: url)
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("SpontraIOS/1.0", forHTTPHeaderField: "User-Agent")
        if let ifNoneMatch, !ifNoneMatch.isEmpty {
            req.setValue(ifNoneMatch, forHTTPHeaderField: "If-None-Match")
        }
        return req
    }

    private func request<T: Decodable>(_ path: String) async throws -> (value: T, data: Data) {
        let req = try buildRequest(path)
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw SpontraAPIError.httpStatus(0)
        }
        guard (200...299).contains(http.statusCode) else {
            throw SpontraAPIError.httpStatus(http.statusCode)
        }
        do {
            return (try decoder.decode(T.self, from: data), data)
        } catch {
            throw SpontraAPIError.decodingFailed(error.localizedDescription)
        }
    }

    private func requestConditional<T: Decodable>(
        _ path: String,
        ifNoneMatch: String?
    ) async throws -> ConditionalFetchResult<T> {
        let req = try buildRequest(path, ifNoneMatch: ifNoneMatch)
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
}
