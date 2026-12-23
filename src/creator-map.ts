// Pseudonymous creator identity for library items.
//
// Presentations store only a random creator UUID. The link from that UUID to a
// person (Tunnus subject and/or Canva user id) lives in this separate map, so
// one row can be erased without touching the items. A mapping is kept while at
// least one item refers to its UUID (see pruneUnreferenced).

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface CreatorMapping {
  /** Pseudonymous id stored on library items as `creator`. */
  uuid: string;
  /** Tunnus subject (UUID), when the creator signed in with Tunnus. */
  sub?: string | undefined;
  /** Canva user id, when the creator came through the Canva app. */
  canvaUserId?: string | undefined;
  createdAt: string;
}

export interface EraseSelector {
  uuid?: string | undefined;
  sub?: string | undefined;
  canvaUserId?: string | undefined;
}

export class CreatorMap {
  private rows: CreatorMapping[] = [];

  constructor(private readonly path: string, private readonly now: () => Date = () => new Date()) {
    if (existsSync(path)) {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as { mappings?: CreatorMapping[] };
      this.rows = Array.isArray(parsed.mappings) ? parsed.mappings : [];
    }
  }

  /** Returns the UUID for a creator, creating the mapping on first use. */
  identify(identity: { sub?: string | undefined; canvaUserId?: string | undefined }): string {
    const sub = identity.sub || undefined;
    const canvaUserId = identity.canvaUserId || undefined;
    if (!sub && !canvaUserId) throw new Error("identify needs a sub or a canvaUserId");
    const found = this.rows.find((r) => (sub && r.sub === sub) || (canvaUserId && r.canvaUserId === canvaUserId));
    if (found) {
      // Link the other identity too, when the same person shows up with both.
      let changed = false;
      if (sub && !found.sub) { found.sub = sub; changed = true; }
      if (canvaUserId && !found.canvaUserId) { found.canvaUserId = canvaUserId; changed = true; }
      if (changed) this.save();
      return found.uuid;
    }
    const row: CreatorMapping = { uuid: randomUUID(), sub, canvaUserId, createdAt: this.now().toISOString() };
    this.rows.push(row);
    this.save();
    return row.uuid;
  }

  /** The person behind a UUID, for display. Undefined once erased. */
  find(uuid: string): CreatorMapping | undefined {
    return this.rows.find((r) => r.uuid === uuid);
  }

  /**
   * Removes every mapping matching the selector. Items keep their UUID, which then
   * no longer points at anyone. Returns the number of mappings removed.
   */
  erase(selector: EraseSelector): number {
    const before = this.rows.length;
    this.rows = this.rows.filter((r) => {
      const hit =
        (selector.uuid && r.uuid === selector.uuid) ||
        (selector.sub && r.sub === selector.sub) ||
        (selector.canvaUserId && r.canvaUserId === selector.canvaUserId);
      return !hit;
    });
    const removed = before - this.rows.length;
    if (removed > 0) this.save();
    return removed;
  }

  /**
   * Drops mappings no item refers to any more. Called after items are removed,
   * so a person's link lasts only while their files are in the system.
   */
  pruneUnreferenced(referenced: Set<string>): number {
    const before = this.rows.length;
    this.rows = this.rows.filter((r) => referenced.has(r.uuid));
    const removed = before - this.rows.length;
    if (removed > 0) this.save();
    return removed;
  }

  /** Every mapping, for turning creator UUIDs into names. */
  all(): readonly CreatorMapping[] {
    return this.rows;
  }

  /** Subjects currently mapped, for the periodic check against Tunnus. */
  subjects(): string[] {
    return this.rows.flatMap((r) => (r.sub ? [r.sub] : []));
  }

  private save(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify({ mappings: this.rows }, null, 2), "utf8");
    renameSync(tmp, this.path);
  }
}
