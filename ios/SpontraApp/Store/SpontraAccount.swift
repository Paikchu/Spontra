import AuthenticationServices
import Foundation
import Observation

@Observable
@MainActor
final class SpontraAccount: PushAccount {
    static let availableAuthProviders: [SpontraAuthProvider] = SpontraAuthProvider.allCases

    private(set) var profile: SpontraProfile?
    private(set) var isMutating = false
    private(set) var activeSignInProvider: SpontraAuthProvider?
    private var isReloading = false
    var error: String?

    private let client = SpontraProfileClient()
    let macroPush = MacroPushSettings()
    private var session: ProfileSession?
    private(set) var sessionGeneration = 0
    private var inFlightRefresh: Task<ProfileSession, Error>?
    private var inFlightReload: Task<Void, Never>?

    var isSignedIn: Bool { session != nil }
    var pushEmail: String? { isSignedIn ? profile?.email : nil }
    #if DEBUG
    static let isAgentPreview = ProcessInfo.processInfo.arguments.contains("-agentPreview")
    static let isLocalChartDemo = ProcessInfo.processInfo.environment["SPONTRA_PROFILE_ORIGIN"] == "http://127.0.0.1:8789"
        && ProcessInfo.processInfo.environment["SPONTRA_DEBUG_BEARER"] == "local-simulator-only"
    #endif
    var isBusy: Bool { isMutating || (isReloading && profile == nil) }
    private(set) var profileRefreshFailed = false
    var watchlist: [String] { profile?.watchlist ?? [] }
    var hasActiveAiConsent: Bool { profile?.hasActiveAiConsent == true }
    var requiredAiConsentVersion: String {
        profile?.aiConsent?.requiredDisclosureVersion ?? AiConsentDisclosure.currentVersion
    }

    init() {
        #if DEBUG
        if Self.isAgentPreview {
            self.session = ProfileSession(
                clientId: "debug-agent-preview",
                accessToken: "agent-preview",
                refreshToken: nil,
                expiresAt: Date().addingTimeInterval(86_400)
            )
            self.profile = SpontraProfile(
                email: "preview@businessview.info",
                displayName: "Preview",
                watchlist: ProcessInfo.processInfo.arguments.contains("-longWatchlist")
                    ? ["NVDA", "AAPL", "MSFT", "ORCL", "META", "TSLA", "GOOGL", "NFLX", "AMZN", "AVGO", "NET", "CRWV", "AMD", "MRVL", "IBM", "INTC"]
                    : ["NVDA", "AAPL", "MSFT"]
            )
            return
        }
        if let debugBearer = ProcessInfo.processInfo.environment["SPONTRA_DEBUG_BEARER"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !debugBearer.isEmpty {
            self.session = ProfileSession(
                clientId: "debug-simulator-client",
                accessToken: debugBearer,
                refreshToken: nil,
                expiresAt: Date().addingTimeInterval(3600)
            )
            self.profile = SpontraProfile(
                email: "simulator@businessview.info",
                displayName: "Simulator",
                watchlist: []
            )
            return
        }
        #endif
        let savedSession = ProfileKeychain.read()
        self.session = savedSession
        self.profile = savedSession != nil ? ProfileKeychain.readProfile() : nil
    }

    func signIn(with provider: SpontraAuthProvider = .google) async {
        await performMutation { _ in
            activeSignInProvider = provider
            defer { activeSignInProvider = nil }
            let authenticated = try await client.signIn(with: provider)
            if isSignedIn { disableMacroPush() }
            try persistSession(authenticated)
            profile = nil
            sessionGeneration += 1
            inFlightRefresh = nil
            inFlightReload = nil
            isReloading = false
            let generation = sessionGeneration
            let loaded = try await client.profile(session: authenticated)
            try checkSession(generation)
            updateProfile(loaded)
        }
    }

    func signOut() {
        guard !isMutating else { return }
        let previousSession = session
        disableMacroPush()
        do {
            try ProfileKeychain.clear()
            sessionGeneration += 1
            inFlightRefresh = nil
            inFlightReload = nil
            isReloading = false
            LocalDiskCache.privateAccount.remove(forKey: SpontraStore.portfolioCacheKey)
            LocalDiskCache.privateAccount.remove(forKey: SpontraStore.agentStateCacheKey)
            if let email = profile?.email {
                LocalDiskCache.privateAccount.remove(forKey: AgentOutbox.cacheKey(owner: email))
            }
            session = nil
            profile = nil
            error = nil
            if let previousSession {
                Task { [client] in
                    await client.signOut(session: previousSession)
                }
            }
        } catch {
            self.error = error.localizedDescription
        }
    }

    func reload(userInitiated: Bool = false) async {
        // 写入会带回完整的账号快照，避免同时发出的读取请求随后覆盖新值。
        guard isSignedIn, !isMutating else { return }
        #if DEBUG
        if Self.isAgentPreview { return }
        #endif
        if let existing = inFlightReload {
            await existing.value
            return
        }

        let generation = sessionGeneration
        let task = Task<Void, Never> { @MainActor [weak self] in
            guard let self, generation == self.sessionGeneration else { return }
            self.isReloading = true
            if userInitiated {
                self.error = nil
            }
            defer {
                if generation == self.sessionGeneration {
                    self.isReloading = false
                    self.inFlightReload = nil
                }
            }

            do {
                let loaded = try await self.withAuthorizedSession { session in
                    try await self.client.profile(session: session)
                }
                guard generation == self.sessionGeneration else { return }
                self.updateProfile(loaded)
                self.error = nil
            } catch is CancellationError {
                return
            } catch let error as URLError where error.code == .cancelled {
                return
            } catch ProfileLoginError.expired {
                guard generation == self.sessionGeneration else { return }
                self.expireSession()
            } catch {
                guard generation == self.sessionGeneration else { return }
                self.profileRefreshFailed = self.profile != nil
                if userInitiated && self.profile == nil {
                    self.error = error.localizedDescription
                }
            }
        }
        inFlightReload = task
        await task.value
    }

    func setName(_ name: String) async {
        let editingSession = sessionGeneration
        if let reload = inFlightReload {
            await reload.value
        }
        guard isSignedIn, sessionGeneration == editingSession else { return }
        await performMutation { generation in
            let updated = try await withAuthorizedSession { session in
                try await client.profile(session: session, method: "PATCH", displayName: name)
            }
            guard generation == sessionGeneration else { return }
            updateProfile(updated)
        }
    }

    func applySyncedProfile(_ updated: SpontraProfile) {
        guard isSignedIn, updated.email.lowercased() == profile?.email.lowercased() else { return }
        updateProfile(updated)
    }

    @discardableResult
    func setAiConsent(granted: Bool) async -> Bool {
        #if DEBUG
        if Self.isAgentPreview {
            guard var current = profile else { return false }
            let now = FinanceFormat.isoNow()
            let version = requiredAiConsentVersion
            current.aiConsent = UserAiConsentDTO(
                granted: granted,
                active: granted,
                disclosureVersion: version,
                requiredDisclosureVersion: version,
                grantedAt: granted ? now : current.aiConsent?.grantedAt,
                revokedAt: granted ? nil : now,
                updatedAt: now
            )
            profile = current
            return true
        }
        #endif
        let editingSession = sessionGeneration
        if let reload = inFlightReload {
            await reload.value
        }
        guard isSignedIn, sessionGeneration == editingSession else {
            return false
        }
        let version = granted ? requiredAiConsentVersion : profile?.aiConsent?.disclosureVersion
        return await performMutation { generation in
            let updated = try await withAuthorizedSession { session in
                try await client.updateAiConsent(session: session, granted: granted, disclosureVersion: version)
            }
            try checkSession(generation)
            updateProfile(updated)
        }
    }

    @discardableResult
    func updateInvestmentProfile(_ patch: InvestmentProfilePatchDTO, for profileID: String?) async -> Bool {
        let editingSession = sessionGeneration
        if let reload = inFlightReload {
            await reload.value
        }
        guard isSignedIn, sessionGeneration == editingSession, profile?.investmentProfile?.profileId == profileID else {
            return false
        }
        return await performMutation { generation in
            let updated = try await withAuthorizedSession { session in
                try await client.updateInvestmentProfile(session: session, patch: patch)
            }
            try checkSession(generation)
            updateProfile(updated)
        }
    }

    func setWatched(_ adding: Bool, ticker: String) async -> Bool {
        #if DEBUG
        if Self.isAgentPreview {
            guard let current = profile else { return false }
            try? await Task.sleep(for: .milliseconds(750))
            if ProcessInfo.processInfo.arguments.contains("-watchlistSaveFailure") { return false }
            var symbols = current.watchlist.filter { $0 != ticker }
            if adding { symbols.append(ticker) }
            profile = SpontraProfile(email: current.email, displayName: current.displayName, watchlist: symbols)
            return true
        }
        #endif
        let expectedSession = sessionGeneration
        if let reload = inFlightReload {
            await reload.value
        }
        guard sessionGeneration == expectedSession, isSignedIn else { return false }
        return await performMutation { generation in
            let method = adding ? "PUT" : "DELETE"
            let updated = try await withAuthorizedSession { session in
                try await client.profile(session: session, method: method, ticker: ticker)
            }
            guard generation == sessionGeneration else { return }
            updateProfile(updated)
        }
    }

    func fetchPortfolio(
        diagnosisId: String? = nil,
        refresh: Bool = false,
        ifNoneMatch: String? = nil
    ) async throws -> PortfolioFetchResult {
        try await withAuthorizedSession { session in
            try await client.fetchPortfolio(
                session: session,
                diagnosisId: diagnosisId,
                refresh: refresh,
                ifNoneMatch: ifNoneMatch
            )
        }
    }

    func diagnosePortfolio() async throws -> PortfolioDiagnoseResponseDTO {
        try await withAuthorizedSession { session in
            try await client.diagnosePortfolio(session: session)
        }
    }

    func fetchAgentState(afterSeq: Int = 0, beforeSeq: Int? = nil, limit: Int = 60) async throws -> UserAgentStateResponseDTO {
        let generation = sessionGeneration
        let state = try await withAuthorizedSession { session in
            try await client.fetchAgentState(session: session, afterSeq: afterSeq, beforeSeq: beforeSeq, limit: limit)
        }
        try checkSession(generation)
        if !state.hasPortfolioAccess, macroPush.isEnabled(.portfolioNews) {
            await macroPush.set(.portfolioNews, enabled: false, account: self)
            try checkSession(generation)
        }
        return state
    }

    func fetchPrivateResearch(id: String) async throws -> PrivateResearchReport {
        #if DEBUG
        if Self.isAgentPreview, let report = AgentPreviewFixtures.research, report.id == id { return report }
        #endif
        let generation = sessionGeneration
        let report = try await withAuthorizedSession { session in
            try await client.fetchPrivateResearch(session: session, id: id)
        }
        try checkSession(generation)
        return report
    }

    func fetchThreadItem(id: String) async throws -> UserThreadItemDTO? {
        let generation = sessionGeneration
        let state = try await withAuthorizedSession { session in
            try await client.fetchAgentState(session: session, limit: 100, threadItemId: id)
        }
        guard generation == sessionGeneration, isSignedIn else { throw CancellationError() }
        if id.hasPrefix("news_"), !state.hasPortfolioAccess { return nil }
        return state.items.first { $0.itemId == id }
    }

    func registerMacroPush(token: String, installationId: String, topics: [PushTopic]) async throws -> MacroPushReceipt {
        try await withAuthorizedSession { session in
            try await client.updateMacroPush(session: session, installationId: installationId, deviceToken: token, topics: topics)
        }
    }

    func revokePush(installationId: String) async throws {
        _ = try await withAuthorizedSession { session in
            try await client.updateMacroPush(session: session, installationId: installationId, deviceToken: nil, topics: [])
        }
    }

    func disableMacroPush() {
        macroPush.disable { [client, session] installation in
            guard let session else { throw ProfileLoginError.expired }
            _ = try await client.updateMacroPush(session: session, installationId: installation, deviceToken: nil, topics: [])
        }
    }

    func streamAgentMessage(_ message: UserChatMessageRequest) async throws -> AsyncThrowingStream<UserAgentSseEventDTO, Error> {
        let generation = sessionGeneration
        guard var current = session else { throw ProfileLoginError.expired }
        try Task.checkCancellation()
        if current.expiresAt.timeIntervalSinceNow < 30 {
            do {
                current = try await refreshSession(basedOn: current, generation: generation)
            } catch ProfileLoginError.expired {
                if generation == sessionGeneration {
                    expireSession()
                }
                throw ProfileLoginError.expired
            }
        }

        try checkSession(generation)
        let client = self.client
        return AsyncThrowingStream { continuation in
            let task = Task { @MainActor [weak self] in
                guard let self else {
                    continuation.finish(throwing: CancellationError())
                    return
                }
                var yieldedAny = false
                @MainActor
                func consume(_ activeSession: ProfileSession) async throws {
                    try self.checkSession(generation)
                    let stream = client.streamAgentMessage(session: activeSession, message: message)
                    for try await event in stream {
                        try self.checkSession(generation)
                        yieldedAny = true
                        continuation.yield(event)
                    }
                }

                do {
                    try await consume(current)
                    continuation.finish()
                } catch ProfileLoginError.expired where !yieldedAny {
                    do {
                        let renewed = try await self.refreshSession(basedOn: current, generation: generation)
                        try await consume(renewed)
                        continuation.finish()
                    } catch ProfileLoginError.expired {
                        if generation == self.sessionGeneration {
                            self.expireSession()
                        }
                        continuation.finish(throwing: ProfileLoginError.expired)
                    } catch is CancellationError {
                        continuation.finish()
                    } catch {
                        continuation.finish(throwing: error)
                    }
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

    func abortAgentTurn(operationId: String) async -> Bool {
        (try? await withAuthorizedSession { session in
            try await client.abortAgentTurn(session: session, operationId: operationId)
        }) ?? false
    }

    func markAgentBriefingRead(briefingId: String) async throws -> UserAgentBriefingsResponseDTO {
        try await withAuthorizedSession { session in
            try await client.markAgentBriefingRead(session: session, briefingId: briefingId)
        }
    }

    func upsertAgentGuardrail(_ input: UserRiskGuardrailInputDTO) async throws -> UserAgentGuardrailsResponseDTO {
        try await withAuthorizedSession { session in
            try await client.upsertAgentGuardrail(session: session, input: input)
        }
    }

    func simulateAgentRebalance(actions: [RebalanceActionInputDTO]) async throws -> RebalanceSimulationResultDTO {
        try await withAuthorizedSession { session in
            try await client.simulateAgentRebalance(session: session, actions: actions)
        }
    }

    private func checkSession(_ generation: Int) throws {
        try Task.checkCancellation()
        guard sessionGeneration == generation, isSignedIn else { throw CancellationError() }
    }

    private func withAuthorizedSession<T>(
        _ operation: (ProfileSession) async throws -> T
    ) async throws -> T {
        let generation = sessionGeneration
        guard var current = session else { throw ProfileLoginError.expired }
        do {
            if current.expiresAt.timeIntervalSinceNow < 30 {
                current = try await refreshSession(basedOn: current, generation: generation)
            }
            try checkSession(generation)
            let result = try await operation(current)
            try checkSession(generation)
            return result
        } catch ProfileLoginError.expired {
            do {
                let renewed = try await refreshSession(basedOn: current, generation: generation)
                try checkSession(generation)
                let result = try await operation(renewed)
                try checkSession(generation)
                return result
            } catch ProfileLoginError.expired {
                if generation == sessionGeneration {
                    expireSession()
                }
                throw ProfileLoginError.expired
            }
        }
    }

    private func refreshSession(basedOn current: ProfileSession, generation: Int) async throws -> ProfileSession {
        try checkSession(generation)
        if let existing = inFlightRefresh {
            return try await existing.value
        }

        let task = Task<ProfileSession, Error> { @MainActor [weak self] in
            guard let self, self.sessionGeneration == generation else { throw CancellationError() }
            defer {
                if self.sessionGeneration == generation { self.inFlightRefresh = nil }
            }
            let renewed = try await self.client.refresh(current)
            guard self.sessionGeneration == generation else { throw CancellationError() }
            try self.persistSession(renewed)
            return renewed
        }
        inFlightRefresh = task
        return try await task.value
    }

    private func persistSession(_ session: ProfileSession) throws {
        try ProfileKeychain.save(session)
        self.session = session
    }

    private func updateProfile(_ profile: SpontraProfile) {
        if let prior = self.profile, prior.email.lowercased() != profile.email.lowercased() {
            disableMacroPush()
        }
        profileRefreshFailed = false
        guard self.profile != profile else { return }
        self.profile = profile
        try? ProfileKeychain.saveProfile(profile)
    }

    private func expireSession() {
        #if DEBUG
        if Self.isAgentPreview { return }
        #endif
        disableMacroPush()
        sessionGeneration += 1
        inFlightRefresh = nil
        inFlightReload = nil
        isReloading = false
        LocalDiskCache.privateAccount.remove(forKey: SpontraStore.portfolioCacheKey)
        LocalDiskCache.privateAccount.remove(forKey: SpontraStore.agentStateCacheKey)
        try? ProfileKeychain.clear()
        session = nil
        profile = nil
        error = ProfileLoginError.expired.localizedDescription
    }

    @discardableResult
    private func performMutation(_ action: (Int) async throws -> Void) async -> Bool {
        guard !isMutating else { return false }
        let generation = sessionGeneration
        isMutating = true
        error = nil
        defer { isMutating = false }
        do {
            try await action(generation)
            return true
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            return false
        } catch is CancellationError {
            return false
        } catch let error as URLError where error.code == .cancelled {
            return false
        } catch ProfileLoginError.expired {
            if generation == sessionGeneration {
                expireSession()
            }
            return false
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }
}
