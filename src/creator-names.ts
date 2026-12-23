// Names of the people who added items, asked from Tunnus when a page shows them.
// Only the random creator UUID is stored with an item (see creator-map.ts). Names stay in memory for a short time and
// are never written to disk or logged. Needs a Tunnus client with the subject:name scope.

import type { CreatorMap } from "./creator-map.js";
import { accessToken, LOOKUP_BATCH, type ReconcileConfig } from "./creator-reconcile.js";

export interface CreatorNamesConfig extends Pick<ReconcileConfig, "tokenUrl" | "clientId" | "clientSecret" | "resource"> {
  namesUrl: string;
}

const KEEP_MS = 10 * 60_000;
const RETRY_MS = 60_000;
const TIMEOUT_MS = 5_000;

export class CreatorNames {
  /** Name by Tunnus subject; null when Tunnus does not know the subject. */
  private names = new Map<string, string | null>();
  private askedAt = 0;
  private failedAt = 0;
  private asking: Promise<void> | null = null;

  constructor(
    private readonly map: CreatorMap,
    private readonly config: CreatorNamesConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now
  ) {}

  /** Creator UUID to name, for everyone who has added an item. Throws when Tunnus cannot be asked and nothing is known. */
  async all(): Promise<Record<string, string>> {
    const subjects = [...new Set(this.map.subjects())];
    const now = this.now();
    if (subjects.some((s) => !this.names.has(s)) || now - this.askedAt >= KEEP_MS) {
      if (now - this.failedAt >= RETRY_MS) await (this.asking ??= this.refresh(subjects).finally(() => { this.asking = null; }));
      if (this.failedAt && now - this.askedAt >= KEEP_MS) throw new Error("Tunnus did not give the names");
    }
    const result: Record<string, string> = {};
    for (const row of this.map.all()) {
      const name = row.sub ? this.names.get(row.sub) : undefined;
      if (name) result[row.uuid] = name;
    }
    return result;
  }

  private async refresh(subjects: string[]): Promise<void> {
    const names = new Map<string, string | null>();
    const timed: typeof fetch = (input, init) => this.fetchImpl(input, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    try {
      const token = subjects.length ? await accessToken(this.config, timed, "subject:name") : "";
      for (let i = 0; i < subjects.length; i += LOOKUP_BATCH) {
        const res = await timed(this.config.namesUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ subjects: subjects.slice(i, i + LOOKUP_BATCH) })
        });
        if (!res.ok) throw new Error(`Tunnus names request failed (${res.status})`);
        const body = (await res.json()) as { results?: Array<{ sub: string; name: string | null }> };
        for (const r of body.results ?? []) names.set(r.sub, r.name);
      }
      for (const s of subjects) if (!names.has(s)) names.set(s, null);
      // Replaced as a whole, so the name of someone whose link was erased does not stay in memory.
      this.names = names;
      this.askedAt = this.now();
      this.failedAt = 0;
    } catch {
      this.failedAt = this.now();
      if (this.failedAt - this.askedAt >= KEEP_MS) this.names.clear();
    }
  }
}
