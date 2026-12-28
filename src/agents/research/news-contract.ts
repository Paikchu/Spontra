// News research contains only public information. Account context belongs to UserAgent.
export type NewsLead = {
  ticker: string;
  title: string;
  summary: string;
  url: string;
  publishedAt: string;
};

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
