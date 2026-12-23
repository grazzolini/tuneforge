import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveDevProfile } from "./dev.mjs";
import { catalogAsset, MODEL_CATALOG } from "./model-bundle-metadata.mjs";

export const beatThisAndroidAsset = {
  family: MODEL_CATALOG.android.beat_this.family, ...catalogAsset(MODEL_CATALOG.android.beat_this),
};
export const cremaAndroidAssets = MODEL_CATALOG.crema.map((entry) => ({
  family: entry.family, ...catalogAsset(entry),
}));
export const whisperAndroidAsset = {
  family: MODEL_CATALOG.android.whisper.family, ...catalogAsset(MODEL_CATALOG.android.whisper),
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const demucs = JSON.parse(fs.readFileSync(path.join(root, "packaging/demucs/models.json"), "utf8"))
  .models.find((model) => model.id === "htdemucs_6s");
const weight = demucs.files.find((file) => file.file_name === `${demucs.bag_order[0]}.safetensors`);
if (demucs.bag_order.length !== 1 || !weight) {
  throw new Error("Android Demucs requires the canonical single-file six-stem checkpoint.");
}
export const demucsAndroidAsset = {
  family: "demucs", revision: demucs.revision, fileName: weight.file_name, size: weight.size, sha256: weight.sha256,
  url: `https://huggingface.co/${demucs.repo_id}/resolve/${demucs.revision}/${weight.file_name}`,
};

export function cachedDemucsModel(env = process.env, home) {
  const dataRoot = resolveDevProfile([], { env, home }).dataRoot;
  const inventory = [...demucs.files]
    .sort((a, b) => a.file_name < b.file_name ? -1 : Number(a.file_name > b.file_name))
    .map((file) => `${file.file_name}\t${file.size}\t${file.sha256}\n`).join("");
  const identity = crypto.createHash("sha256").update(inventory).digest("hex");
  return path.join(dataRoot, "cache", "models", "v1", "demucs", identity, weight.file_name);
}

const assetRoot = path.join(root, "apps/desktop/src-tauri/target/android-model-assets");

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function verify(file, spec = beatThisAndroidAsset) {
  return fs.statSync(file, { throwIfNoEntry: false })?.size === spec.size && sha256(file) === spec.sha256;
}

function syncPath(file) {
  const descriptor = fs.openSync(file, "r");
  try { fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
}

async function downloadVerifiedAsset(response, temporary, spec, createWriteStreamImpl) {
  if (!response.ok || !response.body) {
    throw new Error(`${spec.family} model download failed: HTTP ${response.status}.`);
  }
  let size = 0;
  const limit = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length;
      if (size > spec.size) callback(new Error(`${spec.family} model download exceeded expected size.`));
      else callback(null, chunk);
    },
  });
  await pipeline(
    Readable.fromWeb(response.body),
    limit,
    createWriteStreamImpl(temporary, { flags: "wx", mode: 0o644 }),
  );
}

export async function prepareAndroidModelAssets({
  source = process.env.TUNEFORGE_ANDROID_BEAT_THIS_PTE,
  cremaSources = [process.env.TUNEFORGE_ANDROID_CREMA_ONNX,
    process.env.TUNEFORGE_ANDROID_CREMA_RUNTIME_STATE],
  destinationRoot = assetRoot,
  bundle = true,
  demucsSource,
  fetchImpl = fetch,
  specs = bundle ? [beatThisAndroidAsset, ...cremaAndroidAssets, demucsAndroidAsset] : [demucsAndroidAsset],
  createWriteStreamImpl = fs.createWriteStream,
} = {}) {
  const sources = [source, ...cremaSources];
  const parent = path.dirname(destinationRoot);
  const base = path.basename(destinationRoot);
  const identity = crypto.randomUUID();
  const stagingRoot = path.join(parent, `.${base}.${identity}.staging`);
  const backupRoot = path.join(parent, `.${base}.${identity}.backup`);
  let backedUp = false;
  let published = false;
  fs.mkdirSync(parent, { recursive: true });
  try {
    fs.mkdirSync(stagingRoot);
    for (const [index, spec] of (bundle ? specs : []).entries()) {
      const familyRoot = path.join(stagingRoot, spec.family);
      fs.mkdirSync(familyRoot, { recursive: true });
      const temporary = path.join(familyRoot, spec.fileName);
      const cached = spec.family === "demucs" ? demucsSource ?? cachedDemucsModel() : undefined;
      const local = sources[index] ?? (cached && verify(cached, spec) ? cached : undefined);
      if (local) {
        fs.copyFileSync(path.resolve(local), temporary, fs.constants.COPYFILE_EXCL);
      } else {
        const response = await fetchImpl(spec.url, { redirect: "follow", signal: AbortSignal.timeout(1_800_000) });
        await downloadVerifiedAsset(response, temporary, spec, createWriteStreamImpl);
      }
      if (!verify(temporary, spec)) throw new Error(`${spec.family} Android model failed size or SHA-256 verification.`);
      syncPath(temporary);
    }
    const whisperDescriptor = path.join(stagingRoot, "whisper.properties");
    const descriptor = androidWhisperDescriptor();
    fs.writeFileSync(whisperDescriptor, descriptor, { flag: "wx" });
    syncPath(whisperDescriptor);
    const manifest = {
      version: 1,
      assets: specs.map((spec) => ({ ...spec, bundled: bundle, relativePath: `models/${spec.family}/${spec.fileName}` })),
      whisper: {
        ...whisperAndroidAsset, bundled: false, descriptorPath: "models/whisper.properties",
        descriptorSha256: crypto.createHash("sha256").update(descriptor).digest("hex"),
      },
    };
    const manifestPath = path.join(stagingRoot, "manifest.json");
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
    syncPath(manifestPath);
    syncPath(stagingRoot);
    if (fs.existsSync(destinationRoot)) {
      fs.renameSync(destinationRoot, backupRoot);
      backedUp = true;
    }
    fs.renameSync(stagingRoot, destinationRoot);
    published = true;
    fs.rmSync(backupRoot, { recursive: true, force: true });
    backedUp = false;
    return (bundle ? specs : []).map((spec) => path.join(destinationRoot, spec.family, spec.fileName));
  } catch (error) {
    if (published) fs.rmSync(destinationRoot, { recursive: true, force: true });
    if (backedUp) fs.renameSync(backupRoot, destinationRoot);
    throw error;
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
    fs.rmSync(backupRoot, { recursive: true, force: true });
  }
}

export function androidWhisperDescriptor(asset = whisperAndroidAsset) {
  const { revision, fileName, url, size, sha256 } = asset;
  return Object.entries({ revision, fileName, url, size, sha256 })
    .map(([name, value]) => `${name}=${value}\n`).join("");
}

export function cleanAndroidModelAssets(destinationRoot = assetRoot) {
  fs.rmSync(destinationRoot, { recursive: true, force: true });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [destinationRoot, mode] = process.argv.slice(2);
  prepareAndroidModelAssets({ destinationRoot, bundle: mode !== "--descriptor-only" })
    .then((destinations) => console.log(`[android models] verified ${destinations.length} assets`))
    .catch((error) => { console.error(`[android models] ${error.message}`); process.exitCode = 1; });
}
