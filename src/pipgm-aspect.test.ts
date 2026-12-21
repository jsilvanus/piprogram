import test from "node:test";
import assert from "node:assert/strict";
import {
  aspectForOrientation,
  getResolutionForAspect,
  isPiPgmAspect,
  orientationForAspect
} from "./pipgm-model.js";

test("each aspect has its picture size; 10:16 is the projectors' 1200x1920", () => {
  assert.deepEqual(getResolutionForAspect("16:9"), { width: 1920, height: 1080 });
  assert.deepEqual(getResolutionForAspect("9:16"), { width: 1080, height: 1920 });
  assert.deepEqual(getResolutionForAspect("10:16"), { width: 1200, height: 1920 });
});

test("orientation follows the aspect: only 16:9 is landscape", () => {
  assert.equal(orientationForAspect("16:9"), "landscape");
  assert.equal(orientationForAspect("9:16"), "portrait");
  assert.equal(orientationForAspect("10:16"), "portrait");
});

test("setting an orientation keeps 10:16 while portrait, otherwise picks 9:16 or 16:9", () => {
  assert.equal(aspectForOrientation("landscape", "10:16"), "16:9");
  assert.equal(aspectForOrientation("portrait", "10:16"), "10:16");
  assert.equal(aspectForOrientation("portrait", "16:9"), "9:16");
  assert.equal(aspectForOrientation("portrait", "9:16"), "9:16");
});

test("isPiPgmAspect accepts only the three shapes", () => {
  assert.equal(isPiPgmAspect("10:16"), true);
  assert.equal(isPiPgmAspect("4:3"), false);
  assert.equal(isPiPgmAspect(undefined), false);
});
