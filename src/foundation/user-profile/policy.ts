import type {
  DeliveryTier,
  DerivedReportingPolicy,
  InvestmentPrimaryStyle,
  ProactiveDetector,
  QuietHours,
  ReportingCadence,
  ReportTemplate,
  TonePersona,
  UserInvestmentProfile,
} from "./contract.ts";

const STYLE_LABELS_ZH: Record<InvestmentPrimaryStyle, string> = {
  fundamental_long_term: "基本面长期投资",
  value_contrarian: "价值逆向投资",
  growth_momentum: "成长动量投资",
  technical_swing: "技术面波段交易",
  income_dividend: "红利现金流投资",
  options_overlay: "期权增强策略",
  hybrid: "基本面 + 技术面混合",
};

const CADENCE_LABELS_ZH: Record<ReportingCadence, string> = {
  realtime_plus_daily: "关键预警即时 + 盘前快报",
  realtime_plus_weekly: "关键预警即时 + 周度复盘",
  weekly_only: "仅每周汇总简报",
};

const DEFAULT_QUIET_HOURS: QuietHours = {
  enabled: true,
  startHour: 23,
  endHour: 7,
};

type StylePreset = {
  highPriorityDetectors: ProactiveDetector[];
  mutedDetectors: ProactiveDetector[];
  defaultCadence: ReportingCadence;
  reportTemplate: ReportTemplate;
  tonePersona: TonePersona;
  maxDailyP0: number;
  guidanceNoteZh: string;
};

const STYLE_PRESETS: Record<InvestmentPrimaryStyle, StylePreset> = {
  fundamental_long_term: {
    highPriorityDetectors: [
      "valuation_band",
      "research_published",
      "earnings_preview",
      "macro_signal",
      "portfolio_risk",
    ],
    mutedDetectors: ["technical_swing"],
    defaultCadence: "realtime_plus_weekly",
    reportTemplate: "pm_memo",
    tonePersona: "partner",
    maxDailyP0: 4,
    guidanceNoteZh: "优先汇报公司护城河、财报质量、现金流转化、估值安全边际与宏观折现率影响；过滤日内技术噪声，默认用「核心结论 → 关键数据与逻辑 → 仓位选项」三段式短气泡汇报。",
  },
  value_contrarian: {
    highPriorityDetectors: [
      "valuation_band",
      "research_published",
      "macro_signal",
      "price_guardrail",
      "portfolio_risk",
    ],
    mutedDetectors: ["technical_swing"],
    defaultCadence: "realtime_plus_weekly",
    reportTemplate: "deep_dive",
    tonePersona: "challenger",
    maxDailyP0: 4,
    guidanceNoteZh: "重点突出下行保护、安全边际、资产负债表韧性与信用利差变化；当用户追高或放松估值标准时温和挑战假设，提示潜在价值陷阱与证伪条件。",
  },
  growth_momentum: {
    highPriorityDetectors: [
      "research_published",
      "earnings_preview",
      "technical_swing",
      "price_guardrail",
      "portfolio_risk",
    ],
    mutedDetectors: [],
    defaultCadence: "realtime_plus_daily",
    reportTemplate: "concise_bullets",
    tonePersona: "partner",
    maxDailyP0: 6,
    guidanceNoteZh: "重点关注营收加速/减速、指引上修、量价突破与关键支撑位；同时提醒高估值弹性头寸在利率上行期的回撤与仓位漂移风险。",
  },
  technical_swing: {
    highPriorityDetectors: [
      "technical_swing",
      "price_guardrail",
      "option_expiry",
      "earnings_preview",
      "portfolio_risk",
    ],
    mutedDetectors: [],
    defaultCadence: "realtime_plus_daily",
    reportTemplate: "concise_bullets",
    tonePersona: "concise_trader",
    maxDailyP0: 8,
    guidanceNoteZh: "用极简交易员风格直接给出关键均线（MA20/50/200）、RSI14、ATR 波动幅度、突破/跌破位与财报/期权风险窗口；少讲十年期宏大叙事，直奔盈亏比与止损纪律。",
  },
  income_dividend: {
    highPriorityDetectors: [
      "research_published",
      "macro_signal",
      "price_guardrail",
      "portfolio_risk",
    ],
    mutedDetectors: ["technical_swing"],
    defaultCadence: "realtime_plus_weekly",
    reportTemplate: "deep_dive",
    tonePersona: "challenger",
    maxDailyP0: 3,
    guidanceNoteZh: "重点跟踪自由现金流覆盖率、债务再融资成本、无风险利率对比与股息可持续性；过滤短期价格波动。",
  },
  options_overlay: {
    highPriorityDetectors: [
      "option_expiry",
      "earnings_preview",
      "price_guardrail",
      "technical_swing",
      "portfolio_risk",
    ],
    mutedDetectors: [],
    defaultCadence: "realtime_plus_daily",
    reportTemplate: "concise_bullets",
    tonePersona: "concise_trader",
    maxDailyP0: 6,
    guidanceNoteZh: "优先盯紧期权到期天数（DTE）、实值指派与接货资金、跨财报日波动率风险及卖方保证金缓冲。",
  },
  hybrid: {
    highPriorityDetectors: [
      "valuation_band",
      "research_published",
      "technical_swing",
      "earnings_preview",
      "macro_signal",
      "option_expiry",
      "price_guardrail",
      "portfolio_risk",
    ],
    mutedDetectors: [],
    defaultCadence: "realtime_plus_daily",
    reportTemplate: "pm_memo",
    tonePersona: "partner",
    maxDailyP0: 5,
    guidanceNoteZh: "先看基本面与估值赔率，再结合技术面趋势与关键价位判断节奏；遇到「低估 + 技术企稳」或重大基本面变化时优先强提醒，孤立噪声降级汇总。",
  },
};

export function defaultInvestmentProfile(
  profileId: string,
  nowIso = new Date().toISOString(),
): UserInvestmentProfile {
  return {
    profileId,
    onboardingStatus: "not_started",
    onboardingStep: "style",
    primaryStyle: "hybrid",
    secondaryStyles: [],
    holdingHorizon: "medium_1_3y",
    riskTolerance: "moderate",
    maxDrawdownPct: null,
    decisionFramework: {},
    reportingPrefs: {},
    timezone: "Asia/Shanghai",
    profileVersion: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export function normalizeTimezone(raw: string | null | undefined): string {
  const candidate = (raw ?? "").trim();
  if (!candidate) return "Asia/Shanghai";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    return "Asia/Shanghai";
  }
}

export function deriveReportingPolicy(profile: UserInvestmentProfile): DerivedReportingPolicy {
  const preset = STYLE_PRESETS[profile.primaryStyle] ?? STYLE_PRESETS.hybrid;
  const prefs = profile.reportingPrefs ?? {};
  const enabledOverride = new Set(prefs.enabledDetectors ?? []);
  const mutedSet = new Set<ProactiveDetector>(prefs.mutedDetectors ?? preset.mutedDetectors);
  for (const detector of enabledOverride) {
    mutedSet.delete(detector);
  }
  const highSet = new Set<ProactiveDetector>(preset.highPriorityDetectors);
  for (const detector of enabledOverride) {
    highSet.add(detector);
  }
  for (const detector of mutedSet) {
    highSet.delete(detector);
  }

  const defaultCadence = prefs.cadence ?? preset.defaultCadence;
  const reportTemplate = prefs.reportTemplate ?? preset.reportTemplate;
  const tonePersona = prefs.tonePersona ?? preset.tonePersona;
  const maxDailyP0 = prefs.maxDailyP0 ?? preset.maxDailyP0;
  const quietHours: QuietHours = {
    enabled: prefs.quietHours?.enabled ?? DEFAULT_QUIET_HOURS.enabled,
    startHour: prefs.quietHours?.startHour ?? DEFAULT_QUIET_HOURS.startHour,
    endHour: prefs.quietHours?.endHour ?? DEFAULT_QUIET_HOURS.endHour,
  };
  const pushPrivacyMode = prefs.pushPrivacyMode ?? "masked";
  const styleLabelZh = STYLE_LABELS_ZH[profile.primaryStyle];
  const cadenceLabelZh = CADENCE_LABELS_ZH[defaultCadence];

  const horizonMap: Record<UserInvestmentProfile["holdingHorizon"], string> = {
    short_days_weeks: "短线（数天至数周）",
    swing_weeks_months: "波段（数周至数月）",
    medium_1_3y: "中期（1–3 年）",
    long_3y_plus: "长期（3 年以上）",
  };
  const riskMap: Record<UserInvestmentProfile["riskTolerance"], string> = {
    conservative: "保守型",
    moderate: "均衡型",
    aggressive: "进取型",
  };

  const parts = [
    `当前投资方式：${styleLabelZh}`,
    `周期：${horizonMap[profile.holdingHorizon]}`,
    `风险偏好：${riskMap[profile.riskTolerance]}${profile.maxDrawdownPct ? `（目标最大回撤 ≤ ${profile.maxDrawdownPct}%）` : ""}`,
    `汇报节律：${cadenceLabelZh}`,
  ];
  if (profile.decisionFramework.hurdleRatePct) {
    parts.push(`最低回报要求：${profile.decisionFramework.hurdleRatePct}%`);
  }
  if (profile.decisionFramework.marginOfSafetyPct) {
    parts.push(`安全边际要求：≥ ${profile.decisionFramework.marginOfSafetyPct}%`);
  }

  const systemGuidanceZh = `${parts.join("｜")}\n汇报策略：${preset.guidanceNoteZh}`;

  return {
    primaryStyle: profile.primaryStyle,
    highPriorityDetectors: [...highSet],
    mutedDetectors: [...mutedSet],
    defaultCadence,
    reportTemplate,
    tonePersona,
    maxDailyP0,
    quietHours,
    pushPrivacyMode,
    styleLabelZh,
    cadenceLabelZh,
    systemGuidanceZh,
  };
}

function localHourInTimezone(date: Date, timeZone: string): number {
  const tz = normalizeTimezone(timeZone);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour12: false,
    hour: "2-digit",
  }).formatToParts(date);
  const raw = Number(parts.find((p) => p.type === "hour")?.value ?? "12");
  return raw === 24 ? 0 : raw;
}

export function isWithinQuietHours(date: Date, timeZone: string, quietHours: QuietHours): boolean {
  if (!quietHours.enabled) return false;
  const hour = localHourInTimezone(date, timeZone);
  const { startHour, endHour } = quietHours;
  if (startHour === endHour) return false;
  if (startHour < endHour) {
    return hour >= startHour && hour < endHour;
  }
  return hour >= startHour || hour < endHour;
}

export function classifyDeliveryTier(
  policy: DerivedReportingPolicy,
  input: {
    detector: ProactiveDetector;
    severity: "info" | "watch" | "high";
    timezone?: string;
    criticalOverride?: boolean;
    nowDate?: Date;
    p0SentToday?: number;
  },
): DeliveryTier {
  if (input.criticalOverride) return "p0_immediate";
  if (policy.mutedDetectors.includes(input.detector)) return "p2_silent";

  const isHighPriority = policy.highPriorityDetectors.includes(input.detector);
  const nowDate = input.nowDate ?? new Date();
  const tz = normalizeTimezone(input.timezone);
  const quiet = isWithinQuietHours(nowDate, tz, policy.quietHours);
  const overBudget = (input.p0SentToday ?? 0) >= policy.maxDailyP0;

  if (policy.defaultCadence === "weekly_only") {
    return input.severity === "high" && isHighPriority ? "p1_buffer" : "p2_silent";
  }

  if (input.severity === "high" && isHighPriority) {
    if (quiet || overBudget) return "p1_buffer";
    return "p0_immediate";
  }

  if (input.severity === "watch" && isHighPriority) {
    return "p1_buffer";
  }

  if (input.severity === "info" && isHighPriority) {
    return "p2_silent";
  }

  return input.severity === "high" ? "p1_buffer" : "p2_silent";
}

export function zonedDateParts(date: Date, timeZone: string): {
  year: number;
  month: number;
  day: number;
  weekday: number;
  hour: number;
  minute: number;
} {
  const tz = normalizeTimezone(timeZone);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const weekdayMap: Record<string, number> = {
    Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
  };
  const hourRaw = Number(get("hour"));
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    weekday: weekdayMap[get("weekday")] ?? 0,
    hour: hourRaw === 24 ? 0 : hourRaw,
    minute: Number(get("minute")),
  };
}

/** Converts a local wall-clock time in an IANA timezone to the exact UTC Date (DST-safe). */
export function zonedTimeToUtc(
  target: { year: number; month: number; day: number; hour: number; minute: number },
  timeZone: string,
): Date {
  const tz = normalizeTimezone(timeZone);
  let guessMs = Date.UTC(target.year, target.month - 1, target.day, target.hour, target.minute, 0);
  // Two refinement passes converge cleanly across DST boundaries.
  for (let i = 0; i < 2; i++) {
    const observed = zonedDateParts(new Date(guessMs), tz);
    const observedAsUtc = Date.UTC(observed.year, observed.month - 1, observed.day, observed.hour, observed.minute, 0);
    const desiredAsUtc = Date.UTC(target.year, target.month - 1, target.day, target.hour, target.minute, 0);
    guessMs += desiredAsUtc - observedAsUtc;
  }
  return new Date(guessMs);
}

/**
 * Computes the next exact UTC digest fire timestamp:
 * - `realtime_plus_daily`: next US weekday at 08:30 America/New_York (DST-safe).
 * - `realtime_plus_weekly` / `weekly_only`: next Sunday at 20:00 in user's local IANA timezone.
 */
export function computeNextDigestUtc(
  cadence: ReportingCadence,
  timezone: string,
  nowDate = new Date(),
): Date {
  const nowMs = nowDate.getTime();
  if (cadence === "realtime_plus_daily") {
    const nyTz = "America/New_York";
    const base = zonedDateParts(nowDate, nyTz);
    for (let offsetDays = 0; offsetDays <= 7; offsetDays++) {
      const probe = new Date(Date.UTC(base.year, base.month - 1, base.day + offsetDays, 12, 0, 0));
      const p = zonedDateParts(probe, nyTz);
      if (p.weekday === 0 || p.weekday === 6) continue;
      const candidate = zonedTimeToUtc(
        { year: p.year, month: p.month, day: p.day, hour: 8, minute: 30 },
        nyTz,
      );
      if (candidate.getTime() > nowMs + 60_000) return candidate;
    }
  }

  const userTz = normalizeTimezone(timezone);
  const base = zonedDateParts(nowDate, userTz);
  for (let offsetDays = 0; offsetDays <= 8; offsetDays++) {
    const probe = new Date(Date.UTC(base.year, base.month - 1, base.day + offsetDays, 12, 0, 0));
    const p = zonedDateParts(probe, userTz);
    if (p.weekday !== 0) continue;
    const candidate = zonedTimeToUtc(
      { year: p.year, month: p.month, day: p.day, hour: 20, minute: 0 },
      userTz,
    );
    if (candidate.getTime() > nowMs + 60_000) return candidate;
  }
  return new Date(nowMs + 7 * 24 * 60 * 60_000);
}
