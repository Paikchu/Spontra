import AuthenticationServices
import Foundation
import Observation

@Observable
@MainActor
final class SpontraAccount {
    private(set) var profile: SpontraProfile?
    private(set) var isBusy = false
    var error: String?

    private let client = SpontraProfileClient()
    private var session = ProfileKeychain.read()

    var isSignedIn: Bool { session != nil }
    var watchlist: [String] { profile?.watchlist ?? [] }

    func signIn() async {
        await perform {
            let authenticated = try await client.signIn()
            try persist(authenticated)
            profile = try await client.profile(session: authenticated)
        }
    }

    func signOut() {
        guard !isBusy else { return }
        do {
            try ProfileKeychain.clear()
            session = nil
            profile = nil
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    func reload() async {
        guard isSignedIn else { return }
        await perform {
            profile = try await readWithSession()
        }
    }

    func setName(_ name: String) async {
        await perform {
            profile = try await readWithSession(method: "PATCH", displayName: name)
        }
    }

    func toggle(_ ticker: String) async {
        await perform {
            let method = watchlist.contains(ticker) ? "DELETE" : "PUT"
            profile = try await readWithSession(method: method, ticker: ticker)
        }
    }

    func importWatchlist(_ tickers: [String]) async -> Bool {
        await perform {
            for ticker in tickers.reversed() where !watchlist.contains(ticker) {
                profile = try await readWithSession(method: "PUT", ticker: ticker)
            }
        }
    }

    private func readWithSession(method: String = "GET", ticker: String? = nil, displayName: String? = nil) async throws -> SpontraProfile {
        guard var session else { throw ProfileLoginError.expired }
        if session.expiresAt.timeIntervalSinceNow < 30 {
            session = try await client.refresh(session)
            try persist(session)
        }
        do {
            return try await client.profile(session: session, method: method, ticker: ticker, displayName: displayName)
        } catch ProfileLoginError.expired {
            let renewed = try await client.refresh(session)
            try persist(renewed)
            return try await client.profile(session: renewed, method: method, ticker: ticker, displayName: displayName)
        }
    }

    private func persist(_ session: ProfileSession) throws {
        try ProfileKeychain.save(session)
        self.session = session
    }

    @discardableResult
    private func perform(_ action: () async throws -> Void) async -> Bool {
        guard !isBusy else { return false }
        isBusy = true
        error = nil
        defer { isBusy = false }
        do {
            try await action()
            return true
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            return false
        } catch is CancellationError {
            return false
        } catch let error as URLError where error.code == .cancelled {
            return false
        } catch ProfileLoginError.expired {
            try? ProfileKeychain.clear()
            session = nil
            profile = nil
            error = ProfileLoginError.expired.localizedDescription
            return false
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }
}
