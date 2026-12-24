/** Small shared helpers for the HTTP / security modules. */

/** Runs fn over items with at most `limit` in flight; keeps input order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Path + query of a URL, for short evidence lines. */
export function shortUrl(url: string): string {
  try { const u = new URL(url); return u.pathname + u.search; } catch { return url; }
}
