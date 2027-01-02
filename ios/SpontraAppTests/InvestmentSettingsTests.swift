import Foundation
import Testing
@testable import Spontra

struct InvestmentSettingsTests {
    private func profile(_ styleText: String? = nil, completed: Bool = true) -> SpontraProfile {
        .init(email: "demo@example.org", displayName: "Demo", watchlist: [],
              investmentProfile: .init(
                profileId: "demo", onboardingStatus: completed ? "completed" : "not_started", onboardingStep: "done",
                primaryStyle: "fundamental_long_term", secondaryStyles: [], holdingHorizon: "long_3y_plus",
                riskTolerance: "moderate", maxDrawdownPct: 18,
                decisionFramework: .init(styleText: styleText, hurdleRatePct: 12, marginOfSafetyPct: 20),
                reportingPrefs: .init(cadence: "weekly_only"), timezone: "Asia/Shanghai", profileVersion: 1),
              reportingPolicy: .init(
                primaryStyle: "fundamental_long_term", highPriorityDetectors: [], mutedDetectors: [],
                defaultCadence: "weekly_only", reportTemplate: "pm_memo", tonePersona: "partner",
                maxDailyP0: 4, quietHours: .init(enabled: true, startHour: 23, endHour: 7),
                pushPrivacyMode: "masked", styleLabelZh: "基本面长期投资", cadenceLabelZh: "每周", systemGuidanceZh: "系统模板"))
    }

    @Test func editorSendsOnlyTheUsersParagraphIncludingRiskLimits() throws {
        let text = "我重视现金流。\n单只股票不超过 15%，不使用杠杆。"
        for value in [text, ""] {
            let data = try JSONEncoder().encode(InvestmentProfilePatchDTO(styleText: value))
            let patch = try #require(JSONSerialization.jsonObject(with: data) as? [String: [String: String]])
            #expect(patch == ["decisionFramework": ["styleText": value]])
            let restored = try JSONDecoder().decode(SpontraProfile.self, from: JSONEncoder().encode(profile(value)))
            #expect(restored.investmentStyleText == value)
        }
    }

    @Test func onlyConfirmedLegacyPreferencesArePrefilled() {
        let converted = profile().investmentStyleText
        #expect(converted.contains("基本面长期投资"))
        #expect(converted.contains("18%"))
        #expect(!converted.contains("系统模板"))
        #expect(profile(nil, completed: false).investmentStyleText.isEmpty)
        #expect(profile("我只买指数基金", completed: false).investmentStyleText == "我只买指数基金")
        #expect(profile("").investmentStyleText.isEmpty)
    }

    @Test func aiConsentDefaultsToDeniedAndParses403ConsentRequired() throws {
        #expect(!profile().hasActiveAiConsent)

        let grantedJSON = Data("""
        {
          "email": "demo@example.org",
          "displayName": "Demo",
          "watchlist": [],
          "aiConsent": {
            "granted": true,
            "active": true,
            "disclosureVersion": "2027-01-02-v1",
            "requiredDisclosureVersion": "2027-01-02-v1",
            "grantedAt": "2027-01-02T00:00:00Z",
            "revokedAt": null,
            "updatedAt": "2027-01-02T00:00:00Z"
          }
        }
        """.utf8)
        let decoded = try JSONDecoder().decode(SpontraProfile.self, from: grantedJSON)
        #expect(decoded.hasActiveAiConsent)

        let consentErrorBody = Data("""
        {"error":"请先同意第三方 AI 数据共享说明。","code":"ai_consent_required","requiredDisclosureVersion":"2027-01-02-v1"}
        """.utf8)
        #expect(SpontraProfileClient.isAiConsentRequired(from: consentErrorBody))
        if case .aiConsentRequired(let detail) = SpontraProfileClient.messageError(status: 403, data: consentErrorBody) {
            #expect(detail == "请先同意第三方 AI 数据共享说明。")
        } else {
            Issue.record("Expected aiConsentRequired error for HTTP 403 with code ai_consent_required")
        }
    }
}
