export async function within<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
  const expired = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => { expired.abort(); resolve(null); }, ms); });
  try { return await Promise.race([work(expired.signal), timeout]); }
  catch (error) { if (expired.signal.aborted) return null; throw error; }
  finally { clearTimeout(timer); }
}
