import type { AnalysisEnv } from "../operations.ts";
import { DEAD_QUEUE_NAME, EVENTS_QUEUE_NAME, readEventMessage, readTaskMessage, TASKS_QUEUE_NAME, type EventMessage } from "./messages.ts";
import { flushOutbox } from "./outbox.ts";
import { routeEvents } from "./router.ts";
import { runTaskMessage } from "./tasks.ts";
import { announceTaskVersions } from "./versions.ts";

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export async function pipelineEntry(env: AnalysisEnv): Promise<void> {
  try {
    const changed = await announceTaskVersions(env);
    if (changed.length) console.log(JSON.stringify({ event: "pipeline-versions", changed }));
  } catch (error) { console.error(JSON.stringify({ event: "pipeline-versions", error: errorText(error) })); }
  try { await flushOutbox(env); } catch (error) { console.error(JSON.stringify({ event: "pipeline-outbox", error: errorText(error) })); }
}

const backoff = (attempts: number) => Math.min(900, 60 * 2 ** Math.max(0, attempts - 1));

export async function handlePipelineQueue(batch: MessageBatch<unknown>, env: AnalysisEnv): Promise<void> {
  await pipelineEntry(env);
  if (batch.queue === EVENTS_QUEUE_NAME) {
    const events = batch.messages.map((m) => readEventMessage(m.body)).filter((e): e is EventMessage => e !== null);
    if (events.length < batch.messages.length) {
      console.error(JSON.stringify({ event: "pipeline-route", dropped: batch.messages.length - events.length }));
    }
    try {
      const result = await routeEvents(env, events);
      console.log(JSON.stringify({ event: "pipeline-route", ...result }));
      const newsRuns = new Set(events.flatMap(e => e.type === "news.researched" && e.detail?.runId ? [e.detail.runId] : []));
      if (newsRuns.size) {
        const { deliverNewsResearch } = await import("../agents/user/portfolio-risk/index.ts");
        for (const runId of newsRuns) {
          await deliverNewsResearch(env, runId).catch(() => {
            // The monitor retains this association for catch-up on the next scheduled wake.
            console.warn(JSON.stringify({ event: "portfolio-news-delivery-pending", runId }));
          });
        }
      }
      try {
        const { dispatchPipelineEventsToUserAgents } = await import("../agents/user/chat/index.ts");
        const fanout = await dispatchPipelineEventsToUserAgents(env, events.filter((event) => event.detail?.mode !== "accession-only"));
        if (fanout.dispatched > 0) {
          console.log(JSON.stringify({ event: "user-agent-research-fanout", ...fanout }));
        }
      } catch (fanoutError) {
        console.error(JSON.stringify({ event: "user-agent-research-fanout", error: errorText(fanoutError) }));
      }
      batch.ackAll();
    } catch (error) {
      console.error(JSON.stringify({ event: "pipeline-route", error: errorText(error) }));
      batch.retryAll({ delaySeconds: 10 });
    }
    return;
  }
  if (batch.queue === TASKS_QUEUE_NAME) {
    for (const item of batch.messages) {
      const message = readTaskMessage(item.body);
      if (!message) {
        console.error(JSON.stringify({ event: "pipeline-task", dropped: item.id }));
        item.ack();
        continue;
      }
      try {
        const result = await runTaskMessage(env, message);
        console.log(JSON.stringify({ event: "pipeline-task", task: message.task, ticker: message.ticker, ...result }));
        item.ack();
      } catch (error) {
        console.error(JSON.stringify({ event: "pipeline-task", task: message.task, ticker: message.ticker, attempts: item.attempts, error: errorText(error) }));
        item.retry({ delaySeconds: backoff(item.attempts) });
      }
    }
    await flushOutbox(env).catch((error) => console.error(JSON.stringify({ event: "pipeline-outbox", error: errorText(error) })));
    return;
  }
  if (batch.queue === DEAD_QUEUE_NAME) {
    for (const item of batch.messages) {
      const body = item.body as { kind?: string; type?: string; task?: string; ticker?: string } | null;
      const name = body?.kind === "task" ? body.task : body?.type;
      console.error(JSON.stringify({ event: "pipeline-dead", id: item.id, kind: body?.kind, name, ticker: body?.ticker, attempts: item.attempts }));
    }
    batch.ackAll();
    return;
  }
  console.error(JSON.stringify({ event: "pipeline-queue", unknown: batch.queue }));
  batch.retryAll();
}
