import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CreatorMap } from "./creator-map.js";
import { reconcileCreators, type ReconcileConfig } from "./creator-reconcile.js";

const cfg: ReconcileConfig = { tokenUrl: "https://t/token", lookupUrl: "https://t/lookup", clientId: "c", clientSecret: "s", resource: "https://t/api/v1/subjects", ratePerMinute: 6000 };
const noSleep = async () => {};

test("unlinks subjects Tunnus reports as not_found and keeps the rest", async () => {
  const map = new CreatorMap(join(mkdtempSync(join(tmpdir(), "rec-")), "m.json"));
  const gone = "11111111-1111-4111-8111-111111111111";
  const here = "22222222-2222-4222-8222-222222222222";
  map.identify({ sub: gone });
  map.identify({ sub: here });
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push(url);
    if (url === cfg.tokenUrl) return new Response(JSON.stringify({ access_token: "tok" }), { status: 200 });
    const subjects = JSON.parse(String(init.body)).subjects as string[];
    return new Response(JSON.stringify({ results: subjects.map((sub) => ({ sub, status: sub === gone ? "not_found" : "active" })) }), { status: 200 });
  }) as typeof fetch;
  const result = await reconcileCreators(map, cfg, { fetchImpl, sleep: noSleep });
  assert.equal(result.checked, 2);
  assert.equal(result.unlinked, 1);
  assert.deepEqual(map.subjects(), [here]);
});

test("waits for Retry-After on a 429 and then goes on", async () => {
  const map = new CreatorMap(join(mkdtempSync(join(tmpdir(), "rec-")), "m.json"));
  map.identify({ sub: "33333333-3333-4333-8333-333333333333" });
  let lookups = 0;
  const waits: number[] = [];
  const fetchImpl = (async (url: string) => {
    if (url === cfg.tokenUrl) return new Response(JSON.stringify({ access_token: "tok" }), { status: 200 });
    lookups += 1;
    if (lookups === 1) return new Response("{}", { status: 429, headers: { "Retry-After": "7" } });
    return new Response(JSON.stringify({ results: [{ sub: "33333333-3333-4333-8333-333333333333", status: "active" }] }), { status: 200 });
  }) as typeof fetch;
  const result = await reconcileCreators(map, cfg, { fetchImpl, sleep: async (ms) => void waits.push(ms) });
  assert.equal(result.rateLimited, 1);
  assert.equal(lookups, 2);
  assert.ok(waits.includes(7000));
});
