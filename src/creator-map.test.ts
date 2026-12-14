import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CreatorMap } from "./creator-map.js";

const dir = () => mkdtempSync(join(tmpdir(), "creator-map-"));

test("identify returns the same UUID for the same person and links both ids", () => {
  const map = new CreatorMap(join(dir(), "m.json"));
  const a = map.identify({ sub: "sub-1" });
  const b = map.identify({ sub: "sub-1", canvaUserId: "canva-9" });
  assert.equal(a, b);
  assert.equal(map.find(a)?.canvaUserId, "canva-9");
  assert.equal(map.identify({ canvaUserId: "canva-9" }), a);
});

test("different people get different UUIDs", () => {
  const map = new CreatorMap(join(dir(), "m.json"));
  assert.notEqual(map.identify({ sub: "x" }), map.identify({ sub: "y" }));
});

test("erase by subject removes the link but leaves other people", () => {
  const map = new CreatorMap(join(dir(), "m.json"));
  const gone = map.identify({ sub: "x" });
  const kept = map.identify({ sub: "y" });
  assert.equal(map.erase({ sub: "x" }), 1);
  assert.equal(map.find(gone), undefined);
  assert.ok(map.find(kept));
});

test("pruneUnreferenced keeps only UUIDs that items still use", () => {
  const map = new CreatorMap(join(dir(), "m.json"));
  const keep = map.identify({ sub: "x" });
  const drop = map.identify({ sub: "y" });
  assert.equal(map.pruneUnreferenced(new Set([keep])), 1);
  assert.ok(map.find(keep));
  assert.equal(map.find(drop), undefined);
});

test("mappings survive a restart", () => {
  const path = join(dir(), "m.json");
  const uuid = new CreatorMap(path).identify({ sub: "x" });
  assert.equal(new CreatorMap(path).find(uuid)?.sub, "x");
});

test("identify needs an identity", () => {
  const map = new CreatorMap(join(dir(), "m.json"));
  assert.throws(() => map.identify({}));
});
