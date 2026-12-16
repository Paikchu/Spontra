import AuthenticationServices
import Foundation
import Observation

@Observable
@MainActor
final class SpontraAccount {
    private(set) var profile: SpontraProfile?
    private(set) var isMutating = false
    private var isReloading = false
    var error: String?

    private let client = SpontraProfileClient()
    private var session: ProfileSession?
    private var sessionGeneration = 0
    private var inFlightRefresh: Task<ProfileSession, Error>?
    private var inFlightReload: Task<Void, Never>?

    var isSignedIn: Bool { session != nil }
    var isBusy: Bool { isMutating || isReloading }
    var watchlist: [String] { profile?.watchlist ?? [] }

    init() {
        #if DEBUG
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

    func signIn() async {
        await performMutation { _ in
            let authenticated = try await client.signIn()
            sessionGeneration += 1
            inFlightRefresh = nil
            inFlightReload = nil
            isReloading = false
            try persistSession(authenticated)
            let loaded = try await client.profile(session: authenticated)
            updateProfile(loaded)
        }
    }

    func signOut() {
        guard !isMutating else { return }
        do {
            sessionGeneration += 1
            inFlightRefresh = nil
            inFlightReload = nil
            isReloading = false
            LocalDiskCache.privateAccount.remove(forKey: SpontraStore.portfolioCacheKey)
            LocalDiskCache.privateAccount.remove(forKey: SpontraStore.agentStateCacheKey)
            try ProfileKeychain.clear()
            session = nil
            profile = nil
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    func reload(userInitiated: Bool = false) async {
        guard isSignedIn else { return }
        if let existing = inFlightReload {
            await existing.value
            return
        }

        let task = Task<Void, Never> { @MainActor [weak self] in
            guard let self else { return }
            let generation = self.sessionGeneration
            self.isReloading = true
            if userInitiated {
                self.error = nil
            }
            defer {
                self.isReloading = false
                self.inFlightReload = nil
            }

            do {
                let loaded = try await self.readWithSession(generation: generation)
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
                if userInitiated {
                    self.error = error.localizedDescription
                }
            }
        }
        inFlightReload = task
        await task.value
    }

    func setName(_ name: String) async {
        if let reload = inFlightReload {
            await reload.value
        }
        await performMutation { generation in
            let updated = try await readWithSession(generation: generation, method: "PATCH", displayName: name)
            guard generation == sessionGeneration else { return }
            updateProfile(updated)
        }
    }

    func toggle(_ ticker: String) async {
        if let reload = inFlightReload {
            await reload.value
        }
        await performMutation { generation in
            let method = watchlist.contains(ticker) ? "DELETE" : "PUT"
            let updated = try await readWithSession(generation: generation, method: method, ticker: ticker)
            guard generation == sessionGeneration else { return }
            updateProfile(updated)
        }
    }

    func importWatchlist(_ tickers: [String]) async -> Bool {
        if let reload = inFlightReload {
            await reload.value
        }
        return await performMutation { generation in
            for ticker in tickers.reversed() where !watchlist.contains(ticker) {
                let updated = try await readWithSession(generation: generation, method: "PUT", ticker: ticker)
                guard generation == sessionGeneration else { return }
                updateProfile(updated)
            }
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

    func fetchAgentState(afterSeq: Int = 0, limit: Int = 60) async throws -> UserAgentStateResponseDTO {
        try await withAuthorizedSession { session in
            try await client.fetchAgentState(session: session, afterSeq: afterSeq, limit: limit)
        }
    }

    func streamAgentMessage(
        clientMessageId: String,
        text: String,
        attachments: [UserChatAttachmentDTO]
    ) async throws -> AsyncThrowingStream<UserAgentSseEventDTO, Error> {
        let generation = sessionGeneration
        guard var current = session else { throw ProfileLoginError.expired }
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

        let client = self.client
        return AsyncThrowingStream { continuation in
            let task = Task { @MainActor [weak self] in
                guard let self else {
                    continuation.finish(throwing: CancellationError())
                    return
                }
                @MainActor
                func consume(_ activeSession: ProfileSession) async throws {
                    let stream = client.streamAgentMessage(
                        session: activeSession,
                        clientMessageId: clientMessageId,
                        text: text,
                        attachments: attachments
                    )
                    for try await event in stream {
                        if Task.isCancelled { throw CancellationError() }
                        if self.sessionGeneration != generation { throw CancellationError() }
                        continuation.yield(event)
                    }
                }

                var yieldedAny = false
                do {
                    let stream = client.streamAgentMessage(
                        session: current,
                        clientMessageId: clientMessageId,
                        text: text,
                        attachments: attachments
                    )
                    for try await event in stream {
                        if Task.isCancelled { throw CancellationError() }
                        if self.sessionGeneration != generation { throw CancellationError() }
                        yieldedAny = true
                        continuation.yield(event)
                    }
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

    func abortAgentTurn(operationId: String) async {
        _ = try? await withAuthorizedSession { session in
            try await client.abortAgentTurn(session: session, operationId: operationId)
        }
    }

    func updateAgentBriefing(
        briefingId: String,
        read: Bool = true,
        dismiss: Bool = false
    ) async throws -> UserAgentBriefingsResponseDTO {
        try await withAuthorizedSession { session in
            try await client.updateAgentBriefing(session: session, briefingId: briefingId, read: read, dismiss: dismiss)
        }
    }

    func markAllAgentBriefingsRead() async throws -> UserAgentBriefingsResponseDTO {
        try await withAuthorizedSession { session in
            try await client.markAllAgentBriefingsRead(session: session)
        }
    }

    func upsertAgentGuardrail(_ input: UserRiskGuardrailInputDTO) async throws -> UserAgentUpsertGuardrailResponseDTO {
        try await withAuthorizedSession { session in
            try await client.upsertAgentGuardrail(session: session, input: input)
        }
    }

    func deleteAgentGuardrail(ruleId: String) async throws -> UserAgentDeleteGuardrailResponseDTO {
        try await withAuthorizedSession { session in
            try await client.deleteAgentGuardrail(session: session, ruleId: ruleId)
        }
    }

    func simulateAgentRebalance(actions: [RebalanceActionInputDTO]) async throws -> RebalanceSimulationResultDTO {
        try await withAuthorizedSession { session in
            try await client.simulateAgentRebalance(session: session, actions: actions)
        }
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
            return try await operation(current)
        } catch ProfileLoginError.expired {
            do {
                let renewed = try await refreshSession(basedOn: current, generation: generation)
                return try await operation(renewed)
            } catch ProfileLoginError.expired {
                if generation == sessionGeneration {
                    expireSession()
                }
                throw ProfileLoginError.expired
            }
        }
    }

    private func readWithSession(
        generation: Int,
        method: String = "GET",
        ticker: String? = nil,
        displayName: String? = nil
    ) async throws -> SpontraProfile {
        guard var current = session else { throw ProfileLoginError.expired }
        if current.expiresAt.timeIntervalSinceNow < 30 {
            current = try await refreshSession(basedOn: current, generation: generation)
        }
        do {
            return try await client.profile(session: current, method: method, ticker: ticker, displayName: displayName)
        } catch ProfileLoginError.expired {
            let renewed = try await refreshSession(basedOn: current, generation: generation)
            return try await client.profile(session: renewed, method: method, ticker: ticker, displayName: displayName)
        }
    }

    private func refreshSession(basedOn current: ProfileSession, generation: Int) async throws -> ProfileSession {
        if let existing = inFlightRefresh {
            return try await existing.value
        }

        let task = Task<ProfileSession, Error> { @MainActor [weak self] in
            guard let self else { throw CancellationError() }
            defer { self.inFlightRefresh = nil }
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
        self.profile = profile
        try? ProfileKeychain.saveProfile(profile)
    }

    private func expireSession() {
        inFlightRefresh = nil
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
