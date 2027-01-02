import AuthenticationServices
import CryptoKit
import Foundation
import Security
import UIKit

enum AiConsentDisclosure {
    static let currentVersion = "2027-01-02-v1"
    static let defaultRequiredMessage = "请先在「设置 → AI 数据共享」中阅读并同意第三方 AI 数据共享说明后再使用此功能。"
    static let privacyPolicyURL = URL(string: "https://businessview.info/spontra-ios/")!
}

struct UserAiConsentDTO: Codable, Equatable, Sendable {
    let granted: Bool
    let active: Bool
    let disclosureVersion: String?
    let requiredDisclosureVersion: String
    let grantedAt: String?
    let revokedAt: String?
    let updatedAt: String?
}

struct SpontraProfile: Codable, Equatable, Sendable {
    let email: String
    let displayName: String
    let watchlist: [String]
    var watchlistItems: [WatchlistItemDetailDTO]? = nil
    var investmentProfile: UserInvestmentProfileDTO? = nil
    var reportingPolicy: DerivedReportingPolicyDTO? = nil
    var aiConsent: UserAiConsentDTO? = nil

    var hasActiveAiConsent: Bool {
        aiConsent?.active == true
    }

    var investmentStyleText: String {
        guard let profile = investmentProfile else { return "" }
        // 空字符串表示本人主动清空。仅将已确认的旧版资料转为可编辑的文字。
        if let text = profile.decisionFramework.styleText { return text }
        guard profile.onboardingStatus == "completed", let policy = reportingPolicy else { return "" }
        let horizons = ["short_days_weeks": "数天到数周", "swing_weeks_months": "数周到数月",
                        "medium_1_3y": "1 到 3 年", "long_3y_plus": "3 年以上"]
        let risks = ["conservative": "保守", "moderate": "均衡", "aggressive": "进取"]
        var parts = ["我偏好\(policy.styleLabelZh)"]
        if let horizon = horizons[profile.holdingHorizon] { parts.append("通常持有\(horizon)") }
        if let risk = risks[profile.riskTolerance] { parts.append("风险偏好为\(risk)") }
        if let value = profile.maxDrawdownPct { parts.append("可接受的最大回撤是 \(value.formatted())%") }
        if let value = profile.decisionFramework.hurdleRatePct { parts.append("最低回报要求为 \(value.formatted())%") }
        if let value = profile.decisionFramework.marginOfSafetyPct { parts.append("希望保留 \(value.formatted())% 的安全边际") }
        return parts.joined(separator: "，") + "。"
    }

    var name: String {
        displayName.isEmpty ? String(email.prefix(while: { $0 != "@" })) : displayName
    }
}

enum ProfileLoginError: LocalizedError {
    case invalidResponse
    case invalidCallback
    case startFailed
    case accountNotAllowed
    case authUnavailable
    case expired
    case forbidden
    case aiConsentRequired(String)
    case invalidReply
    case http(Int)
    case serverMessage(Int, String)
    case decodingFailed(context: String, detail: String)
    case keychain

    var errorDescription: String? {
        switch self {
        case .invalidResponse: "无法读取账号服务的响应。"
        case .invalidCallback: "登录未完成"
        case .startFailed: "无法打开登录页面"
        case .accountNotAllowed: "当前账号未授权"
        case .authUnavailable: "登录服务未配置"
        case .expired: "登录已失效"
        case .forbidden: "当前账号无权访问此持仓数据。"
        case .aiConsentRequired(let detail): detail
        case .invalidReply: "引用的消息已失效。"
        case .http(let code): "账号服务暂时无法完成请求（\(code)）。"
        case .serverMessage(let code, let detail): "\(detail)（\(code)）"
        case .decodingFailed(let context, let detail): "\(context)解析失败：\(detail)"
        case .keychain: "无法在此设备上保存登录状态。"
        }
    }
}

private struct OAuthTokenResponse: Decodable {
    let accessToken: String
    let refreshToken: String?
    let expiresIn: TimeInterval
}

struct ProfileSession: Codable, Sendable {
    let clientId: String?
    let accessToken: String
    let refreshToken: String?
    let expiresAt: Date

    init(clientId: String? = nil, accessToken: String, refreshToken: String?, expiresAt: Date) {
        self.clientId = clientId
        self.accessToken = accessToken
        self.refreshToken = refreshToken
        self.expiresAt = expiresAt
    }
}

enum PortfolioFetchResult: Sendable {
    case modified(dashboard: PortfolioDashboardDTO, rawData: Data, etag: String?, serverRefreshing: Bool)
    case notModified(etag: String?, serverRefreshing: Bool)
}

@MainActor
final class SpontraProfileClient: NSObject, ASWebAuthenticationPresentationContextProviding {
    private static let agentCapabilities = "macro_signal,private_research,companion_v1,a2ui_v1,a2ui_charts_v1,a2ui_compose_v1,progress_v1"
    nonisolated static let callbackScheme = "com.spontra.ios"
    nonisolated static let defaultOrigin = URL(string: "https://account.businessview.info")!
    private static let origin: URL = {
        #if DEBUG
        if let raw = ProcessInfo.processInfo.environment["SPONTRA_PROFILE_ORIGIN"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !raw.isEmpty,
           let parsed = URL(string: raw),
           let host = parsed.host,
           !host.isEmpty {
            return parsed
        }
        #endif
        return defaultOrigin
    }()
    private static let profilePath = "/api/profile/v1"
    nonisolated private static let authPath = "/api/auth"

    private let http = URLSession(configuration: .ephemeral)
    private var browserSession: ASWebAuthenticationSession?

    nonisolated static func base64URL(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    nonisolated static func generateCodeVerifier() throws -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
            throw ProfileLoginError.startFailed
        }
        return base64URL(Data(bytes))
    }

    nonisolated static func codeChallenge(for verifier: String) -> String {
        base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))
    }

    nonisolated static func googleSignInURL(origin: URL, state: String, codeChallenge: String) throws -> URL {
        let start = URL(string: "\(authPath)/google/start", relativeTo: origin)!.absoluteURL
        guard var components = URLComponents(url: start, resolvingAgainstBaseURL: false) else {
            throw ProfileLoginError.invalidResponse
        }
        components.queryItems = [
            .init(name: "client", value: "ios"),
            .init(name: "state", value: state),
            .init(name: "code_challenge", value: codeChallenge),
            .init(name: "code_challenge_method", value: "S256"),
        ]
        guard let url = components.url else { throw ProfileLoginError.invalidResponse }
        return url
    }

    nonisolated static func parseCallback(_ callback: URL, expectedState: String) throws -> String {
        let parameters = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
        guard callback.scheme == callbackScheme,
              (callback.host ?? "").isEmpty,
              callback.path == "/oauth/callback",
              parameters.first(where: { $0.name == "state" })?.value == expectedState else {
            throw ProfileLoginError.invalidCallback
        }
        if let errorCode = parameters.first(where: { $0.name == "error" })?.value {
            switch errorCode {
            case "account_not_allowed":
                throw ProfileLoginError.accountNotAllowed
            case "auth_unavailable":
                throw ProfileLoginError.authUnavailable
            case "cancelled", "access_denied":
                throw ASWebAuthenticationSessionError(.canceledLogin)
            default:
                throw ProfileLoginError.invalidCallback
            }
        }
        guard let code = parameters.first(where: { $0.name == "code" })?.value, !code.isEmpty else {
            throw ProfileLoginError.invalidCallback
        }
        return code
    }

    func signIn(with provider: SpontraAuthProvider = .google) async throws -> ProfileSession {
        switch provider {
        case .google:
            let verifier = try Self.generateCodeVerifier()
            let state = UUID().uuidString
            let challenge = Self.codeChallenge(for: verifier)
            let url = try Self.googleSignInURL(origin: Self.origin, state: state, codeChallenge: challenge)
            let callback = try await openAuthentication(url)
            let code = try Self.parseCallback(callback, expectedState: state)
            return try await exchangeToken(payload: [
                "grantType": "authorization_code",
                "code": code,
                "codeVerifier": verifier,
            ])
        }
    }

    func refresh(_ session: ProfileSession) async throws -> ProfileSession {
        guard let refreshToken = session.refreshToken, !refreshToken.isEmpty else {
            throw ProfileLoginError.expired
        }
        return try await exchangeToken(
            payload: [
                "grantType": "refresh_token",
                "refreshToken": refreshToken,
            ],
            isRefresh: true
        )
    }

    func signOut(session: ProfileSession) async {
        let endpoint = URL(string: "\(Self.authPath)/logout", relativeTo: Self.origin)!.absoluteURL
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.setValue("Bearer \(session.accessToken)", forHTTPHeaderField: "Authorization")
        if let refreshToken = session.refreshToken, !refreshToken.isEmpty {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try? JSONEncoder().encode(["refreshToken": refreshToken])
        }
        _ = try? await response(to: request, timeout: 10)
    }

    func profile(session: ProfileSession, method: String = "GET", ticker: String? = nil, displayName: String? = nil) async throws -> SpontraProfile {
        var endpoint = URL(string: Self.profilePath, relativeTo: Self.origin)!.absoluteURL
        if let ticker {
            endpoint.append(path: "watchlist")
            endpoint.append(path: ticker)
        }
        var request = URLRequest(url: endpoint)
        request.httpMethod = method
        request.setValue("Bearer \(session.accessToken)", forHTTPHeaderField: "Authorization")
        if let displayName {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(["displayName": displayName])
        }
        let (data, status) = try await response(to: request)
        if status == 401 || status == 403 { throw ProfileLoginError.expired }
        guard status == 200 else { throw ProfileLoginError.http(status) }
        return try JSONDecoder().decode(SpontraProfile.self, from: data)
    }

    func fetchPortfolio(
        session: ProfileSession,
        diagnosisId: String? = nil,
        refresh: Bool = false,
        ifNoneMatch: String? = nil
    ) async throws -> PortfolioFetchResult {
        var endpoint = URL(string: "\(Self.profilePath)/portfolio", relativeTo: Self.origin)!.absoluteURL
        var queryItems: [URLQueryItem] = []
        if let diagnosisId, !diagnosisId.isEmpty {
            queryItems.append(.init(name: "diagnosisId", value: diagnosisId))
        }
        if refresh {
            queryItems.append(.init(name: "refresh", value: "1"))
        }
        if !queryItems.isEmpty {
            var comps = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)!
            comps.queryItems = queryItems
            if let withQuery = comps.url { endpoint = withQuery }
        }
        var request = URLRequest(url: endpoint)
        request.httpMethod = "GET"
        request.setValue("Bearer \(session.accessToken)", forHTTPHeaderField: "Authorization")
        if !refresh, let ifNoneMatch, !ifNoneMatch.isEmpty {
            request.setValue(ifNoneMatch, forHTTPHeaderField: "If-None-Match")
        }
        let (data, http) = try await responseWithHTTP(to: request, timeout: 25)
        let status = http.statusCode
        let responseETag = http.value(forHTTPHeaderField: "ETag")
        let headerRefreshing = http.value(forHTTPHeaderField: "X-Portfolio-Refreshing") == "1"
        if status == 304 {
            return .notModified(etag: responseETag ?? ifNoneMatch, serverRefreshing: headerRefreshing)
        }
        if status == 401 { throw ProfileLoginError.expired }
        if status == 403 { throw ProfileLoginError.forbidden }
        guard status == 200 else {
            if let detail = Self.extractServerError(from: data) {
                throw ProfileLoginError.serverMessage(status, detail)
            }
            throw ProfileLoginError.http(status)
        }
        let dashboard = try Self.decodeJSON(PortfolioDashboardDTO.self, from: data, context: "持仓数据")
        return .modified(
            dashboard: dashboard,
            rawData: data,
            etag: responseETag,
            serverRefreshing: headerRefreshing || (dashboard.cache?.refreshing ?? false)
        )
    }

    func diagnosePortfolio(session: ProfileSession) async throws -> PortfolioDiagnoseResponseDTO {
        try await authenticatedJSON(
            session: session,
            method: "POST",
            subpath: "portfolio/diagnose",
            timeout: 75,
            decodeContext: "持仓诊断数据"
        )
    }

    func fetchPrivateResearch(session: ProfileSession, id: String) async throws -> PrivateResearchReport {
        guard id.range(of: "^pr_[a-f0-9]{32}$", options: .regularExpression) != nil else {
            throw ProfileLoginError.invalidResponse
        }
        let report: PrivateResearchReport = try await authenticatedJSON(
            session: session, subpath: "agent/research", pathComponents: [id],
            reload: true, decodeContext: "私有研究报告"
        )
        guard report.id == id else { throw ProfileLoginError.invalidResponse }
        return report
    }

    func updateAiConsent(
        session: ProfileSession,
        granted: Bool,
        disclosureVersion: String? = nil
    ) async throws -> SpontraProfile {
        struct Patch: Encodable {
            let granted: Bool
            let disclosureVersion: String?
        }
        return try await authenticatedJSON(
            session: session,
            method: "PATCH",
            subpath: "ai-consent",
            body: Patch(granted: granted, disclosureVersion: disclosureVersion),
            timeout: 15,
            decodeContext: "AI 数据共享授权"
        )
    }

    func updateInvestmentProfile(
        session: ProfileSession,
        patch: InvestmentProfilePatchDTO
    ) async throws -> SpontraProfile {
        let updated: SpontraProfile = try await authenticatedJSON(
            session: session,
            method: "PATCH",
            subpath: "investment-profile",
            body: patch,
            timeout: 15,
            decodeContext: "投资风格"
        )
        guard updated.investmentProfile?.decisionFramework.styleText == patch.decisionFramework.styleText else {
            throw ProfileLoginError.invalidResponse
        }
        return updated
    }

    func fetchAgentState(
        session: ProfileSession,
        afterSeq: Int = 0,
        beforeSeq: Int? = nil,
        limit: Int = 60,
        threadItemId: String? = nil
    ) async throws -> UserAgentStateResponseDTO {
        var items: [URLQueryItem] = [.init(name: "limit", value: String(limit))]
        if let threadItemId {
            items.append(.init(name: "threadItemId", value: threadItemId))
        } else if let beforeSeq, beforeSeq > 0 {
            items.append(.init(name: "beforeSeq", value: String(beforeSeq)))
        } else if afterSeq > 0 {
            items.append(.init(name: "afterSeq", value: String(afterSeq)))
        }
        return try await authenticatedJSON(
            session: session,
            subpath: "agent/state",
            queryItems: items,
            reload: threadItemId != nil,
            timeout: 25,
            decodeContext: "智能体状态数据"
        )
    }

    func updateMacroPush(
        session: ProfileSession,
        installationId: String,
        deviceToken: String?,
        topics: [PushTopic]
    ) async throws -> MacroPushReceipt {
        struct Registration: Encodable {
            let installationId: String
            let deviceToken: String
            let topics: [PushTopic]
            let clientBuild = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
            #if DEBUG
            let environment = "sandbox"
            #else
            let environment = "production"
            #endif
        }
        guard (deviceToken == nil) == topics.isEmpty else { throw ProfileLoginError.invalidResponse }
        let body: any Encodable
        if let deviceToken {
            body = Registration(installationId: installationId, deviceToken: deviceToken, topics: topics)
        } else {
            body = ["installationId": installationId]
        }
        return try await authenticatedJSON(
            session: session, method: deviceToken == nil ? "DELETE" : "PUT",
            subpath: "agent/macro-push", body: body, timeout: 12,
            decodeContext: "通知设置"
        )
    }

    func streamAgentMessage(
        session: ProfileSession,
        message: UserChatMessageRequest
    ) -> AsyncThrowingStream<UserAgentSseEventDTO, Error> {
        let endpoint = URL(string: "\(Self.profilePath)/agent/messages", relativeTo: Self.origin)!.absoluteURL
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.setValue("Bearer \(session.accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        request.setValue(Self.agentCapabilities, forHTTPHeaderField: "X-Spontra-Agent-Capabilities")
        request.timeoutInterval = 180
        request.httpBody = try? JSONEncoder().encode(message)

        let urlSession = self.http
        let finalRequest = request

        return AsyncThrowingStream { continuation in
            let task = Task.detached(priority: .userInitiated) {
                do {
                    let (bytes, response) = try await urlSession.bytes(for: finalRequest)
                    guard let http = response as? HTTPURLResponse else {
                        throw ProfileLoginError.invalidResponse
                    }
                    if http.statusCode == 401 { throw ProfileLoginError.expired }
                    if http.statusCode == 403 {
                        var errBytes = Data()
                        for try await byte in bytes {
                            errBytes.append(byte)
                            if errBytes.count >= 4096 { break }
                        }
                        if Self.isAiConsentRequired(from: errBytes) {
                            throw ProfileLoginError.aiConsentRequired(
                                Self.extractServerError(from: errBytes) ?? AiConsentDisclosure.defaultRequiredMessage
                            )
                        }
                        throw ProfileLoginError.forbidden
                    }
                    guard http.statusCode == 200 else {
                        var errBytes = Data()
                        for try await byte in bytes {
                            errBytes.append(byte)
                            if errBytes.count >= 4096 { break }
                        }
                        throw Self.messageError(status: http.statusCode, data: errBytes)
                    }

                    let carriageReturn = UInt8(ascii: "\r")
                    let lineFeed = UInt8(ascii: "\n")
                    let dataPrefix = "data:"
                    var lineBuffer = Data()
                    var dataLines: [String] = []

                    func emitBufferedEvent() {
                        guard !dataLines.isEmpty else { return }
                        let joined = dataLines.joined(separator: "\n")
                        dataLines.removeAll(keepingCapacity: true)
                        if let jsonData = joined.data(using: .utf8),
                           let event = try? UserAgentSseEventDTO.decode(from: jsonData, expectedOperationId: message.clientMessageId) {
                            continuation.yield(event)
                        }
                    }

                    func consumeEventStreamLine(_ raw: Data) {
                        var trimmed = raw
                        if trimmed.last == carriageReturn {
                            trimmed.removeLast()
                        }
                        if trimmed.isEmpty {
                            emitBufferedEvent()
                            return
                        }
                        guard let line = String(data: trimmed, encoding: .utf8) else { return }
                        if line.hasPrefix(dataPrefix) {
                            let payload = String(line.dropFirst(dataPrefix.count)).trimmingCharacters(in: .whitespaces)
                            if !payload.isEmpty && payload != "[DONE]" {
                                dataLines.append(payload)
                            }
                        }
                    }

                    for try await byte in bytes {
                        if Task.isCancelled { break }
                        if byte == lineFeed {
                            consumeEventStreamLine(lineBuffer)
                            lineBuffer.removeAll(keepingCapacity: true)
                        } else {
                            lineBuffer.append(byte)
                        }
                    }
                    if !lineBuffer.isEmpty {
                        consumeEventStreamLine(lineBuffer)
                    }
                    emitBufferedEvent()
                    continuation.finish()
                } catch is CancellationError {
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in
                task.cancel()
            }
        }
    }

    func abortAgentTurn(session: ProfileSession, operationId: String) async throws -> Bool {
        struct Result: Decodable {
            let aborted: Bool
            let operationId: String?
        }
        let result: Result = try await authenticatedJSON(
            session: session, method: "POST", subpath: "agent/abort",
            body: ["operationId": operationId], timeout: 10, decodeContext: "停止生成"
        )
        return result.aborted && result.operationId == operationId
    }

    func markAgentBriefingRead(session: ProfileSession, briefingId: String) async throws -> UserAgentBriefingsResponseDTO {
        try await authenticatedJSON(
            session: session,
            method: "PATCH",
            subpath: "agent/briefings",
            pathComponents: [briefingId],
            body: ["read": true],
            timeout: 15,
            decodeContext: "消息已读状态"
        )
    }

    func upsertAgentGuardrail(
        session: ProfileSession,
        input: UserRiskGuardrailInputDTO
    ) async throws -> UserAgentGuardrailsResponseDTO {
        try await authenticatedJSON(
            session: session,
            method: "PUT",
            subpath: "agent/guardrails",
            body: input,
            timeout: 20,
            decodeContext: "风控红线数据"
        )
    }

    func simulateAgentRebalance(
        session: ProfileSession,
        actions: [RebalanceActionInputDTO]
    ) async throws -> RebalanceSimulationResultDTO {
        struct Body: Encodable { let actions: [RebalanceActionInputDTO] }
        return try await authenticatedJSON(
            session: session,
            method: "POST",
            subpath: "agent/simulate",
            body: Body(actions: actions),
            timeout: 25,
            decodeContext: "调仓推演数据"
        )
    }

    private func authenticatedJSON<T: Decodable>(
        session: ProfileSession,
        method: String = "GET",
        subpath: String,
        pathComponents: [String] = [],
        queryItems: [URLQueryItem] = [],
        body: (any Encodable)? = nil,
        reload: Bool = false,
        timeout: TimeInterval = 20,
        decodeContext: String
    ) async throws -> T {
        var endpoint = URL(string: "\(Self.profilePath)/\(subpath)", relativeTo: Self.origin)!.absoluteURL
        for component in pathComponents {
            endpoint.append(path: component)
        }
        if !queryItems.isEmpty, var comps = URLComponents(url: endpoint, resolvingAgainstBaseURL: false) {
            comps.queryItems = queryItems
            if let withQuery = comps.url { endpoint = withQuery }
        }
        var request = URLRequest(url: endpoint)
        if reload {
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        }
        request.httpMethod = method
        request.setValue("Bearer \(session.accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue(Self.agentCapabilities, forHTTPHeaderField: "X-Spontra-Agent-Capabilities")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        let (data, status) = try await response(to: request, timeout: timeout)
        if status == 401 { throw ProfileLoginError.expired }
        if status == 403 {
            if Self.isAiConsentRequired(from: data) {
                throw ProfileLoginError.aiConsentRequired(
                    Self.extractServerError(from: data) ?? AiConsentDisclosure.defaultRequiredMessage
                )
            }
            throw ProfileLoginError.forbidden
        }
        guard status == 200 else {
            if let detail = Self.extractServerError(from: data) {
                throw ProfileLoginError.serverMessage(status, detail)
            }
            throw ProfileLoginError.http(status)
        }
        return try Self.decodeJSON(T.self, from: data, context: decodeContext)
    }

    nonisolated static func isAiConsentRequired(from data: Data) -> Bool {
        struct ErrorCode: Decodable { let code: String? }
        return (try? JSONDecoder().decode(ErrorCode.self, from: data).code) == "ai_consent_required"
    }

    nonisolated static func messageError(status: Int, data: Data) -> ProfileLoginError {
        struct ErrorCode: Decodable { let code: String }
        if status == 403, isAiConsentRequired(from: data) {
            return .aiConsentRequired(extractServerError(from: data) ?? AiConsentDisclosure.defaultRequiredMessage)
        }
        if status == 400, (try? JSONDecoder().decode(ErrorCode.self, from: data).code) == "invalid_reply" {
            return .invalidReply
        }
        if let detail = extractServerError(from: data) { return .serverMessage(status, detail) }
        return .http(status)
    }

    nonisolated private static func extractServerError(from data: Data) -> String? {
        struct ErrorEnvelope: Decodable {
            let error: String?
        }
        guard let msg = try? JSONDecoder().decode(ErrorEnvelope.self, from: data).error?
            .trimmingCharacters(in: .whitespacesAndNewlines),
              !msg.isEmpty else {
            return nil
        }
        return msg
    }

    private static func decodeJSON<T: Decodable>(_ type: T.Type, from data: Data, context: String) throws -> T {
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch let error as DecodingError {
            throw ProfileLoginError.decodingFailed(context: context, detail: describeDecodingError(error))
        } catch {
            throw ProfileLoginError.decodingFailed(context: context, detail: error.localizedDescription)
        }
    }

    private static func describeDecodingError(_ error: DecodingError) -> String {
        let formatPath: ([CodingKey]) -> String = { keys in
            keys.isEmpty ? "root" : keys.map { $0.intValue.map { "[\($0)]" } ?? $0.stringValue }.joined(separator: ".")
        }
        switch error {
        case .keyNotFound(let key, let ctx):
            return "缺少字段 \(formatPath(ctx.codingPath + [key]))"
        case .typeMismatch(_, let ctx):
            return "字段类型不匹配 \(formatPath(ctx.codingPath))"
        case .valueNotFound(_, let ctx):
            return "字段值为空 \(formatPath(ctx.codingPath))"
        case .dataCorrupted(let ctx):
            return "格式异常 \(formatPath(ctx.codingPath))"
        @unknown default:
            return error.localizedDescription
        }
    }

    private func exchangeToken(payload: [String: String], isRefresh: Bool = false) async throws -> ProfileSession {
        let endpoint = URL(string: "\(Self.authPath)/token", relativeTo: Self.origin)!.absoluteURL
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(payload)

        let (data, status) = try await response(to: request)
        if status == 503 {
            throw ProfileLoginError.authUnavailable
        }
        if isRefresh, status == 400 || status == 401 || status == 403 {
            throw ProfileLoginError.expired
        }
        if status == 403 {
            if Self.extractServerError(from: data) == "account_not_allowed" {
                throw ProfileLoginError.accountNotAllowed
            }
            throw ProfileLoginError.expired
        }
        guard status == 200 else { throw ProfileLoginError.http(status) }
        let reply = try JSONDecoder().decode(OAuthTokenResponse.self, from: data)
        return ProfileSession(
            clientId: nil,
            accessToken: reply.accessToken,
            refreshToken: reply.refreshToken,
            expiresAt: Date().addingTimeInterval(reply.expiresIn)
        )
    }

    private func response(to original: URLRequest, timeout: TimeInterval = 15) async throws -> (Data, Int) {
        let (data, http) = try await responseWithHTTP(to: original, timeout: timeout)
        return (data, http.statusCode)
    }

    private func responseWithHTTP(to original: URLRequest, timeout: TimeInterval = 15) async throws -> (Data, HTTPURLResponse) {
        var request = original
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.timeoutInterval = timeout
        let (data, response) = try await http.data(for: request)
        guard let http = response as? HTTPURLResponse, http.url?.host == request.url?.host else {
            throw ProfileLoginError.invalidResponse
        }
        return (data, http)
    }

    private func openAuthentication(_ url: URL) async throws -> URL {
        defer { browserSession = nil }
        return try await withCheckedThrowingContinuation { continuation in
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: Self.callbackScheme) { callback, error in
                if let callback { continuation.resume(returning: callback) }
                else { continuation.resume(throwing: error ?? ProfileLoginError.invalidCallback) }
            }
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = false
            browserSession = session
            if !session.start() { continuation.resume(throwing: ProfileLoginError.startFailed) }
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return scenes.first(where: { $0.activationState == .foregroundActive })?.keyWindow
            ?? scenes.compactMap(\.keyWindow).first ?? ASPresentationAnchor()
    }
}

enum ProfileKeychain {
    private static let service = "com.spontra.ios.account"
    private static let sessionAccount = "oauth-session"
    private static let profileAccount = "cached-profile"

    private static func selector(account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }

    static func read() -> ProfileSession? {
        readValue(ProfileSession.self, account: sessionAccount)
    }

    static func save(_ session: ProfileSession) throws {
        try saveValue(session, account: sessionAccount)
    }

    static func readProfile() -> SpontraProfile? {
        readValue(SpontraProfile.self, account: profileAccount)
    }

    static func saveProfile(_ profile: SpontraProfile) throws {
        try saveValue(profile, account: profileAccount)
    }

    static func clear() throws {
        try deleteValue(account: sessionAccount)
        try deleteValue(account: profileAccount)
    }

    private static func readValue<T: Decodable>(_ type: T.Type, account: String) -> T? {
        var query = selector(account: account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &value) == errSecSuccess, let data = value as? Data else {
            return nil
        }
        return try? JSONDecoder().decode(T.self, from: data)
    }

    private static func saveValue<T: Encodable>(_ value: T, account: String) throws {
        let data = try JSONEncoder().encode(value)
        let query = selector(account: account)
        let attributes = [kSecValueData as String: data]
        let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecSuccess { return }
        guard status == errSecItemNotFound else { throw ProfileLoginError.keychain }
        var item = query
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw ProfileLoginError.keychain }
    }

    private static func deleteValue(account: String) throws {
        let status = SecItemDelete(selector(account: account) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw ProfileLoginError.keychain }
    }
}
