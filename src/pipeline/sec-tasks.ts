import { analyzeActivity } from "./sec-activity.ts";
import { readEventsPublication } from "../foundation/sec-filings/sec-events/events-runtime.ts";
import { refreshCompanyEvents, secAccessPaused } from "../foundation/sec-filings/sec-events/workflow.ts";
import { eventsCacheKey } from "../foundation/sec-filings/sec-events/read.ts";
import { refreshSecFundamentals } from "../foundation/financials/fundamentals/refresh.ts";
import { D1SecRepository } from "../foundation/sec-filings/sec/d1.ts";
import type { TaskImplementation, TaskOutcome } from "./tasks.ts";

const SECOND = 1000, MINUTE = 60 * SECOND;

export const SEC_TASKS = {
  "sec-activity": { version: "sec-activity.v2", run: (env,ticker) => analyzeActivity(env,ticker) },
  fundamentals: {
    version: "fundamentals.v2",
    async run(env, ticker, { now, causeId }): Promise<TaskOutcome> {
      const result = await refreshSecFundamentals({ DB: env.DB!, SEC_USER_AGENT: env.SEC_USER_AGENT }, ticker, fetch, now, causeId);
      return result.retryAfterMs ? { status: "later", afterMs: result.retryAfterMs, detail: result } : { status: "done", detail: result };
    },
  },

  events: {
    version: "events.v6-archived-reports",
    async run(env, ticker, { now, causeId }): Promise<TaskOutcome> {
      if (env.EVENTS_ENABLED === "false") return { status: "done", detail: { skipped: "events disabled" } };
      const stored = await new D1SecRepository(env.DB!).getCache<unknown>(eventsCacheKey(ticker));
      const publication = stored ? readEventsPublication(stored.payload, ticker) : null;
      const forceList = !publication || publication.pendingInsider > 0 || now.getTime() - Date.parse(publication.checkedAt) > MINUTE;
      let result: Awaited<ReturnType<typeof refreshCompanyEvents>>;
      try { result = await refreshCompanyEvents(env, ticker, fetch, now, { forceList, causeId }); }
      catch (error) { if (secAccessPaused(error)) return { status: "later", afterMs: 15 * MINUTE, detail: { waiting: "SEC access paused" } }; throw error; }
      return result.pending && result.progressed ? { status: "later", afterMs: 2 * SECOND, detail: result } : { status: "done", detail: result };
    },
  },
} satisfies Record<string, TaskImplementation>;
