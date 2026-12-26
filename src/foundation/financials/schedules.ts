import type { CapitalSchedule, PublicCapitalStructure, ScheduleBucket, ScheduleKind } from "./capital-structure-contract.ts";
import type { FindingRef } from "../../lib/findings-contract.ts";
import type { Locale } from "../../lib/locale.ts";

export const DEBT_DUE_12M_REF = { schedule: { kind: "debtMaturities", bucket: 0 } } satisfies FindingRef;

export type SchedulePoint = { value: number; periodEnd: string; currency: string; accessions: string[] };

const DAY = 86400000;
const distance = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b));

function scheduleAt(capital: PublicCapitalStructure | null, kind: ScheduleKind, periodEnd: string): CapitalSchedule | null {
  const quarters = (capital?.quarters ?? []).filter(q => distance(q.periodEnd, periodEnd) <= 20 * DAY && q.schedules?.some(s => s.kind === kind))
    .sort((a, b) => distance(a.periodEnd, periodEnd) - distance(b.periodEnd, periodEnd) || b.periodEnd.localeCompare(a.periodEnd));
  return quarters[0]?.schedules?.find(s => s.kind === kind) ?? null;
}

const point = (schedule: CapitalSchedule, amount: string | null): SchedulePoint | null => {
  const value = amount === null ? NaN : Number(amount);
  return Number.isFinite(value) ? { value, periodEnd: schedule.asOf, currency: schedule.currency, accessions: [schedule.source.accession] } : null;
};

export function scheduleBucketAt(capital: PublicCapitalStructure | null, kind: ScheduleKind, bucket: number, periodEnd: string): SchedulePoint | null {
  const schedule = scheduleAt(capital, kind, periodEnd);
  const found = schedule?.buckets.find(b => b.from === bucket * 12);
  return schedule && found ? point(schedule, found.amount) : null;
}

export function scheduleTotalAt(capital: PublicCapitalStructure | null, kind: ScheduleKind, periodEnd: string): SchedulePoint | null {
  const schedule = scheduleAt(capital, kind, periodEnd);
  return schedule ? point(schedule, schedule.total) : null;
}

const SUBJECT: Record<Locale, Record<ScheduleKind, string>> = {
  en: { debtMaturities: "Debt due", leasePaymentsDue: "Lease payments due", purchaseObligations: "Purchase obligations due" },
  "zh-CN": { debtMaturities: "到期债务", leasePaymentsDue: "应付租赁款", purchaseObligations: "采购义务" },
};

export function scheduleBucketLabel(kind: ScheduleKind, bucket: ScheduleBucket, locale: Locale = "en"): string {
  const subject = SUBJECT[locale][kind];
  if (locale === "zh-CN") {
    const range = bucket.to === null ? `${bucket.from} 个月后` : bucket.from === 0 ? `${bucket.to} 个月内` : `${bucket.from + 1}–${bucket.to} 个月`;
    return `${range}${subject}`;
  }
  const range = bucket.to === null ? `after ${bucket.from} months` : bucket.from === 0 ? `within ${bucket.to} months` : `${bucket.from + 1}–${bucket.to} months`;
  return `${subject} ${range}`;
}
