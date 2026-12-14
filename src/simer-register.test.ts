import assert from "node:assert/strict";
import test from "node:test";
import { buildRegistrationBody, heartbeatUrl, registerWithSimer, simerRegistrationFromEnv } from "./simer-register.js";

test("off unless SIMER_REGISTER_URL is set", () => {
  assert.equal(simerRegistrationFromEnv({}, "program"), undefined);
});

test("program registration names the system and tags its kind", () => {
  const reg = simerRegistrationFromEnv({ SIMER_REGISTER_URL: "https://relay.example/api/v1/systems/register", SIMER_REGISTRATION_TOKEN: "t" }, "program")!;
  const body = buildRegistrationBody(reg);
  assert.equal(body.id, "keskuskirkko");
  assert.equal(body.name, "Pi - Program Keskuskirkko");
  assert.deepEqual(body.metadata, { kind: "program" });
});

test("graphics registration uses the -graphics id and name", () => {
  const reg = simerRegistrationFromEnv({ SIMER_REGISTER_URL: "https://relay.example/api/v1/systems/register" }, "graphics")!;
  const body = buildRegistrationBody(reg);
  assert.equal(body.id, "keskuskirkko-graphics");
  assert.equal(body.name, "Pi - Graphics Keskuskirkko");
  assert.equal(heartbeatUrl(reg), "https://relay.example/api/v1/systems/keskuskirkko-graphics/heartbeat");
});

test("registers with the bearer token and reports the status", async () => {
  const reg = simerRegistrationFromEnv({ SIMER_REGISTER_URL: "https://relay.example/api/v1/systems/register", SIMER_REGISTRATION_TOKEN: "secret" }, "program")!;
  let seen: { url: string; auth?: string; body: string } | undefined;
  const status = await registerWithSimer(reg, async (url, init) => {
    seen = { url, auth: init.headers.Authorization, body: init.body ?? "" };
    return { ok: true, status: 201 };
  });
  assert.equal(status, 201);
  assert.equal(seen?.auth, "Bearer secret");
  assert.equal(JSON.parse(seen!.body).name, "Pi - Program Keskuskirkko");
});

test("a network error is reported as status 0, not thrown", async () => {
  const reg = simerRegistrationFromEnv({ SIMER_REGISTER_URL: "https://relay.example/api/v1/systems/register" }, "program")!;
  const status = await registerWithSimer(reg, async () => { throw new Error("offline"); });
  assert.equal(status, 0);
});
