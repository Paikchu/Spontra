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
}
