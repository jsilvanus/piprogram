import { test } from "node:test";
import assert from "node:assert/strict";
import { PiPgmService } from "./pipgm-service.js";

test("items store the creator UUID the resolver gives, and drop a creator it refuses", () => {
  const service = new PiPgmService({ creatorUuid: (raw) => (raw === "sub-1" ? "uuid-1" : undefined) });
  const mapped = service.createHymnItem({ title: "Mapped", creator: "sub-1" });
  const refused = service.createHymnItem({ title: "Refused", creator: "Pekka Virtanen" });
  assert.equal(mapped.creator, "uuid-1");
  assert.equal(refused.creator, undefined);
  assert.ok(service.referencedCreators().has("uuid-1"));
});

test("without a resolver the raw creator is kept as before", () => {
  const service = new PiPgmService({});
  const item = service.createHymnItem({ title: "Plain", creator: "someone" });
  assert.equal(item.creator, "someone");
});
