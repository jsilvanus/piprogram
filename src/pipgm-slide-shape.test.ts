import test from "node:test";
import assert from "node:assert/strict";
import { pictureFits, pngSize } from "./step-cache.js";

/** The first 24 bytes of a PNG: signature, IHDR length and type, then width and height. */
function pngHeader(width: number, height: number): Buffer {
  const b = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

test("pngSize reads width and height from the IHDR chunk", () => {
  assert.deepEqual(pngSize(pngHeader(1200, 1920)), { width: 1200, height: 1920 });
  assert.equal(pngSize(Buffer.from("not a png at all, just text")), null);
});

test("a 9:16 picture does not fit a 10:16 feed, and the reverse", () => {
  const portrait916 = pngHeader(1080, 1920);
  assert.equal(pictureFits(portrait916, { width: 1080, height: 1920 }), true);
  assert.equal(pictureFits(portrait916, { width: 1200, height: 1920 }), false);
  assert.equal(pictureFits(pngHeader(1200, 1920), { width: 1080, height: 1920 }), false);
  assert.equal(pictureFits(pngHeader(1200, 1920), { width: 1200, height: 1920 }), true);
});
