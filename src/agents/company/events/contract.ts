export type ExternalEventCategory =
  | "product_launch"
  | "regulatory_policy"
  | "litigation_antitrust"
  | "commercial_partnership"
  | "supply_chain"
  | "macro_shock"
  | "other";

export type ExternalEventSource = {
  id: string;
  title: string;
  url: string;
  publisher: string;
  publishedAt: string;
  excerpt: string;
};

export type EventCatalystImpact = {
  direction: "positive" | "negative" | "mixed" | "uncertain";
  affectedSegments: string[];
  transmissionChannel: string;
  verificationCondition: string;
};

export type ExternalCompanyEvent = {
  eventId: string;
  ticker: string;
  category: ExternalEventCategory;
  headline: string;
  summary: string;
  occurredAt: string;
  impact: EventCatalystImpact;
  sources: ExternalEventSource[];
};

export type CompanyEventsFeedResponse = {
  schemaVersion: "company-external-events.v1";
  ticker: string;
  status: "ready" | "unavailable" | "planned";
  events: ExternalCompanyEvent[];
};
