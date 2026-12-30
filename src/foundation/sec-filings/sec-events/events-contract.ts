export type EventClass =
  | "earnings" | "guidance" | "executive" | "insider" | "deal" | "financing" | "capital_return" | "vote" | "legal" | "other";

export type OfferingForm = "S-3" | "S-3/A" | "S-3ASR" | "F-3" | "F-3/A" | "F-3ASR" | "424B1" | "424B2" | "424B3" | "424B4" | "424B5" | "424B7" | "FWP";
export type ProxyForm = "DEF 14A" | "DEFM14A";

export type EventForm = "8-K" | "8-K/A" | "6-K" | "6-K/A" | "4" | "4/A" | OfferingForm | ProxyForm;

export type InsiderTransactionCode = "S" | "P" | "M" | "F" | "A" | "G" | "D" | "C" | "J" | "X" | "W" | "I" | "Z" | "L" | "U" | "O" | "E" | "H" | "K";

export type InsiderLine = {
  date: string;
  code: InsiderTransactionCode;
  acquiredDisposed: "A" | "D";
  shares: number;
  price: number | null;
  ownedAfter: number | null;
  ownership: "D" | "I";
  derivative: boolean;
};

export type InsiderTransaction = {
  completeTransaction?: boolean;
  issuerCik?: string | null;
  issuerTradingSymbol?: string | null;
  ownerCik: string;
  ownerName: string;
  title: string | null;
  isDirector: boolean;
  isOfficer: boolean;
  isTenPercentOwner: boolean;
  rule10b51: boolean | null;
  planAdoptedOn: string | null;
  securityTitle: string;
  lines: InsiderLine[];
  sold: { shares: number; proceeds: number | null; averagePrice: number | null; pricedShares?: number } | null;
  bought: { shares: number; cost: number | null; averagePrice: number | null; pricedShares?: number } | null;
  exercised: number;
  heldAfter: number | null;
  footnotes: string[];
  espp?: boolean;
  taxWithholding?: boolean;
};

export type EventImportance = "key" | "normal" | "routine";

export type EventExhibit = { type: string; title: string; url: string };

export type EventSummary = {
  decision?: import("./brief.ts").Decision;
  evidence?: string[];
  headline: string;
  bullets: Array<{ label: string; detail: string; importance: "high" | "medium" | "low" }>;
  analystView: string;
  eventCategory: "earnings_update" | "guidance" | "m&a" | "executive" | "legal" | "other" | null;
  generatedAt: string;
};

export type CompanyEvent = {
  id: string;
  ticker: string;
  form: string;
  analysisStatus?: "pending" | "ready" | "unavailable";
  financial?: boolean;
  reviewStatus?: "none" | "pending" | "running" | "ready" | "failed" | "verify";
  subtype?: string;
  group?: import("./brief.ts").Decision["group"];
  filedAt: string;
  acceptedAt?: string;
  eventDate: string;
  items: string[];
  class: EventClass;
  description: string;
  title: string | null;
  importance: EventImportance;
  edgarUrl: string;
  documentUrl: string;
  exhibits: EventExhibit[];
  summary: EventSummary | null;
  insider: InsiderTransaction | null;
};

export type EventsPublication = {
  schemaVersion: "events.v1";
  ticker: string;
  checkedAt: string;
  events: CompanyEvent[];
  pendingInsider: number;
};

export type EventsResponse = {
  schemaVersion: "events-response.v1";
  status: "ready" | "preparing";
  events: EventsPublication | null;
};
