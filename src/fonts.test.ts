import assert from "node:assert/strict";
import test from "node:test";
import { MemoryBlobStore } from "./library-store.js";
import {
  DEFAULT_TEXT_STYLE,
  FONT_UPLOAD_MAX_BYTES,
  FontRegistry,
  parseTextStyle,
  resolveTextStyle,
  setActiveFontRegistry,
  sniffFontFormat,
  uploadFamilyName
} from "./fonts.js";
import { renderPiPgmStageHtml } from "./stage-html.js";
import type { PiPgmPipelineSnapshot } from "./pipgm-model.js";

// A TrueType header followed by filler: enough for the format check, which is all the registry reads.
const TTF = Buffer.concat([Buffer.from([0x00, 0x01, 0x00, 0x00]), Buffer.alloc(64, 7)]);

test("defaults: Martti for headings, Aptos for body; headingFont is parsed and resolved", () => {
  const none = resolveTextStyle(null);
  assert.equal(none.font, DEFAULT_TEXT_STYLE.font);
  assert.equal(none.headingFont, DEFAULT_TEXT_STYLE.headingFont);
  assert.equal(none.font, "upload:01bbd2d3bd48", "body is the uploaded Aptos face");
  assert.equal(none.headingFont, "upload:54e69046ea0b", "heading is the uploaded Martti Regular face");
  assert.notEqual(none.family, none.headingFamily);
  assert.match(none.headingFamily, /PiPgmUpload54e69046ea0b/);
  const override = resolveTextStyle({ headingFont: "georgia" });
  assert.equal(override.font, DEFAULT_TEXT_STYLE.font, "setting only the heading keeps the body default");
  assert.equal(override.headingFamily, resolveTextStyle({ font: "georgia" }).family);
  assert.deepEqual(parseTextStyle({ headingFont: "upload:0123456789ab" }), { ok: true, value: { headingFont: "upload:0123456789ab" } });
  assert.equal(parseTextStyle({ headingFont: "comic-sans" }).ok, false);
});

test("parseTextStyle accepts the four fields, null clears and bad values are refused", () => {
  const ok = parseTextStyle({ font: "aptos", sizePercent: 120, weight: 700, lineHeight: 1.456 });
  assert.deepEqual(ok, { ok: true, value: { font: "aptos", sizePercent: 120, weight: 700, lineHeight: 1.46 } });
  assert.deepEqual(parseTextStyle(null), { ok: true, value: null });
  assert.equal(parseTextStyle({ font: "comic-sans" }).ok, false);
  assert.equal(parseTextStyle({ font: "upload:zzz" }).ok, false);
  assert.equal(parseTextStyle({ sizePercent: 49 }).ok, false);
  assert.equal(parseTextStyle({ sizePercent: 100.5 }).ok, false);
  assert.equal(parseTextStyle({ weight: 900 }).ok, false);
  assert.equal(parseTextStyle({ lineHeight: 2.5 }).ok, false);
  assert.equal(parseTextStyle({ colour: "red" }).ok, false, "unknown fields are refused");
  assert.equal(parseTextStyle("martti").ok, false);
});

test("resolveTextStyle fills the default and names the family", () => {
  const none = resolveTextStyle(undefined);
  assert.equal(none.font, DEFAULT_TEXT_STYLE.font);
  assert.equal(none.sizePercent, 100);
  assert.match(none.family, new RegExp(`^"${uploadFamilyName("01bbd2d3bd48")}"`), "body default is Aptos");
  const upload = resolveTextStyle({ font: "upload:0123456789ab", weight: 700 });
  assert.match(upload.family, new RegExp(`^"${uploadFamilyName("0123456789ab")}"`));
  assert.equal(upload.weight, 700);
});

test("sniffFontFormat reads the file header, not the name", () => {
  assert.equal(sniffFontFormat(TTF), "truetype");
  assert.equal(sniffFontFormat(Buffer.from("OTTO0000", "latin1")), "opentype");
  assert.equal(sniffFontFormat(Buffer.from("wOF2xxxx", "latin1")), "woff2");
  assert.equal(sniffFontFormat(Buffer.from("<svg>", "latin1")), null);
});

test("FontRegistry stores, reuses, reloads and removes uploaded fonts", async () => {
  const store = new MemoryBlobStore();
  const registry = new FontRegistry(store);
  const first = await registry.add({ name: "Test face", filename: "../x/test.ttf", data: TTF });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.reused, false);
  assert.equal(first.font.filename.includes("/"), false, "path parts are removed from the file name");
  const again = await registry.add({ name: "Other name", filename: "b.ttf", data: TTF });
  assert.ok(again.ok && again.reused, "identical bytes reuse the font");
  const bad = await registry.add({ name: "Bad", filename: "x.ttf", data: Buffer.from("not a font") });
  assert.equal(!bad.ok && bad.code, "INVALID_FONT_FILE");
  const big = await registry.add({ name: "Big", filename: "x.ttf", data: Buffer.alloc(FONT_UPLOAD_MAX_BYTES + 1) });
  assert.equal(!big.ok && big.code, "FONT_TOO_LARGE");

  const reloaded = new FontRegistry(store);
  await reloaded.load();
  assert.equal(reloaded.list().length, 1);
  assert.match(reloaded.faceCss(), new RegExp(`/api/v1/pipgm/fonts/${first.font.id}/file`));

  assert.equal(await reloaded.remove(first.font.id), true);
  assert.equal(await reloaded.remove(first.font.id), false);
  assert.equal(reloaded.list().length, 0);
});

const snapshot = (textStyle?: PiPgmPipelineSnapshot["textStyle"]): PiPgmPipelineSnapshot =>
  ({
    id: "PiPGM1",
    label: "PiPGM1",
    orientation: "landscape",
    resolution: { width: 1920, height: 1080 },
    fadeToBlack: false,
    fadeDurationMs: 0,
    activeItemId: null,
    stageUrl: "/x",
    textStyle: textStyle ?? resolveTextStyle(null)
  }) as unknown as PiPgmPipelineSnapshot;

test("the stage page declares the text variables and the uploaded faces", async () => {
  const registry = new FontRegistry(new MemoryBlobStore());
  const added = await registry.add({ name: "Face", filename: "f.ttf", data: TTF });
  assert.equal(added.ok, true);
  setActiveFontRegistry(registry);
  try {
    const html = renderPiPgmStageHtml(snapshot(resolveTextStyle({ font: `upload:${added.ok ? added.font.id : ""}`, sizePercent: 150, lineHeight: 1.6 })));
    assert.match(html, /--text-scale: 1\.5;/);
    assert.match(html, /--text-line-height: 1\.6;/);
    assert.match(html, /font-size: calc\(4\.4vw \* var\(--text-scale\)\)/);
    assert.match(html, /@font-face \{ font-family: "PiPgmUpload/);
  } finally {
    setActiveFontRegistry(null);
  }
});

test("fonts routes: upload, serve, use on an item and delete", async () => {
  const { buildPipgmServer } = await import("./server.js");
  const app = buildPipgmServer({ fontStore: new MemoryBlobStore() });
  try {
    const list = await app.inject({ method: "GET", url: "/api/v1/pipgm/fonts" });
    assert.equal(list.statusCode, 200);
    assert.deepEqual(list.json().builtIn.map((f: { id: string }) => f.id), ["martti", "aptos", "georgia", "sans"]);

    const bad = await app.inject({ method: "POST", url: "/api/v1/pipgm/fonts", payload: { name: "x", dataBase64: Buffer.from("nope").toString("base64") } });
    assert.equal(bad.statusCode, 422);
    assert.equal(bad.json().error.code, "INVALID_FONT_FILE");

    const up = await app.inject({ method: "POST", url: "/api/v1/pipgm/fonts", payload: { name: "Test", filename: "t.ttf", dataBase64: TTF.toString("base64") } });
    assert.equal(up.statusCode, 201);
    const id: string = up.json().font.id;

    const file = await app.inject({ method: "GET", url: `/api/v1/pipgm/fonts/${id}/file` });
    assert.equal(file.statusCode, 200);
    assert.equal(file.headers["content-type"], "font/ttf");
    assert.deepEqual(file.rawPayload, TTF);

    const item = await app.inject({ method: "POST", url: "/api/v1/pipgm/items/hymn", payload: { hymnNumber: "123", title: "Test", text: "Yksi\nkaksi" } });
    assert.ok(item.statusCode < 300, `hymn created: ${item.statusCode} ${item.body}`);
    const itemId: string = item.json().id;

    const unknown = await app.inject({ method: "PATCH", url: `/api/v1/pipgm/items/${itemId}`, payload: { textStyle: { font: "upload:000000000000" } } });
    assert.equal(unknown.statusCode, 422);
    assert.equal(unknown.json().error.code, "UNKNOWN_FONT");

    const set = await app.inject({ method: "PATCH", url: `/api/v1/pipgm/items/${itemId}`, payload: { textStyle: { font: `upload:${id}`, sizePercent: 110, weight: 700 } } });
    assert.equal(set.statusCode, 200);
    assert.equal(set.json().textStyle.sizePercent, 110);

    const cleared = await app.inject({ method: "PATCH", url: `/api/v1/pipgm/items/${itemId}`, payload: { textStyle: null } });
    assert.equal(cleared.statusCode, 200);
    assert.equal(cleared.json().textStyle, undefined);

    const del = await app.inject({ method: "DELETE", url: `/api/v1/pipgm/fonts/${id}` });
    assert.equal(del.statusCode, 200);
    const gone = await app.inject({ method: "GET", url: `/api/v1/pipgm/fonts/${id}/file` });
    assert.equal(gone.statusCode, 404);
  } finally {
    setActiveFontRegistry(null);
    await app.close();
  }
});
