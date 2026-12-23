/**
 * The usage log: when each library item was on a feed or played, recorded by piprogram itself.
 *
 * Once a second the log looks at what the feeds carry (`observe`). An item that stays on a feed gets one entry with its
 * start, end and length. A fade to black ends the entry; the same item coming back to the same feed within a minute
 * continues it. The log says what a feed carried, not whether that feed was routed to a screen. The days marked by
 * hand (`usedOn`, src/used-on.ts) are not stored here; the list route shows them next to these entries.
 *
 * No person is recorded. Entries keep the title and type, so the log stays readable after an item is deleted.
 * Storage: one JSON per UTC month, `<prefix>/<YYYY-MM>.json`, in the same store as the library. A store that is down is
 * retried; nothing is written before the stored months have been read, so they cannot be overwritten.
 */

import { randomUUID } from "node:crypto";
import type { BlobStore } from "./library-store.js";

export type UsageMode = "shown" | "played" | "marked";

export interface UsageEntry {
  id: string;
  itemId: string;
  title: string;
  kind: string;
  type: string;
  hymnNumber?: string;
  /** shown = the picture of a feed, played = a sound, marked = a day marked by hand. */
  mode: UsageMode;
  /** PiPGM1-3, "speaker" for sound sent straight to the HDMI output, null for a day marked by hand. */
  feed: string | null;
  /** ISO time; for a day marked by hand, the day (YYYY-MM-DD). */
  startedAt: string;
  /** Null while it is still on, and when the end is not known (`interrupted`). */
  endedAt: string | null;
  seconds: number | null;
  /** piprogram stopped without closing the entry (power cut), so the end is not known. */
  interrupted?: true;
}

export interface UsageItem {
  id: string;
  title: string;
  kind: string;
  type: string;
  hymnNumber?: string;
  /** Length of a sound: a track that is not looped ends then, also when nobody pressed stop. */
  durationMs?: number;
}

/** What a feed carries now. */
export interface FeedAir {
  feed: string;
  visual: UsageItem | null;
  track: { playId: string; loop: boolean; item: UsageItem } | null;
}

export interface UsageQuery {
  itemId?: string | undefined;
  /** Words that must all appear in the title or hymn number. */
  text?: string | undefined;
  types?: string[] | undefined;
  feed?: string | undefined;
  /** Local days, inclusive. */
  from?: string | undefined;
  to?: string | undefined;
  /** Leaves out entries known to be shorter than this. */
  minSeconds?: number | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface UsageItemTotal {
  itemId: string;
  title: string;
  type: string;
  hymnNumber?: string;
  /** Number of log entries. */
  count: number;
  /** Number of different days. */
  days: number;
  seconds: number;
  lastAt: string;
}

export interface UsageResult {
  entries: Array<UsageEntry & { day: string }>;
  total: number;
  items: UsageItemTotal[];
}

export interface UsageLogOptions {
  store: BlobStore;
  prefix?: string | undefined;
  timeZone?: string | undefined;
  now?: (() => number) | undefined;
  /** How long a write waits for more changes (default 2 s). */
  writeDelayMs?: number | undefined;
  onError?: ((message: string) => void) | undefined;
}

const RESUME_MS = 60_000;

interface OpenEntry {
  entry: UsageEntry;
  key: string;
  endsAt: number | null;
}

const describe = (item: UsageItem) => ({
  itemId: item.id,
  title: item.title,
  kind: item.kind,
  type: item.type,
  ...(item.hymnNumber ? { hymnNumber: item.hymnNumber } : {})
});

function isEntry(value: unknown): value is UsageEntry {
  const e = value as Partial<UsageEntry> | null;
  return !!e && typeof e.id === "string" && typeof e.itemId === "string" && typeof e.startedAt === "string" && !Number.isNaN(Date.parse(e.startedAt));
}

export class UsageLog {
  private readonly entries = new Map<string, UsageEntry>();
  /** Open entries by slot: "PiPGM1/visual", "PiPGM1/track". */
  private readonly open = new Map<string, OpenEntry>();
  /** The last closed visual entry of each slot, which a quick return continues. */
  private readonly last = new Map<string, OpenEntry>();
  /** Tracks that ended by their own length; the feed keeps showing them until they are stopped. */
  private readonly finished = new Map<string, string>();
  private readonly dirty = new Set<string>();
  private loaded = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> = Promise.resolve();
  private readonly prefix: string;
  private readonly now: () => number;
  private readonly dayFormat: Intl.DateTimeFormat;

  constructor(private readonly options: UsageLogOptions) {
    this.prefix = options.prefix ?? "piprogram/usage";
    this.now = options.now ?? Date.now;
    this.dayFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: options.timeZone ?? "Europe/Helsinki", year: "numeric", month: "2-digit", day: "2-digit" });
  }

  /** Reads the stored months. Throws when the store is down (call again later); what was logged meanwhile is kept. */
  async load(): Promise<void> {
    if (this.loaded) return;
    const keys = (await this.options.store.list(`${this.prefix}/`)).filter((k) => /\/\d{4}-\d{2}\.json$/.test(k));
    const found: UsageEntry[] = [];
    for (const key of keys) {
      const bytes = await this.options.store.get(key);
      if (!bytes) continue;
      let body: { entries?: unknown };
      try {
        body = JSON.parse(bytes.toString("utf8")) as { entries?: unknown };
      } catch {
        // Writing the month again would lose what is in the unreadable file, so it is copied aside first.
        await this.options.store.put(`${key}.unreadable-${this.now()}`, bytes, { contentType: "application/octet-stream" });
        this.options.onError?.(`usage log ${key} is not readable; it was copied aside`);
        continue;
      }
      if (Array.isArray(body.entries)) found.push(...body.entries.filter(isEntry));
    }
    for (const entry of found) {
      if (this.entries.has(entry.id)) continue;
      if (entry.endedAt === null && !entry.interrupted) {
        entry.interrupted = true;
        this.markDirty(entry);
      }
      this.entries.set(entry.id, entry);
    }
    this.loaded = true;
    if (this.dirty.size) this.schedule();
  }

  /** Compares what the feeds carry with the open entries. Called about once a second. */
  observe(feeds: readonly FeedAir[]): void {
    const now = this.now();
    for (const air of feeds) {
      const visual = `${air.feed}/visual`;
      this.follow(visual, air.feed, "shown", air.visual, air.visual?.id ?? null, null, now);

      const slot = `${air.feed}/track`;
      const track = air.track;
      if (track && this.finished.get(slot) === track.playId) continue;
      const lengthMs = track && !track.loop && track.item.durationMs ? track.item.durationMs : null;
      this.follow(slot, air.feed, "played", track?.item ?? null, track?.playId ?? null, lengthMs, now);
      const open = this.open.get(slot);
      if (open?.endsAt && open.endsAt <= now) {
        this.close(slot, open.endsAt);
        this.finished.set(slot, open.key);
      }
    }
  }

  private follow(slot: string, feed: string, mode: UsageMode, item: UsageItem | null, key: string | null, lengthMs: number | null, now: number): void {
    const open = this.open.get(slot);
    if (open && open.key === key) return;
    if (open) this.close(slot, now);
    if (!item || key === null) return;
    const last = this.last.get(slot);
    if (mode === "shown" && last && last.key === key && last.entry.endedAt && now - Date.parse(last.entry.endedAt) <= RESUME_MS) {
      last.entry.endedAt = null;
      last.entry.seconds = null;
      this.open.set(slot, last);
      this.last.delete(slot);
      this.markDirty(last.entry);
      return;
    }
    const entry: UsageEntry = { id: randomUUID(), ...describe(item), mode, feed, startedAt: new Date(now).toISOString(), endedAt: null, seconds: null };
    this.entries.set(entry.id, entry);
    this.open.set(slot, { entry, key, endsAt: lengthMs === null ? null : now + lengthMs });
    this.markDirty(entry);
  }

  private close(slot: string, at: number): void {
    const open = this.open.get(slot);
    if (!open) return;
    this.open.delete(slot);
    open.entry.endedAt = new Date(at).toISOString();
    open.entry.seconds = Math.max(0, Math.round((at - Date.parse(open.entry.startedAt)) / 1000));
    this.last.set(slot, open);
    this.markDirty(open.entry);
  }

  /** Records a sound that piprogram plays outside the feeds. */
  recordPlayed(item: UsageItem, feed: string): void {
    const now = this.now();
    const length = item.durationMs ?? null;
    const entry: UsageEntry = {
      id: randomUUID(),
      ...describe(item),
      mode: "played",
      feed,
      startedAt: new Date(now).toISOString(),
      endedAt: length === null ? null : new Date(now + length).toISOString(),
      seconds: length === null ? null : Math.round(length / 1000),
      ...(length === null ? { interrupted: true as const } : {})
    };
    this.entries.set(entry.id, entry);
    this.markDirty(entry);
  }

  /** The local day of an entry. */
  dayOf(entry: UsageEntry): string {
    return entry.mode === "marked" ? entry.startedAt : this.dayFormat.format(new Date(entry.startedAt));
  }

  /** The log, newest first, with totals per item over everything that matches. `marked` are the days marked by hand. */
  query(q: UsageQuery = {}, marked: readonly UsageEntry[] = []): UsageResult {
    const now = this.now();
    const words = (q.text ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const matches = [...this.entries.values(), ...marked]
      .map((e) => ({
        ...e,
        // An entry that is still on counts up to now.
        seconds: e.endedAt === null && !e.interrupted && e.mode !== "marked" ? Math.max(0, Math.round((now - Date.parse(e.startedAt)) / 1000)) : e.seconds,
        day: this.dayOf(e)
      }))
      .filter((e) => {
        if (q.itemId && e.itemId !== q.itemId) return false;
        if (q.types?.length && !q.types.includes(e.type)) return false;
        if (q.feed && e.feed !== q.feed) return false;
        if (q.from && e.day < q.from) return false;
        if (q.to && e.day > q.to) return false;
        if (q.minSeconds && e.seconds !== null && e.seconds < q.minSeconds) return false;
        const hay = `${e.title} ${e.hymnNumber ?? ""}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .sort((a, b) => b.day.localeCompare(a.day) || b.startedAt.localeCompare(a.startedAt));

    const totals = new Map<string, UsageItemTotal & { daySet: Set<string> }>();
    for (const e of matches) {
      let t = totals.get(e.itemId);
      if (!t) {
        t = { itemId: e.itemId, title: e.title, type: e.type, ...(e.hymnNumber ? { hymnNumber: e.hymnNumber } : {}), count: 0, days: 0, seconds: 0, lastAt: e.startedAt, daySet: new Set() };
        totals.set(e.itemId, t);
      }
      t.count += 1;
      t.seconds += e.seconds ?? 0;
      t.daySet.add(e.day);
    }
    const items = [...totals.values()]
      .map(({ daySet, ...t }) => ({ ...t, days: daySet.size }))
      .sort((a, b) => b.days - a.days || b.count - a.count || a.title.localeCompare(b.title, "fi"));
    const offset = q.offset ?? 0;
    return { entries: matches.slice(offset, offset + (q.limit ?? 100)), total: matches.length, items };
  }

  private monthOf(entry: UsageEntry): string {
    return entry.startedAt.slice(0, 7);
  }

  private markDirty(entry: UsageEntry): void {
    this.dirty.add(this.monthOf(entry));
    if (this.loaded) this.schedule();
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.options.writeDelayMs ?? 2000);
    this.timer.unref();
  }

  /** Writes the changed months. A month that cannot be written stays pending for the next flush. */
  flush(): Promise<void> {
    this.writing = this.writing.then(async () => {
      if (!this.loaded) return;
      for (const month of [...this.dirty]) {
        this.dirty.delete(month);
        const entries = [...this.entries.values()].filter((e) => this.monthOf(e) === month);
        try {
          await this.options.store.put(
            `${this.prefix}/${month}.json`,
            Buffer.from(JSON.stringify({ schema: "piprogram.usage/1", month, entries })),
            { contentType: "application/json" }
          );
        } catch (error) {
          this.dirty.add(month);
          this.options.onError?.(`usage log not saved, will retry: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    });
    return this.writing;
  }

  /** Ends every open entry and writes the log (piprogram is stopping). */
  async stop(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const slot of [...this.open.keys()]) this.close(slot, this.now());
    await this.flush();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
