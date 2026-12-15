import type { AnalysisEnv } from "../../operations.ts";
import { scheduledAnalysisPauses } from "../scheduled-analysis.ts";

export async function translationScheduled(env: Pick<AnalysisEnv, "DB">, ticker: string): Promise<boolean> {
  return (await scheduledAnalysisPauses(env.DB!)).at(ticker, "translate") === null;
}

export class TranslationPaused extends Error {}

export async function requireTranslationScheduled(env: Pick<AnalysisEnv, "DB">, ticker: string): Promise<void> {
  if (!await translationScheduled(env, ticker)) throw new TranslationPaused("translation is paused");
}

const MANUAL_REQUEST = /^translate:manual:([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/;
export const manualTranslationCause = (requestId: string): string => `translate:manual:${requestId}`;
export const manualTranslationRequest = (causeId?: string | null): string | undefined => MANUAL_REQUEST.exec(causeId ?? "")?.[1];

export async function hasManualTranslationReceipt(db: D1Database, ticker: string, requestId: string): Promise<boolean> {
  return !!await db.prepare(`SELECT 1 FROM sec_cache WHERE cache_key = ? AND json_extract(payload, '$.ticker') = ?
    AND json_extract(payload, '$.manual') = 1 AND json_extract(payload, '$.resetPending') IS NULL`)
    .bind(`translate:request:v1:${requestId}`, ticker).first();
}
