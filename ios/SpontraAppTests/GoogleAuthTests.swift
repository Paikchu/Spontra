import AuthenticationServices
import Foundation
import Testing
@testable import Spontra

struct GoogleAuthTests {
    @Test func pkceS256MatchesRFC7636Vector() {
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
        let expectedChallenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        #expect(SpontraProfileClient.codeChallenge(for: verifier) == expectedChallenge)
    }

    @Test func generatedCodeVerifierIsValidLengthAndBase64URL() throws {
        let verifier = try SpontraProfileClient.generateCodeVerifier()
        #expect(verifier.count == 43)
        #expect(verifier.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil)
    }

    @Test func buildsGoogleStartURLWithPKCEParameters() throws {
        let origin = URL(string: "https://account.businessview.info")!
        let url = try SpontraProfileClient.googleSignInURL(
            origin: origin,
            state: "state-123",
            codeChallenge: "challenge-abc"
        )
        let components = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false))
        #expect(components.scheme == "https")
        #expect(components.host == "account.businessview.info")
        #expect(components.path == "/api/auth/google/start")
        let items = Dictionary(uniqueKeysWithValues: (components.queryItems ?? []).map { ($0.name, $0.value ?? "") })
        #expect(items["client"] == "ios")
        #expect(items["state"] == "state-123")
        #expect(items["code_challenge"] == "challenge-abc")
        #expect(items["code_challenge_method"] == "S256")
    }

    @Test func parsesSuccessAndErrorCallbacksStrictly() throws {
        let ok = URL(string: "com.spontra.ios:/oauth/callback?code=auth-code-1&state=expected")!
        #expect(try SpontraProfileClient.parseCallback(ok, expectedState: "expected") == "auth-code-1")

        let wrongState = URL(string: "com.spontra.ios:/oauth/callback?code=auth-code-1&state=other")!
        #expect(throws: ProfileLoginError.self) {
            try SpontraProfileClient.parseCallback(wrongState, expectedState: "expected")
        }

        let denied = URL(string: "com.spontra.ios:/oauth/callback?error=account_not_allowed&state=expected")!
        do {
            _ = try SpontraProfileClient.parseCallback(denied, expectedState: "expected")
            Issue.record("Expected accountNotAllowed")
        } catch ProfileLoginError.accountNotAllowed {
            // Expected.
        }

        let unavailable = URL(string: "com.spontra.ios:/oauth/callback?error=auth_unavailable&state=expected")!
        do {
            _ = try SpontraProfileClient.parseCallback(unavailable, expectedState: "expected")
            Issue.record("Expected authUnavailable")
        } catch ProfileLoginError.authUnavailable {
            // Expected.
        }

        let cancelled = URL(string: "com.spontra.ios:/oauth/callback?error=cancelled&state=expected")!
        do {
            _ = try SpontraProfileClient.parseCallback(cancelled, expectedState: "expected")
            Issue.record("Expected canceledLogin")
        } catch let error as ASWebAuthenticationSessionError {
            #expect(error.code == .canceledLogin)
        }
    }

    @Test func decodesLegacyAndNewProfileSessionFormats() throws {
        let legacy = Data(#"{"clientId":"old-client","accessToken":"tok1","refreshToken":"ref1","expiresAt":1000}"#.utf8)
        let decodedLegacy = try JSONDecoder().decode(ProfileSession.self, from: legacy)
        #expect(decodedLegacy.clientId == "old-client")
        #expect(decodedLegacy.accessToken == "tok1")
        #expect(decodedLegacy.refreshToken == "ref1")

        let current = Data(#"{"accessToken":"tok2","refreshToken":"ref2","expiresAt":2000}"#.utf8)
        let decodedCurrent = try JSONDecoder().decode(ProfileSession.self, from: current)
        #expect(decodedCurrent.clientId == nil)
        #expect(decodedCurrent.accessToken == "tok2")
        #expect(decodedCurrent.refreshToken == "ref2")
    }

    @Test @MainActor func availableAuthProvidersExposesGoogleMetadata() {
        let providers = SpontraAccount.availableAuthProviders
        #expect(providers.contains(.google))
        guard let google = providers.first(where: { $0 == .google }) else {
            Issue.record("Missing google provider")
            return
        }
        #expect(google.id == "google")
        #expect(google.displayName == "Google")
        #expect(!google.buttonTitle.isEmpty)
        #expect(!google.loadingTitle.isEmpty)
        #expect(!google.accessibilityLabel.isEmpty)
        #expect(!google.accessibilityHint.isEmpty)
        #expect(google.accessibilityIdentifier == "login-provider-google")
        #expect(google.iconAssetName == "GoogleBrandMark")
        #expect(google.isPrimaryAction)
    }
}
