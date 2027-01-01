import { EVENT_TYPES, TASK_NAMES, type EventDetail, type EventType, type TaskName } from "./registry.ts";

export const EVENTS_QUEUE_NAME = "spontra-pipeline-events";
export const TASKS_QUEUE_NAME = "spontra-pipeline-tasks";
export const DEAD_QUEUE_NAME = "spontra-pipeline-dlq";

export type EventMessage = {
  v: 1; kind: "event"; id: string; causeId: string | null; type: EventType; ticker: string;
  cik: string | null; task: TaskName | null; detail: EventDetail | null; at: string;
};

export type TaskMessage = {
  v: 1; kind: "task"; id: string; causeId: string; task: TaskName; ticker: string; dueAt: string;
};

const TICKER = /^(?:\*|[A-Z][A-Z0-9.-]{0,11})$/;
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

export function readEventMessage(body: unknown): EventMessage | null {
  if (!record(body) || body.v !== 1 || body.kind !== "event" || typeof body.id !== "string" || typeof body.ticker !== "string") return null;
  if (body.type === "earnings.card.requested") {
    if (!TICKER.test(body.ticker) || body.ticker === "*" || !record(body.detail)
      || typeof body.detail.publicationId !== "string" || !/^pub_earnings_[A-Z0-9.-]+_\d+_[a-f0-9]{8}$/.test(body.detail.publicationId)
      || typeof body.detail.contentSha256 !== "string" || !/^[a-f0-9]{64}$/.test(body.detail.contentSha256)) return null;
  } else if (body.type === "news.researched") {
    if (!/^[A-Z0-9][A-Z0-9.-]{0,15}$/.test(body.ticker) || !record(body.detail)
      || typeof body.detail.runId !== "string" || !/^res_news_[A-Z0-9.-]+_[\w-]{1,64}$/.test(body.detail.runId)) return null;
  } else if (!TICKER.test(body.ticker)) return null;
  if (!EVENT_TYPES.includes(body.type as EventType)) return null;
  if (body.task !== null && !TASK_NAMES.includes(body.task as TaskName)) return null;
  return body as EventMessage;
}

export function readTaskMessage(body: unknown): TaskMessage | null {
  if (!record(body) || body.v !== 1 || body.kind !== "task" || typeof body.id !== "string" || typeof body.dueAt !== "string" || typeof body.ticker !== "string" || !TICKER.test(body.ticker)) return null;
  return TASK_NAMES.includes(body.task as TaskName) ? (body as TaskMessage) : null;
}
