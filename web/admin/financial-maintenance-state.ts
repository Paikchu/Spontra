const PREFIX = "spontra:financial-maintenance:";
const memory = new Map<string, string>();
type RequestIdStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function readStoredRequestId(storage: RequestIdStore | undefined, key: string) {
  try {
    return storage?.getItem(PREFIX + key);
  } catch {
    return null;
  }
}

export function pendingRequestId(key: string, storage?: RequestIdStore, create = () => crypto.randomUUID()): string {
  const saved = readStoredRequestId(storage, key) || memory.get(key);
  if (saved && /^[a-f0-9-]{36}$/.test(saved)) return saved;
  const id = create();
  memory.set(key, id);
  try {
    storage?.setItem(PREFIX + key, id);
  } catch {
    return id;
  }
  return id;
}

export function completeRequestId(key: string, storage?: RequestIdStore): void {
  memory.delete(key);
  try {
    storage?.removeItem(PREFIX + key);
  } catch {
    return;
  }
}

export function displayFinancialValue(value: string | null): string {
  if (value === null) return "未提取";
  return value.replace(/^(-?\d+)(\.\d+)?$/, (_, integer: string, fraction: string | undefined) => integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (fraction ?? ""));
}
