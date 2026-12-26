export function addressTicker(search: string): string {
  return (new URLSearchParams(search).get("ticker") ?? "").trim().toUpperCase();
}
