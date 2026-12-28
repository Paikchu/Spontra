export type D1ResultStatement = {
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
};

export type D1Like = {
  prepare(sql: string): {
    bind(...values: unknown[]): D1ResultStatement;
  };
  batch?(statements: D1ResultStatement[]): Promise<unknown[]>;
};

export function parseJson<T>(value: string | null | undefined): T | null;
export function parseJson<T>(value: string | null | undefined, fallback: T): T;
export function parseJson<T>(value: string | null | undefined, ...rest: [] | [fallback: T]): T | null {
  const fallback = rest.length > 0 ? (rest[0] as T) : null;
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}
