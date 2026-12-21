import test from "node:test";
import assert from "node:assert/strict";
import { MemoryBlobStore } from "./library-store.js";
import { PiPgmService } from "./pipgm-service.js";
import { StepImages } from "./step-cache.js";

function pngHeader(width: number, height: number): Buffer {
  const b = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

test("a 10:16 feed gets its own 1200x1920 pictures, prepared ahead, and never the 9:16 one", async () => {
  const store = new MemoryBlobStore();
  const sizes: string[] = [];
  const service = new PiPgmService({ autoSyncPiswitch: false });
  const steps = new StepImages({
    store,
    renderFrame: async ({ width, height }) => {
      sizes.push(`${width}x${height}`);
      return pngHeader(width, height);
    },
    snapshotForStep: (id, step, o, aspect) => service.snapshotForStep(id, step, o, aspect),
    getItem: (id) => service.getLibraryItem(id),
    thumbnailer: async () => Buffer.from("thumb")
  });
  service.setStepImages(steps);
  service.setShapeListener((pipelineId) => {
    for (const entry of service.getPipeline(pipelineId)?.playlist ?? []) steps.prepareNative(entry.id);
  });

  const hymn = service.createHymnItem({ title: "Shape", stanzas: [{ lines: ["a"] }, { lines: ["b"] }] });
  service.updatePipelineConfig("PiPGM2", { aspect: "10:16" });
  service.addItemToPipeline("PiPGM2", hymn.id, true);

  const job = steps.prepareNative(hymn.id);
  assert.notEqual(typeof job, "string");
  for (let i = 0; i < 100 && (job as { state: string }).state === "running"; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal((job as { state: string }).state, "done");
  assert.ok(sizes.every((s) => s === "1200x1920"), `rendered at ${sizes.join(", ")}`);

  const pipeline = service.getPipeline("PiPGM2")!;
  const picture = await steps.lookup(pipeline);
  assert.ok(picture, "the prepared 10:16 picture is found");
  assert.deepEqual([picture!.readUInt32BE(16), picture!.readUInt32BE(20)], [1200, 1920]);
});
