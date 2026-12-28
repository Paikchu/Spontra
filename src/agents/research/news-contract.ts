import { sha256 } from "../../lib/sha256.ts";
import { z } from "zod";

// News research contains only public information. Account context belongs to UserAgent.
export type NewsLead = {
  ticker: string;
  title: string;
  summary: string;
  url: string;
  publishedAt: string;
  previous?: { runId: string };
  revision?: string;
};

export async function newsArticleFingerprint(lead: NewsLead): Promise<string> {
  if (lead.revision === undefined) return sha256(lead.url);
  if (!lead.previous?.runId || !/^[0-9a-f]{64}$/.test(lead.revision)) throw new Error("新闻更新缺少有效的版本或前次调研。");
  return sha256(lead.url + "\n" + lead.revision);
}

export type NewsEvidence = {
  kind: "filing" | "company" | "regulator" | "media";
  title: string;
  url: string;
  publishedAt: string;
  quote: string;
};

export type NewsFinding = {
  eventKey: string;
  ticker: string;
  title: string;
  summary: string;
  preview?: { title: string; body: string };
  story?: { subject: string; milestone: string; scope?: "issuer" | "shared" };
  participants?: Array<{ ticker: string; role: string }>;
  impact: string;
  publishedAt: string;
  // First disclosure of this change, not the article's publication or a future execution date.
  developmentAt?: string;
  developmentSource?: string;
  change?: string;
  sourceUrl: string;
  severity: "watch" | "high";
  research: {
    verdict: "confirmed" | "clarified" | "reported" | "unverified" | "unchanged";
    watchFor: string;
    sources: NewsEvidence[];
  };
};

// Lower-case "article" cannot collide with a legacy (upper-case) ticker.
export const articleNewsSubject = (fingerprint: string) => `news:article:${fingerprint}`;
export const issuerNewsSubject = (ticker: string, fingerprint: string) => `news:${ticker}:${fingerprint}`;

const instant = z.iso.datetime({ offset: true });
const development = z.union([instant, z.iso.date()]);

function withinWindow(value: string, now: number): boolean {
  const at = Date.parse(value);
  return Number.isFinite(now) && at >= now - 86_400_000 && at <= now;
}

export function isFreshPublication(publishedAt: string, now: number): boolean {
  return instant.safeParse(publishedAt).success && withinWindow(publishedAt, now);
}

export function isFreshNews(finding: Pick<NewsFinding, "publishedAt" | "developmentAt">, now: number): boolean {
  const at = finding.developmentAt;
  return isFreshPublication(finding.publishedAt, now) && typeof at === "string" &&
    development.safeParse(at).success && withinWindow(at, now);
}
