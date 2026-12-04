/**
 * D1 Read Replication session helpers.
 * Wraps the `D1Database` binding in a request-scoped `D1DatabaseSession` while preserving
 * the `D1Database` shape expected across storage and agent modules.
 */

const SESSION_MAP = new WeakMap<D1Database, D1DatabaseSession>();
const RAW_DB_MAP = new WeakMap<D1Database, D1Database>();

function wrapD1Session(raw: D1Database, constraintOrBookmark: D1SessionBookmark | D1SessionConstraint): D1Database {
  if (typeof raw.withSession !== "function") return raw;
  const base = RAW_DB_MAP.get(raw) ?? raw;
  const session = base.withSession(constraintOrBookmark);
  const wrapped: D1Database = {
    prepare: (query: string) => session.prepare(query),
    batch: <T = unknown>(statements: D1PreparedStatement[]) => session.batch<T>(statements),
    exec: (query: string) => base.exec(query),
    dump: () => base.dump(),
    withSession: (next?: D1SessionBookmark | D1SessionConstraint) => base.withSession(next),
  };
  SESSION_MAP.set(wrapped, session);
  RAW_DB_MAP.set(wrapped, base);
  return wrapped;
}

export function withD1ReadSession<E extends { DB?: D1Database }>(env: E, request?: Request): E {
  if (!env.DB) return env;
  const bookmark = request?.headers.get("x-d1-bookmark")?.trim() || undefined;
  return {
    ...env,
    DB: wrapD1Session(env.DB, bookmark ?? "first-unconstrained"),
  };
}

export function withD1PrimarySession<E extends { DB?: D1Database }>(env: E, request?: Request): E {
  if (!env.DB) return env;
  const bookmark = request?.headers.get("x-d1-bookmark")?.trim() || undefined;
  return {
    ...env,
    DB: wrapD1Session(env.DB, bookmark ?? "first-primary"),
  };
}

export function d1SessionBookmark(db?: D1Database): string | null {
  if (!db) return null;
  return SESSION_MAP.get(db)?.getBookmark() ?? null;
}
