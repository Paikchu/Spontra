import type { WorkflowStepLike } from "../../lib/workflow-core.ts";
import type { PiRuntimeOutcome } from "./runtime.ts";
import { packState, unpackState } from "./state.ts";

/** The Pi sessions of the run's own Agent, put on the env a durable run's task receives (durable-runs/runner.ts). */
export type PiRuns = {
  start(kind: string, spec: unknown, opening: string, options: { operationId: string }): Promise<{ operationId: string; session: string; refused?: "capped" }>;
  poll<O>(operationId: string): Promise<PiRuntimeOutcome<O> | null>;
};

const RECHECK_MS = 30_000;

/**
 * One single-agent Pi session inside a durable run: started once, then waited for across wakes.
 */
export async function runPiSession<O, S = unknown>(
  env: { PI?: PiRuns },
  step: WorkflowStepLike,
  kind: string,
  spec: unknown,
  opening: string,
  operationId: string,
): Promise<PiRuntimeOutcome<O> & { state: S }> {
  const pi = env.PI;
  if (!pi || !step.waitFor) throw new Error("Pi sessions run only inside a durable run");
  await step.do(`${operationId}:start`, () => pi.start(kind, spec, opening, { operationId }));
  const packed = await step.waitFor(`${operationId}:outcome`, async () => {
    const outcome = await pi.poll<O>(operationId);
    return outcome ? packState(outcome) : null;
  }, RECHECK_MS);
  return unpackState<PiRuntimeOutcome<O> & { state: S }>(packed);
}

/** Runs one Pi session and returns its outcome. */
export type SessionRunner = <O, S = unknown>(
  kind: string,
  spec: unknown,
  opening: string,
  operationId: string,
) => Promise<PiRuntimeOutcome<O> & { state: S }>;

export const sessionRunner = (env: { PI?: PiRuns }, step: WorkflowStepLike): SessionRunner =>
  (kind, spec, opening, operationId) => runPiSession(env, step, kind, spec, opening, operationId);
