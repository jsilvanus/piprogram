import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { crc32, deflateRawSync } from "node:zlib";
import test from "node:test";
import { LibraryPersistence, MemoryBlobStore } from "./library-store.js";
import { parsePptxPresentation } from "./pptx-adapter.js";
import { buildPipgmServer, type PipgmServerOptions } from "./server.js";
import { createSlideConverter, SlideConverterMissingError, type SlidePicture } from "./slide-convert.js";

/** A zip written the way streaming tools do it: sizes only in the central directory. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const packed = deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(name.length, 26);
    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(crc32(data), 4);
    descriptor.writeUInt32LE(packed.length, 8);
    descriptor.writeUInt32LE(data.length, 12);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(8, 8);
    dir.writeUInt16LE(8, 10);
    dir.writeUInt32LE(crc32(data), 16);
    dir.writeUInt32LE(packed.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt32LE(offset, 42);
    const part = Buffer.concat([local, Buffer.from(name), packed, descriptor]);
    locals.push(part);
    central.push(dir, Buffer.from(name));
    offset += part.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const slide = (lines: string[], attrs = "") => `<p:sld ${attrs}>${lines.map((l) => `<a:p><a:r><a:t>${l}</a:t></a:r></a:p>`).join("")}</p:sld>`;
const deck = () =>
  zip({
    "ppt/slides/slide1.xml": slide(["Toinen", "kohta"]),
    "ppt/slides/slide2.xml": slide(["Ensimmäinen"]),
    "ppt/slides/slide3.xml": slide(["Piilotettu"], 'show="0"'),
    "ppt/presentation.xml": '<p:sldIdLst><p:sldId id="1" r:id="rId2"/><p:sldId id="2" r:id="rId3"/><p:sldId id="3" r:id="rId1"/></p:sldIdLst>',
    "ppt/_rels/presentation.xml.rels":
      '<Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/><Relationship Id="rId3" Target="slides/slide3.xml"/>'
  });

const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(24)]);
const picture = (n: number): SlidePicture => ({ pageNumber: n, filename: `slide-${n}.jpg`, mimeType: "image/jpeg", data: Buffer.from(`jpg${n}`) });
const server = (options: PipgmServerOptions) => buildPipgmServer({ frameRenderer: async () => PNG, thumbnailer: async () => Buffer.from("t"), ...options });

async function settled(app: ReturnType<typeof server>, id: string) {
  for (let i = 0; i < 200; i += 1) {
    const item = (await app.inject({ method: "GET", url: `/api/v1/pipgm/items/${id}` })).json();
    if (!["queued", "converting"].includes(item.pptx.conversion?.state)) return item;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("the conversion did not end");
}

const upload = (app: ReturnType<typeof server>, payload: object = {}) =>
  app.inject({ method: "POST", url: "/api/v1/pipgm/items/pptx", payload: { filename: "Joulu.pptx", dataBase64: deck().toString("base64"), ...payload } });

test("slides are read in the order they are shown, without hidden ones", () => {
  const data = parsePptxPresentation({ assetId: "a", filename: "x.pptx", buffer: deck() });
  assert.deepEqual(data.slides.map((s) => s.title), ["Ensimmäinen", "Toinen"]);
});

test("an uploaded slide file gets one picture per slide, and a feed stays on its slide", async () => {
  let finish: (pages: SlidePicture[]) => void = () => undefined;
  const store = new MemoryBlobStore();
  const app = server({ slideConvert: () => new Promise((r) => { finish = r; }), libraryStore: new LibraryPersistence(store) });
  try {
    const created = await upload(app, { useAt: "2026-12-24", type: "sermon" });
    assert.equal(created.statusCode, 201);
    const item = created.json();
    assert.equal(item.title, "Joulu");
    assert.equal(item.type, "sermon");
    assert.deepEqual(item.useAt, ["2026-12-24"]);
    assert.equal(item.steps.length, 3, "text only until the pictures are ready: the second slide builds in two steps");
    const feed = "/api/v1/pipgm/pipelines/PiPGM1";
    await app.inject({ method: "POST", url: `${feed}/playlist`, payload: { itemId: item.id } });
    await app.inject({ method: "POST", url: `${feed}/control`, payload: { action: "gotoItem", itemId: item.id, stepIndex: 2 } });
    await app.inject({ method: "POST", url: `${feed}/control`, payload: { action: "gotoStep", stepIndex: 2 } });
    for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 1));
    finish([picture(1), picture(2)]);
    const done = await settled(app, item.id);
    assert.equal(done.pptx.conversion.state, "done");
    assert.deepEqual(done.steps.map((s: { label: string; subLabel: string }) => [s.label, s.subLabel]), [["Slide 1", "Ensimmäinen"], ["Slide 2", "Toinen"]]);
    const asset = await app.inject({ method: "GET", url: done.steps[1].assetUrl });
    assert.equal(asset.body, "jpg2");
    const live = (await app.inject({ method: "GET", url: feed })).json();
    assert.equal(live.currentStep, 1);
    assert.equal(live.totalSteps, 2);
    assert.match((await app.inject({ method: "GET", url: "/pipgm/PiPGM1/stage" })).body, /activeItem\.kind === "pptx" && step && step\.assetUrl/);
  } finally {
    await app.close();
  }
  const again = server({ libraryStore: new LibraryPersistence(store) });
  try {
    await again.ready();
    const items = (await again.inject({ method: "GET", url: "/api/v1/pipgm/items" })).json().items;
    assert.equal((await again.inject({ method: "GET", url: items[0].steps[0].assetUrl })).body, "jpg1", "the pictures survive a restart");
    await again.inject({ method: "DELETE", url: `/api/v1/pipgm/items/${items[0].id}` });
    assert.equal([...store.objects.keys()].filter((k) => k.includes("/assets/")).length, 0, "deleting the item removes the file and the pictures");
  } finally {
    await again.close();
  }
});

test("without the programs the text slides stay, and the conversion can be started again", async () => {
  let installed = false;
  const app = server({ slideConvert: async () => { if (!installed) throw new SlideConverterMissingError("soffice"); return [picture(1)]; } });
  try {
    const { id } = (await upload(app)).json();
    const first = await settled(app, id);
    assert.equal(first.pptx.conversion.state, "unavailable");
    assert.match(first.pptx.conversion.error, /soffice is not installed/);
    assert.equal(first.steps.length, 3);
    installed = true;
    assert.equal((await app.inject({ method: "POST", url: `/api/v1/pipgm/items/${id}/slides/convert` })).statusCode, 202);
    assert.equal((await settled(app, id)).steps.length, 1);
    assert.equal((await app.inject({ method: "POST", url: "/api/v1/pipgm/items/nope/slides/convert" })).statusCode, 404);
  } finally {
    await app.close();
  }
});

test("refuses other files and files that are not what their name says", async () => {
  const app = server({ slideConvert: async () => [picture(1)] });
  try {
    assert.equal((await upload(app, { filename: "x.docx" })).json().error.code, "SLIDES_UNSUPPORTED");
    assert.equal((await upload(app, { filename: "x.pdf" })).json().error.code, "SLIDES_UNREADABLE");
    assert.equal((await upload(app, { useAt: "joulu" })).json().error.code, "INVALID_USE_AT");
  } finally {
    await app.close();
  }
});

test("a missing program is told apart from a failure", async () => {
  await assert.rejects(createSlideConverter({ pdftoppm: "/nonexistent/pdftoppm" })(Buffer.from("%PDF-1.4"), "pdf"), SlideConverterMissingError);
});

const has = (program: string, arg: string) => spawnSync(program, [arg], { stdio: "ignore" }).error === undefined;
test("makes pictures with the real programs", { skip: !(has("soffice", "--version") && has("pdftoppm", "-v")) && "soffice or pdftoppm is not installed" }, async () => {
  // A flat OpenDocument presentation is plain XML; soffice reads it whatever the ending says.
  const odp = `<?xml version="1.0"?><office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.presentation"><office:body><office:presentation>${["Yksi", "Kaksi"].map((t) => `<draw:page draw:name="${t}"><draw:frame svg:width="10cm" svg:height="2cm" svg:x="2cm" svg:y="2cm"><draw:text-box><text:p>${t}</text:p></draw:text-box></draw:frame></draw:page>`).join("")}</office:presentation></office:body></office:document>`;
  const pages = await createSlideConverter()(Buffer.from(odp), "odp");
  assert.equal(pages.length, 2);
  assert.deepEqual([...pages[0]!.data.subarray(0, 3)], [0xff, 0xd8, 0xff]);
});
