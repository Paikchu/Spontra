import AuthenticationServices
import CryptoKit
import Foundation
import Security
import UIKit

struct SpontraProfile: Codable, Equatable, Sendable {
    let email: String
    let displayName: String
    let watchlist: [String]

    var name: String {
        displayName.isEmpty ? String(email.prefix(while: { $0 != "@" })) : displayName
    }
}

enum ProfileLoginError: LocalizedError {
    case invalidResponse
    case invalidCallback
    case startFailed
    case invitationRequired
    case expired
    case forbidden
    case http(Int)
    case serverMessage(Int, String)
    case decodingFailed(String)
    case keychain

    var errorDescription: String? {
        switch self {
        case .invalidResponse: "无法读取账号服务的响应。"
        case .invalidCallback: "登录未完成，请重新登录。"
        case .startFailed: "无法打开登录页面，请重试。"
        case .invitationRequired: "此邮箱需要收到邀请才能登录。"
        case .expired: "登录已失效，请重新登录。"
        case .forbidden: "当前账号无权访问此持仓数据。"
        case .http(let code): "账号服务暂时无法完成请求（\(code)）。"
        case .serverMessage(let code, let detail): "\(detail)（\(code)）"
        case .decodingFailed(let detail): "服务数据解析失败：\(detail)"
        case .keychain: "无法在此设备上保存登录状态。"
        }
    }
}

private struct OAuthServer: Decodable {
    let issuer: URL
    let authorizationEndpoint: URL
    let tokenEndpoint: URL
    let registrationEndpoint: URL
}

private struct ClientRegistration: Decodable {
    let clientId: String
}

private struct ClientRegistrationRequest: Encodable {
    let clientName = "SpontraApp"
    let redirectUris: [String]
    let tokenEndpointAuthMethod = "none"
    let grantTypes = ["authorization_code", "refresh_token"]
    let responseTypes = ["code"]
}

private struct OAuthTokenResponse: Decodable {
    let accessToken: String
    let refreshToken: String?
    let expiresIn: TimeInterval
}

struct ProfileSession: Codable, Sendable {
    let clientId: String
    let accessToken: String
    let refreshToken: String?
    let expiresAt: Date
}

enum PortfolioFetchResult: Sendable {
    case modified(dashboard: PortfolioDashboardDTO, rawData: Data, etag: String?, serverRefreshing: Bool)
    case notModified(etag: String?, serverRefreshing: Bool)
}

@MainActor
final class SpontraProfileClient: NSObject, ASWebAuthenticationPresentationContextProviding {
    private static let agentCapabilities = "macro_signal"
    private static let origin: URL = {
        let fallback = URL(string: "https://account.businessview.info")!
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
        return fallback
    }()
    private static let issuer = URL(string: "https://spontra.cloudflareaccess.com")!
    private static let scheme = "com.spontra.ios"
    private static let redirect = "\(scheme):/oauth/callback"
    private static let profilePath = "/api/profile/v1"

    private let http = URLSession(configuration: .ephemeral)
    private var server: OAuthServer?
    private var browserSession: ASWebAuthenticationSession?

    func signIn() async throws -> ProfileSession {
        let server = try await oauthServer()
        let clientId = try await register(on: server)
        let verifier = UUID().uuidString + UUID().uuidString
        let state = UUID().uuidString
        let hash = Data(SHA256.hash(data: Data(verifier.utf8)))
        let challenge = hash.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")

        var authorization = URLComponents(url: server.authorizationEndpoint, resolvingAgainstBaseURL: false)!
        authorization.queryItems = [
            .init(name: "client_id", value: clientId),
            .init(name: "redirect_uri", value: Self.redirect),
            .init(name: "response_type", value: "code"),
            .init(name: "resource", value: Self.origin.absoluteString),
            .init(name: "state", value: state),
            .init(name: "code_challenge", value: challenge),
            .init(name: "code_challenge_method", value: "S256")
        ]
        guard let url = authorization.url else { throw ProfileLoginError.invalidResponse }
        let callback = try await openAuthentication(url)
        let parameters = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
        guard callback.scheme == Self.scheme,
              (callback.host ?? "").isEmpty,
              callback.path == "/oauth/callback",
              parameters.first(where: { $0.name == "state" })?.value == state else {
            throw ProfileLoginError.invalidCallback
        }
        if parameters.first(where: { $0.name == "error" })?.value == "access_denied" {
            throw ProfileLoginError.invitationRequired
        }
        guard let code = parameters.first(where: { $0.name == "code" })?.value, !code.isEmpty else {
            throw ProfileLoginError.invalidCallback
        }
        return try await tokens(on: server, clientId: clientId, fields: [
            ("grant_type", "authorization_code"), ("code", code),
            ("redirect_uri", Self.redirect), ("code_verifier", verifier)
        ])
    }

    func refresh(_ session: ProfileSession) async throws -> ProfileSession {
        guard let refreshToken = session.refreshToken else { throw ProfileLoginError.expired }
        return try await tokens(on: oauthServer(), clientId: session.clientId, fields: [
            ("grant_type", "refresh_token"), ("refresh_token", refreshToken)
        ], previousRefreshToken: refreshToken)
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
        let dashboard = try Self.decodePortfolio(PortfolioDashboardDTO.self, from: data)
        return .modified(
            dashboard: dashboard,
            rawData: data,
            etag: responseETag,
            serverRefreshing: headerRefreshing || (dashboard.cache?.refreshing ?? false)
        )
    }

    func diagnosePortfolio(session: ProfileSession) async throws -> PortfolioDiagnoseResponseDTO {
        let endpoint = URL(string: "\(Self.profilePath)/portfolio/diagnose", relativeTo: Self.origin)!.absoluteURL
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.setValue("Bearer \(session.accessToken)", forHTTPHeaderField: "Authorization")
        let (data, status) = try await response(to: request, timeout: 75)
        if status == 401 { throw ProfileLoginError.expired }
        if status == 403 { throw ProfileLoginError.forbidden }
        guard status == 200 else {
            if let detail = Self.extractServerError(from: data) {
                throw ProfileLoginError.serverMessage(status, detail)
            }
            throw ProfileLoginError.http(status)
        }
        return try Self.decodePortfolio(PortfolioDiagnoseResponseDTO.self, from: data)
    }

    // MARK: - 主页 UserAgent 对话流 / 离线简报 / 风控红线 / 调仓推演

    func fetchAgentState(
        session: ProfileSession,
        afterSeq: Int = 0,
        limit: Int = 60
    ) async throws -> UserAgentStateResponseDTO {
        var endpoint = URL(string: "\(Self.profilePath)/agent/state", relativeTo: Self.origin)!.absoluteURL
        var comps = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)!
        var items: [URLQueryItem] = [.init(name: "limit", value: String(limit))]
        if afterSeq > 0 {
            items.append(.init(name: "afterSeq", value: String(afterSeq)))
        }
        comps.queryItems = items
        if let withQuery = comps.url { endpoint = withQuery }

        var request = URLRequest(url: endpoint)
        request.httpMethod = "GET"
        request.setValue("Bearer \(session.accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue(Self.agentCapabilities, forHTTPHeaderField: "X-Spontra-Agent-Capabilities")
        let (data, status) = try await response(to: request, timeout: 25)
        if status == 401 { throw ProfileLoginError.expired }
        if status == 403 { throw ProfileLoginError.forbidden }
        guard status == 200 else {
            if let detail = Self.extractServerError(from: data) {
                throw ProfileLoginError.serverMessage(status, detail)
            }
            throw ProfileLoginError.http(status)
        }
        return try Self.decodePortfolio(UserAgentStateResponseDTO.self, from: data)
    }

    func streamAgentMessage(
        session: ProfileSession,
        clientMessageId: String,
        text: String,
        attachments: [UserChatAttachmentDTO]
    ) -> AsyncThrowingStream<UserAgentSseEventDTO, Error> {
        struct Payload: Encodable {
            let clientMessageId: String
            let text: String
            let attachments: [UserChatAttachmentDTO]
        }

        let endpoint = URL(string: "\(Self.profilePath)/agent/messages", relativeTo: Self.origin)!.absoluteURL
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.setValue("Bearer \(session.accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        request.setValue(Self.agentCapabilities, forHTTPHeaderField: "X-Spontra-Agent-Capabilities")
        request.timeoutInterval = 180
        request.httpBody = try? JSONEncoder().encode(
            Payload(clientMessageId: clientMessageId, text: text, attachments: attachments)
        )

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
                    if http.statusCode == 403 { throw ProfileLoginError.forbidden }
                    guard http.statusCode == 200 else {
                        var errBytes = Data()
                        for try await byte in bytes {
                            errBytes.append(byte)
                            if errBytes.count >= 4096 { break }
                        }
                        if let detail = Self.extractServerError(from: errBytes) {
                            throw ProfileLoginError.serverMessage(http.statusCode, detail)
                        }
                        throw ProfileLoginError.http(http.statusCode)
                    }

                    // 注意：Swift Foundation 的 `bytes.lines` 会自动跳过空行，导致无法感知 SSE 事件分隔符（\n\n）。
                    // 这里改为按原始字节逐行解析，严格保留空行以实现逐事件实时流式派发。
                    var lineBuffer = Data()
                    var dataLines: [String] = []

                    func flushEvent() {
                        guard !dataLines.isEmpty else { return }
                        let joined = dataLines.joined(separator: "\n")
                        dataLines.removeAll(keepingCapacity: true)
                        if let jsonData = joined.data(using: .utf8),
                           let event = try? UserAgentSseEventDTO.decode(from: jsonData) {
                            continuation.yield(event)
                        }
                    }

                    func processLineData(_ raw: Data) {
                        var trimmed = raw
                        if trimmed.last == 0x0D { // Strip trailing '\r'
                            trimmed.removeLast()
                        }
                        if trimmed.isEmpty {
                            flushEvent()
                            return
                        }
                        guard let line = String(data: trimmed, encoding: .utf8) else { return }
                        if line.hasPrefix("data:") {
                            let payload = String(line.dropFirst(5)).trimmingCharacters(in: .whitespaces)
                            if !payload.isEmpty && payload != "[DONE]" {
                                dataLines.append(payload)
                            }
                        }
                    }

                    for try await byte in bytes {
                        if Task.isCancelled { break }
                        if byte == 0x0A { // '\n'
                            processLineData(lineBuffer)
                            lineBuffer.removeAll(keepingCapacity: true)
                        } else {
                            lineBuffer.append(byte)
                        }
                    }
                    if !lineBuffer.isEmpty {
                        processLineData(lineBuffer)
                    }
                    flushEvent()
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

    func abortAgentTurn(session: ProfileSession, operationId: String) async throws {
        struct Body: Encodable { let operationId: String }
        let endpoint = URL(string: "\(Self.profilePath)/agent/abort", relativeTo: Self.origin)!.absoluteURL
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.setValue("Bearer \(session.accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(Self.agentCapabilities, forHTTPHeaderField: "X-Spontra-Agent-Capabilities")
        request.httpBody = try JSONEncoder().encode(Body(operationId: operationId))
        let (_, status) = try await response(to: request, timeout: 10)
        if status == 401 { throw ProfileLoginError.expired }
    }

    func updateAgentBriefing(
        session: ProfileSession,
        briefingId: String,
        read: Bool = true,
        dismiss: Bool = false
    ) async throws -> UserAgentBriefingsResponseDTO {
        var endpoint = URL(string: "\(Self.profilePath)/agent/briefings", relativeTo: Self.origin)!.absoluteURL
        endpoint.append(path: briefingId)
        var request = URLRequest(url: endpoint)
        request.httpMethod = "PATCH"
        request.setValue("Bearer \(session.accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(Self.agentCapabilities, forHTTPHeaderField: "X-Spontra-Agent-Capabilities")
        request.httpBody = try JSONEncoder().encode(["read": read, "dismiss": dismiss])
        let (data, status) = try await response(to: request, timeout: 15)
        if status == 401 { throw ProfileLoginError.expired }
        guard status == 200 else { throw ProfileLoginError.http(status) }
        return try Self.decodePortfolio(UserAgentBriefingsResponseDTO.self, from: data)
    }

    func markAllAgentBriefingsRead(session: ProfileSession) async throws -> UserAgentBriefingsResponseDTO {
        let endpoint = URL(string: "\(Self.profilePath)/agent/briefings/read-all", relativeTo: Self.origin)!.absoluteURL
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.setValue("Bearer \(session.accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue(Self.agentCapabilities, forHTTPHeaderField: "X-Spontra-Agent-Capabilities")
        let (data, status) = try await response(to: request, timeout: 15)
        if status == 401 { throw ProfileLoginError.expired }
        guard status == 200 else { throw ProfileLoginError.http(status) }
        return try Self.decodePortfolio(UserAgentBriefingsResponseDTO.self, from: data)
    }

    func upsertAgentGuardrail(
        session: ProfileSession,
        input: UserRiskGuardrailInputDTO
    ) async throws -> UserAgentUpsertGuardrailResponseDTO {
        let endpoint = URL(string: "\(Self.profilePath)/agent/guardrails", relativeTo: Self.origin)!.absoluteURL
        var request = URLRequest(url: endpoint)
        request.httpMethod = "PUT"
        request.setValue("Bearer \(session.accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(Self.agentCapabilities, forHTTPHeaderField: "X-Spontra-Agent-Capabilities")
        request.httpBody = try JSONEncoder().encode(input)
        let (data, status) = try await response(to: request, timeout: 20)
        if status == 401 { throw ProfileLoginError.expired }
        guard status == 200 else {
            if let detail = Self.extractServerError(from: data) {
                throw ProfileLoginError.serverMessage(status, detail)
            }
            throw ProfileLoginError.http(status)
        }
        return try Self.decodePortfolio(UserAgentUpsertGuardrailResponseDTO.self, from: data)
    }

    func deleteAgentGuardrail(
        session: ProfileSession,
        ruleId: String
    ) async throws -> UserAgentDeleteGuardrailResponseDTO {
        var endpoint = URL(string: "\(Self.profilePath)/agent/guardrails", relativeTo: Self.origin)!.absoluteURL
        endpoint.append(path: ruleId)
        var request = URLRequest(url: endpoint)
        request.httpMethod = "DELETE"
        request.setValue("Bearer \(session.accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue(Self.agentCapabilities, forHTTPHeaderField: "X-Spontra-Agent-Capabilities")
        let (data, status) = try await response(to: request, timeout: 15)
        if status == 401 { throw ProfileLoginError.expired }
        guard status == 200 else { throw ProfileLoginError.http(status) }
        return try Self.decodePortfolio(UserAgentDeleteGuardrailResponseDTO.self, from: data)
    }

    func simulateAgentRebalance(
        session: ProfileSession,
        actions: [RebalanceActionInputDTO]
    ) async throws -> RebalanceSimulationResultDTO {
        struct Body: Encodable { let actions: [RebalanceActionInputDTO] }
        let endpoint = URL(string: "\(Self.profilePath)/agent/simulate", relativeTo: Self.origin)!.absoluteURL
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.setValue("Bearer \(session.accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(Self.agentCapabilities, forHTTPHeaderField: "X-Spontra-Agent-Capabilities")
        request.httpBody = try JSONEncoder().encode(Body(actions: actions))
        let (data, status) = try await response(to: request, timeout: 25)
        if status == 401 { throw ProfileLoginError.expired }
        guard status == 200 else {
            if let detail = Self.extractServerError(from: data) {
                throw ProfileLoginError.serverMessage(status, detail)
            }
            throw ProfileLoginError.http(status)
        }
        return try Self.decodePortfolio(RebalanceSimulationResultDTO.self, from: data)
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

    private static func decodePortfolio<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch let error as DecodingError {
            throw ProfileLoginError.decodingFailed(describeDecodingError(error))
        } catch {
            throw ProfileLoginError.decodingFailed(error.localizedDescription)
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

    private func oauthServer() async throws -> OAuthServer {
        if let server { return server }
        let url = Self.origin.appending(path: ".well-known/oauth-authorization-server")
        let (data, status) = try await response(to: URLRequest(url: url))
        guard status == 200 else { throw ProfileLoginError.http(status) }
        let server: OAuthServer = try decodeOAuth(data)
        let endpoints = [server.authorizationEndpoint, server.tokenEndpoint, server.registrationEndpoint]
        guard server.issuer == Self.issuer, endpoints.allSatisfy({
            $0.scheme == "https" && $0.host == Self.issuer.host && $0.port == nil && $0.user == nil && $0.password == nil
        }) else { throw ProfileLoginError.invalidResponse }
        self.server = server
        return server
    }

    private func register(on server: OAuthServer) async throws -> String {
        var request = URLRequest(url: server.registrationEndpoint)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        request.httpBody = try encoder.encode(ClientRegistrationRequest(redirectUris: [Self.redirect]))
        let (data, status) = try await response(to: request)
        guard status == 201 || status == 200 else { throw ProfileLoginError.http(status) }
        let client: ClientRegistration = try decodeOAuth(data)
        return client.clientId
    }

    private func tokens(on server: OAuthServer, clientId: String, fields: [(String, String)], previousRefreshToken: String? = nil) async throws -> ProfileSession {
        var request = URLRequest(url: server.tokenEndpoint)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
        let values = fields + [("client_id", clientId), ("resource", Self.origin.absoluteString)]
        request.httpBody = Data(values.map { key, value in
            "\(key)=\(value.addingPercentEncoding(withAllowedCharacters: allowed) ?? "")"
        }.joined(separator: "&").utf8)

        let (data, status) = try await response(to: request)
        if previousRefreshToken != nil, status == 400 || status == 401 || status == 403 {
            throw ProfileLoginError.expired
        }
        guard status == 200 else { throw ProfileLoginError.http(status) }
        let reply: OAuthTokenResponse = try decodeOAuth(data)
        return ProfileSession(clientId: clientId, accessToken: reply.accessToken,
                              refreshToken: reply.refreshToken ?? previousRefreshToken,
                              expiresAt: Date().addingTimeInterval(reply.expiresIn))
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

    private func decodeOAuth<T: Decodable>(_ data: Data) throws -> T {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(T.self, from: data)
    }

    private func openAuthentication(_ url: URL) async throws -> URL {
        defer { browserSession = nil }
        return try await withCheckedThrowingContinuation { continuation in
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: Self.scheme) { callback, error in
                if let callback { continuation.resume(returning: callback) }
                else { continuation.resume(throwing: error ?? ProfileLoginError.invalidCallback) }
            }
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = true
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
