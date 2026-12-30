import type { Feature, Layer } from "../foundation/policy/features-contract.ts";
import { isOfferingForm, isProxyForm } from "../foundation/sec-filings/sec-events/events-runtime.ts";
import { reportedForm } from "./filing-forms.ts";

export const EVENT_TYPES = [
  "activity.indexed", "activity.published",
  "company.added", "filing.discovered", "collection.requested", "maintenance.requested",
  "financials.published", "filing.archived", "archive.superseded", "archive.requested",
  "filing.material.requested", "filing.material.ready",
  "map.derived", "extract.published", "filings.indexed", "fundamentals.updated",
  "task.version_changed",
  "transcript.stored", "events.published",
  "research.published", "earnings.card.requested", "news.researched", "valuation.review_requested",
  "presentation.unresolved",
  "feature.settings",
] as const;
export type EventType = typeof EVENT_TYPES[number];

export const TASK_NAMES = [
  "sec-activity", "collect", "history", "reproject", "maintenance", "transcript", "archive", "filing-material",
  "map-derive", "archive-prune",
  "fundamentals", "events", "extract",
  "research-business", "research-earnings", "research-valuation",
  "storage-sweep", "presentation",
] as const;
export type TaskName = typeof TASK_NAMES[number];

export type EventDetail = {
  runId?: string;
  mode?: "accession-only";
  requestId?: string;
  form?: string;
  items?: string;
  accession?: string;
  feature?: Layer;
  transcriptId?: string;
  historical?: boolean;
  periodEnd?: string;
  fiscalYear?: number;
  fiscalQuarter?: number;
  provider?: string;
  publicationId?: string;
  contentSha256?: string;
  skillId?: "earnings" | "business" | "expectations" | "valuation";
  subjectKey?: string;
  versionNumber?: number;
};

export type PipelineEvent = {
  type: EventType;
  ticker: string;
  cik?: string | null;
  task?: TaskName | null;
  detail?: EventDetail | null;
};

export type TaskScope = "map" | Feature | "global" | "publication";
export type TaskMeta = {
  emits: readonly EventType[];
  debounceMs: number;
  maxWaitMs: number;
  scope: TaskScope;
};

const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE;

export const TASKS: Record<TaskName, TaskMeta> = {
  "sec-activity": { emits: ["activity.published", "events.published"], debounceMs: SECOND, maxWaitMs: 5 * SECOND, scope: "filings" },
  "collect": { emits: ["financials.published", "filing.archived", "archive.superseded", "presentation.unresolved"], debounceMs: 30 * SECOND, maxWaitMs: 5 * MINUTE, scope: "map" },
  "archive": { emits: ["filing.material.requested"], debounceMs: 30 * SECOND, maxWaitMs: 5 * MINUTE, scope: "map" },
  "filing-material": { emits: ["filing.material.ready", "events.published", "activity.indexed"], debounceMs: SECOND, maxWaitMs: MINUTE, scope: "publication" },
  "history": { emits: ["filing.archived", "archive.superseded"], debounceMs: MINUTE, maxWaitMs: 10 * MINUTE, scope: "map" },
  "reproject": { emits: ["filing.archived", "archive.superseded"], debounceMs: 0, maxWaitMs: 0, scope: "map" },
  "maintenance": { emits: ["financials.published", "filing.archived", "archive.superseded"], debounceMs: 0, maxWaitMs: 0, scope: "global" },
  "transcript": { emits: ["transcript.stored"], debounceMs: MINUTE, maxWaitMs: 10 * MINUTE, scope: "global" },
  "map-derive": { emits: ["map.derived"], debounceMs: 30 * SECOND, maxWaitMs: 5 * MINUTE, scope: "map" },
  "archive-prune": { emits: [], debounceMs: 24 * HOUR, maxWaitMs: 24 * HOUR, scope: "map" },
  "fundamentals": { emits: ["fundamentals.updated"], debounceMs: MINUTE, maxWaitMs: 10 * MINUTE, scope: "map" },
  "events": { emits: ["events.published", "filings.indexed"], debounceMs: MINUTE, maxWaitMs: 10 * MINUTE, scope: "map" },
  "extract": { emits: ["extract.published"], debounceMs: MINUTE, maxWaitMs: 10 * MINUTE, scope: "map" },
  "research-business": { emits: ["research.published"], debounceMs: MINUTE, maxWaitMs: 10 * MINUTE, scope: "tree" },
  // The task launches a separate agent. Only its business and earnings publications trigger this task.
  "research-valuation": { emits: [], debounceMs: 2 * MINUTE, maxWaitMs: 10 * MINUTE, scope: "valuation" },
  "research-earnings": { emits: ["research.published"], debounceMs: MINUTE, maxWaitMs: 10 * MINUTE, scope: "filings" },
  "storage-sweep": { emits: [], debounceMs: MINUTE, maxWaitMs: 10 * MINUTE, scope: "global" },
  "presentation": { emits: ["maintenance.requested"], debounceMs: 2 * MINUTE, maxWaitMs: 30 * MINUTE, scope: "map" },
};

const form = (event: PipelineEvent) => event.detail?.form ?? "";
const PERIODIC = /^(?:10-[QK]|20-F|40-F)(?:\/A)?$/;
const ANNUAL = /^(?:10-K|20-F|40-F)(?:\/A)?$/;

export type Subscription = { task: TaskName; when?: (event: PipelineEvent) => boolean };
export const SUBSCRIPTIONS: Partial<Record<EventType, readonly Subscription[]>> = {
  "activity.indexed": [{ task: "sec-activity" }],
  "activity.published": [{ task:"research-earnings", when:e => !e.detail?.historical && e.detail?.skillId === "earnings" }],
  "filing.discovered": [
    { task: "events", when: (e) => PERIODIC.test(form(e)) || /^(?:8-K|6-K|4)(?:\/A)?$/.test(form(e)) || isOfferingForm(form(e)) || isProxyForm(form(e)) },
  ],
  "company.added": [{ task: "events" }, { task: "presentation" }],
  "filings.indexed": [{ task: "research-earnings" }],
  "archive.requested": [{ task: "archive" }],
  "filing.material.requested": [{ task: "filing-material" }],
  "filing.material.ready": [
    { task: "sec-activity" },
    { task: "research-valuation", when: e => reportedForm(form(e)) || isOfferingForm(form(e)) },
    { task: "research-earnings", when: (e) => reportedForm(form(e)) },
    { task: "research-business", when: (e) => ANNUAL.test(form(e)) },
    { task: "collect", when: (e) => PERIODIC.test(form(e)) || /^(?:6-K|8-K)/.test(form(e)) },
  ],
  "collection.requested": [{ task: "collect" }, { task: "history" }],
  "maintenance.requested": [{ task: "maintenance" }],
  "financials.published": [
    { task: "fundamentals" },
    { task: "map-derive" },
    { task: "history" },
    { task: "research-business" },
  ],
  "filing.archived": [
    { task: "map-derive" },
    { task: "transcript", when: (e) => /^(?:10-[QK]|20-F|40-F|6-K)(?:\/A)?$/.test(form(e)) },
    { task: "storage-sweep" },
  ],
  "archive.superseded": [{ task: "archive-prune" }],
  "transcript.stored": [{ task: "research-earnings", when: e => !e.detail?.historical }],
  "map.derived": [{ task: "extract" }, {task:"research-valuation"}],
  "research.published": [{task:"research-valuation",when:e=>e.detail?.skillId==="business"||e.detail?.skillId==="earnings"}],
  "valuation.review_requested": [{task:"research-valuation"}],
  "presentation.unresolved": [{ task: "presentation" }],
  "feature.settings": [
    { task: "sec-activity", when: e => e.detail?.feature === "filings" },
    { task: "research-valuation", when: e => e.detail?.feature === "valuation" },
    { task: "extract", when: (e) => e.detail?.feature === "filings" },
    { task: "research-earnings", when: (e) => e.detail?.feature === "filings" },
    { task: "research-business", when: (e) => e.detail?.feature === "tree" },
  ],
};

export const SOURCES: Record<string, readonly EventType[]> = {
  "sec-discovery": ["activity.indexed", "company.added", "filing.discovered", "collection.requested", "archive.requested"],
  "admin": ["company.added", "collection.requested", "maintenance.requested", "presentation.unresolved", "feature.settings"],
  "invocation": ["task.version_changed"],
  "filing-material-store": ["filing.material.requested"],
  "research-agent": ["research.published", "earnings.card.requested", "news.researched"],
  "valuation-calendar": ["valuation.review_requested"],
};

export function validateRegistry(): string[] {
  const errors: string[] = [];
  const emitted = new Set<EventType>([
    ...Object.values(SOURCES).flat(),
    ...TASK_NAMES.flatMap((task) => TASKS[task].emits),
  ]);
  for (const [type, subscriptions] of Object.entries(SUBSCRIPTIONS) as Array<[EventType, readonly Subscription[]]>) {
    if (!EVENT_TYPES.includes(type)) errors.push(`unknown event ${type}`);
    if (type === "task.version_changed") errors.push("task.version_changed is routed by name and cannot be subscribed");
    if (!emitted.has(type)) errors.push(`${type} is subscribed but nothing emits it`);
    for (const { task } of subscriptions) {
      if (!TASK_NAMES.includes(task)) errors.push(`${type} subscribes unknown task ${task}`);
    }
  }
  for (const task of TASK_NAMES) {
    const meta = TASKS[task];
    if (meta.maxWaitMs < meta.debounceMs) errors.push(`${task} waits less than its debounce`);
    if (meta.maxWaitMs > 24 * HOUR) errors.push(`${task} waits longer than a queue message can be delayed`);
  }
  const next = (task: TaskName) => TASKS[task].emits.flatMap((type) => (SUBSCRIPTIONS[type] ?? []).map((s) => s.task));
  const visit = (task: TaskName, path: TaskName[]): void => {
    if (path.includes(task)) {
      errors.push(`loop: ${[...path, task].join(" → ")}`);
      return;
    }
    for (const child of new Set(next(task))) visit(child, [...path, task]);
  };
  for (const task of TASK_NAMES) visit(task, []);
  return [...new Set(errors)];
}
