import assert from "node:assert/strict";
import test from "node:test";
import { MemoryBlobStore } from "./library-store.js";
import { buildPipgmServer } from "./server.js";
import { UsageLog, type FeedAir, type UsageItem } from "./usage-log.js";

const hymn: UsageItem = { id: "hymn-1", title: "Enkeli taivaan", kind: "hymn", type: "hymn", hymnNumber: "21" };
const image: UsageItem = { id: "image-2", title: "Joulukuva", kind: "image", type: "image" };
const jingle: UsageItem = { id: "audio-3", title: "Kellot", kind: "audio", type: "sound", durationMs: 5000 };

const air = (visual: UsageItem | null, track: FeedAir["track"] = null, feed = "PiPGM1"): FeedAir[] => [{ feed, visual, track }];

function setup(store = new MemoryBlobStore(), start = "2026-12-24T14:00:00Z") {
  let time = Date.parse(start);
  const log = new UsageLog({ store, now: () => time, writeDelayMs: 1 });
  return { store, log, at: (seconds: number) => { time = Date.parse(start) + seconds * 1000; } };
}

test("an item on a feed gets one entry with its length", async () => {
  const { log, at } = setup();
  await log.load();
  log.observe(air(hymn));
  at(60);
  log.observe(air(hymn));
  assert.equal(log.query().entries[0]?.seconds, 60, "still on: counted up to now");
  assert.equal(log.query().entries[0]?.endedAt, null);
  at(90);
  log.observe(air(image));
  const { entries, total } = log.query();
  assert.equal(total, 2);
  assert.deepEqual(entries.map((e) => [e.title, e.seconds]), [["Joulukuva", 0], ["Enkeli taivaan", 90]]);
  await log.stop();
});

test("a short fade continues the entry, a long one starts a new one", async () => {
  const { log, at } = setup();
  await log.load();
  log.observe(air(hymn));
  at(10);
  log.observe(air(null));
  at(30);
  log.observe(air(hymn));
  assert.equal(log.query().total, 1);
  at(40);
  log.observe(air(null));
  at(200);
  log.observe(air(hymn));
  assert.equal(log.query().total, 2);
  await log.stop();
});

test("a finished track ends by its own length, a looped one when it is stopped", async () => {
  const { log, at } = setup();
  await log.load();
  const track = { playId: "play-1", loop: false, item: jingle };
  log.observe(air(null, track));
  at(20);
  log.observe(air(null, track));
  at(30);
  log.observe(air(null, track));
  assert.deepEqual(log.query().entries.map((e) => [e.mode, e.seconds]), [["played", 5]]);
  log.observe(air(null, { ...track, playId: "play-2", loop: true }));
  at(50);
  log.observe(air(null));
  assert.deepEqual(log.query().entries.map((e) => e.seconds), [20, 5]);
  await log.stop();
});

test("filters by local day, item, text, type, feed and length, and totals per item", async () => {
  // 22:30 UTC is already the next day in Finland.
  const { log, at } = setup(new MemoryBlobStore(), "2026-12-24T22:30:00Z");
  await log.load();
  log.observe(air(hymn));
  at(2);
  log.observe(air(image));
  at(100);
  log.observe(air(null));
  assert.equal(log.query({ from: "2026-12-25", to: "2026-12-25" }).total, 2);
  assert.equal(log.query({ to: "2026-12-24" }).total, 0);
  assert.equal(log.query({ itemId: "image-2" }).total, 1);
  assert.equal(log.query({ text: "enkeli 21" }).total, 1);
  assert.equal(log.query({ types: ["image"] }).total, 1);
  assert.equal(log.query({ feed: "PiPGM2" }).total, 0);
  assert.equal(log.query({ minSeconds: 5 }).total, 1);
  const marked = [{ id: "m", itemId: "hymn-1", title: hymn.title, kind: "hymn", type: "hymn", mode: "marked" as const, feed: null, startedAt: "2026-11-08", endedAt: null, seconds: null }];
  const totals = log.query({ minSeconds: 1 }, marked).items;
  assert.deepEqual(totals.map((t) => [t.itemId, t.count, t.days]), [["hymn-1", 2, 2], ["image-2", 1, 1]]);
  await log.stop();
});

test("the log is stored per month, survives a restart, and an entry cut off by a crash has no end", async () => {
  const first = setup();
  await first.log.load();
  first.log.observe(air(hymn));
  await first.log.flush(); // the process dies here: no stop()
  assert.ok(first.store.objects.has("piprogram/usage/2026-12.json"));
  const second = setup(first.store, "2026-12-24T18:00:00Z");
  await second.log.load();
  second.log.observe(air(image));
  second.at(10);
  await second.log.stop();
  const third = setup(first.store, "2026-12-25T18:00:00Z");
  await third.log.load();
  const entries = third.log.query().entries;
  assert.deepEqual(entries.map((e) => [e.title, e.seconds, e.interrupted ?? false]), [["Joulukuva", 10, false], ["Enkeli taivaan", null, true]]);
  await third.log.stop();
});

test("a store that is down at start is not overwritten: both parts are there once it answers", async () => {
  const first = setup();
  await first.log.load();
  first.log.observe(air(hymn));
  await first.log.stop();
  const second = setup(first.store, "2026-12-24T18:00:00Z");
  first.store.failing = true;
  await assert.rejects(second.log.load());
  second.log.observe(air(image));
  await second.log.flush();
  first.store.failing = false;
  await second.log.load();
  await second.log.stop();
  const body = JSON.parse(first.store.objects.get("piprogram/usage/2026-12.json")!.toString("utf8")) as { entries: unknown[] };
  assert.equal(body.entries.length, 2);
});

test("GET /usage shows what the feeds carried and the days marked by hand; a deleted item stays in the log", async () => {
  let time = Date.parse("2026-12-24T14:00:00Z");
  const app = buildPipgmServer({ usageIntervalMs: 5, usageNow: () => time });
  const wait = () => new Promise((r) => setTimeout(r, 40));
  try {
    const id = (await app.inject({ method: "POST", url: "/api/v1/pipgm/items/hymn", payload: { title: "Enkeli taivaan", hymnNumber: "21", rawText: "a\n\nb" } })).json().id as string;
    await app.inject({ method: "POST", url: `/api/v1/pipgm/items/${id}/used-on`, payload: { date: "2026-11-08" } });
    await app.inject({ method: "POST", url: "/api/v1/pipgm/pipelines/PiPGM2/playlist", payload: { itemId: id, cue: true } });
    await app.inject({ method: "POST", url: "/api/v1/pipgm/pipelines/PiPGM2/control", payload: { action: "gotoItem", itemId: id } });
    await wait();
    time += 30_000;
    await app.inject({ method: "POST", url: "/api/v1/pipgm/pipelines/PiPGM2/ftb", payload: { fadeToBlack: true } });
    await wait();
    const all = (await app.inject({ method: "GET", url: "/api/v1/pipgm/usage" })).json();
    assert.deepEqual(all.entries.map((e: { mode: string; feed: string | null; seconds: number | null }) => [e.mode, e.feed, e.seconds]), [["shown", "PiPGM2", 30], ["marked", null, null]]);
    assert.equal(all.items[0].days, 2);
    await app.inject({ method: "DELETE", url: `/api/v1/pipgm/items/${id}` });
    assert.equal((await app.inject({ method: "GET", url: `/api/v1/pipgm/usage?itemId=${id}` })).json().total, 1);
    assert.equal((await app.inject({ method: "GET", url: "/api/v1/pipgm/usage?from=2026-02-30" })).statusCode, 422);
    assert.equal((await app.inject({ method: "GET", url: "/api/v1/pipgm/usage?limit=x" })).statusCode, 422);
  } finally {
    await app.close();
  }
});
