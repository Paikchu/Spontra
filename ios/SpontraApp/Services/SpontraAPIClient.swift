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

    func searchCatalog(query: String, limit: Int = 20) async throws -> [CatalogSearchHitDTO] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let encoded = trimmed.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) else {
            return []
        }
        struct Wrapper: Decodable { let items: [CatalogSearchHitDTO] }
        let res: (value: Wrapper, data: Data) = try await request(
            "/api/business/v1/catalog/search?q=\(encoded)&limit=\(max(1, min(30, limit)))"
        )
        return res.value.items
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

    func fetchResearchPublications(
        skill: String? = nil,
        ticker: String? = nil,
        accessionNumber: String? = nil,
        limit: Int = 50
    ) async throws -> (value: ResearchPublicationsListResponseDTO, data: Data) {
        var items: [String] = ["limit=\(limit)"]
        if let skill, !skill.isEmpty { items.append("skill=\(skill)") }
        if let ticker, !ticker.isEmpty,
           let encoded = ticker.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) {
            items.append("ticker=\(encoded)")
        }
        if let accessionNumber, !accessionNumber.isEmpty,
           let encoded = accessionNumber.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) {
            items.append("accessionNumber=\(encoded)")
        }
        return try await request("/api/business/v2/research?\(items.joined(separator: "&"))")
    }

    func fetchResearchPublicationDetail(
        publicationId: String,
        version: Int? = nil
    ) async throws -> (value: ResearchPublicationDetailDTO, data: Data) {
        let encoded = publicationId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? publicationId
        var path = "/api/business/v2/research/\(encoded)"
        if let version, version > 0 {
            path += "?version=\(version)"
        }
        return try await request(path)
    }

    func fetchValuation(ticker: String, version: Int?) async throws -> ResearchPublicationDetailDTO {
        guard ticker.range(of: "^[A-Z][A-Z0-9.-]{0,11}$", options: .regularExpression) != nil else {
            throw SpontraAPIError.invalidURL
        }
        let path = "/api/business/v2/companies/\(ticker)/valuation"
        let query = version.map { "?version=\($0)" } ?? ""
        let response: (value: ResearchPublicationDetailDTO, data: Data) = try await request(path + query)
        return response.value
    }

    func fetchRevisions(ticker: String) async throws -> CompanyRevisionsResponse {
        let encoded = ticker.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? ticker
        return try await request("/api/business/v1/companies/\(encoded)/revision").value
    }

    func fetchMarketDaily(ticker: String) async throws -> (value: LiveMarketDailyDTO, data: Data) {
        let encoded = ticker.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? ticker
        let path = "/api/business/v1/companies/\(encoded)/market-daily"
        do {
            return try await request(path + "?range=2y")
        } catch SpontraAPIError.httpStatus(404) {
            // Older gateways reject the range parameter. Display only the history they provide.
            return try await request(path)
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
