import { z } from "zod";

export const ONBOARDING_STATUSES = [
  "not_started",
  "in_progress",
  "completed",
  "skipped",
] as const;
export type OnboardingStatus = (typeof ONBOARDING_STATUSES)[number];

export const ONBOARDING_STEPS = [
  "style",
  "portfolio_or_watchlist",
  "watchlist_capture",
  "guardrails_and_cadence",
  "done",
] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export const INVESTMENT_PRIMARY_STYLES = [
  "fundamental_long_term",
  "value_contrarian",
  "growth_momentum",
  "technical_swing",
  "income_dividend",
  "options_overlay",
  "hybrid",
] as const;
export type InvestmentPrimaryStyle = (typeof INVESTMENT_PRIMARY_STYLES)[number];

export const HOLDING_HORIZONS = [
  "short_days_weeks",
  "swing_weeks_months",
  "medium_1_3y",
  "long_3y_plus",
] as const;
export type HoldingHorizon = (typeof HOLDING_HORIZONS)[number];

export const RISK_TOLERANCES = [
  "conservative",
  "moderate",
  "aggressive",
] as const;
export type RiskTolerance = (typeof RISK_TOLERANCES)[number];

export const REPORTING_CADENCES = [
  "realtime_plus_daily",
  "realtime_plus_weekly",
  "weekly_only",
] as const;
export type ReportingCadence = (typeof REPORTING_CADENCES)[number];

export const REPORT_TEMPLATES = [
  "pm_memo",
  "concise_bullets",
  "deep_dive",
] as const;
export type ReportTemplate = (typeof REPORT_TEMPLATES)[number];

export const TONE_PERSONAS = [
  "partner",
  "concise_trader",
  "challenger",
] as const;
export type TonePersona = (typeof TONE_PERSONAS)[number];

export const PUSH_PRIVACY_MODES = ["masked", "full"] as const;
export type PushPrivacyMode = (typeof PUSH_PRIVACY_MODES)[number];

export const PROACTIVE_DETECTORS = [
  "valuation_band",
  "price_guardrail",
  "technical_swing",
  "research_published",
  "macro_signal",
  "earnings_preview",
  "option_expiry",
  "portfolio_risk",
] as const;
export type ProactiveDetector = (typeof PROACTIVE_DETECTORS)[number];

export const WATCHLIST_SOURCES = [
  "manual",
  "agent_onboarding",
  "agent_chat",
] as const;
export type WatchlistSource = (typeof WATCHLIST_SOURCES)[number];

export const COVERAGE_TIERS = ["full_research", "market_only"] as const;
export type CoverageTier = (typeof COVERAGE_TIERS)[number];

export const decisionFrameworkSchema = z.object({
  // 缺少字段表示旧版结构化资料，空字符串表示用户主动清空。
  styleText: z.string().trim().max(2000).optional(),
  hurdleRatePct: z.number().min(4).max(35).optional(),
  marginOfSafetyPct: z.number().min(0).max(60).optional(),
  sbcTreatment: z.enum(["deduct_as_cash", "dilute_shares_only"]).optional(),
  technicalTriggers: z.array(z.string().max(40)).max(8).optional(),
  avoidedStrategies: z.array(z.string().max(40)).max(8).optional(),
  focusThemes: z.array(z.string().max(40)).max(8).optional(),
});
export type DecisionFramework = z.infer<typeof decisionFrameworkSchema>;

export const quietHoursSchema = z.object({
  enabled: z.boolean().default(true),
  startHour: z.number().int().min(0).max(23).default(23),
  endHour: z.number().int().min(0).max(23).default(7),
});
export type QuietHours = z.infer<typeof quietHoursSchema>;

export const reportingPreferencesSchema = z.object({
  cadence: z.enum(REPORTING_CADENCES).optional(),
  reportTemplate: z.enum(REPORT_TEMPLATES).optional(),
  tonePersona: z.enum(TONE_PERSONAS).optional(),
  maxDailyP0: z.number().int().min(1).max(15).optional(),
  pushPrivacyMode: z.enum(PUSH_PRIVACY_MODES).optional(),
  quietHours: quietHoursSchema.optional(),
  enabledDetectors: z.array(z.enum(PROACTIVE_DETECTORS)).optional(),
  mutedDetectors: z.array(z.enum(PROACTIVE_DETECTORS)).optional(),
});
export type ReportingPreferences = z.infer<typeof reportingPreferencesSchema>;

export type UserInvestmentProfile = {
  profileId: string;
  onboardingStatus: OnboardingStatus;
  onboardingStep: OnboardingStep;
  primaryStyle: InvestmentPrimaryStyle;
  secondaryStyles: InvestmentPrimaryStyle[];
  holdingHorizon: HoldingHorizon;
  riskTolerance: RiskTolerance;
  maxDrawdownPct: number | null;
  decisionFramework: DecisionFramework;
  reportingPrefs: ReportingPreferences;
  timezone: string;
  profileVersion: number;
  createdAt: string;
  updatedAt: string;
};

export const userInvestmentProfilePatchSchema = z.object({
  onboardingStatus: z.enum(ONBOARDING_STATUSES).optional(),
  onboardingStep: z.enum(ONBOARDING_STEPS).optional(),
  primaryStyle: z.enum(INVESTMENT_PRIMARY_STYLES).optional(),
  secondaryStyles: z.array(z.enum(INVESTMENT_PRIMARY_STYLES)).max(4).optional(),
  holdingHorizon: z.enum(HOLDING_HORIZONS).optional(),
  riskTolerance: z.enum(RISK_TOLERANCES).optional(),
  maxDrawdownPct: z.number().min(5).max(80).nullable().optional(),
  decisionFramework: decisionFrameworkSchema.optional(),
  reportingPrefs: reportingPreferencesSchema.optional(),
  timezone: z.string().min(2).max(64).optional(),
});
export type UserInvestmentProfilePatch = z.infer<typeof userInvestmentProfilePatchSchema>;

export type DerivedReportingPolicy = {
  primaryStyle: InvestmentPrimaryStyle;
  highPriorityDetectors: ProactiveDetector[];
  mutedDetectors: ProactiveDetector[];
  defaultCadence: ReportingCadence;
  reportTemplate: ReportTemplate;
  tonePersona: TonePersona;
  maxDailyP0: number;
  quietHours: QuietHours;
  pushPrivacyMode: PushPrivacyMode;
  styleLabelZh: string;
  cadenceLabelZh: string;
  systemGuidanceZh: string;
};

export type WatchlistItemDetail = {
  ticker: string;
  displayName: string;
  isEtf: boolean;
  coverageTier: CoverageTier;
  source: WatchlistSource;
  note: string | null;
  addedAt: string;
};

export const CURRENT_AI_CONSENT_DISCLOSURE_VERSION = "2027-01-02-v1";
export const AI_CONSENT_REQUIRED_CODE = "ai_consent_required";
export const AI_CONSENT_REQUIRED_MESSAGE_ZH =
  "请先在「设置 → AI 数据共享」中阅读并同意第三方 AI 数据共享说明后再使用此功能。";

export type UserAiConsent = {
  granted: boolean;
  active: boolean;
  disclosureVersion: string | null;
  requiredDisclosureVersion: string;
  grantedAt: string | null;
  revokedAt: string | null;
  updatedAt: string | null;
};

export const userAiConsentPatchSchema = z.object({
  granted: z.boolean(),
  disclosureVersion: z.string().trim().min(1).max(64).optional(),
});
export type UserAiConsentPatch = z.infer<typeof userAiConsentPatchSchema>;

export type UserProfileBundle = {
  email: string;
  displayName: string;
  watchlist: string[];
  watchlistItems: WatchlistItemDetail[];
  investmentProfile: UserInvestmentProfile;
  reportingPolicy: DerivedReportingPolicy;
  aiConsent: UserAiConsent;
};

export type DeliveryTier = "p0_immediate" | "p1_buffer" | "p2_silent";
