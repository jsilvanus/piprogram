import assert from "node:assert/strict";
import test from "node:test";
import { buildPipgmServer } from "./server.js";
import { PiPgmService } from "./pipgm-service.js";
import { decide, levelFromAuthorization, readAccessKeys, readEnforceMode, routeLevel } from "./access.js";

const KEYS = {
  PIPGM_KEY_VIEW: "key-view",
  PIPGM_KEY_CONTENT_CREATION: "key-content",
  PIPGM_KEY_OPERATE: "key-operate",
  PIPGM_KEY_SETUP: "key-setup",
  PIPGM_KEY_ADMIN: "key-admin",
};

function appFor(mode: "off" | "log" | "on", apiKey?: string) {
  const service = new PiPgmService({ audioLevels: { whisper: 5, normal: 20, loud: 40, shout: 90 }, audioMaxVolume: 60 });
  return buildPipgmServer({ service, apiKey, logger: false, access: { mode, keys: readAccessKeys(KEYS, "PIPGM") } });
}

const bearer = (key: string) => ({ authorization: `Bearer ${key}` });

test("piprogram access: flag, keys and classes", () => {
  assert.equal(readEnforceMode({}, "PIPGM"), "off");
  const keys = readAccessKeys(KEYS, "PIPGM");
  assert.equal(levelFromAuthorization("Bearer key-setup", keys), "setup");
  assert.equal(routeLevel("POST", "/api/v1/pipgm/pipelines/:pipelineId/control"), "operate");
  assert.equal(routeLevel("PUT", "/api/v1/pipgm/publish"), "setup");
  assert.equal(routeLevel("POST", "/api/v1/pipgm/creators/erase"), "admin");
  assert.equal(decide("POST", "/api/v1/pipgm/items/hymn", "Bearer key-view", keys).status, 403);
});

test("piprogram access off: writes need no token, as before", async (t) => {
  const app = appFor("off");
  t.after(() => app.close());
  const res = await app.inject({ method: "POST", url: "/api/v1/pipgm/audio/kill" });
  assert.notEqual(res.statusCode, 401);
  assert.notEqual(res.statusCode, 403);
});

test("piprogram access log: refused requests are still served", async (t) => {
  const app = appFor("log");
  t.after(() => app.close());
  const res = await app.inject({ method: "POST", url: "/api/v1/pipgm/audio/kill" });
  assert.notEqual(res.statusCode, 401);
  assert.notEqual(res.statusCode, 403);
});

test("piprogram access on: 401, 403, then served; health open; legacy key ignored", async (t) => {
  const app = appFor("on", "legacy");
  t.after(() => app.close());
  assert.equal((await app.inject({ method: "GET", url: "/health" })).statusCode, 200);
  assert.equal((await app.inject({ method: "POST", url: "/api/v1/pipgm/audio/kill" })).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: "/api/v1/pipgm/audio/kill", headers: bearer("legacy") })).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: "/api/v1/pipgm/items/hymn", headers: bearer("key-view") })).statusCode, 403);
  assert.equal((await app.inject({ method: "PUT", url: "/api/v1/pipgm/publish", headers: bearer("key-operate") })).statusCode, 403);
  const ok = await app.inject({ method: "POST", url: "/api/v1/pipgm/audio/kill", headers: bearer("key-operate") });
  assert.notEqual(ok.statusCode, 401);
  assert.notEqual(ok.statusCode, 403);
});
