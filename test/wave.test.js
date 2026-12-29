const test = require("node:test");
const assert = require("node:assert/strict");
const { loudness } = require("../app/wave");

test("the meter ignores loud samples outside the microphone slice", () => {
  const storage = Buffer.alloc(1024, 0x7f);
  const quiet = storage.subarray(100, 740).fill(0);
  assert.equal(loudness(quiet), 0);
  assert.equal(loudness(new Int16Array(storage.buffer, 100, 320)), 0);
});

test("unaligned views measure only complete little-endian PCM16 samples", () => {
  // +1024 and -1024 have the same power. The last byte is half a sample.
  const bytes = Uint8Array.of(127, 0, 4, 0, 252, 127, 127);
  const level = loudness(Uint8Array.of(0, 4).buffer);
  assert.ok(level > 0 && level < 1);
  assert.equal(loudness(bytes.subarray(1, 5)), level);
  assert.equal(loudness(new DataView(bytes.buffer, 1, 5)), level);
});

test("the meter reads zero without a complete sample", () => {
  assert.equal(loudness(new ArrayBuffer(0)), 0);
  assert.equal(loudness(Buffer.alloc(0)), 0);
  assert.equal(loudness(Uint8Array.of(255)), 0);
});

test("Wave caches CSS color values per start instead of calling getComputedStyle every frame", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const vm = require("node:vm");
  let styleReads = 0;
  let rafCallback;
  const ctx = {
    setTransform() {},
    clearRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {},
  };
  const canvas = {
    clientWidth: 104,
    clientHeight: 26,
    width: 0,
    height: 0,
    getContext: () => ctx,
  };
  const sandbox = {
    devicePixelRatio: 1,
    getComputedStyle: () => {
      styleReads++;
      return {
        getPropertyValue: (k) => (k === "--color-ice" ? "#66d7ff" : "#fff"),
      };
    },
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (fn) => {
      rafCallback = fn;
      return 1;
    },
    cancelAnimationFrame() {},
    module: { exports: {} },
  };
  const WaveClass = vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, "../app/wave.js"), "utf8") +
      "\n;Wave;",
    sandbox,
  );
  const wave = new WaveClass(canvas);
  wave.start();
  assert.equal(styleReads, 1);
  rafCallback(16);
  rafCallback(32);
  rafCallback(48);
  assert.equal(styleReads, 1);
  wave.stop();
});
