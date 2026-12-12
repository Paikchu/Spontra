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

export function parseJson<T>(value: string): T | null {
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}
