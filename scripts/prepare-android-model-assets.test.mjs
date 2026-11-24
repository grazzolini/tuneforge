import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import test from "node:test";
import { catalogAsset, MODEL_CATALOG } from "./model-bundle-metadata.mjs";
import { cachedDemucsModel, demucsAndroidAsset, prepareAndroidModelAssets } from "./prepare-android-model-assets.mjs";

function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tuneforge-android-model-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function fixtureSpec(bytes) {
  return {
    family: "beat-this",
    revision: "fixture-revision",
    fileName: "fixture.pte",
    size: bytes.length,
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    url: "https://invalid.example/fixture.pte",
  };
}

test("Android model bundle verifies and records a local model atomically", async (t) => {
  const root = temp(t);
  const bytes = Buffer.from("synthetic-model-fixture");
  const source = path.join(root, "source.pte");
  const destinationRoot = path.join(root, "assets/models");
  fs.writeFileSync(source, bytes);
  const spec = fixtureSpec(bytes);

  const [destination] = await prepareAndroidModelAssets({
    source, cremaSources: [], destinationRoot, specs: [spec],
  });
  assert.deepEqual(fs.readFileSync(destination), bytes);
  const manifest = JSON.parse(fs.readFileSync(path.join(destinationRoot, "manifest.json"), "utf8"));
  assert.equal(manifest.assets[0].sha256, spec.sha256);
  assert.equal(manifest.assets[0].relativePath, "models/beat-this/fixture.pte");
  assert.deepEqual(fs.readdirSync(path.dirname(destination)).sort(), ["fixture.pte"]);
});

test("Android model bundle rejects corrupt bytes without publishing", async (t) => {
  const root = temp(t);
  const source = path.join(root, "source.pte");
  const destinationRoot = path.join(root, "assets/models");
  fs.writeFileSync(source, "corrupt");
  const spec = fixtureSpec(Buffer.from("expected"));

  await assert.rejects(
    prepareAndroidModelAssets({ source, cremaSources: [], destinationRoot, specs: [spec] }),
    /failed size or SHA-256 verification/,
  );
  assert.equal(fs.existsSync(path.join(destinationRoot, "manifest.json")), false);
  assert.equal(fs.existsSync(destinationRoot), false);
});

test("Android model bundle publishes a Crema model and runtime state as one pair", async (t) => {
  const root = temp(t);
  const model = Buffer.from("synthetic-crema-model");
  const state = Buffer.from("synthetic-crema-state");
  const modelSource = path.join(root, "source.onnx");
  const stateSource = path.join(root, "source.json");
  fs.writeFileSync(modelSource, model);
  fs.writeFileSync(stateSource, state);
  const specs = [
    { ...fixtureSpec(model), family: "crema", fileName: "model.onnx" },
    { ...fixtureSpec(state), family: "crema", fileName: "state.json" },
  ];
  const destinationRoot = path.join(root, "assets/models");

  const destinations = await prepareAndroidModelAssets({
    source: modelSource,
    cremaSources: [stateSource],
    destinationRoot,
    specs,
  });

  assert.deepEqual(destinations.map((file) => fs.readFileSync(file)), [model, state]);
  const manifest = JSON.parse(fs.readFileSync(path.join(destinationRoot, "manifest.json"), "utf8"));
  assert.deepEqual(manifest.assets.map((asset) => asset.fileName), ["model.onnx", "state.json"]);
});

test("failed Crema pair replacement preserves the previously published pair and manifest", async (t) => {
  const root = temp(t);
  const destinationRoot = path.join(root, "assets/models");
  fs.mkdirSync(path.join(destinationRoot, "crema"), { recursive: true });
  fs.writeFileSync(path.join(destinationRoot, "crema/model.onnx"), "old-model");
  fs.writeFileSync(path.join(destinationRoot, "crema/state.json"), "old-state");
  fs.writeFileSync(path.join(destinationRoot, "manifest.json"), "old-manifest");
  const model = Buffer.from("new-model");
  const modelSource = path.join(root, "source.onnx");
  const corruptStateSource = path.join(root, "source.json");
  fs.writeFileSync(modelSource, model);
  fs.writeFileSync(corruptStateSource, "corrupt-state");
  const specs = [
    { ...fixtureSpec(model), family: "crema", fileName: "model.onnx" },
    { ...fixtureSpec(Buffer.from("expected-state")), family: "crema", fileName: "state.json" },
  ];

  await assert.rejects(prepareAndroidModelAssets({
    source: modelSource,
    cremaSources: [corruptStateSource],
    destinationRoot,
    specs,
  }), /failed size or SHA-256 verification/);

  assert.equal(fs.readFileSync(path.join(destinationRoot, "crema/model.onnx"), "utf8"), "old-model");
  assert.equal(fs.readFileSync(path.join(destinationRoot, "crema/state.json"), "utf8"), "old-state");
  assert.equal(fs.readFileSync(path.join(destinationRoot, "manifest.json"), "utf8"), "old-manifest");
  assert.deepEqual(fs.readdirSync(path.dirname(destinationRoot)).sort(), ["models"]);
});

test("interrupted or ENOSPC downloads reject and leave no advertised assets", async (t) => {
  const root = temp(t);
  const bytes = Buffer.from("download-body");
  const spec = fixtureSpec(bytes);
  const interruptedRoot = path.join(root, "interrupted/models");
  const interrupted = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.subarray(0, 3));
      controller.error(new Error("connection interrupted"));
    },
  });
  await assert.rejects(prepareAndroidModelAssets({
    source: null,
    cremaSources: [],
    destinationRoot: interruptedRoot,
    specs: [spec],
    fetchImpl: async () => ({ ok: true, body: interrupted }),
  }), /connection interrupted/);
  assert.equal(fs.existsSync(interruptedRoot), false);

  const noSpaceRoot = path.join(root, "no-space/models");
  await assert.rejects(prepareAndroidModelAssets({
    source: null,
    cremaSources: [],
    destinationRoot: noSpaceRoot,
    specs: [spec],
    fetchImpl: async () => ({ ok: true, body: new Blob([bytes]).stream() }),
    createWriteStreamImpl: () => new Writable({
      write(_chunk, _encoding, callback) { callback(Object.assign(new Error("no space"), { code: "ENOSPC" })); },
    }),
  }), /no space/);
  assert.equal(fs.existsSync(noSpaceRoot), false);
});

test("ordinary APK stages canonical model descriptors without acquiring weights", async (t) => {
  const destinationRoot = temp(t);
  const acquired = await prepareAndroidModelAssets({ destinationRoot, bundle: false,
    fetchImpl: () => assert.fail("An ordinary APK must not download model weights") });
  assert.deepEqual(acquired, []);
  assert.deepEqual(fs.readdirSync(destinationRoot).sort(), ["manifest.json", "whisper.properties"]);
  const manifest = JSON.parse(fs.readFileSync(path.join(destinationRoot, "manifest.json"), "utf8"));
  assert.deepEqual(manifest.assets, [{ ...demucsAndroidAsset, bundled: false,
    relativePath: `models/demucs/${demucsAndroidAsset.fileName}` }]);
  assert.match(demucsAndroidAsset.url, /^https:\/\/huggingface\.co\/adefossez\/HTDemucs-6s\/resolve\/[a-f0-9]{40}\//);
});

test("explicit Demucs bundle reuses a verified prewarm cache and repairs a corrupt input by downloading", async (t) => {
  const root = temp(t);
  const cache = path.join(root, "hub");
  const dataRoot = path.join(root, "test-profile");
  const prewarmed = cachedDemucsModel({ TUNEFORGE_DATA_DIR: dataRoot, HF_HUB_CACHE: cache }, root);
  assert.ok(prewarmed.startsWith(path.join(dataRoot, "cache/models/v1/demucs") + path.sep));
  fs.mkdirSync(path.dirname(prewarmed), { recursive: true });
  const bytes = Buffer.from("verified prewarmed bytes");
  fs.writeFileSync(prewarmed, bytes);
  const spec = { ...fixtureSpec(bytes), family: "demucs" };
  const destinationRoot = path.join(root, "assets");
  const [first] = await prepareAndroidModelAssets({ destinationRoot, specs: [spec], demucsSource: prewarmed,
    fetchImpl: () => assert.fail("Verified prewarm cache should avoid a download") });
  assert.deepEqual(fs.readFileSync(first), bytes);
  fs.writeFileSync(prewarmed, "corrupt");
  const [repaired] = await prepareAndroidModelAssets({ destinationRoot, specs: [spec], demucsSource: prewarmed,
    fetchImpl: async (url) => {
      assert.equal(url, spec.url);
      return new Response(bytes);
    },
  });
  assert.deepEqual(fs.readFileSync(repaired), bytes);
  assert.equal(fs.readFileSync(prewarmed, "utf8"), "corrupt");
});


test("catalog identifies model variants consistently across formats and mirror paths", () => {
  const { android, beat_this: beatThis, crema, lv_chordia: lvChordia, whisper } = MODEL_CATALOG;
  const groups = [
    ...Object.entries(beatThis).map(([variant, spec]) => [spec, "beat-this", variant, null]),
    ...Object.entries(whisper).map(([variant, spec]) => [spec, "whisper", variant, null]),
    [android.beat_this, "beat-this", "small0", "executorch"],
    [android.whisper, "whisper", "large-v3-turbo", "whisper.cpp"],
    [crema[0], "crema", "chord", "tf2onnx"],
    [crema[1], "crema", "chord", "tuneforge-runtime-state"],
    ...lvChordia.map((spec) => [spec, "lv-chordia", "ensemble", null]),
  ];
  for (const [spec, family, variant, conversion] of groups) {
    assert.equal(spec.family, family);
    assert.equal(spec.variant, variant);
    assert.equal(spec.origin, "upstream");
    assert.equal(spec.conversion, conversion);
    if (spec.mirror_path != null) {
      assert.equal(spec.mirror_path, `${family}/${spec.name}`);
    } else {
      const legacyPin = "https://huggingface.co/grazzolini/tuneforge-models/resolve/895b249c4ccabaedc0770b12935c2b7b2f60e145";
      assert.equal(catalogAsset(spec).url, `${legacyPin}/${family}/${spec.name}`);
    }
  }
  assert.equal(lvChordia.length, 5);
  assert.ok(lvChordia.every((spec) => spec.mirror_revision === "dd3bc628e08995ad3eb557b86fc78277c15d1d72"));
});

test("Android Whisper assets declare one immutable source with stable GGML bytes", async (t) => {
  const root = temp(t);
  const spec = MODEL_CATALOG.android.whisper;
  const revision = "34e945f6be37a6196fd4c15c34dbf73c109fb31a";
  const fileName = "ggml-large-v3-turbo.bin";
  const url = `https://huggingface.co/grazzolini/tuneforge-models/resolve/${revision}/whisper/${fileName}`;
  for (const bundle of [true, false]) {
    await prepareAndroidModelAssets({ destinationRoot: root, specs: [], bundle });
    const descriptor = fs.readFileSync(path.join(root, "whisper.properties"), "utf8");
    assert.deepEqual(Object.fromEntries(descriptor.trim().split("\n").map((line) => line.split("="))), {
      revision, fileName, url, size: String(spec.size), sha256: spec.sha256,
    });
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
    assert.equal(manifest.whisper.descriptorSha256, crypto.createHash("sha256").update(descriptor).digest("hex"));
    assert.equal(manifest.whisper.bundled, false);
  }
});

test("Android packaging rejects unsafe family and filenames for converted assets", () => {
  for (const spec of [MODEL_CATALOG.android.beat_this, ...MODEL_CATALOG.crema]) {
    for (const override of [{ family: "../unexpected" }, { name: "../model.bin" }]) {
      assert.throws(() => catalogAsset({ ...spec, ...override }), /catalog requires a valid family and filename/);
    }
  }
});

test("Android packaging rejects a noncanonical mirror path before selecting a URL", () => {
  const spec = MODEL_CATALOG.android.whisper;
  for (const path of [
    `whisper-priority/${spec.name}`, `whisper-additional/${spec.name}`,
    `whisper/archive/${spec.name}`, "whisper/large-v3-turbo.pt",
  ]) {
    for (const revision of [null, "a".repeat(40)]) {
      assert.throws(
        () => catalogAsset({ ...spec, mirror_path: path, mirror_revision: revision }),
        /family and filename/,
      );
    }
  }
});
