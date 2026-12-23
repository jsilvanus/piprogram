// Periodic check of the creator map against Tunnus. A subject that Tunnus no longer knows (not_found)
// has its link removed, so a deleted account leaves no mapping behind even if the deletion event was missed.
// Lookups use a client_credentials token with the subject:lookup scope and stay within the rate Tunnus allows.

import type { CreatorMap } from "./creator-map.js";

export const LOOKUP_BATCH = 500;

export interface ReconcileConfig {
  tokenUrl: string;
  lookupUrl: string;
  clientId: string;
  clientSecret: string;
  /** The lookup resource the token is issued for (Tunnus `resource`). */
  resource: string;
  /** Requests per minute (default 60). */
  ratePerMinute?: number | undefined;
}

export interface ReconcileDeps {
  fetchImpl?: typeof fetch | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
}

export interface ReconcileResult {
  checked: number;
  unlinked: number;
  rateLimited: number;
}

export async function accessToken(
  cfg: Pick<ReconcileConfig, "tokenUrl" | "clientId" | "clientSecret" | "resource">,
  doFetch: typeof fetch,
  scope = "subject:lookup"
): Promise<string> {
  const basic = Buffer.from(`${encodeURIComponent(cfg.clientId)}:${encodeURIComponent(cfg.clientSecret)}`).toString("base64");
  const res = await doFetch(cfg.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${basic}` },
    body: new URLSearchParams({ grant_type: "client_credentials", scope, resource: cfg.resource }).toString(),
  });
  if (!res.ok) throw new Error(`Tunnus token request failed (${res.status})`);
  const body = (await res.json()) as { access_token?: unknown };
  if (typeof body.access_token !== "string") throw new Error("Tunnus token response has no access_token");
  return body.access_token;
}

/** One pass over every mapped subject. Returns counts; never logs a subject id. */
export async function reconcileCreators(map: CreatorMap, cfg: ReconcileConfig, deps: ReconcileDeps = {}): Promise<ReconcileResult> {
  const doFetch = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const gapMs = Math.ceil(60_000 / Math.max(1, cfg.ratePerMinute ?? 60));
  const subjects = [...new Set(map.subjects())];
  const result: ReconcileResult = { checked: 0, unlinked: 0, rateLimited: 0 };
  if (subjects.length === 0) return result;
  const token = await accessToken(cfg, doFetch);

  for (let i = 0; i < subjects.length; i += LOOKUP_BATCH) {
    const batch = subjects.slice(i, i + LOOKUP_BATCH);
    for (;;) {
      const res = await doFetch(cfg.lookupUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ subjects: batch }),
      });
      if (res.status === 429) {
        // Honour Retry-After (seconds); fall back to one minute.
        result.rateLimited += 1;
        const wait = Number(res.headers.get("Retry-After"));
        await sleep((Number.isFinite(wait) && wait > 0 ? wait : 60) * 1000);
        continue;
      }
      if (!res.ok) throw new Error(`Tunnus lookup failed (${res.status})`);
      const body = (await res.json()) as { results?: Array<{ sub: string; status: string }> };
      const missing = (body.results ?? []).filter((r) => r.status === "not_found").map((r) => r.sub);
      result.checked += batch.length;
      for (const sub of missing) result.unlinked += map.erase({ sub });
      break;
    }
    await sleep(gapMs);
  }
  return result;
}
