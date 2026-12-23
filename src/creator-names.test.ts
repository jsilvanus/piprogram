import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CreatorMap } from "./creator-map.js";
import { CreatorNames } from "./creator-names.js";
import { buildPipgmServer } from "./server.js";

const CONFIG = { tokenUrl: "https://id.test/token", namesUrl: "https://id.test/names", clientId: "c", clientSecret: "s", resource: "https://id.test/api" };

function setup() {
  const path = join(mkdtempSync(join(tmpdir(), "names-")), "map.json");
  const map = new CreatorMap(path);
  const state = { down: false, now: 10_000_000, asked: [] as string[][], scopes: [] as string[] };
  const people: Record<string, string> = { "sub-1": "Maija", "sub-2": "Matti" };
  const fetchImpl = (async (url: string, init: RequestInit) => {
    if (state.down) throw new Error("offline");
    if (url === CONFIG.tokenUrl) {
      state.scopes.push(new URLSearchParams(String(init.body)).get("scope") ?? "");
      return Response.json({ access_token: "t" });
    }
    const { subjects } = JSON.parse(String(init.body)) as { subjects: string[] };
    state.asked.push(subjects);
    return Response.json({ results: subjects.map((sub) => ({ sub, name: people[sub] ?? null })) });
  }) as unknown as typeof fetch;
  return { path, map, state, names: new CreatorNames(map, CONFIG, fetchImpl, () => state.now) };
}

test("names come from Tunnus by creator UUID, are kept ten minutes and never written to the map file", async () => {
  const { path, map, state, names } = setup();
  const maija = map.identify({ sub: "sub-1" });
  map.identify({ canvaUserId: "canva-1" });
  map.identify({ sub: "gone" });
  assert.deepEqual(await names.all(), { [maija]: "Maija" });
  assert.deepEqual(state.scopes, ["subject:name"]);
  await names.all();
  assert.equal(state.asked.length, 1);
  const matti = map.identify({ sub: "sub-2" });
  assert.deepEqual(await names.all(), { [maija]: "Maija", [matti]: "Matti" });
  state.now += 10 * 60_000;
  await names.all();
  assert.equal(state.asked.length, 3);
  assert.ok(!readFileSync(path, "utf8").includes("Maija"));
  map.erase({ sub: "sub-1" });
  assert.deepEqual(await names.all(), { [matti]: "Matti" });
});

test("with Tunnus down the known names are used until they are old, and it is asked at most once a minute", async () => {
  const { map, state, names } = setup();
  const maija = map.identify({ sub: "sub-1" });
  state.down = true;
  await assert.rejects(names.all());
  state.down = false;
  await assert.rejects(names.all());
  state.now += 60_000;
  assert.deepEqual(await names.all(), { [maija]: "Maija" });
  state.down = true;
  map.identify({ sub: "sub-2" });
  assert.deepEqual(await names.all(), { [maija]: "Maija" });
  state.now += 10 * 60_000;
  await assert.rejects(names.all());
});

test("the names route needs the key, and says when names are not configured", async () => {
  const { map, names } = setup();
  const maija = map.identify({ sub: "sub-1" });
  const url = "/api/v1/pipgm/creators/names";
  const app = buildPipgmServer({ apiKey: "k", creatorMap: map, creatorNames: names });
  assert.equal((await app.inject({ method: "POST", url })).statusCode, 401);
  const res = await app.inject({ method: "POST", url, headers: { "x-api-key": "k" } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { names: { [maija]: "Maija" } });
  assert.equal(res.headers["cache-control"], "no-store");
  await app.close();
  const off = buildPipgmServer({ creatorMap: map });
  assert.equal((await off.inject({ method: "POST", url })).json().error.code, "CREATOR_NAMES_OFF");
  await off.close();
});
