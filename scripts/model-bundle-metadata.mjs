import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { readDemucsModelManifest } from "./prepare-demucs-models.mjs";

const drumsepDescriptorPath = new URL("../packaging/demucs/drumsep-model.json", import.meta.url);
const drumsepFields = [
  "id", "class", "repo_id", "revision", "file_name", "sha256", "size_bytes", "license", "rights_record",
];

export function validateDrumsepDescriptor(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).length !== drumsepFields.length ||
    drumsepFields.some((field) => !Object.hasOwn(value, field)) ||
    value.id !== "drumsep" || value.class !== "demucs.hdemucs.HDemucs" ||
    typeof value.repo_id !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value.repo_id) ||
    typeof value.revision !== "string" || !/^[a-f0-9]{40}$/.test(value.revision) ||
    value.file_name !== "drumsep.safetensors" ||
    typeof value.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.sha256) ||
    !Number.isSafeInteger(value.size_bytes) || value.size_bytes <= 0 ||
    value.license !== "MIT" || typeof value.rights_record !== "string" ||
    !value.rights_record.startsWith("https://")) {
    throw new Error("DrumSep checkpoint descriptor has invalid provenance or rights.");
  }
  return value;
}

export function readDrumsepDescriptor() {
  if (!existsSync(drumsepDescriptorPath)) return null;
  return validateDrumsepDescriptor(JSON.parse(readFileSync(drumsepDescriptorPath, "utf8")));
}

export const DEFAULT_LYRICS_MODEL = "turbo";

export const MODEL_CATALOG = JSON.parse(readFileSync(
  new URL("../apps/backend/app/model-catalog.json", import.meta.url), "utf8",
));

export function catalogAsset(spec) {
  const { family, name, mirror_path: mirrorPath, mirror_revision: mirrorRevision } = spec;
  if (typeof family !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(family) ||
      typeof name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._,()-]*$/.test(name)) {
    throw new Error("Model catalog requires a valid family and filename.");
  }
  if ((mirrorPath != null || mirrorRevision != null) && mirrorPath !== `${family}/${name}`) {
    throw new Error("Model mirror path must match its family and filename.");
  }
  let url = spec.url;
  if (mirrorRevision != null) {
    if (typeof mirrorRevision !== "string" || !/^[a-f0-9]{40}$/.test(mirrorRevision)) {
      throw new Error("Model mirror must use a verified immutable revision.");
    }
    url = `https://huggingface.co/grazzolini/tuneforge-models/resolve/${mirrorRevision}/${family}/${encodeURIComponent(name)}`;
  }
  return { fileName: name, size: spec.size, sha256: spec.sha256, url,
    revision: mirrorRevision ?? spec.revision };
}

export const WHISPER_MODEL_CACHE_SPECS = Object.fromEntries(
  Object.entries(MODEL_CATALOG.whisper).map(([name, spec]) => [name, catalogAsset(spec)]),
);
for (const [alias, canonical] of Object.entries(MODEL_CATALOG.whisper_aliases)) {
  WHISPER_MODEL_CACHE_SPECS[alias] = WHISPER_MODEL_CACHE_SPECS[canonical];
}
export const BEAT_THIS_CHECKPOINT_SPEC = {
  checkpoint: "small0", ...catalogAsset(MODEL_CATALOG.beat_this.small0),
};

export const MODEL_CATALOG_REVISION = MODEL_CATALOG.crema[0].revision;
export const CREMA_ONNX_REVISION = MODEL_CATALOG_REVISION;
export const BEAT_THIS_ANDROID_SPEC = {
  ...catalogAsset(MODEL_CATALOG.android.beat_this),
  relativePath: "beat-this/beat-this-small0.pte",
};
export const CREMA_ONNX_FILE_SPECS = MODEL_CATALOG.crema.map((spec, index) => ({
  label: ["Crema ONNX model", "Crema ONNX runtime state"][index],
  ...catalogAsset(spec),
}));

const CUDA_MODEL_FALLBACKS = {
  turbo: ["small", "base"],
  "large-v3-turbo": ["small", "base"],
  large: ["small", "base"],
  "large-v3": ["small", "base"],
  "large-v2": ["small", "base"],
  "large-v1": ["small", "base"],
  medium: ["small", "base"],
  small: ["base"],
};

export function resolveWhisperBundleModels(modelName = DEFAULT_LYRICS_MODEL) {
  const normalizedModel = String(modelName || DEFAULT_LYRICS_MODEL).trim() || DEFAULT_LYRICS_MODEL;
  const candidates = [normalizedModel, ...(CUDA_MODEL_FALLBACKS[normalizedModel] ?? [])];
  return Array.from(new Set(candidates));
}

export function buildModelBundlePlan({
  includeBeatThis = false,
  includeCremaOnnx = false,
  lyricsModel = process.env.TUNEFORGE_LYRICS_MODEL ?? DEFAULT_LYRICS_MODEL,
  demucsManifest = readDemucsModelManifest(),
  drumsepDescriptor = readDrumsepDescriptor(),
} = {}) {
  const entriesByPath = new Map();
  const torchCheckpoints = [];
  const demucsHfModels = [];
  const whisperModels = [];
  const cremaOnnxFiles = [];
  let drumsepCheckpoint = null;

  for (const model of demucsManifest.models) {
    const files = [];
    for (const file of model.files) {
      const relativePath = `demucs/${model.id}/${model.revision}/${file.file_name}`;
      const entry = addEntry(entriesByPath, {
        label: file.label,
        url: `https://huggingface.co/${model.repo_id}/resolve/${model.revision}/${file.file_name}`,
        relativePath,
        fileName: file.file_name,
        size: file.size,
        sha256: file.sha256,
      });
      files.push(manifestEntry(entry));
    }
    demucsHfModels.push({
      id: model.id,
      mode: model.mode,
      repo_id: model.repo_id,
      revision: model.revision,
      yaml_file: model.yaml_file,
      bag_order: [...model.bag_order],
      files,
    });
  }

  if (drumsepDescriptor !== null) {
    const descriptor = validateDrumsepDescriptor(drumsepDescriptor);
    const relativePath = `demucs/${descriptor.id}/${descriptor.revision}/${descriptor.file_name}`;
    addEntry(entriesByPath, {
      label: "DrumSep checkpoint",
      url: `https://huggingface.co/${descriptor.repo_id}/resolve/${descriptor.revision}/${descriptor.file_name}`,
      relativePath,
      fileName: descriptor.file_name,
      size: descriptor.size_bytes,
      sha256: descriptor.sha256,
    });
    drumsepCheckpoint = { ...descriptor, relative_path: relativePath };
  }

  for (const modelName of resolveWhisperBundleModels(lyricsModel)) {
    const spec = WHISPER_MODEL_CACHE_SPECS[modelName];
    if (!spec) {
      throw new Error(`Unsupported Whisper model for package bundle: ${modelName}`);
    }
    const relativePath = `whisper/${spec.fileName}`;
    const entry = addEntry(entriesByPath, {
      label: `Whisper ${modelName}`,
      url: spec.url,
      relativePath,
      fileName: spec.fileName,
      size: spec.size,
      sha256: spec.sha256,
      model: modelName,
    });
    whisperModels.push(entry);
  }

  if (includeBeatThis) {
    const relativePath = `torch/hub/checkpoints/${BEAT_THIS_CHECKPOINT_SPEC.fileName}`;
    const entry = addEntry(entriesByPath, {
      label: `beat-this ${BEAT_THIS_CHECKPOINT_SPEC.checkpoint}`,
      url: BEAT_THIS_CHECKPOINT_SPEC.url,
      relativePath,
      fileName: BEAT_THIS_CHECKPOINT_SPEC.fileName,
      size: BEAT_THIS_CHECKPOINT_SPEC.size,
      sha256: BEAT_THIS_CHECKPOINT_SPEC.sha256,
      checkpoint: BEAT_THIS_CHECKPOINT_SPEC.checkpoint,
    });
    torchCheckpoints.push(entry);
  }

  if (includeCremaOnnx) {
    for (const spec of CREMA_ONNX_FILE_SPECS) {
      const relativePath = `crema/0.2.0/${CREMA_ONNX_REVISION}/${spec.fileName}`;
      const entry = addEntry(entriesByPath, {
        ...spec,
        url: spec.url,
        relativePath,
      });
      cremaOnnxFiles.push(entry);
    }
  }

  const sources = Array.from(entriesByPath.values()).map((entry) => ({
    type: "file",
    url: entry.url,
    sha256: entry.sha256,
    dest: path.posix.join("model-bundle", path.posix.dirname(entry.relativePath)),
    "dest-filename": entry.fileName,
  }));

  return {
    sources,
    manifest: {
      version: 2,
      torch_checkpoints: torchCheckpoints.map(manifestEntry),
      demucs_hf_models: demucsHfModels,
      ...(drumsepCheckpoint ? { drumsep_checkpoint: drumsepCheckpoint } : {}),
      whisper_models: whisperModels.map((entry) => ({
        ...manifestEntry(entry),
        model: entry.model,
      })),
      crema_onnx_files: cremaOnnxFiles.map(manifestEntry),
    },
  };
}

function addEntry(entriesByPath, entry) {
  if (!entriesByPath.has(entry.relativePath)) {
    entriesByPath.set(entry.relativePath, entry);
  }
  return entriesByPath.get(entry.relativePath);
}

function manifestEntry(entry) {
  return {
    label: entry.label,
    file_name: entry.fileName,
    relative_path: entry.relativePath,
    size: entry.size,
    sha256: entry.sha256,
  };
}
