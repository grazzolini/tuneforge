#!/usr/bin/env node

import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import net from "node:net";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { basename, join, resolve } from "node:path";
import process from "node:process";

const desktopRequire = createRequire(new URL("../apps/desktop/package.json", import.meta.url));
const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const defaultOutputDir = resolve(repoRoot, "apps/site/public/media/generated");
const fixtureTimestamp = "2026-04-18T13:16:00.000Z";
const releaseMediaNativeAudioMetadata = Object.freeze({
  leaseId: "project-playback",
  generation: 1,
  timelineRevision: 1,
  nativeTimeUs: 1,
});
const releaseMediaNativeAudioCapabilities = Object.freeze({
  platform: "linux",
  backend: "release-media-fixture",
  nativePlaybackSupported: true,
  outputSelectionPersistence: "persistent",
  outputRouteVerification: "backend-selected",
  micCaptureSupported: true,
  micMonitoringSupported: false,
  systemInputVolumeSupported: false,
  emitsEvents: ["audio://position", "audio://ended", "audio://error", "audio://input-frame", "audio://output-route"],
  availabilityReason: null,
});
const releaseMediaNativeAudioCaptureMetadata = Object.freeze({
  leaseId: "tuner-capture",
  generation: 1,
  captureGeneration: 1,
  nativeTimeUs: 1,
  capturePath: "desktop-cpal",
  permissionState: "granted",
  error: null,
});

function createReleaseMediaTunerFixture(metadata) {
  let active = false;
  let captureGeneration = Math.max(0, metadata.captureGeneration - 1);
  let monitorEnabled = false;
  let monitorGain = 0;
  let sessionGeneration = Math.max(0, metadata.generation - 1);

  function state(overrides = {}) {
    return {
      active,
      deviceId: active ? "release-media-default-input" : null,
      inputLevel: active ? 0.28 : 0,
      monitorEnabled,
      monitorGain,
      sampleRate: active ? 48_000 : null,
      captureGeneration,
      capturePath: active ? metadata.capturePath : "none",
      permissionState: metadata.permissionState,
      error: metadata.error,
      leaseId: active ? metadata.leaseId : null,
      generation: sessionGeneration,
      nativeTimeUs: metadata.nativeTimeUs,
      ...overrides,
    };
  }

  return {
    acceptsFrame: (frame) => active && frame.captureGeneration === captureGeneration,
    captureGeneration: () => captureGeneration,
    setMonitor: (enabled, gain) => {
      monitorEnabled = enabled;
      monitorGain = gain;
      return state();
    },
    start: () => {
      if (!active) {
        active = true;
        sessionGeneration += 1;
        captureGeneration += 1;
      }
      return state();
    },
    state,
    stop: () => {
      if (active) {
        active = false;
        captureGeneration += 1;
      }
      return state();
    },
  };
}
const mockApiOrigin = "http://tuneforge-release-media.invalid";
const childTailLines = 40;
const releaseMediaCaptureCatalog = [
  {
    id: "library",
    enabled: true,
    kind: "screenshot",
    fileName: "library.png",
    title: "Library with practice projects",
    caption: "A local practice library with analysis-ready projects.",
    alt: "TuneForge library showing three synthetic practice projects",
    fixture: "release-showcase-v1",
    route: "/",
    prepare: noPreparation,
    ready: readyLibrary,
    capture: captureScreenshotEntry,
  },
  {
    id: "playback-output-levels",
    enabled: true,
    kind: "screenshot",
    fileName: "playback-output-levels.png",
    title: "Muted metronome with saved level",
    caption: "Mute the metronome without losing its level below the synthetic stem mixer.",
    alt: "TuneForge Playback showing a muted Metronome at 62 percent above App volume",
    fixture: "release-showcase-v1",
    viewport: { width: 1600, height: 1000 },
    route: "/projects/proj_release_showcase",
    prepare: preparePlaybackOutputLevels,
    ready: readyPlaybackOutputLevels,
    capture: captureScreenshotEntry,
  },
  {
    id: "playback-output-routes",
    enabled: true,
    kind: "screenshot",
    fileName: "playback-output-routes.png",
    title: "Playback output routes",
    caption: "Route a synthetic vocal stem to System Default while other stems follow the project.",
    alt: "TuneForge Playback Outputs tab showing project, stem, and metronome routes with Vocals on System Default",
    fixture: "release-showcase-v1",
    viewport: { width: 1600, height: 1400 },
    route: "/projects/proj_release_showcase",
    prepare: preparePlaybackOutputRoutes,
    ready: readyPlaybackOutputRoutes,
    capture: captureScreenshotEntry,
  },
  {
    id: "playback",
    enabled: true,
    kind: "screenshot",
    fileName: "playback.png",
    title: "Playback workspace with lyrics and chords follow",
    caption: "Playback keeps synthetic lyrics and chords in view while the song moves.",
    alt: "TuneForge playback workspace following lyrics and chords for Midnight Count-In",
    fixture: "release-showcase-v1",
    route: "/projects/proj_release_showcase",
    prepare: preparePlayback,
    ready: readyPlayback,
    capture: captureScreenshotEntry,
  },
  {
    id: "playback-mixer",
    enabled: true,
    kind: "screenshot",
    fileName: "playback-mixer.png",
    title: "Playback stem mixer",
    caption: "Shape a synthetic practice mix with mute, solo, and volume for each stem.",
    alt: "TuneForge Playback showing mute, solo, and volume controls for four synthetic stems",
    fixture: "release-showcase-v1",
    viewport: { width: 1600, height: 1400 },
    route: "/projects/proj_release_showcase",
    prepare: preparePlaybackMixer,
    ready: readyPlaybackMixer,
    capture: captureScreenshotEntry,
  },
  {
    id: "studio-drum-parts",
    enabled: true,
    kind: "screenshot",
    fileName: "studio-drum-parts.png",
    title: "Optional refined drums in Studio",
    caption: "Keep six original stems and optionally reveal four synthetic drum parts for a saved mix.",
    alt: "TuneForge Studio showing all six coarse stems and an expanded four-part Drums group",
    fixture: "release-showcase-drumsep-v1",
    viewport: { width: 1600, height: 1400 },
    route: "/projects/proj_release_showcase",
    prepare: prepareStudioDrumParts,
    ready: readyStudioDrumParts,
    capture: captureScreenshotEntry,
  },
  {
    id: "playback-drum-parts",
    enabled: true,
    kind: "screenshot",
    fileName: "playback-drum-parts.png",
    title: "Split drum controls in Playback",
    caption: "Control the Drums group and each synthetic child part while the other stems stay available.",
    alt: "TuneForge Playback showing Original and Split modes, drum group level, and four part levels",
    fixture: "release-showcase-drumsep-v1",
    viewport: { width: 1600, height: 1400 },
    route: "/projects/proj_release_showcase",
    prepare: preparePlaybackDrumParts,
    ready: readyPlaybackDrumParts,
    capture: captureScreenshotEntry,
  },
  {
    id: "playback-vocal-parts",
    enabled: true,
    kind: "screenshot",
    fileName: "playback-vocal-parts.png",
    title: "Lead and backing vocals in Playback",
    caption: "Switch a six-stem practice mix to Lead and Backing while the other stems keep playing.",
    alt: "TuneForge Playback with Vocals in Split mode, Lead and Backing mute and solo, and the other five stems",
    fixture: "release-showcase-vocal-parts-v1",
    viewport: { width: 1600, height: 1600 },
    route: "/projects/proj_release_showcase",
    prepare: preparePlaybackVocalParts,
    ready: readyPlaybackVocalParts,
    capture: captureScreenshotEntry,
  },
  {
    id: "background-playback-volume",
    enabled: true,
    kind: "screenshot",
    fileName: "background-playback-volume.png",
    title: "Background project playback",
    caption: "Keep project playback and its volume control available while browsing the local library.",
    alt: "TuneForge library with the Midnight Count-In background playback card and project volume control",
    fixture: "release-showcase-v1",
    viewport: { width: 1440, height: 1000 },
    route: "/projects/proj_release_showcase",
    prepare: prepareBackgroundPlaybackVolume,
    ready: readyBackgroundPlaybackVolume,
    capture: captureScreenshotEntry,
  },
  {
    id: "mobile-playback",
    enabled: true,
    kind: "screenshot",
    fileName: "mobile-playback.png",
    title: "Mobile Playback practice view",
    caption: "Compact Playback keeps synthetic lyrics, chords, and transport controls ready for practice.",
    alt: "TuneForge mobile Playback ready screen showing synthetic lyrics and chords",
    fixture: "release-showcase-mobile-playback-v1",
    runtime: "mobile",
    viewport: { width: 411, height: 891 },
    route: "/projects/proj_release_showcase",
    prepare: prepareMobilePlayback,
    ready: readyMobilePlayback,
    capture: captureScreenshotEntry,
  },
  {
    id: "mobile-playback-levels",
    enabled: true,
    kind: "screenshot",
    fileName: "mobile-playback-levels.png",
    title: "Mobile muted Count-in volume",
    caption: "Mute Count-in while preserving its 68 percent level with the existing Count-in options.",
    alt: "TuneForge mobile Practice Controls showing muted Count-in volume at 68 percent",
    fixture: "release-showcase-mobile-playback-v1",
    runtime: "mobile",
    viewport: { width: 411, height: 891 },
    route: "/projects/proj_release_showcase",
    prepare: prepareMobilePlaybackLevels,
    ready: readyMobilePlaybackLevels,
    capture: captureScreenshotEntry,
  },
  {
    id: "mobile-output-levels",
    enabled: true,
    kind: "screenshot",
    fileName: "mobile-output-levels.png",
    title: "Mobile muted Metronome and App volume",
    caption: "Muted Metronome at 62 percent and App volume finish the Practice Controls drawer.",
    alt: "TuneForge mobile Practice Controls showing muted Metronome at 62 percent above App volume at 100 percent",
    fixture: "release-showcase-mobile-playback-v1",
    runtime: "mobile",
    viewport: { width: 411, height: 891 },
    route: "/projects/proj_release_showcase",
    prepare: prepareMobileOutputLevels,
    ready: readyMobileOutputLevels,
    capture: captureScreenshotEntry,
  },
  {
    id: "mobile-stem-level",
    enabled: true,
    kind: "screenshot",
    fileName: "mobile-stem-level.png",
    title: "Mobile stem volume",
    caption: "Scroll to a synced stem for its mute, solo, and volume controls.",
    alt: "TuneForge mobile Practice Controls showing mute, solo, and volume for the synthetic Vocals stem",
    fixture: "release-showcase-mobile-playback-v1",
    runtime: "mobile",
    viewport: { width: 411, height: 891 },
    route: "/projects/proj_release_showcase",
    prepare: prepareMobileStemLevel,
    ready: readyMobileStemLevel,
    capture: captureScreenshotEntry,
  },
  {
    id: "mobile-analysis-results",
    enabled: true,
    kind: "screenshot",
    fileName: "mobile-analysis-results.png",
    title: "Android Advanced analysis results",
    caption: "Local Android analysis returns detected tuning, key, tempo, and a practice-ready timing grid.",
    alt: "TuneForge Android Analysis showing synthetic 439.80 Hz tuning, F major key, and 116 BPM tempo",
    fixture: "release-showcase-mobile-analysis-v1",
    runtime: "mobile",
    mobileFixtureOptions: { analysisFocused: true },
    viewport: { width: 411, height: 891 },
    route: "/projects/proj_release_showcase",
    prepare: prepareMobileAnalysisResults,
    ready: readyMobileAnalysisResults,
    capture: captureScreenshotEntry,
  },
  {
    id: "mobile-export",
    enabled: true,
    kind: "screenshot",
    fileName: "mobile-export.png",
    title: "Android export with owned audio formats",
    caption: "Android saves one existing audio artifact through the system picker in WAV, FLAC, MP3, or M4A.",
    alt: "TuneForge Android Export showing one saved practice mix selected with M4A and the system picker guidance",
    fixture: "release-showcase-mobile-export-v1",
    runtime: "mobile",
    mobileFixtureOptions: { exportFocused: true },
    viewport: { width: 411, height: 2000 },
    route: "/projects/proj_release_showcase",
    prepare: prepareMobileExport,
    ready: readyMobileExport,
    capture: captureScreenshotEntry,
  },
  {
    id: "export-workspace",
    enabled: true,
    kind: "screenshot",
    fileName: "export-workspace.png",
    title: "Selective export workspace",
    caption: "Package a practice mix, selected stems, and generated lyrics with chords as local files.",
    alt: "TuneForge Export workspace with four audio files and Lyrics plus chords selected",
    fixture: "release-showcase-v1",
    viewport: { width: 1440, height: 1280 },
    route: "/projects/proj_release_showcase",
    prepare: prepareExportWorkspace,
    ready: readyExportWorkspace,
    capture: captureScreenshotEntry,
  },
  {
    id: "tools-metronome-volume",
    enabled: true,
    kind: "screenshot",
    fileName: "tools-metronome-volume.png",
    title: "Muted standalone metronome level",
    caption: "The standalone metronome shares its muted 62 percent output setting with Playback.",
    alt: "TuneForge Tools Metronome showing a muted volume control at 62 percent",
    fixture: "release-showcase-v1",
    viewport: { width: 1440, height: 1000 },
    route: "/tools?tool=metronome",
    prepare: prepareToolsMetronomeVolume,
    ready: readyToolsMetronomeVolume,
    capture: captureScreenshotEntry,
  },
  {
    id: "tuner",
    enabled: true,
    kind: "screenshot",
    fileName: "tuner.png",
    title: "Chromatic tuner, slightly sharp",
    caption: "The chromatic tuner reading a deterministic 442 Hz synthetic tone.",
    alt: "TuneForge chromatic tuner showing an A at 442 hertz, slightly sharp",
    fixture: "release-showcase-v1",
    viewport: { width: 1440, height: 1200 },
    route: "/tools",
    prepare: prepareTuner,
    ready: readyTuner,
    capture: captureScreenshotEntry,
  },
  {
    id: "chord-dictionary",
    enabled: true,
    kind: "screenshot",
    fileName: "chord-dictionary.png",
    title: "Chord dictionary reference screen",
    caption: "A built-in chord reference for quick practice checks.",
    alt: "TuneForge chord dictionary showing eight guitar voicing diagrams for C",
    fixture: "release-showcase-v1",
    viewport: { width: 1920, height: 1440 },
    route: "/tools?tool=chord-dictionary",
    prepare: noPreparation,
    ready: readyChordDictionary,
    capture: captureScreenshotEntry,
  },
  {
    id: "jobs",
    enabled: true,
    kind: "screenshot",
    fileName: "jobs.png",
    title: "Activity jobs screen",
    caption: "Completed local analysis jobs for the synthetic release project.",
    alt: "TuneForge activity screen showing completed synthetic analysis jobs",
    fixture: "release-showcase-v1",
    route: "/activity",
    prepare: noPreparation,
    ready: readyJobs,
    capture: captureScreenshotEntry,
  },
  {
    id: "settings",
    enabled: true,
    kind: "screenshot",
    fileName: "settings.png",
    title: "Settings screen",
    caption: "Choose WAV, FLAC, MP3, or M4A storage for future local audio alongside practice defaults.",
    alt: "TuneForge Settings showing Audio Storage choices for WAV, FLAC, MP3, and M4A",
    fixture: "release-showcase-v1",
    viewport: { width: 1920, height: 1280 },
    route: "/settings",
    prepare: noPreparation,
    ready: readySettings,
    capture: captureScreenshotEntry,
  },
  {
    id: "settings-output-volume",
    enabled: true,
    kind: "screenshot",
    fileName: "settings-output-volume.png",
    title: "Output volume and mute defaults",
    caption: "Settings keeps muted Count-in and Metronome categories at their configured levels.",
    alt: "TuneForge Settings showing muted Count-in at 68 percent and Metronome at 62 percent",
    fixture: "release-showcase-v1",
    viewport: { width: 1440, height: 1000 },
    route: "/settings",
    prepare: prepareSettingsOutputVolume,
    ready: readySettingsOutputVolume,
    capture: captureScreenshotEntry,
  },
  {
    id: "overview-video",
    enabled: true,
    kind: "video",
    fileName: "overview.webm",
    title: "Release media capture overview",
    caption: "A short, silent walkthrough of current TuneForge screens.",
    alt: "TuneForge's practice library opens a walkthrough of Playback, Export, Tools, Activity, and Settings",
    fixture: "release-showcase-v1",
    viewport: { width: 1920, height: 1440 },
    route: "/",
    posterId: "library",
    recordingItemIds: [
      "library",
      "playback",
      "export-workspace",
      "tools-metronome-volume",
      "tuner",
      "chord-dictionary",
      "jobs",
      "settings",
    ],
    record: recordOverviewVideo,
  },
];

validateReleaseMediaCatalog(releaseMediaCaptureCatalog);

if (isDirectRun()) {
  try {
    await main();
  } catch (error) {
    console.error(`[capture-release-media] ${errorMessage(error)}`);
    process.exitCode = 1;
  }
}

function isDirectRun() {
  return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  if (options.dryRun) {
    printPlan(options);
    return;
  }
  if (options.manifestOnly) {
    await writeManifest(options.outputDir, {
      status: "pending",
      items: [],
      notes: [
        "Manifest placeholder generated without screenshots or video.",
        "Run node scripts/capture-release-media.mjs --run to capture deterministic desktop UI media.",
      ],
    });
    console.log(`[capture-release-media] Wrote placeholder manifest to ${options.outputDir}.`);
    return;
  }
  if (!options.run) {
    printHelp();
    return;
  }

  await captureReleaseMedia(options);
}

function parseOptions(args) {
  const options = {
    allowPartial: false,
    appUrl: null,
    dryRun: false,
    headed: false,
    help: false,
    manifestOnly: false,
    outputDir: defaultOutputDir,
    recordVideo: true,
    run: false,
    theme: "dark",
    timeoutMs: 45_000,
    videoHoldMs: 1_800,
    viewport: { width: 1920, height: 980 },
  };

  for (const arg of args) {
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--allow-partial") {
      options.allowPartial = true;
    } else if (arg === "--run") {
      options.run = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--headed") {
      options.headed = true;
    } else if (arg === "--manifest-only") {
      options.manifestOnly = true;
    } else if (arg === "--no-video") {
      options.recordVideo = false;
    } else if (arg.startsWith("--app-url=")) {
      options.appUrl = readOptionValue(arg, "--app-url");
    } else if (arg.startsWith("--output-dir=")) {
      options.outputDir = resolve(repoRoot, readOptionValue(arg, "--output-dir"));
    } else if (arg.startsWith("--timeout-ms=")) {
      const timeoutMs = Number(readOptionValue(arg, "--timeout-ms"));
      if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
        throw new Error("--timeout-ms must be a positive integer.");
      }
      options.timeoutMs = timeoutMs;
    } else if (arg.startsWith("--theme=")) {
      const theme = readOptionValue(arg, "--theme");
      if (!["dark", "light", "system"].includes(theme)) {
        throw new Error("--theme must be one of dark, light, or system.");
      }
      options.theme = theme;
    } else if (arg.startsWith("--video-hold-ms=")) {
      const videoHoldMs = Number(readOptionValue(arg, "--video-hold-ms"));
      if (!Number.isInteger(videoHoldMs) || videoHoldMs < 0) {
        throw new Error("--video-hold-ms must be a non-negative integer.");
      }
      options.videoHoldMs = videoHoldMs;
    } else if (arg.startsWith("--viewport=")) {
      options.viewport = parseViewport(readOptionValue(arg, "--viewport"));
    } else {
      throw new Error(`Unknown option ${arg}. Use --help.`);
    }
  }

  return options;
}

function readOptionValue(arg, name) {
  const value = arg.slice(`${name}=`.length).trim();
  if (!value) {
    throw new Error(`${name} requires a value.`);
  }
  return value;
}

function parseViewport(value) {
  const match = /^(\d+)x(\d+)$/.exec(value);
  if (!match) {
    throw new Error("--viewport must use WIDTHxHEIGHT, for example 1920x980.");
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width < 320 || height < 320) {
    throw new Error("--viewport dimensions must be at least 320.");
  }
  return { width, height };
}

function printHelp() {
  console.log(`Capture deterministic release media for the GitHub Pages site.

Usage:
  node scripts/capture-release-media.mjs --run
  node scripts/capture-release-media.mjs --run --app-url=http://127.0.0.1:1420
  node scripts/capture-release-media.mjs --dry-run
  node scripts/capture-release-media.mjs --manifest-only

Options:
  --run                  Capture every enabled release-media catalog entry.
  --app-url=<url>        Use an already running desktop Vite app. Defaults to starting one.
  --output-dir=<path>    Output directory. Defaults to apps/site/public/media/generated.
  --viewport=1920x980    Browser viewport for deterministic screenshots.
  --theme=<mode>         Theme to capture: dark, light, or system. Defaults to dark.
  --headed               Show the browser while capturing.
  --no-video             Intentionally capture screenshots only.
  --timeout-ms=<ms>      Startup and selector timeout. Defaults to 45000.
  --video-hold-ms=<ms>   Hold each captured screen in the overview video. Defaults to 1800.
  --allow-partial        Write a partial manifest without failing when media items miss.
  --manifest-only        Write a placeholder manifest without media files.
  --dry-run              Print planned outputs without writing files.

Notes:
  - Browser capture mocks backend HTTP with release media fixture data.
  - The script never downloads assets or calls external runtime services.`);
}

function printPlan(options) {
  console.log("[capture-release-media] Dry run. Planned outputs:");
  for (const item of expectedCatalogEntries(releaseMediaCaptureCatalog, options)) {
    console.log(`- ${join(options.outputDir, item.fileName)} (${item.title})`);
  }
  console.log(`- ${join(options.outputDir, "manifest.json")} (capture manifest)`);
}

async function captureReleaseMedia(options) {
  const { chromium } = loadPlaywright();
  await mkdir(options.outputDir, { recursive: true });

  const children = [];
  const capturedItems = [];
  const notes = [
    "Captured from current desktop React UI.",
    "Capture ran without external runtime services or user media.",
  ];
  let appUrl = options.appUrl;

  try {
    if (!appUrl) {
      const port = await selectPort();
      appUrl = `http://127.0.0.1:${port}`;
      const child = startDesktopDevServer(port);
      children.push(child);
      await waitForHttp(appUrl, { child, timeoutMs: options.timeoutMs });
      console.log(`[capture-release-media] Desktop dev server ready on ${appUrl}.`);
    }

    const browser = await chromium.launch({ headless: !options.headed });
    try {
      const screenshots = expectedCatalogEntries(releaseMediaCaptureCatalog, options)
        .filter((item) => item.kind === "screenshot");
      const screenshotItems = await captureCatalogScreenshots({
        appUrl,
        browser,
        catalog: releaseMediaCaptureCatalog,
        entries: screenshots,
        notes,
        options,
      });
      capturedItems.push(...screenshotItems);

      const videos = expectedCatalogEntries(releaseMediaCaptureCatalog, options)
        .filter((item) => item.kind === "video");
      for (const entry of videos) {
        try {
          const item = await captureCatalogVideo({
            appUrl,
            browser,
            catalog: releaseMediaCaptureCatalog,
            entry,
            options,
          });
          capturedItems.push(item);
        } catch (error) {
          const message = errorMessage(error);
          notes.push(`${entry.id} capture skipped: ${message}`);
          console.warn(`[capture-release-media] ${entry.id} skipped: ${message}`);
        }
      }
    } finally {
      await browser.close();
    }
  } finally {
    await stopChildren(children);
  }

  const accounting = captureAccounting(
    releaseMediaCaptureCatalog,
    capturedItems,
    options,
  );
  if (accounting.missingIds.length) {
    notes.push(`Required media missing: ${accounting.missingIds.join(", ")}.`);
  }

  await writeManifest(options.outputDir, {
    status: accounting.status,
    items: capturedItems,
    notes,
  });
  console.log(`[capture-release-media] Wrote ${capturedItems.length} media item(s) to ${options.outputDir}.`);

  if (!options.allowPartial && accounting.missingIds.length) {
    throw new Error(
      `Required media capture failed: ${accounting.missingIds.join(", ")}. ` +
        "Manifest was written for debugging; rerun with --allow-partial to keep exit 0.",
    );
  }
}

function loadPlaywright() {
  try {
    return desktopRequire("playwright");
  } catch {
    throw new Error(
      [
        "Playwright is not installed for the desktop workspace.",
        "Run pnpm install, then pnpm --filter @tuneforge/desktop exec playwright install chromium if browsers are missing.",
      ].join("\n"),
    );
  }
}

function startDesktopDevServer(port) {
  const desktopDir = resolve(repoRoot, "apps/desktop");
  const localViteBin = resolve(desktopDir, "node_modules/.bin/vite");
  if (existsSync(localViteBin)) {
    return startChild("desktop dev server", localViteBin, [
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--strictPort",
    ], {
      VITE_API_BASE_URL: mockApiOrigin,
    }, {
      cwd: desktopDir,
    });
  }

  return startChild("desktop dev server", "pnpm", [
    "--filter",
    "@tuneforge/desktop",
    "dev",
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
    "--strictPort",
  ], {
    VITE_API_BASE_URL: mockApiOrigin,
  });
}

function startChild(label, command, args, env = {}, options = {}) {
  const child = spawn(command, args, {
    cwd: options.cwd ?? repoRoot,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output = [];

  function pushOutput(chunk) {
    output.push(String(chunk).trimEnd());
    while (output.length > childTailLines) {
      output.shift();
    }
  }

  child.stdout.on("data", pushOutput);
  child.stderr.on("data", pushOutput);
  child.tail = () => output.filter(Boolean).join("\n");
  child.label = label;
  child.on("exit", (code, signal) => {
    if (code !== 0 && signal !== "SIGTERM") {
      console.warn(`[capture-release-media] ${label} exited with ${code ?? signal}.`);
    }
  });
  return child;
}

async function stopChildren(children) {
  await Promise.all(
    children.map(
      (child) =>
        new Promise((resolveStop) => {
          if (child.exitCode !== null || child.signalCode !== null) {
            resolveStop();
            return;
          }
          child.once("exit", resolveStop);
          child.kill("SIGTERM");
          setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) {
              child.kill("SIGKILL");
            }
          }, 1500).unref();
        }),
    ),
  );
}

async function selectPort() {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Could not allocate a local port.")));
        return;
      }
      const port = address.port;
      server.close(() => resolvePort(port));
    });
  });
}

async function waitForHttp(url, { child, timeoutMs }) {
  const startedAt = Date.now();
  let lastError = null;
  while (Date.now() - startedAt < timeoutMs) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`${child.label} exited before becoming ready.\n${child.tail()}`);
    }
    try {
      const response = await fetch(url);
      if (response.ok) {
        return;
      }
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${url}: ${errorMessage(lastError)}\n${child.tail()}`);
}

async function installPageStabilizers(
  page,
  options,
  captureKind,
  entry = null,
  mobileFixtureOptions = {},
) {
  const motionPolicy = captureMotionPolicy(captureKind);
  const mobileFixture = entry?.runtime === "mobile"
    ? mobilePlaybackFixture(mobileFixtureOptions)
    : null;
  await page.addInitScript(({
    animatePlayback,
    mobileFixture,
    mockApiOrigin,
    nativeAudioCapabilities,
    nativeAudioCaptureMetadata,
    nativeAudioMetadata,
    theme,
    tunerFixtureFactorySource,
  }) => {
    const fixedNow = Date.parse("2026-04-18T13:16:00.000Z");
    let callbackId = 1;
    const callbacks = new Map();
    const eventListeners = new Map();
    const powerInhibitionReasons = new Set();
    let tunerFrameTimer = null;
    const createTunerFixture = Function(`return (${tunerFixtureFactorySource});`)();
    const tunerFixture = createTunerFixture(
      nativeAudioCaptureMetadata,
    );
    let playbackPositionTimer = null;
    let playbackSnapshot = {
      sessionId: null,
      state: "stopped",
      positionSeconds: 0,
      durationSeconds: 182,
      playbackRate: 1,
      nativePlaybackSupported: true,
      availabilityReason: null,
      ...nativeAudioMetadata,
      lanes: [],
      bufferHealth: [],
      appOutput: { configuredGain: 1, muted: false, targetGain: 1, currentGain: 1 },
      projectOutput: { configuredGain: 1, muted: false, targetGain: 1, currentGain: 1 },
      countInOutput: { configuredGain: 1, muted: false, targetGain: 1, currentGain: 1 },
      metronomeOutput: { configuredGain: 0.8, muted: false, targetGain: 0.8, currentGain: 0.8 },
      outputRoute: {
        preferredDeviceId: null, activeDeviceId: null, status: "system-default",
        fallbackLatched: false, generation: 0,
      },
    };

    try {
      window.localStorage.setItem("tuneforge.theme-preference", theme);
      window.localStorage.setItem(
        "tuneforge.project-playback-state",
        JSON.stringify({
          proj_release_showcase: {
            selectedArtifactId: "art_source",
            selectedPrimaryArtifactId: "art_source",
            selectedStemSourceArtifactId: null,
            activeWorkspace: mobileFixture?.initialWorkspace ?? "playback",
            activeProjectPanel: mobileFixture?.initialProjectPanel ?? "studio",
            playbackDisplayMode: "combined",
            capoTransposeSemitones: 0,
            precountEnabled: false,
            precountLoopEnabled: false,
            precountClickCount: 4,
            tempoTargetBpm: 104,
            loopRange: null,
            loopAlignmentMode: null,
            lyricsFollowEnabled: true,
            chordsFollowEnabled: true,
            stemControls: {},
            dismissedStemJobIds: [],
          },
        }),
      );
    } catch {
      // Local storage may be unavailable on about:blank before the app origin exists.
    }

    function createTunerFrame(index) {
      const sampleRate = 48_000;
      const sampleCount = 2_048;
      const frequencyHz = 442;
      const samples = Array.from({ length: sampleCount }, (_, sampleIndex) => {
        const phase = (2 * Math.PI * frequencyHz * (sampleIndex + index * sampleCount)) / sampleRate;
        return Math.sin(phase) * 0.28;
      });
      return {
        deviceId: "release-media-default-input",
        inputLevel: 0.28,
        sampleRate,
        samples,
        timestampMs: fixedNow + index * 24,
        captureGeneration: tunerFixture.captureGeneration(),
      };
    }

    function emitReleaseMediaEvent(event, payload) {
      const listenerIds = eventListeners.get(event) ?? [];
      for (const listenerId of listenerIds) {
        const callbackEntry = callbacks.get(listenerId);
        if (!callbackEntry) {
          continue;
        }
        callbackEntry.callback({
          event,
          id: listenerId,
          payload,
        });
        if (callbackEntry.once) {
          callbacks.delete(listenerId);
        }
      }
    }

    function startTunerFrames() {
      if (!tunerFrameTimer) {
        tunerFixture.start();
      }
      if (tunerFrameTimer) {
        window.clearInterval(tunerFrameTimer);
      }
      let frameIndex = 0;
      const emitFrame = () => {
        emitReleaseMediaEvent("audio://input-frame", createTunerFrame(frameIndex));
        frameIndex += 1;
      };
      emitFrame();
      tunerFrameTimer = window.setInterval(emitFrame, 48);
    }

    function stopTunerFrames() {
      if (tunerFrameTimer) {
        window.clearInterval(tunerFrameTimer);
        tunerFrameTimer = null;
      }
      tunerFixture.stop();
    }

    function tunerInputState(overrides = {}) {
      return tunerFixture.state(overrides);
    }

    function playbackLanesFromRequests(lanes) {
      return lanes.map((lane) => ({
        id: lane.id,
        artifactId: lane.artifactId ?? null,
        role: lane.role,
        effectiveGain: lane.gain,
        muted: Boolean(lane.muted),
        solo: Boolean(lane.solo),
      }));
    }

    function bufferHealthForLanes(lanes) {
      return lanes.map((lane) => ({
        laneId: lane.id,
        artifactId: lane.artifactId ?? null,
        role: lane.role,
        ringFillSamples: 48_000,
        ringCapacitySamples: 96_000,
        underrunCount: 0,
        workerErrorCount: 0,
        lastWorkerError: null,
      }));
    }

    function updatePlaybackSnapshot(overrides = {}) {
      playbackSnapshot = {
        ...playbackSnapshot,
        ...overrides,
        ...nativeAudioMetadata,
      };
      playbackSnapshot.bufferHealth = bufferHealthForLanes(playbackSnapshot.lanes);
      return { ...playbackSnapshot };
    }

    function emitPlaybackPosition() {
      emitReleaseMediaEvent("audio://position", {
        sessionId: playbackSnapshot.sessionId,
        positionSeconds: playbackSnapshot.positionSeconds,
        durationSeconds: playbackSnapshot.durationSeconds,
        state: playbackSnapshot.state,
        generation: playbackSnapshot.generation,
        timelineRevision: playbackSnapshot.timelineRevision,
        nativeTimeUs: playbackSnapshot.nativeTimeUs,
      });
    }

    function startPlaybackPosition() {
      if (playbackPositionTimer) {
        window.clearInterval(playbackPositionTimer);
      }
      emitPlaybackPosition();
      if (!animatePlayback) {
        playbackPositionTimer = null;
        return;
      }
      playbackPositionTimer = window.setInterval(() => {
        const nextPosition = Math.min(
          playbackSnapshot.durationSeconds,
          playbackSnapshot.positionSeconds + 0.5,
        );
        updatePlaybackSnapshot({ positionSeconds: nextPosition });
        emitPlaybackPosition();
      }, 500);
    }

    function stopPlaybackPosition() {
      if (playbackPositionTimer) {
        window.clearInterval(playbackPositionTimer);
        playbackPositionTimer = null;
      }
    }

    function releaseMediaSyncStatus() {
      return {
        active: true,
        status: "listening",
        endpoint_hints: [
          "tuneforge-sync+tcp://127.0.0.1:48625?device_id=release_media_device_local&v=1",
        ],
        nearby_peers: [
          {
            device_id: "release_media_device_peer",
            display_name: "Rehearsal Laptop",
            public_key: "release-media-peer-public-key",
            short_fingerprint: "7d3f 91ac",
            trust_status: "match",
            trusted_peer_device_id: "release_media_device_peer",
            endpoint_hints: [
              "tuneforge-sync+tcp://127.0.0.1:48626?device_id=release_media_device_peer&v=1",
            ],
            last_seen_at: "2026-04-18T13:15:30.000Z",
          },
        ],
        active_run_id: "sync_release_001",
        active_phase: "receiving",
        active_message: "Transfer from trusted peer.",
        active_progress_at: "2026-04-18T13:15:58.000Z",
        active_elapsed_ms: 24_000,
        last_sync: {
          run_id: "sync_release_previous",
          peer_device_id: "release_media_device_peer",
          status: "completed",
          message: "Sync completed.",
          started_at: "2026-04-18T13:10:00.000Z",
          completed_at: "2026-04-18T13:10:09.000Z",
          duration_ms: 9_000,
          total_received_bytes: 12_582_912,
          total_served_bytes: 0,
          received_project_count: 1,
          skipped_project_count: 2,
          failed_project_count: 0,
          total_project_count: 3,
          received_artifacts: [
            {
              artifact_id: "proj_release_sync",
              bytes: 12_582_912,
              status: "received",
              duration_ms: 4_200,
            },
          ],
        },
        updated_at: "2026-04-18T13:16:00.000Z",
      };
    }

    async function invokeReleaseMediaCommand(command, args) {
      if (command === "mobile_runtime_platform") return mobileFixture?.capabilities.platform ?? null;
      if (command === "backend_base_url") {
        return mockApiOrigin;
      }
      if (command === "mobile_capabilities") {
        if (mobileFixture) {
          return mobileFixture.capabilities;
        }
        throw new Error("Mobile runtime unavailable in release media capture.");
      }
      if (mobileFixture && command === "mobile_get_health") {
        return mobileFixture.health;
      }
      if (mobileFixture && command === "mobile_get_project") {
        return mobileFixture.project;
      }
      if (mobileFixture && command === "mobile_get_analysis") {
        return mobileFixture.analysis;
      }
      if (mobileFixture && command === "mobile_get_chords") {
        return mobileFixture.chords;
      }
      if (mobileFixture && command === "mobile_get_lyrics") {
        return mobileFixture.lyrics;
      }
      if (mobileFixture && command === "mobile_list_artifacts") {
        return mobileFixture.artifacts;
      }
      if (mobileFixture && command === "mobile_list_jobs") {
        const params = args?.params ?? {};
        const statuses = Array.isArray(params.status) ? params.status : [];
        const filtered = mobileFixture.jobs.filter((job) =>
          (!params.project_id || job.project_id === params.project_id) &&
          (!statuses.length || statuses.includes(job.status)),
        );
        const offset = Number(params.offset ?? 0);
        const limit = Number(params.limit ?? 50);
        const page = filtered.slice(offset, offset + limit);
        return {
          jobs: page,
          total: filtered.length,
          limit,
          offset,
          has_more: offset + page.length < filtered.length,
        };
      }
      if (command === "audio_get_capabilities") {
        return { ...nativeAudioCapabilities };
      }
      if (command === "audio_list_input_devices") {
        return {
          supported: true,
          devices: [{ id: "release-media-default-input", label: "Release media input", isDefault: true }],
          error: null,
        };
      }
      if (command === "audio_list_output_devices") {
        return { supported: true, devices: [{
          id: "pipewire:release.media.output", label: "Release media output", isDefault: true,
        }], error: null };
      }
      if (command === "audio_get_output_route") {
        return { ...playbackSnapshot.outputRoute };
      }
      if (command === "audio_set_output_device") {
        const deviceId = typeof args?.deviceId === "string" ? args.deviceId : null;
        if (args?.explicit !== false || playbackSnapshot.outputRoute.preferredDeviceId !== deviceId) {
          updatePlaybackSnapshot({ outputRoute: {
            preferredDeviceId: deviceId, activeDeviceId: deviceId,
            status: deviceId ? "selected" : "system-default", fallbackLatched: false,
            generation: playbackSnapshot.outputRoute.generation + 1,
          } });
        }
        return updatePlaybackSnapshot();
      }
      if (command === "audio_set_app_output") {
        const payload = args?.payload ?? {};
        const gain = Math.min(1, Math.max(0, Number(payload.gain ?? 1)));
        const muted = Boolean(payload.muted);
        return updatePlaybackSnapshot({
          appOutput: {
            configuredGain: gain,
            muted,
            targetGain: muted ? 0 : gain,
            currentGain: muted ? 0 : gain,
          },
        });
      }
      if (command === "audio_set_cue_outputs") {
        const payload = args?.payload ?? {};
        const countInGain = Math.min(1, Math.max(0, Number(payload.countInGain ?? 1)));
        const countInMuted = Boolean(payload.countInMuted);
        const metronomeGain = Math.min(1, Math.max(0, Number(payload.metronomeGain ?? 0.8)));
        const metronomeMuted = Boolean(payload.metronomeMuted);
        return updatePlaybackSnapshot({
          countInOutput: {
            configuredGain: countInGain,
            muted: countInMuted,
            targetGain: countInMuted ? 0 : countInGain,
            currentGain: countInMuted ? 0 : countInGain,
          },
          metronomeOutput: {
            configuredGain: metronomeGain,
            muted: metronomeMuted,
            targetGain: metronomeMuted ? 0 : metronomeGain,
            currentGain: metronomeMuted ? 0 : metronomeGain,
          },
        });
      }
      if (command === "audio_prepare_session") {
        const payload = args?.payload ?? {};
        const lanes = playbackLanesFromRequests(payload.lanes ?? []);
        const projectGain = Math.min(1, Math.max(0, Number(payload.projectOutput?.gain ?? 1)));
        const projectMuted = Boolean(payload.projectOutput?.muted);
        updatePlaybackSnapshot({
          sessionId: payload.sessionId ?? "release-media-playback",
          state: "stopped",
          positionSeconds: 0,
          durationSeconds: payload.durationSeconds ?? 182,
          playbackRate: payload.playbackRate ?? 1,
          nativePlaybackSupported: true,
          availabilityReason: null,
          lanes,
          projectOutput: {
            configuredGain: projectGain,
            muted: projectMuted,
            targetGain: projectMuted ? 0 : projectGain,
            currentGain: projectMuted ? 0 : projectGain,
          },
        });
        return {
          id: playbackSnapshot.sessionId,
          leaseId: playbackSnapshot.leaseId,
          nativePlaybackSupported: true,
          availabilityReason: null,
          laneCount: lanes.length,
          generation: playbackSnapshot.generation,
          timelineRevision: playbackSnapshot.timelineRevision,
          nativeTimeUs: playbackSnapshot.nativeTimeUs,
        };
      }
      if (command === "audio_play") {
        const payload = args?.payload ?? {};
        const requestedStart = payload.startTimeSeconds;
        const startTimeSeconds =
          typeof requestedStart === "number" && Number.isFinite(requestedStart) && requestedStart > 0
            ? requestedStart
            : 10.2;
        const snapshot = updatePlaybackSnapshot({
          state: "playing",
          positionSeconds: startTimeSeconds,
          nativePlaybackSupported: true,
          availabilityReason: null,
        });
        startPlaybackPosition();
        return snapshot;
      }
      if (command === "audio_pause") {
        stopPlaybackPosition();
        return updatePlaybackSnapshot({ state: "paused" });
      }
      if (command === "audio_stop") {
        stopPlaybackPosition();
        return updatePlaybackSnapshot({ state: "stopped", positionSeconds: 0 });
      }
      if (command === "audio_seek") {
        const nextPosition = Number(args?.payload?.timeSeconds ?? 0);
        const snapshot = updatePlaybackSnapshot({
          positionSeconds: Number.isFinite(nextPosition) ? Math.max(0, nextPosition) : 0,
        });
        if (playbackSnapshot.state === "playing") {
          emitPlaybackPosition();
        }
        return snapshot;
      }
      if (command === "audio_set_lanes") {
        const payload = args?.payload ?? {};
        const projectGain = Math.min(1, Math.max(0, Number(
          payload.projectOutput?.gain ?? playbackSnapshot.projectOutput?.configuredGain ?? 1,
        )));
        const projectMuted = Boolean(
          payload.projectOutput?.muted ?? playbackSnapshot.projectOutput?.muted,
        );
        return updatePlaybackSnapshot({
          playbackRate: payload.playbackRate ?? playbackSnapshot.playbackRate,
          lanes: playbackLanesFromRequests(payload.lanes ?? []),
          projectOutput: {
            configuredGain: projectGain,
            muted: projectMuted,
            targetGain: projectMuted ? 0 : projectGain,
            currentGain: projectMuted ? 0 : projectGain,
          },
        });
      }
      if (command === "audio_get_snapshot") {
        return updatePlaybackSnapshot();
      }
      if (command === "audio_get_input_state") {
        return tunerInputState();
      }
      if (command === "audio_start_input") {
        startTunerFrames();
        return tunerInputState();
      }
      if (command === "audio_stop_input") {
        stopTunerFrames();
        return tunerInputState();
      }
      if (command === "audio_set_monitor") {
        return tunerFixture.setMonitor(
          Boolean(args?.payload?.enabled),
          Number(args?.payload?.gain ?? 0),
        );
      }
      if (command === "get_system_default_input_volume" || command === "set_system_default_input_volume") {
        return {
          supported: false,
          volumePercent: null,
          muted: null,
          backend: null,
          error: null,
        };
      }
      if (command === "power_inhibition_set_activity") {
        const reason = args?.reason;
        if (typeof reason === "string") {
          if (args?.active) powerInhibitionReasons.add(reason);
          else powerInhibitionReasons.delete(reason);
        }
        const active = powerInhibitionReasons.size > 0;
        return {
          phase: active ? "active" : "inactive",
          backend: active ? "macos-iopm" : null,
          activeReasons: [...powerInhibitionReasons],
          screenProtected: active,
          backgroundProtected: active,
          errorCode: null,
          errorMessage: null,
        };
      }
      if (command === "sync_transport_status" || command === "sync_transport_start_listener") {
        return releaseMediaSyncStatus();
      }
      if (command === "sync_transport_stop_listener") {
        return { ...releaseMediaSyncStatus(), active: false, status: "stopped" };
      }
      if (command === "sync_transport_sync_now") {
        return {
          ...releaseMediaSyncStatus(),
          active: false,
          status: "completed",
          last_sync: {
            ...releaseMediaSyncStatus().last_sync,
            run_id: "sync_release_manual",
            peer_device_id: args?.payload?.peerDeviceId ?? "release_media_device_peer",
          },
        };
      }
      if (command === "sync_transport_record_lifecycle_event") {
        return releaseMediaSyncStatus();
      }
      if (command === "plugin:event|listen") {
        const event = args?.event;
        const handlerId = args?.handler;
        if (typeof event === "string" && typeof handlerId === "number") {
          const listenerIds = eventListeners.get(event) ?? [];
          listenerIds.push(handlerId);
          eventListeners.set(event, listenerIds);
          return handlerId;
        }
        return callbackId++;
      }
      if (command === "plugin:event|unlisten") {
        const event = args?.event;
        const eventId = args?.eventId ?? args?.id;
        if (typeof event === "string" && typeof eventId === "number") {
          eventListeners.set(
            event,
            (eventListeners.get(event) ?? []).filter((listenerId) => listenerId !== eventId),
          );
        }
        return null;
      }
      throw new Error(`Release media mock does not implement native command ${command}.`);
    }

    Date.now = () => fixedNow;
    window.matchMedia = window.matchMedia || ((query) => ({
      addEventListener: () => undefined,
      addListener: () => undefined,
      dispatchEvent: () => false,
      matches: query.includes("prefers-reduced-motion") || (
        query.includes("prefers-color-scheme: dark") && theme !== "light"
      ),
      media: query,
      onchange: null,
      removeEventListener: () => undefined,
      removeListener: () => undefined,
    }));
    window.isTauri = true;
    window.__TAURI_INTERNALS__ = {
      convertFileSrc: (filePath) => `asset://localhost/${encodeURIComponent(filePath)}`,
      invoke: invokeReleaseMediaCommand,
      transformCallback: (callback, once = false) => {
        const id = callbackId++;
        callbacks.set(id, { callback, once });
        return id;
      },
      unregisterCallback: (id) => {
        callbacks.delete(id);
      },
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener: (event, eventId) => {
        if (typeof event === "string" && typeof eventId === "number") {
          eventListeners.set(
            event,
            (eventListeners.get(event) ?? []).filter((listenerId) => listenerId !== eventId),
          );
        }
      },
    };
  }, {
    animatePlayback: motionPolicy.animatePlayback,
    mobileFixture,
    mockApiOrigin,
    nativeAudioCapabilities: releaseMediaNativeAudioCapabilities,
    nativeAudioCaptureMetadata: releaseMediaNativeAudioCaptureMetadata,
    nativeAudioMetadata: releaseMediaNativeAudioMetadata,
    theme: options.theme,
    tunerFixtureFactorySource: createReleaseMediaTunerFixture.toString(),
  });
}

function captureMotionPolicy(captureKind) {
  if (captureKind !== "screenshot" && captureKind !== "video") {
    throw new Error(`Unsupported capture kind ${captureKind}.`);
  }
  return { animatePlayback: captureKind === "video" };
}

async function measureMobilePlaybackFollowLayouts(scenarios, { timeoutMs = 45_000 } = {}) {
  if (!Array.isArray(scenarios) || scenarios.length === 0) {
    throw new Error("Mobile Playback layout measurement requires at least one scenario.");
  }

  const mobileEntry = releaseMediaCaptureCatalog.find((entry) => entry.id === "mobile-playback");
  if (!mobileEntry) {
    throw new Error("Mobile Playback layout measurement requires the mobile-playback fixture.");
  }

  const { chromium } = loadPlaywright();
  const port = await selectPort();
  const appUrl = `http://127.0.0.1:${port}`;
  const child = startDesktopDevServer(port);
  let browser = null;

  try {
    await waitForHttp(appUrl, { child, timeoutMs });
    browser = await chromium.launch({ headless: true });
    const measurements = [];

    for (const scenario of scenarios) {
      const width = Number(scenario.width);
      const height = Number(scenario.height ?? mobileEntry.viewport.height);
      const textScale = Number(scenario.textScale ?? 1);
      if (
        !Number.isInteger(width) ||
        !Number.isInteger(height) ||
        width < 320 ||
        height < 320 ||
        !Number.isFinite(textScale) ||
        textScale <= 0
      ) {
        throw new Error(`Invalid Mobile Playback layout scenario ${JSON.stringify(scenario)}.`);
      }

      const entry = { ...mobileEntry, viewport: { width, height } };
      const context = await createCaptureContext(browser, {
        outputDir: defaultOutputDir,
        theme: "dark",
        viewport: entry.viewport,
      }, { appUrl, entry });
      try {
        const page = await context.newPage();
        await installPageStabilizers(page, { theme: "dark" }, "screenshot", entry, {
          timedLyrics: scenario.followAvailable !== false,
        });
        await page.goto(`${appUrl}/#${entry.route}`, { waitUntil: "domcontentloaded" });
        await page.waitForLoadState("networkidle", { timeout: timeoutMs });
        await prepareMobilePlayback({ page, timeoutMs });
        await page.getByRole("heading", { name: "Midnight Count-In" })
          .waitFor({ timeout: timeoutMs });
        await page.getByRole("button", { name: /^Follow/ })
          .waitFor({ state: "visible", timeout: timeoutMs });
        await page.getByRole("group", { name: "Playback display mode" })
          .waitFor({ state: "visible", timeout: timeoutMs });
        if (textScale !== 1) {
          await page.addStyleTag({
            content: `:root { font-size: ${textScale * 100}% !important; }`,
          });
        }
        await settleScreenshotPaint(page);

        const measurement = await page.evaluate(() => {
          const requiredElement = (selector) => {
            const element = document.querySelector(selector);
            if (!(element instanceof HTMLElement)) {
              throw new Error(`Missing Mobile Playback layout target ${selector}.`);
            }
            const rect = element.getBoundingClientRect();
            const style = window.getComputedStyle(element);
            return {
              rect: {
                bottom: rect.bottom,
                height: rect.height,
                left: rect.left,
                right: rect.right,
                top: rect.top,
                width: rect.width,
              },
              visible:
                style.display !== "none" &&
                style.visibility !== "hidden" &&
                rect.width > 0 &&
                rect.height > 0,
            };
          };
          const overflow = (selector) => {
            const element = document.querySelector(selector);
            if (!(element instanceof HTMLElement)) {
              throw new Error(`Missing Mobile Playback overflow target ${selector}.`);
            }
            return {
              clientHeight: element.clientHeight,
              clientWidth: element.clientWidth,
              scrollHeight: element.scrollHeight,
              scrollWidth: element.scrollWidth,
            };
          };
          const requiredElements = (selector) => {
            const elements = [...document.querySelectorAll(selector)];
            if (!elements.length || elements.some((element) => !(element instanceof HTMLElement))) {
              throw new Error(`Missing Mobile Playback layout targets ${selector}.`);
            }
            return elements.map((element) => {
              const rect = element.getBoundingClientRect();
              return {
                bottom: rect.bottom,
                height: rect.height,
                left: rect.left,
                right: rect.right,
                top: rect.top,
                width: rect.width,
              };
            });
          };
          const explanation = document.querySelector(".playback-follow-explanation");
          const clippingAncestors = [];
          if (explanation instanceof HTMLElement) {
            let ancestor = explanation.parentElement;
            while (ancestor) {
              const style = window.getComputedStyle(ancestor);
              const clips = [style.overflow, style.overflowX, style.overflowY]
                .some((value) => ["auto", "clip", "hidden", "scroll"].includes(value));
              if (clips) {
                const rect = ancestor.getBoundingClientRect();
                clippingAncestors.push({
                  bottom: rect.bottom,
                  className: ancestor.className || ancestor.tagName.toLowerCase(),
                  left: rect.left,
                  right: rect.right,
                  top: rect.top,
                });
              }
              ancestor = ancestor.parentElement;
            }
          }

          return {
            appBar: {
              actions: requiredElements(
                ".mobile-playback-app-bar__back, " +
                  ".mobile-playback-app-bar__practice-controls, " +
                  ".mobile-playback-overflow__trigger",
              ),
              container: requiredElement(".mobile-playback-app-bar").rect,
              overflow: overflow(".mobile-playback-app-bar"),
              title: requiredElement(".mobile-playback-app-bar__identity h1").rect,
            },
            clippingAncestors,
            explanation: explanation instanceof HTMLElement
              ? requiredElement(".playback-follow-explanation")
              : null,
            follow: requiredElement(".playback-follow-chip"),
            heading: requiredElement(".playback-practice-surface__heading > div"),
            headingGrid: requiredElement(".playback-practice-surface__heading"),
            mode: requiredElement(".playback-mode-toggle"),
            practiceBody: requiredElement(".playback-practice-body"),
            overflow: {
              header: overflow(".playback-practice-surface__header"),
              surface: overflow(".playback-practice-surface"),
            },
            containers: {
              header: requiredElement(".playback-practice-surface__header").rect,
              surface: requiredElement(".playback-practice-surface").rect,
            },
            transport: {
              buttons: requiredElements(".transport--mobile .transport__button"),
              container: requiredElement(".transport--mobile").rect,
              controls: requiredElement(".transport--mobile .transport__controls").rect,
              dock: requiredElement(".playback-transport-dock").rect,
              overflow: {
                container: overflow(".transport--mobile"),
                controls: overflow(".transport--mobile .transport__controls"),
                dock: overflow(".playback-transport-dock"),
                timeline: overflow(".transport--mobile .transport__timeline"),
              },
              range: requiredElement('.transport--mobile input[type="range"]').rect,
              scrubber: requiredElement(".transport--mobile .transport__scrubber").rect,
              timeline: requiredElement(".transport--mobile .transport__timeline").rect,
            },
            viewport: { height: window.innerHeight, width: window.innerWidth },
          };
        });
        measurements.push({ ...scenario, measurement });
      } finally {
        await context.close();
      }
    }

    return measurements;
  } finally {
    if (browser) {
      await browser.close();
    }
    await stopChildren([child]);
  }
}

async function createCaptureContext(browser, options, { appUrl, entry = null, recordVideo = false }) {
  const appOrigin = new URL(appUrl).origin;
  const viewport = entry?.viewport ?? options.viewport;
  const context = await browser.newContext({
    colorScheme: options.theme === "light" ? "light" : "dark",
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
    serviceWorkers: "block",
    recordVideo: recordVideo
      ? { dir: options.outputDir, size: viewport }
      : undefined,
    viewport,
  });
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === mockApiOrigin && await maybeFulfillMockApi(route, entry?.fixture)) return;
    if (url.origin === appOrigin && !url.pathname.startsWith("/api/") && route.request().method() === "GET") {
      await route.continue();
    } else {
      await route.abort("blockedbyclient");
    }
  });
  await context.routeWebSocket("**/*", (socket) => {
    const url = new URL(socket.url());
    if (url.origin.replace(/^ws/, "http") === appOrigin && url.pathname === "/") socket.connectToServer();
    else socket.close();
  });
  return context;
}

async function captureCatalogScreenshots({ appUrl, browser, catalog, entries, notes, options }) {
  if (!entries.length) {
    return [];
  }

  const capturedItems = [];
  for (const entry of entries) {
    const context = await createCaptureContext(browser, options, { appUrl, entry });
    try {
      const page = await context.newPage();
      await installPageStabilizers(
        page,
        options,
        "screenshot",
        entry,
        entry.mobileFixtureOptions ?? {},
      );
      try {
        await entry.capture({ appUrl, entry, options, page });
        capturedItems.push(manifestItemForCatalogEntry(entry, catalog));
      } catch (error) {
        const message = errorMessage(error);
        notes.push(`${entry.id} capture skipped: ${message}`);
        console.warn(`[capture-release-media] ${entry.id} skipped: ${message}`);
      }
    } finally {
      await context.close();
    }
  }
  return capturedItems;
}

async function captureScreenshotEntry({ appUrl, entry, options, page }) {
  await prepareCatalogEntry(page, appUrl, entry, options.timeoutMs, "screenshot");
  await settleScreenshotPaint(page);
  await page.screenshot({
    animations: "disabled",
    fullPage: false,
    path: join(options.outputDir, entry.fileName),
  });
}

async function settleScreenshotPaint(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolveFrame) => {
      window.requestAnimationFrame(() => window.requestAnimationFrame(resolveFrame));
    });
  });
}

async function captureCatalogVideo({ appUrl, browser, catalog, entry, options }) {
  const context = await createCaptureContext(browser, options, { appUrl, entry, recordVideo: true });
  let video = null;
  try {
    const page = await context.newPage();
    await installPageStabilizers(page, options, "video");
    video = page.video();
    await entry.record({ appUrl, catalog, entry, options, page });
  } finally {
    await context.close();
  }

  if (!video) {
    throw new Error(`${entry.id} did not create a browser video.`);
  }
  const videoPath = await video.path();
  await rename(videoPath, join(options.outputDir, entry.fileName));
  return manifestItemForCatalogEntry(entry, catalog);
}

async function prepareCatalogEntry(page, appUrl, entry, timeoutMs, captureKind) {
  await page.goto(`${appUrl}/#${entry.route}`, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle", { timeout: timeoutMs });
  await entry.prepare({ captureKind, page, timeoutMs });
  await entry.ready({ captureKind, page, timeoutMs });
}

async function noPreparation() {}

async function preparePlayback({ captureKind, page, timeoutMs }) {
  if (captureKind === "screenshot") {
    return;
  }
  const playButton = page.getByRole("button", { name: "Play playback" });
  await playButton.waitFor({ timeout: timeoutMs });
  await playButton.click();
}

async function preparePlaybackMixer({ page, timeoutMs }) {
  const practiceMix = page.getByRole("button", { name: /^Practice Mix/ }).first();
  await practiceMix.waitFor({ state: "visible", timeout: timeoutMs });
  await practiceMix.click();
  const vocalsVolume = page.getByRole("slider", { name: "Vocals volume", exact: true });
  await vocalsVolume.fill("0.65");
  await page.getByRole("button", { name: "Mute Vocals", exact: true }).click();
  await page.locator(".playback-stem-grid").scrollIntoViewIfNeeded();
}

async function prepareStudioDrumParts({ page, timeoutMs }) {
  await page.getByRole("tab", { name: "Project", exact: true }).click();
  await page.getByRole("button", { name: /^Practice Mix/ }).first().click();
  const group = page.getByRole("group", { name: "Drums playback mode" }).first();
  await group.getByRole("button", { name: "Split" }).waitFor({ timeout: timeoutMs });
  await group.getByRole("button", { name: "Split" }).click();
  await page.getByRole("button", { name: "Show Parts" }).first().click();
}

async function preparePlaybackDrumParts({ page, timeoutMs }) {
  await page.getByRole("button", { name: /^Practice Mix/ }).first().click();
  const group = page.getByRole("group", { name: "Drums playback mode" }).first();
  await group.getByRole("button", { name: "Split" }).waitFor({ timeout: timeoutMs });
  await group.getByRole("button", { name: "Split" }).click();
  await page.getByRole("button", { name: "Show Parts" }).first().click();
  await page.locator(".playback-practice-rail--desktop")
    .getByRole("slider", { name: "Toms volume", exact: true }).scrollIntoViewIfNeeded();
}

async function readyStudioDrumParts({ page, timeoutMs }) {
  const rail = page.locator(".sources-rail");
  for (const part of ["Vocals", "Drums", "Bass", "Guitar", "Piano", "Other", "Kick", "Snare", "Cymbals", "Toms"]) {
    await rail.getByText(part, { exact: true }).first().waitFor({ state: "visible", timeout: timeoutMs });
  }
  const split = rail.getByRole("group", { name: "Drums playback mode" })
    .getByRole("button", { name: "Split" });
  if (await split.getAttribute("aria-pressed") !== "true") {
    throw new Error("Studio drum-parts capture requires Split selected.");
  }
}

async function readyPlaybackDrumParts({ page, timeoutMs }) {
  const rail = page.locator(".playback-practice-rail--desktop");
  for (const part of ["Vocals", "Drums", "Bass", "Guitar", "Piano", "Other", "Kick", "Snare", "Cymbals", "Toms"]) {
    await rail.getByRole("slider", { name: `${part} volume`, exact: true })
      .waitFor({ state: "visible", timeout: timeoutMs });
  }
  const split = rail.getByRole("group", { name: "Drums playback mode" })
    .getByRole("button", { name: "Split" });
  if (await split.getAttribute("aria-pressed") !== "true") {
    throw new Error("Playback drum-parts capture requires Split selected.");
  }
  const railBounds = await rail.boundingBox();
  if (!railBounds) throw new Error("Playback drum-parts rail has no visible bounds.");
  for (const part of ["Kick", "Snare", "Cymbals", "Toms"]) {
    const bounds = await rail.getByRole("slider", { name: `${part} volume`, exact: true }).boundingBox();
    if (!bounds || bounds.y < railBounds.y || bounds.y + bounds.height > railBounds.y + railBounds.height) {
      throw new Error(`Playback drum-parts capture clips ${part}.`);
    }
  }
}

async function preparePlaybackVocalParts({ page, timeoutMs }) {
  await page.getByRole("button", { name: /^Practice Mix/ }).first().click();
  const rail = page.locator(".playback-practice-rail--desktop");
  const split = rail.getByRole("group", { name: "Vocals playback mode" }).getByRole("button", { name: "Split" });
  await split.waitFor({ timeout: timeoutMs });
  await split.click();
  await rail.getByRole("button", { name: "Show Parts" }).first().click();
  await rail.getByRole("button", { name: "Mute Other", exact: true }).scrollIntoViewIfNeeded();
}

async function readyPlaybackVocalParts({ page, timeoutMs }) {
  const rail = page.locator(".playback-practice-rail--desktop");
  const railBounds = await rail.locator(".playback-practice-rail__content").boundingBox();
  if (!railBounds) throw new Error("Playback vocal-parts rail has no visible bounds.");
  for (const part of ["Lead", "Backing", "Drums", "Bass", "Guitar", "Piano", "Other"]) {
    const control = rail.getByRole("button", { name: `Mute ${part}`, exact: true });
    await control.waitFor({ state: "visible", timeout: timeoutMs });
    const bounds = await control.boundingBox();
    if (!bounds || bounds.y < railBounds.y || bounds.y + bounds.height > railBounds.y + railBounds.height) {
      throw new Error(`Playback vocal-parts capture clips ${part}.`);
    }
  }
  const mode = rail.getByRole("group", { name: "Vocals playback mode" });
  if (await mode.getByRole("button", { name: "Split" }).getAttribute("aria-pressed") !== "true") {
    throw new Error("Vocal parts capture requires Split selected.");
  }
}

async function preparePlaybackOutputLevels({ page, timeoutMs }) {
  const practiceMix = page.getByRole("button", { name: /^Practice Mix/ }).first();
  await practiceMix.waitFor({ state: "visible", timeout: timeoutMs });
  await practiceMix.click();
  const rail = page.locator(".playback-practice-rail--desktop");
  await rail.getByRole("slider", { name: "Metronome volume", exact: true }).fill("0.62");
  await rail.getByRole("button", { name: "Mute metronome volume", exact: true }).click();
  await rail.getByRole("slider", { name: "App volume", exact: true }).scrollIntoViewIfNeeded();
}

async function preparePlaybackOutputRoutes({ page, timeoutMs }) {
  const practiceMix = page.getByRole("button", { name: /^Practice Mix/ }).first();
  await practiceMix.waitFor({ state: "visible", timeout: timeoutMs });
  await practiceMix.click();
  const rail = page.locator(".playback-practice-rail--desktop");
  await rail.getByRole("tab", { name: "Outputs" }).click();
  await rail.getByRole("button", { name: "Vocals output: Follow project" }).click();
  await rail.getByRole("group", { name: "Vocals output choices" })
    .getByRole("button", { name: "System Default" }).click();
  await rail.getByRole("heading", { name: "Project output" }).scrollIntoViewIfNeeded();
}

async function prepareBackgroundPlaybackVolume({ page, timeoutMs }) {
  const playButton = page.getByRole("button", { name: "Play playback" });
  await playButton.waitFor({ state: "visible", timeout: timeoutMs });
  await playButton.click();
  await page.getByRole("button", { name: "Pause playback" })
    .waitFor({ state: "visible", timeout: timeoutMs });
  await page.locator("nav.nav").getByRole("link", { name: "Library", exact: true }).click();
}

async function prepareMobilePlayback({ page, timeoutMs }) {
  const bothMode = page.getByRole("button", { name: "Both", exact: true });
  await bothMode.waitFor({ state: "visible", timeout: timeoutMs });
  if (await bothMode.getAttribute("aria-pressed") !== "true") {
    await bothMode.click();
  }
}

async function prepareMobilePlaybackLevels({ page, timeoutMs }) {
  await prepareMobilePlayback({ page, timeoutMs });
  const controls = page.getByRole("button", { name: "Open Practice Controls" });
  await controls.click();
  const drawer = page.locator(".mobile-practice-controls");
  await drawer.waitFor({ state: "visible", timeout: timeoutMs });
  const countIn = drawer.getByRole("slider", { name: "Count-in volume", exact: true });
  await countIn.fill("0.68");
  await drawer.getByRole("button", { name: "Mute count-in volume", exact: true }).click();
  await countIn.scrollIntoViewIfNeeded();
}

async function prepareMobileOutputLevels({ page, timeoutMs }) {
  await prepareMobileStemLevel({ page, timeoutMs });
  const drawer = page.locator(".mobile-practice-controls");
  await drawer.getByRole("slider", { name: "Metronome volume", exact: true }).fill("0.62");
  await drawer.getByRole("button", { name: "Mute metronome volume", exact: true }).click();
  await drawer.getByRole("slider", { name: "App volume", exact: true })
    .scrollIntoViewIfNeeded();
}

async function prepareToolsMetronomeVolume({ page }) {
  await page.getByRole("slider", { name: "Metronome volume", exact: true }).fill("0.62");
  await page.getByRole("button", { name: "Mute metronome volume", exact: true }).click();
}

async function prepareSettingsOutputVolume({ page }) {
  const panel = page.locator('[aria-labelledby="output-volume-title"]');
  await panel.getByRole("slider", { name: "Count-in volume", exact: true }).fill("0.68");
  await panel.getByRole("button", { name: "Mute count-in volume", exact: true }).click();
  await panel.getByRole("slider", { name: "Metronome volume", exact: true }).fill("0.62");
  await panel.getByRole("button", { name: "Mute metronome volume", exact: true }).click();
}

async function prepareMobileStemLevel({ page, timeoutMs }) {
  await prepareMobilePlayback({ page, timeoutMs });
  const controls = page.getByRole("button", { name: "Open Practice Controls" });
  await controls.click();
  const drawer = page.locator(".mobile-practice-controls");
  await drawer.waitFor({ state: "visible", timeout: timeoutMs });
  const practiceMix = drawer.getByRole("button", { name: /^Practice Mix/ }).first();
  await practiceMix.waitFor({ state: "visible", timeout: timeoutMs });
  await practiceMix.click();
  await drawer.locator(".playback-stem-card").first().scrollIntoViewIfNeeded();
}

async function prepareMobileAnalysisResults({ page, timeoutMs }) {
  const panel = page.locator(".analysis-summary-panel");
  const mainContent = page.locator(".main-content");
  const tabs = page.getByRole("tablist", { name: "Project sections" });
  await panel.waitFor({ state: "visible", timeout: timeoutMs });
  await panel.scrollIntoViewIfNeeded();
  const viewport = page.viewportSize();
  const bounds = await panel.boundingBox();
  const scrollDelta = overflowToScrollDelta(bounds?.y + bounds?.height, viewport?.height);
  if (scrollDelta > 0) {
    await panel.evaluate(
      (element, delta) => element.closest(".main-content")?.scrollBy(0, delta),
      scrollDelta,
    );
  }
  const [contentBounds, tabBounds] = await Promise.all([
    mainContent.boundingBox(),
    tabs.boundingBox(),
  ]);
  if (contentBounds && tabBounds &&
      tabBounds.y < contentBounds.y && tabBounds.y + tabBounds.height > contentBounds.y) {
    const overlap = Math.ceil(tabBounds.y + tabBounds.height - contentBounds.y);
    await mainContent.evaluate((element, delta) => element.scrollBy(0, delta), overlap);
  }
}

async function prepareMobileExport({ page, timeoutMs }) {
  const practiceSet = page.getByRole("radio", { name: /Practice Mix 1 Shift \+2/i });
  await practiceSet.waitFor({ state: "visible", timeout: timeoutMs });
  await practiceSet.click();
  await practiceSet.locator("..").evaluate((element) => {
    element.scrollIntoView({ block: "nearest", inline: "end" });
  });
  const practiceMix = page.getByRole("radio", { name: "Practice Mix 1", exact: true });
  await practiceMix.waitFor({ state: "visible", timeout: timeoutMs });
  await practiceMix.click();
  await page.getByLabel("File format").selectOption("m4a");
  await page.locator(".main-content").evaluate((element) => { element.scrollTop = 235; });
}

async function prepareExportWorkspace({ page, timeoutMs }) {
  await page.getByRole("tab", { name: "Project" }).click();
  await page.getByRole("tab", { name: "Export" }).click();
  await page.getByRole("radio", { name: /Practice Mix 1/i }).click();
  await page.getByRole("button", { name: "Track + all stems" }).click();
  const guitar = page.getByRole("checkbox", { name: /Guitar/i });
  await guitar.waitFor({ timeout: timeoutMs });
  await guitar.uncheck();
  await page.getByRole("checkbox", { name: /Lyrics \+ chords/i }).check();
  await page.locator(".main-content").evaluate((element) => {
    element.scrollTop = 0;
  });
}

async function prepareTuner({ page, timeoutMs }) {
  const startButton = page.getByRole("button", { name: "Start" });
  await startButton.waitFor({ timeout: timeoutMs });
  await startButton.click();
}

async function readyLibrary({ page, timeoutMs }) {
  await page.getByRole("heading", { name: "Practice Projects" }).waitFor({ timeout: timeoutMs });
  await page.getByText(/3 projects ready/i).waitFor({ timeout: timeoutMs });
  await page.getByRole("link", { name: /Open Midnight Count-In project/i })
    .waitFor({ timeout: timeoutMs });
}

async function readyPlayback({ captureKind, page, timeoutMs }) {
  await page.getByRole("heading", { name: "Midnight Count-In" }).waitFor({ timeout: timeoutMs });
  await page.getByRole("tab", { name: "Playback" }).waitFor({ timeout: timeoutMs });
  await page.getByRole("heading", { name: "Lyrics + chords" }).waitFor({ timeout: timeoutMs });
  await page.locator(".lead-sheet").waitFor({ timeout: timeoutMs });
  await page.locator(".lead-sheet-word .lyrics-word", { hasText: /^Count$/ })
    .waitFor({ timeout: timeoutMs });
  const followingWord = page.locator(".lead-sheet-word").filter({
    has: page.locator(".lyrics-word", { hasText: /^the$/ }),
  });
  await followingWord.locator(".lead-sheet-word__chords")
    .getByRole("button", { name: "Bb", exact: true })
    .waitFor({ timeout: timeoutMs });
  if (captureKind === "screenshot") {
    await page.getByRole("button", { name: "Play playback" }).waitFor({ timeout: timeoutMs });
    const position = page.getByLabel("Playback position");
    await position.waitFor({ timeout: timeoutMs });
    const value = Number(await position.inputValue());
    if (value !== 0) {
      throw new Error(`Playback screenshot must stay stopped at 0 seconds; received ${value}.`);
    }
  } else {
    await page.getByRole("button", { name: "Pause playback" }).waitFor({ timeout: timeoutMs });
  }
}

async function readyPlaybackMixer({ page, timeoutMs }) {
  await page.getByRole("heading", { name: "Midnight Count-In" }).waitFor({ timeout: timeoutMs });
  const rail = page.locator(".playback-practice-rail--desktop");
  for (const stem of ["Vocals", "Drums", "Bass", "Guitar"]) {
    await rail.getByRole("slider", { name: `${stem} volume`, exact: true })
      .waitFor({ state: "visible", timeout: timeoutMs });
    await rail.getByRole("button", { name: `Mute ${stem}`, exact: true })
      .waitFor({ state: "visible", timeout: timeoutMs });
    await rail.getByRole("button", { name: `Solo ${stem}`, exact: true })
      .waitFor({ state: "visible", timeout: timeoutMs });
  }
  const selectedMix = page.getByRole("button", { name: /^Practice Mix/ }).first();
  if (!(await selectedMix.getAttribute("class"))?.includes("artifact-pill--active")) {
    throw new Error("Playback mixer capture requires the synthetic Practice Mix selected.");
  }
  const vocalsVolume = rail.getByRole("slider", { name: "Vocals volume", exact: true });
  if (await vocalsVolume.inputValue() !== "0.65") {
    throw new Error("Playback mixer capture requires Vocals volume at 65 percent.");
  }
  if (await rail.getByRole("button", { name: "Mute Vocals", exact: true })
    .getAttribute("aria-pressed") !== "true") {
    throw new Error("Playback mixer capture requires the nonzero Vocals level to be muted.");
  }
}

async function readyPlaybackOutputLevels({ page, timeoutMs }) {
  const rail = page.locator(".playback-practice-rail--desktop");
  await rail.getByRole("heading", { name: "Stems", exact: true }).waitFor({ timeout: timeoutMs });
  const metronome = rail.getByRole("slider", { name: "Metronome volume", exact: true });
  const app = rail.getByRole("slider", { name: "App volume", exact: true });
  await metronome.waitFor({ state: "visible", timeout: timeoutMs });
  await app.waitFor({ state: "visible", timeout: timeoutMs });
  const metronomeMute = rail.getByRole("button", {
    name: "Unmute metronome volume",
    exact: true,
  });
  if (
    await metronome.inputValue() !== "0.62"
    || await metronomeMute.getAttribute("aria-pressed") !== "true"
    || await app.inputValue() !== "1"
  ) {
    throw new Error("Playback output capture requires muted Metronome 62 and App 100.");
  }
}

async function readyPlaybackOutputRoutes({ page, timeoutMs }) {
  const rail = page.locator(".playback-practice-rail--desktop");
  await rail.getByRole("tab", { name: "Outputs" })
    .waitFor({ state: "visible", timeout: timeoutMs });
  if (await rail.getByRole("tab", { name: "Outputs" }).getAttribute("aria-selected") !== "true") {
    throw new Error("Playback routing capture requires Outputs selected.");
  }
  await rail.getByRole("button", { name: "Vocals output: System Default" })
    .waitFor({ state: "visible", timeout: timeoutMs });
  await rail.getByRole("button", { name: "Drums output: Follow project" })
    .waitFor({ state: "visible", timeout: timeoutMs });
  await rail.getByRole("button", { name: "Metronome & count-in output: Follow project" })
    .waitFor({ state: "visible", timeout: timeoutMs });
}

async function readyBackgroundPlaybackVolume({ page, timeoutMs }) {
  await page.getByRole("heading", { name: "Practice Projects" }).waitFor({ timeout: timeoutMs });
  const card = page.locator(".background-playback");
  await card.getByText("Background Playback", { exact: true }).waitFor({ timeout: timeoutMs });
  await card.getByRole("link", { name: "Open Midnight Count-In project" })
    .waitFor({ timeout: timeoutMs });
  await card.getByRole("slider", { name: "Project volume", exact: true })
    .waitFor({ state: "visible", timeout: timeoutMs });
  await card.getByRole("button", { name: "Pause background playback" })
    .waitFor({ state: "visible", timeout: timeoutMs });
}

async function readyExportWorkspace({ captureKind, page, timeoutMs }) {
  await page.getByRole("heading", { name: "Export files" }).waitFor({ timeout: timeoutMs });
  const documentSelection = page.locator("fieldset.export-document-list");
  await documentSelection.waitFor({ state: "visible", timeout: timeoutMs });
  const selectedDocument = documentSelection.getByRole("checkbox", { name: "Lyrics + chords" });
  await selectedDocument.waitFor({ state: "visible", timeout: timeoutMs });
  if (!await selectedDocument.isChecked()) {
    throw new Error("Export fixture must keep Lyrics + chords selected.");
  }
  await page.getByText(
    "TXT · UTF-8 · Matches Practice Mix 1 (+2 semitones)",
    { exact: true },
  ).waitFor({ timeout: timeoutMs });
  await page.getByText("Shift +2 semitones / Retuned to 440.0 Hz", { exact: true })
    .waitFor({ timeout: timeoutMs });
  await page.getByText("Custom selection", { exact: true }).waitFor({ timeout: timeoutMs });
  await page.getByText("5 selected", { exact: true }).waitFor({ timeout: timeoutMs });
  await page.getByRole("button", { name: "Folder" }).waitFor({ timeout: timeoutMs });
  const fileFormat = await page.getByLabel("File format").inputValue();
  await page.locator(".export-preview").getByText(
    `Midnight Count-In - Practice Mix 1 - Vocals.${fileFormat}`,
    { exact: true },
  )
    .waitFor({ timeout: timeoutMs });
  await page.locator(".export-preview").getByText(
    "Midnight Count-In - Lyrics and Chords.txt",
    { exact: true },
  ).waitFor({ timeout: timeoutMs });
  await page.locator(".export-preview")
    .getByRole("group", { name: "Project documents" })
    .waitFor({ state: "visible", timeout: timeoutMs });
  await page.getByRole("button", { name: "Export 5 files" }).waitFor({ timeout: timeoutMs });
  const documentFormatNotice = page.getByText(
    "Project documents are exported as .txt files.",
    { exact: true },
  );
  await documentFormatNotice.waitFor({ state: "visible", timeout: timeoutMs });
  if (captureKind === "screenshot") {
    const noticeBox = await documentFormatNotice.boundingBox();
    const viewport = page.viewportSize();
    if (
      !noticeBox ||
      !viewport ||
      noticeBox.x < 0 ||
      noticeBox.y < 0 ||
      noticeBox.x + noticeBox.width > viewport.width ||
      noticeBox.y + noticeBox.height > viewport.height
    ) {
      throw new Error("Export document format notice must fit fully within the capture viewport.");
    }
  }
}

async function readyMobilePlayback({ page, timeoutMs }) {
  const appBar = page.locator(".mobile-playback-app-bar");
  const modeSelector = page.getByRole("group", { name: "Playback display mode" });
  const practiceScroller = page.locator(".playback-practice-body");
  const transport = page.locator(".playback-transport-dock");

  await appBar.waitFor({ state: "visible", timeout: timeoutMs });
  await page.getByRole("heading", { name: "Midnight Count-In" }).waitFor({ timeout: timeoutMs });
  await page.getByRole("button", { name: "Open Practice Controls" })
    .waitFor({ timeout: timeoutMs });
  await page.getByRole("button", { name: "More playback actions" })
    .waitFor({ timeout: timeoutMs });
  await modeSelector.waitFor({ state: "visible", timeout: timeoutMs });
  for (const mode of ["Lyrics", "Chords", "Both"]) {
    await modeSelector.getByRole("button", { name: mode, exact: true })
      .waitFor({ state: "visible", timeout: timeoutMs });
  }
  await page.getByRole("button", { name: "Follow" }).waitFor({ timeout: timeoutMs });
  await practiceScroller.waitFor({ state: "visible", timeout: timeoutMs });
  await page.locator(".lead-sheet-word .lyrics-word", { hasText: /^Count$/ })
    .waitFor({ timeout: timeoutMs });
  await transport.waitFor({ state: "visible", timeout: timeoutMs });
  await page.getByRole("button", { name: "Play playback" }).waitFor({ timeout: timeoutMs });

  const geometry = await page.evaluate(() => {
    const requiredElement = (selector) => {
      const element = document.querySelector(selector);
      if (!(element instanceof HTMLElement)) {
        throw new Error(`Missing mobile Playback geometry target ${selector}.`);
      }
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        rect.width <= 0 ||
        rect.height <= 0
      ) {
        throw new Error(`Mobile Playback geometry target ${selector} is not visible.`);
      }
      return {
        bottom: rect.bottom,
        height: rect.height,
        left: rect.left,
        right: rect.right,
        top: rect.top,
      };
    };

    return {
      appBar: requiredElement(".mobile-playback-app-bar"),
      modeSelector: requiredElement(".playback-mode-toggle"),
      practiceScroller: requiredElement(".playback-practice-body"),
      transport: requiredElement(".playback-transport-dock"),
      viewport: { height: window.innerHeight, width: window.innerWidth },
    };
  });

  const tolerance = 1;
  const viewportContained = (rect) =>
    rect.top >= -tolerance &&
    rect.left >= -tolerance &&
    rect.right <= geometry.viewport.width + tolerance &&
    rect.bottom <= geometry.viewport.height + tolerance;
  for (const [name, rect] of Object.entries({
    appBar: geometry.appBar,
    modeSelector: geometry.modeSelector,
    practiceScroller: geometry.practiceScroller,
    transport: geometry.transport,
  })) {
    if (!viewportContained(rect)) {
      throw new Error(
        `Mobile Playback ${name} must remain inside the capture viewport; ` +
          `received ${JSON.stringify(rect)} in ${geometry.viewport.width}x${geometry.viewport.height}.`,
      );
    }
  }
  if (geometry.transport.height > 128 + tolerance) {
    throw new Error(
      `Mobile Playback transport must be at most 128 CSS px; received ${geometry.transport.height.toFixed(1)}.`,
    );
  }
  if (geometry.appBar.bottom > geometry.modeSelector.top + tolerance) {
    throw new Error("Mobile Playback app bar overlaps the mode selector.");
  }
  if (geometry.modeSelector.bottom > geometry.practiceScroller.top + tolerance) {
    throw new Error("Mobile Playback mode selector overlaps the practice scroller.");
  }
  if (geometry.practiceScroller.bottom > geometry.transport.top + tolerance) {
    throw new Error("Mobile Playback practice scroller overlaps the transport.");
  }
  if (geometry.practiceScroller.height < geometry.transport.height * 2) {
    throw new Error("Mobile Playback practice scroller must materially dominate the transport.");
  }

  const position = page.getByLabel("Playback position");
  await position.waitFor({ timeout: timeoutMs });
  const value = Number(await position.inputValue());
  if (value !== 0) {
    throw new Error(`Mobile Playback screenshot must stay stopped at 0 seconds; received ${value}.`);
  }
}

async function readyMobilePlaybackLevels({ page, timeoutMs }) {
  const drawer = page.locator(".mobile-practice-controls");
  await drawer.waitFor({ state: "visible", timeout: timeoutMs });
  await drawer.getByRole("slider", { name: "Project volume", exact: true })
    .waitFor({ state: "visible", timeout: timeoutMs });
  await drawer.getByRole("slider", { name: "Count-in volume", exact: true })
    .waitFor({ state: "visible", timeout: timeoutMs });
  const countInSlider = drawer.getByRole("slider", { name: "Count-in volume", exact: true });
  const countInMute = drawer.getByRole("button", { name: "Unmute count-in volume", exact: true });
  const muteBounds = await countInMute.boundingBox();
  if (
    await countInSlider.inputValue() !== "0.68"
    || await countInMute.getAttribute("aria-pressed") !== "true"
    || !muteBounds
    || muteBounds.width < 48
    || muteBounds.height < 48
  ) {
    throw new Error("Mobile Count-in capture requires muted 68 percent with a 48px mute target.");
  }
  const firstLevel = await drawer
    .getByRole("slider", { name: "Project volume", exact: true })
    .boundingBox();
  const countIn = await drawer.getByRole("slider", { name: "Count-in volume", exact: true })
    .boundingBox();
  if (!firstLevel || !countIn || firstLevel.y >= countIn.y) {
    throw new Error("Mobile Project volume must precede the Count-in section.");
  }
}

async function readyMobileOutputLevels({ page, timeoutMs }) {
  const drawer = page.locator(".mobile-practice-controls");
  await drawer.waitFor({ state: "visible", timeout: timeoutMs });
  const metronome = drawer.getByRole("slider", { name: "Metronome volume", exact: true });
  const app = drawer.getByRole("slider", { name: "App volume", exact: true });
  await metronome.waitFor({ state: "visible", timeout: timeoutMs });
  await app.waitFor({ state: "visible", timeout: timeoutMs });
  const metronomeMute = drawer.getByRole("button", {
    name: "Unmute metronome volume",
    exact: true,
  });
  const muteBounds = await metronomeMute.boundingBox();
  if (
    await metronome.inputValue() !== "0.62"
    || await metronomeMute.getAttribute("aria-pressed") !== "true"
    || !muteBounds
    || muteBounds.width < 48
    || muteBounds.height < 48
    || await app.inputValue() !== "1"
  ) {
    throw new Error("Mobile output capture requires muted Metronome 62 and App 100.");
  }
}

async function readyToolsMetronomeVolume({ page, timeoutMs }) {
  await page.getByRole("heading", { name: "Metronome", exact: true })
    .waitFor({ state: "visible", timeout: timeoutMs });
  const volume = page.getByRole("slider", { name: "Metronome volume", exact: true });
  const mute = page.getByRole("button", { name: "Unmute metronome volume", exact: true });
  if (
    await volume.inputValue() !== "0.62"
    || await mute.getAttribute("aria-pressed") !== "true"
  ) {
    throw new Error("Tools Metronome capture requires muted volume at 62 percent.");
  }
}

async function readyMobileStemLevel({ page, timeoutMs }) {
  const drawer = page.locator(".mobile-practice-controls");
  await drawer.waitFor({ state: "visible", timeout: timeoutMs });
  await drawer.getByRole("slider", { name: "Vocals volume", exact: true })
    .waitFor({ state: "visible", timeout: timeoutMs });
  await drawer.getByRole("button", { name: "Mute Vocals", exact: true })
    .waitFor({ state: "visible", timeout: timeoutMs });
  await drawer.getByRole("button", { name: "Solo Vocals", exact: true })
    .waitFor({ state: "visible", timeout: timeoutMs });
}

async function readyMobileAnalysisResults({ page, timeoutMs }) {
  await page.getByRole("tab", { name: "Analysis" }).waitFor({ state: "visible", timeout: timeoutMs });
  const panel = page.locator(".analysis-summary-panel");
  await panel.waitFor({ state: "visible", timeout: timeoutMs });
  await panel.getByText("Detected Tuning", { exact: true }).waitFor({ timeout: timeoutMs });
  await panel.getByText("439.80", { exact: true }).waitFor({ timeout: timeoutMs });
  await panel.getByText("Estimated Key", { exact: true }).waitFor({ timeout: timeoutMs });
  const keyStat = panel.locator(".analysis-stat").filter({ hasText: "Estimated Key" });
  await keyStat.getByLabel("F", { exact: true }).waitFor({ timeout: timeoutMs });
  await panel.getByText("116.0", { exact: true }).waitFor({ timeout: timeoutMs });
  const box = await panel.boundingBox();
  const tabs = await page.getByRole("tablist", { name: "Project sections" }).boundingBox();
  const content = await page.locator(".main-content").boundingBox();
  const viewport = page.viewportSize();
  if (!box || !viewport || box.x < 0 || box.y < 0 ||
      box.x + box.width > viewport.width || box.y + box.height > viewport.height) {
    throw new Error("Android Analysis summary must fit fully within the 411px capture viewport.");
  }
  const tabsHiddenAbove = tabs && content && tabs.y + tabs.height <= content.y + 1;
  const tabsFullyInside = tabs && content && tabs.y >= content.y - 1 &&
    tabs.y + tabs.height <= content.y + content.height + 1;
  if (!tabsHiddenAbove && !tabsFullyInside) {
    throw new Error("Android Analysis project tabs must not be partially clipped in the capture.");
  }
}

async function readyMobileExport({ page, timeoutMs }) {
  await page.getByRole("heading", { name: "Export files" }).waitFor({ timeout: timeoutMs });
  const guidance = page.getByText(/Android exports one existing audio artifact/);
  await guidance.waitFor({ state: "visible", timeout: timeoutMs });
  const projectDelivery = page.getByText("Project delivery", { exact: true });
  const exportPackage = page.getByRole("complementary", { name: "Export package" });
  const activityLink = page.getByRole("link", { name: "View export history in Activity" });
  const practiceMix = page.getByRole("radio", { name: "Practice Mix 1", exact: true });
  if (!await practiceMix.isChecked()) throw new Error("Android Export fixture must select Practice Mix 1.");
  const practiceSet = page.getByRole("radio", { name: /Practice Mix 1 Shift \+2/i });
  const format = page.getByLabel("File format");
  if (await format.inputValue() !== "m4a") throw new Error("Android Export fixture must select M4A.");
  const options = await format.locator("option").allTextContents();
  for (const expected of ["WAV", "FLAC", "MP3", "M4A"]) {
    if (!options.some((option) => option.startsWith(expected))) {
      throw new Error(`Android Export fixture is missing ${expected}.`);
    }
  }
  const disabledOptions = await format.locator("option:disabled").count();
  if (disabledOptions !== 0) {
    throw new Error("Android Export fixture must enable all four owned audio formats.");
  }
  const previewName = page.getByText("Midnight Count-In - Practice Mix 1.m4a", { exact: true });
  await previewName.waitFor({ state: "visible", timeout: timeoutMs });
  await page.getByText("1 selected", { exact: true }).waitFor({ timeout: timeoutMs });
  const fileDestination = page.getByRole("button", { name: "File" });
  await fileDestination.waitFor({ state: "visible", timeout: timeoutMs });
  if (await fileDestination.getAttribute("aria-pressed") !== "true") {
    throw new Error("Android Export fixture must keep File selected.");
  }
  if (await page.getByRole("button", { name: /^(Folder|ZIP|Choose destination)$/ }).count() ||
      await page.getByRole("group", { name: "Quick selections" }).count()) {
    throw new Error("Android Export fixture must preserve the one-file destination boundary.");
  }
  const exportButton = page.getByRole("button", { name: "Export Practice Mix 1" });
  await exportButton.waitFor({ state: "visible", timeout: timeoutMs });
  if (await exportButton.isDisabled()) {
    throw new Error("Android Export fixture must enable the system-picker handoff.");
  }
  const viewport = page.viewportSize();
  for (const [name, locator] of [
    ["guidance", guidance],
    ["Project delivery label", projectDelivery],
    ["saved artifact", practiceMix],
    ["format", format],
    ["suggested name", previewName],
    ["export action", exportButton],
    ["export package", exportPackage],
    ["Activity link", activityLink],
  ]) {
    const box = await locator.boundingBox();
    if (!box || !viewport || box.y < 0 || box.y + box.height > viewport.height) {
      throw new Error(
        `Android Export ${name} must fit within the capture viewport; ` +
          `received ${JSON.stringify(box)} in ${JSON.stringify(viewport)}.`,
      );
    }
  }
  const practiceSetBox = await practiceSet.locator("..").boundingBox();
  if (!practiceSetBox || !viewport || practiceSetBox.x < 0 ||
      practiceSetBox.x + practiceSetBox.width > viewport.width) {
    throw new Error(
      "Android Export selected audio-set card must fit horizontally; " +
        `received ${JSON.stringify(practiceSetBox)} in ${JSON.stringify(viewport)}.`,
    );
  }
}

async function readyTuner({ page, timeoutMs }) {
  await page.getByRole("heading", { name: "Tools" }).waitFor({ timeout: timeoutMs });
  await page.getByRole("tab", { name: "Chromatic Tuner" }).waitFor({ timeout: timeoutMs });
  await page.locator(".tuner-readout__note", { hasText: /^A$/ }).waitFor({ timeout: timeoutMs });
  await page.getByText(/442\.00 Hz -> target 440\.00 Hz/i).waitFor({ timeout: timeoutMs });
  await assertFitsCaptureViewport(page, page.getByTestId("wide-arc-tuner-meter"), "Tuner meter");
}

async function readyChordDictionary({ page, timeoutMs }) {
  await page.getByRole("heading", { name: "Tools" }).waitFor({ timeout: timeoutMs });
  await page.getByRole("heading", { name: "Chord Dictionary" }).waitFor({ timeout: timeoutMs });
  await page.getByRole("tab", { name: "Chord Dictionary" }).waitFor({ timeout: timeoutMs });
  await page.getByRole("button", { name: "C voicing 1", exact: true }).first().waitFor({ timeout: timeoutMs });
  await page.getByRole("button", { name: /string \d fret \d/ }).first().waitFor({ timeout: timeoutMs });
  await assertFitsCaptureViewport(page, page.locator(".chord-shape-grid"), "Chord diagrams");
}

async function assertFitsCaptureViewport(page, locator, name) {
  const viewport = page.viewportSize();
  const bounds = await locator.boundingBox();
  if (!viewport || !bounds || bounds.x < 0 || bounds.y < 0 ||
      bounds.x + bounds.width > viewport.width || bounds.y + bounds.height > viewport.height) {
    throw new Error(`${name} must fit within the release-media viewport.`);
  }
}

async function readyJobs({ page, timeoutMs }) {
  await page.getByRole("heading", { name: "Activity" }).waitFor({ timeout: timeoutMs });
  await page.getByRole("tab", { name: "Jobs" }).waitFor({ timeout: timeoutMs });
  await page.getByRole("heading", { name: "Jobs" }).waitFor({ timeout: timeoutMs });
  await page.getByText(/Transcript ready/i).waitFor({ timeout: timeoutMs });
}

async function readySettings({ page, timeoutMs }) {
  await page.getByRole("heading", { name: "Control Room" }).waitFor({ timeout: timeoutMs });
  await page.getByRole("heading", { name: "Audio Storage" }).waitFor({ timeout: timeoutMs });
  const formats = page.getByRole("group", { name: "New durable audio format" });
  const expectedFormats = [
    ["WAV/PCM", "Available · Lossless · Default"],
    ["FLAC", "Available · Lossless"],
    ["MP3 (192 kbps)", "Available · Lossy"],
    ["M4A (AAC-LC, 192 kbps)", "Available · Lossy"],
  ];
  for (const [label, status] of expectedFormats) {
    const choice = formats.getByRole("button").filter({ hasText: label });
    await choice.waitFor({ timeout: timeoutMs });
    await choice.getByText(status, { exact: true }).waitFor({ timeout: timeoutMs });
    if (await choice.isDisabled()) {
      throw new Error(`Settings release media requires ${label} available.`);
    }
  }
  const wav = formats.getByRole("button", { name: /^WAV\/PCM/ });
  if (await wav.getAttribute("aria-pressed") !== "true") {
    throw new Error("Settings release media requires WAV/PCM selected.");
  }
  if (await formats.getAttribute("aria-busy") === "true") {
    throw new Error("Settings release media requires resolved audio availability.");
  }
  const panel = page.locator('[aria-labelledby="audio-storage-title"]');
  await panel.scrollIntoViewIfNeeded();
  const viewport = page.viewportSize();
  const initialPanelBounds = await panel.boundingBox();
  const scrollDelta = overflowToScrollDelta(
    initialPanelBounds?.y + initialPanelBounds?.height,
    viewport?.height,
  );
  if (scrollDelta > 0) {
    await panel.evaluate((element, delta) => element.closest(".main-content").scrollBy(0, delta), scrollDelta);
  }
  const panelBounds = await panel.boundingBox();
  if (
    !panelBounds
    || !viewport
    || panelBounds.x < 0
    || panelBounds.y < 0
    || panelBounds.x + panelBounds.width > viewport.width
    || panelBounds.y + panelBounds.height > viewport.height
  ) {
    throw new Error("Settings release media requires the full Audio Storage panel in frame.");
  }
}

async function readySettingsOutputVolume({ page, timeoutMs }) {
  await page.getByRole("heading", { name: "Control Room" }).waitFor({ timeout: timeoutMs });
  const panel = page.locator('[aria-labelledby="output-volume-title"]');
  await panel.waitFor({ state: "visible", timeout: timeoutMs });
  await panel.scrollIntoViewIfNeeded();
  await panel.getByRole("slider", { name: "App volume", exact: true })
    .waitFor({ state: "visible", timeout: timeoutMs });
  await panel.getByRole("button", { name: "Mute app volume" })
    .waitFor({ state: "visible", timeout: timeoutMs });
  await panel.getByRole("button", { name: "Reset app volume to 100%" })
    .waitFor({ state: "visible", timeout: timeoutMs });
  await panel.getByRole("slider", { name: "Count-in volume", exact: true })
    .waitFor({ state: "visible", timeout: timeoutMs });
  await panel.getByRole("slider", { name: "Metronome volume", exact: true })
    .waitFor({ state: "visible", timeout: timeoutMs });
  const countInMute = panel.getByRole("button", { name: "Unmute count-in volume", exact: true });
  const metronomeMute = panel.getByRole("button", {
    name: "Unmute metronome volume",
    exact: true,
  });
  if (
    await panel.getByRole("slider", { name: "Count-in volume", exact: true }).inputValue() !== "0.68"
    || await countInMute.getAttribute("aria-pressed") !== "true"
    || await panel.getByRole("slider", { name: "Metronome volume", exact: true }).inputValue() !== "0.62"
    || await metronomeMute.getAttribute("aria-pressed") !== "true"
  ) {
    throw new Error("Settings output capture requires muted Count-in 68 and Metronome 62.");
  }
}

function overflowToScrollDelta(panelBottom, viewportHeight) {
  return Math.max(0, Math.ceil(panelBottom - viewportHeight));
}

async function recordOverviewVideo({ appUrl, catalog, entry, options, page }) {
  for (const itemId of entry.recordingItemIds) {
    const item = catalog.find((candidate) => candidate.id === itemId);
    if (!item || item.kind !== "screenshot") {
      throw new Error(`${entry.id} references unavailable recording item ${itemId}.`);
    }
    await prepareCatalogEntry(page, appUrl, item, options.timeoutMs, "video");
    if (options.videoHoldMs > 0) {
      await sleep(options.videoHoldMs);
    }
  }
}

function validateReleaseMediaCatalog(catalog) {
  if (!Array.isArray(catalog) || catalog.length === 0) {
    throw new Error("Release-media capture catalog must contain at least one entry.");
  }

  const ids = new Set();
  const fileNames = new Set();
  for (const entry of catalog) {
    for (const field of ["id", "fileName", "title", "caption", "alt", "fixture", "route"]) {
      if (typeof entry[field] !== "string" || !entry[field].trim()) {
        throw new Error(`Release-media entry ${entry.id ?? "<unknown>"} requires ${field}.`);
      }
    }
    if (entry.enabled !== true && entry.enabled !== false) {
      throw new Error(`Release-media entry ${entry.id} requires a boolean enabled value.`);
    }
    if (ids.has(entry.id)) {
      throw new Error(`Release-media capture catalog has duplicate id ${entry.id}.`);
    }
    if (fileNames.has(entry.fileName)) {
      throw new Error(`Release-media capture catalog has duplicate file ${entry.fileName}.`);
    }
    ids.add(entry.id);
    fileNames.add(entry.fileName);

    if (entry.viewport !== undefined) {
      const { width, height } = entry.viewport;
      if (!Number.isInteger(width) || !Number.isInteger(height) || width < 320 || height < 320) {
        throw new Error(`Release-media entry ${entry.id} requires a viewport of at least 320x320.`);
      }
    }
    if (entry.kind === "screenshot") {
      for (const callback of ["prepare", "ready", "capture"]) {
        if (typeof entry[callback] !== "function") {
          throw new Error(`Screenshot ${entry.id} requires a ${callback} callback.`);
        }
      }
      if (entry.runtime !== undefined && !["desktop", "mobile"].includes(entry.runtime)) {
        throw new Error(`Screenshot ${entry.id} has unsupported runtime ${entry.runtime}.`);
      }
    } else if (entry.kind === "video") {
      if (typeof entry.posterId !== "string" || !entry.posterId.trim()) {
        throw new Error(`Video ${entry.id} requires posterId.`);
      }
      if (typeof entry.record !== "function") {
        throw new Error(`Video ${entry.id} requires a record callback.`);
      }
    } else {
      throw new Error(`Release-media entry ${entry.id} has unsupported kind ${entry.kind}.`);
    }
  }

  for (const entry of catalog.filter((candidate) => candidate.kind === "video")) {
    const poster = catalog.find((candidate) => candidate.id === entry.posterId);
    if (!poster || poster.kind !== "screenshot" || !poster.enabled) {
      throw new Error(`Video ${entry.id} requires an enabled screenshot poster.`);
    }
    if (entry.recordingItemIds !== undefined) {
      if (!Array.isArray(entry.recordingItemIds) || entry.recordingItemIds.length === 0) {
        throw new Error(`Video ${entry.id} recordingItemIds must be a non-empty array.`);
      }
      for (const itemId of entry.recordingItemIds) {
        const item = catalog.find((candidate) => candidate.id === itemId);
        if (!item || item.kind !== "screenshot" || !item.enabled) {
          throw new Error(`Video ${entry.id} references invalid recording item ${itemId}.`);
        }
      }
    }
  }

  return catalog;
}

function manifestItemForCatalogEntry(entry, catalog = releaseMediaCaptureCatalog) {
  const item = {
    id: entry.id,
    title: entry.title,
    kind: entry.kind,
    src: `media/generated/${entry.fileName}`,
    alt: entry.alt,
  };
  if (entry.kind === "video") {
    const poster = catalog.find((candidate) => candidate.id === entry.posterId);
    if (!poster) {
      throw new Error(`${entry.id} references unknown poster ${entry.posterId}.`);
    }
    item.poster = `media/generated/${poster.fileName}`;
  }
  item.caption = entry.caption;
  item.label = entry.kind;
  return item;
}

function expectedCatalogEntries(catalog = releaseMediaCaptureCatalog, { recordVideo = true } = {}) {
  return catalog.filter((entry) => entry.enabled && (recordVideo || entry.kind !== "video"));
}

function captureAccounting(catalog, capturedItems, options = {}) {
  const expectedIds = expectedCatalogEntries(catalog, options).map((entry) => entry.id);
  const capturedIds = new Set(capturedItems.map((item) => item.id));
  const missingIds = expectedIds.filter((id) => !capturedIds.has(id));
  return {
    expectedIds,
    missingIds,
    status: missingIds.length === 0
      ? "captured"
      : capturedIds.size > 0
        ? "partial"
        : "pending",
  };
}

async function writeManifest(outputDir, { status, items, notes }) {
  await mkdir(outputDir, { recursive: true });
  const manifest = buildManifest({ status, items, notes });
  await writeFile(join(outputDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

function buildManifest({ status, items, notes }) {
  return {
    schemaVersion: 1,
    status,
    generatedAt: generatedAt(),
    source: "scripts/capture-release-media.mjs",
    fixtureTimestamp,
    items,
    notes,
  };
}

function generatedAt() {
  const sourceDateEpoch = process.env.SOURCE_DATE_EPOCH;
  if (sourceDateEpoch) {
    const seconds = Number(sourceDateEpoch);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return new Date(seconds * 1000).toISOString();
    }
  }
  return fixtureTimestamp;
}

async function maybeFulfillMockApi(route, fixture) {
  const request = route.request();
  const url = new URL(request.url());
  if (!url.pathname.startsWith("/api/v1/")) {
    return false;
  }

  const payload = mockApiResponse(request.method(), url, fixture);
  if (!payload) {
    await route.fulfill({
      contentType: "application/json",
      status: 404,
      body: JSON.stringify({ error: { code: "NOT_FOUND", message: "Mock endpoint not found." } }),
    });
    return true;
  }
  await route.fulfill({
    contentType: "application/json",
    status: payload.status ?? 200,
    body: JSON.stringify(payload.body),
  });
  return true;
}

function mockApiResponse(method, url, fixture = null) {
  const path = url.pathname;
  if (method !== "GET" && method !== "POST" && method !== "PATCH") {
    return null;
  }
  if (path === "/api/v1/health") {
    return { body: healthResponse() };
  }
  if (method === "GET" && path === "/api/v1/projects") {
    return { body: projectsResponse(url.searchParams) };
  }
  if (method === "GET" && path === "/api/v1/beat-backends") {
    return { body: { backends: beatBackends() } };
  }
  if (method === "GET" && path === "/api/v1/chord-backends") {
    return { body: { backends: chordBackends() } };
  }
  if (method === "GET" && path === "/api/v1/stem-models") {
    return { body: { models: stemModels() } };
  }
  if (method === "GET" && path === "/api/v1/vocal-substems/capabilities") {
    return { body: { available: true, cached: true, download_bytes: 1368924071, unavailable_reason: null } };
  }
  if (method === "GET" && path === "/api/v1/drum-substems/capabilities") {
    return { body: {
      platform_supported: true,
      available: false,
      unavailable_reason: "A vetted DrumSep checkpoint and rights record have not been supplied.",
      model_id: "drumsep",
      checkpoint_sha256: null,
      checkpoint_revision: null,
      cache_status: "unavailable",
      download_size_bytes: null,
    } };
  }
  if (method === "GET" && path === "/api/v1/jobs") {
    return { body: jobsResponse(url.searchParams) };
  }
  if (method === "GET" && path === "/api/v1/export-capabilities") {
    return {
      body: {
        capabilities: {
          platform: "desktop",
          formats: ["wav", "flac", "mp3", "m4a"].map((id) => ({
            id,
            available: true,
            reason: null,
          })),
          destinations: ["single_file", "folder", "zip"].map((id) => ({
            id,
            available: true,
            reason: null,
          })),
          max_artifact_count: null,
        },
      },
    };
  }
  if (method === "GET" && path === "/api/v1/sync/preflight") {
    return { body: syncPreflight() };
  }
  if (method === "GET" && path === "/api/v1/sync/identity") {
    return { body: syncIdentity() };
  }
  if (method === "GET" && path === "/api/v1/sync/trusted-peers") {
    return { body: { trusted_peers: syncPeers() } };
  }

  const projectMatch = /^\/api\/v1\/projects\/([^/]+)(?:\/(.+))?$/.exec(path);
  if (!projectMatch) {
    return null;
  }
  const projectId = decodeURIComponent(projectMatch[1]);
  const child = projectMatch[2] ?? "";
  const project = projects().find((item) => item.id === projectId);
  if (!project) {
    return { status: 404, body: { error: { code: "PROJECT_NOT_FOUND", message: "Project not found." } } };
  }
  if (!child) {
    return { body: { project } };
  }
  if (child === "analysis") {
    return { body: { analysis: analysis(projectId) } };
  }
  if (child === "chords") {
    return { body: chords(projectId) };
  }
  if (child === "lyrics") {
    return { body: lyrics(projectId) };
  }
  if (child === "artifacts") {
    return { body: { artifacts: artifacts(projectId, fixture) } };
  }
  if (child === "sections") {
    return { body: { sections: sections(projectId) } };
  }
  return null;
}

function healthResponse() {
  return {
    name: "TuneForge",
    version: "release-media-fixture",
    backend_version: {
      package_version: "1.9.0",
      git_ref: "release-media-fixture",
    },
    frontend_version: {
      package_version: "1.9.0",
      git_ref: "release-media-fixture",
    },
    status: "ok",
    api_base_url: `${mockApiOrigin}/api/v1`,
    data_root: "/tmp/tuneforge-release-media",
    default_export_format: "wav",
    preview_format: "wav",
  };
}

function projectsResponse(searchParams) {
  const search = searchParams.get("search")?.trim().toLowerCase() ?? "";
  const limit = Number(searchParams.get("limit") ?? 50);
  const offset = Number(searchParams.get("offset") ?? 0);
  const filtered = search
    ? projects().filter((project) =>
        `${project.display_name} ${project.source_path}`.toLowerCase().includes(search),
      )
    : projects();
  const page = filtered.slice(offset, offset + limit);
  return {
    projects: page,
    total: filtered.length,
    limit,
    offset,
    has_more: offset + page.length < filtered.length,
  };
}

function projects() {
  return [
    project("proj_release_showcase", "Midnight Count-In", "/release-media/midnight-count-in.wav", 182),
    project("proj_release_sync", "Sync Rehearsal Draft", "/release-media/sync-rehearsal.wav", 214, {
      sync_state: "local",
    }),
    project("proj_release_tuner", "Tuner Reference Tone", "/release-media/a440-reference.wav", 46),
  ];
}

function project(id, displayName, sourcePath, durationSeconds, extra = {}) {
  return {
    id,
    display_name: displayName,
    source_path: sourcePath,
    imported_path: `/tmp/tuneforge-release-media/${basename(sourcePath)}`,
    duration_seconds: durationSeconds,
    sample_rate: 48_000,
    channels: 2,
    created_at: fixtureTimestamp,
    updated_at: fixtureTimestamp,
    ...extra,
  };
}

function mobilePlaybackFixture({ timedLyrics = true, exportFocused = false, analysisFocused = false } = {}) {
  const projectId = "proj_release_showcase";
  const fixtureProject = projects().find((candidate) => candidate.id === projectId);
  if (!fixtureProject) {
    throw new Error(`Release media mobile fixture requires project ${projectId}.`);
  }
  const fixtureLyrics = lyrics(projectId);
  const untimedSegments = fixtureLyrics.segments.map((segment) => ({
    ...segment,
    start_seconds: null,
    end_seconds: null,
    words: [],
  }));
  return {
    initialWorkspace: exportFocused || analysisFocused ? "project" : "playback",
    initialProjectPanel: exportFocused ? "export" : analysisFocused ? "analysis" : "studio",
    capabilities: {
      platform: "android",
      mediaBackend: "android_media_codec",
      isEmulator: true,
      gpuBackend: null,
      analysisAvailable: true,
      beatThisAvailable: true,
      beatThisModelStatus: "ready",
      basicChordsAvailable: true,
      whisperAvailable: false,
      stemSeparationAvailable: false,
      generationTestingAvailable: false,
      maxRecommendedModel: null,
      cpuFallbackAllowed: false,
    },
    health: healthResponse(),
    project: { project: fixtureProject },
    analysis: { analysis: analysis(projectId) },
    chords: chords(projectId),
    lyrics: timedLyrics
      ? fixtureLyrics
      : { ...fixtureLyrics, source_segments: untimedSegments, segments: untimedSegments },
    artifacts: {
      artifacts: artifacts(projectId).filter((artifact) =>
        !exportFocused || ["art_source", "art_preview"].includes(artifact.id)),
    },
    jobs: jobs().filter((job) => job.project_id === projectId),
  };
}

function analysis(projectId) {
  return {
    project_id: projectId,
    estimated_key: "F major",
    key_confidence: 0.86,
    estimated_reference_hz: 439.8,
    tuning_offset_cents: -8,
    tempo_bpm: 116,
    timing: {
      beats_per_bar: 4,
      meter: "4/4",
      source: "beat-this",
      downbeat_source: "beat-this",
      beats: [
        { index: 0, seconds: 0, bar_index: 0, beat_in_bar: 1 },
        { index: 1, seconds: 0.517, bar_index: 0, beat_in_bar: 2 },
        { index: 2, seconds: 1.034, bar_index: 0, beat_in_bar: 3 },
        { index: 3, seconds: 1.552, bar_index: 0, beat_in_bar: 4 },
      ],
      bars: [{ index: 0, start_seconds: 0, end_seconds: 2.069 }],
    },
    analysis_version: "release-media-fixture",
    created_at: fixtureTimestamp,
  };
}

function chords(projectId) {
  const timeline = [
    { start_seconds: 0, end_seconds: 0.8, label: "Am", confidence: 0.84, pitch_class: 9, quality: "minor" },
    { start_seconds: 0.8, end_seconds: 1.2, label: "Bb", confidence: 0.82, pitch_class: 10, quality: "major" },
    { start_seconds: 1.2, end_seconds: 16, label: "F", confidence: 0.83, pitch_class: 5, quality: "major" },
    { start_seconds: 16, end_seconds: 32, label: "D", confidence: 0.81, pitch_class: 2, quality: "major" },
    { start_seconds: 32, end_seconds: 48, label: "Em", confidence: 0.78, pitch_class: 4, quality: "minor" },
    { start_seconds: 48, end_seconds: 64, label: "C", confidence: 0.8, pitch_class: 0, quality: "major" },
    { start_seconds: 64, end_seconds: 80, label: "G", confidence: 0.83, pitch_class: 7, quality: "major" },
  ];
  return {
    project_id: projectId,
    backend: "tuneforge-fast",
    source_artifact_id: "art_source",
    source_segments: timeline,
    has_user_edits: false,
    created_at: fixtureTimestamp,
    updated_at: fixtureTimestamp,
    timeline,
  };
}

function lyrics(projectId) {
  const segments = [
    {
      start_seconds: 0,
      end_seconds: 7.5,
      text: "Count the bar and breathe in time",
      words: [
        { text: "Count", start_seconds: 0, end_seconds: 0.8, confidence: 0.92 },
        { text: "the", start_seconds: 1.2, end_seconds: 1.5, confidence: 0.91 },
        { text: "bar", start_seconds: 1.5, end_seconds: 2.3, confidence: 0.9 },
        { text: "and", start_seconds: 2.3, end_seconds: 2.9, confidence: 0.88 },
        { text: "breathe", start_seconds: 2.9, end_seconds: 4.2, confidence: 0.89 },
        { text: "in", start_seconds: 4.2, end_seconds: 4.8, confidence: 0.9 },
        { text: "time", start_seconds: 4.8, end_seconds: 6.3, confidence: 0.91 },
      ],
    },
    {
      start_seconds: 8,
      end_seconds: 15.5,
      text: "Bring the chorus down to practice speed",
      words: [],
    },
  ];
  return {
    project_id: projectId,
    backend: "openai-whisper",
    source_artifact_id: "art_source",
    source_kind: "ai",
    language: "en",
    language_override: null,
    source_segments: segments,
    segments,
    has_user_edits: false,
    created_at: fixtureTimestamp,
    updated_at: fixtureTimestamp,
  };
}

function artifacts(projectId, fixture = null) {
  const result = [
    {
      id: "art_preview",
      project_id: projectId,
      type: "preview_mix",
      format: "wav",
      path: "/tmp/tuneforge-release-media/midnight-count-in-preview.wav",
      metadata: {
        retune: { target_reference_hz: 440 },
        transpose: { semitones: 2 },
      },
      created_at: fixtureTimestamp,
    },
    {
      id: "art_stems",
      project_id: projectId,
      type: "stems",
      format: "wav",
      path: "/tmp/tuneforge-release-media/stems",
      metadata: {
        model: "htdemucs_6s",
        sources: ["vocals", "drums", "bass", "guitar", "piano", "other"],
      },
      created_at: fixtureTimestamp,
    },
    ...[
      ["art_vocals", "vocal_stem"],
      ["art_drums", "drums_stem"],
      ["art_bass", "bass_stem"],
      ["art_guitar", "guitar_stem"],
    ].map(([id, type]) => ({
      id,
      project_id: projectId,
      type,
      format: "wav",
      path: `/tmp/tuneforge-release-media/${id}.wav`,
      metadata: { source_artifact_id: "art_preview" },
      created_at: fixtureTimestamp,
    })),
    {
      id: "art_source",
      project_id: projectId,
      type: "source_audio",
      format: "wav",
      path: "/tmp/tuneforge-release-media/midnight-count-in.wav",
      metadata: {},
      created_at: fixtureTimestamp,
    },
  ];
  if (fixture === "release-showcase-vocal-parts-v1") {
    const parent = result.find((artifact) => artifact.id === "art_vocals");
    const parts = ["lead", "backing"];
    const generation = "vocalset_release_fixture";
    const ids = Object.fromEntries(parts.map((part) => [part, `art_vocal_${part}`]));
    parent.metadata = {
      ...parent.metadata, mode: "six_stems", stem_model: "htdemucs_6s",
      vocal_substems: {
        generation_id: generation, source_artifact_id: "art_preview",
        parent_sha256: "a".repeat(64), source_sha256: "b".repeat(64),
        format: "wav", expected_parts: parts, excluded_parts: [], child_artifact_ids: ids,
        child_sha256: { lead: "c".repeat(64), backing: "d".repeat(64) },
      },
    };
    parent.file_integrity = "verified";
    for (const [id, type] of [["art_piano", "piano_stem"], ["art_other", "other_stem"]]) {
      result.push({ id, type, project_id: projectId, format: "wav",
        path: `/tmp/tuneforge-release-media/${id}.wav`, metadata: { source_artifact_id: "art_preview" },
        created_at: fixtureTimestamp });
    }
    for (const part of parts) {
      result.push({ id: ids[part], type: `${part}_vocal_substem`, project_id: projectId, format: "wav",
        path: `/tmp/tuneforge-release-media/${ids[part]}.wav`, file_integrity: "verified",
        metadata: { source_artifact_id: "art_preview", parent_artifact_id: parent.id,
          generation_id: generation, vocal_part: part },
        created_at: fixtureTimestamp });
    }
    return result;
  }
  if (fixture !== "release-showcase-drumsep-v1") return result;
  const parent = result.find((artifact) => artifact.id === "art_drums");
  const parentSha = "a".repeat(64);
  const childIds = Object.fromEntries(
    ["kick", "snare", "cymbals", "toms"].map((part) => [part, `art_drum_${part}`]),
  );
  parent.metadata = {
    ...parent.metadata,
    mode: "six_stems",
    stem_model: "htdemucs_6s",
    drum_substems: {
      generation_id: "drumset_release_fixture",
      parent_sha256: parentSha,
      checkpoint_model: "drumsep",
      checkpoint_revision: "b".repeat(40),
      checkpoint_sha256: "c".repeat(64),
      format: "wav",
      applied_gain: 0.8,
      expected_parts: ["kick", "snare", "cymbals", "toms"],
      excluded_parts: [],
      child_artifact_ids: childIds,
    },
  };
  parent.file_integrity = "verified";
  for (const [id, type] of [["art_piano", "piano_stem"], ["art_other", "other_stem"]]) {
    result.push({
      id, project_id: projectId, type, format: "wav",
      path: `/tmp/tuneforge-release-media/${id}.wav`,
      metadata: { source_artifact_id: "art_preview" },
      created_at: fixtureTimestamp,
    });
  }
  for (const part of ["kick", "snare", "cymbals", "toms"]) {
    result.push({
      id: childIds[part], project_id: projectId,
      type: `${part}_drum_substem`, format: "wav",
      path: `/tmp/tuneforge-release-media/${childIds[part]}.wav`,
      file_integrity: "verified",
      metadata: {
        source_artifact_id: "art_preview",
        parent_artifact_id: "art_drums",
        parent_sha256: parentSha,
        generation_id: "drumset_release_fixture",
        drum_part: part,
      },
      created_at: fixtureTimestamp,
    });
  }
  return result;
}

function sections(projectId) {
  return [
    { id: "intro", project_id: projectId, label: "Intro", start_seconds: 0, end_seconds: 16 },
    { id: "verse", project_id: projectId, label: "Verse", start_seconds: 16, end_seconds: 48 },
    { id: "chorus", project_id: projectId, label: "Chorus", start_seconds: 48, end_seconds: 80 },
  ];
}

function jobsResponse(searchParams) {
  const statusFilters = searchParams.getAll("status");
  const projectId = searchParams.get("project_id");
  const limit = Number(searchParams.get("limit") ?? 50);
  const offset = Number(searchParams.get("offset") ?? 0);
  const filtered = jobs().filter((job) => {
    const statusMatches = !statusFilters.length || statusFilters.includes(job.status);
    const projectMatches = !projectId || job.project_id === projectId;
    return statusMatches && projectMatches;
  });
  const page = filtered.slice(offset, offset + limit);
  return {
    jobs: page,
    total: filtered.length,
    limit,
    offset,
    has_more: offset + page.length < filtered.length,
  };
}

function jobs() {
  return [
    {
      id: "job_release_stems",
      project_id: "proj_release_showcase",
      type: "stems",
      status: "completed",
      progress: 100,
      error_message: null,
      created_at: fixtureTimestamp,
      started_at: fixtureTimestamp,
      updated_at: fixtureTimestamp,
      completed_at: fixtureTimestamp,
      stem_model: "htdemucs_6s",
      stem_model_label: "Default (6 stems model)",
      stage: "complete",
      stage_label: "Stems ready",
    },
    {
      id: "job_release_lyrics",
      project_id: "proj_release_showcase",
      type: "lyrics",
      status: "completed",
      progress: 100,
      error_message: null,
      created_at: fixtureTimestamp,
      started_at: fixtureTimestamp,
      updated_at: fixtureTimestamp,
      completed_at: fixtureTimestamp,
      stage: "complete",
      stage_label: "Transcript ready",
    },
    {
      id: "job_release_chords",
      project_id: "proj_release_showcase",
      type: "chords",
      status: "completed",
      progress: 100,
      error_message: null,
      created_at: fixtureTimestamp,
      started_at: fixtureTimestamp,
      updated_at: fixtureTimestamp,
      completed_at: fixtureTimestamp,
      chord_backend: "tuneforge-fast",
      chord_source: "source",
    },
  ];
}

function beatBackends() {
  return [
    {
      availability: "available",
      available: true,
      description: "TuneForge built-in beat detector.",
      desktopOnly: false,
      experimental: false,
      id: "built-in",
      label: "Built-in Beat Analysis",
      runtime_device: "cpu",
      unavailable_reason: null,
    },
    {
      availability: "available",
      available: true,
      description: "Advanced local beat detector.",
      desktopOnly: true,
      experimental: true,
      id: "beat-this",
      label: "Advanced Beat Analysis",
      runtime_device: "cpu",
      unavailable_reason: null,
    },
  ];
}

function chordBackends() {
  return [
    {
      availability: "available",
      available: true,
      capabilities: {
        desktopOnly: false,
        estimatedSpeed: "medium",
        experimental: false,
        supportsConfidence: true,
        supportsInversions: false,
        supportsNoChord: true,
        supportsSevenths: true,
      },
      description: "TuneForge built-in chord detector.",
      desktopOnly: false,
      experimental: false,
      id: "tuneforge-fast",
      label: "Built-in Chords",
      unavailable_reason: null,
    },
    {
      availability: "available",
      available: true,
      capabilities: {
        desktopOnly: true,
        estimatedSpeed: "slow",
        experimental: true,
        supportsConfidence: true,
        supportsInversions: true,
        supportsNoChord: true,
        supportsSevenths: true,
      },
      description: "Optional crema chord detector with richer chord vocabulary and inversion estimates.",
      desktopOnly: true,
      experimental: true,
      id: "crema-advanced",
      label: "Advanced Chords",
      unavailable_reason: null,
    },
  ];
}

function stemModels() {
  return [
    {
      availability: "available",
      available: true,
      default: true,
      description: "Demucs six-source model.",
      id: "htdemucs_6s",
      label: "Default (6 stems model)",
      sourceCount: 6,
      sources: ["vocals", "drums", "bass", "guitar", "piano", "other"],
      unavailable_reason: null,
    },
    {
      availability: "available",
      available: true,
      default: false,
      description: "Demucs two-source model.",
      id: "htdemucs_ft",
      label: "2 stems model",
      sourceCount: 2,
      sources: ["vocals", "instrumental"],
      unavailable_reason: null,
    },
  ];
}

function syncPreflight() {
  return {
    ok: true,
    library_ok: true,
    total_projects: 3,
    ready_projects: 3,
    missing_source_hash_projects: 0,
    invalid_source_hash_projects: 0,
    duplicate_source_hash_projects: 0,
    noncanonical_project_id_projects: 0,
    projects: [],
    duplicate_groups: [],
    data_root: "/tmp/tuneforge-release-media",
    sync_group_id: "release-media-fixture",
    checks: [],
    blocking_reasons: [],
    job_state: {
      state: "ready",
      running_job_count: 0,
      pending_job_count: 0,
      blocking_job_count: 0,
      blocking_job_counts: {},
      blocking_jobs: [],
      blocking_jobs_truncated: false,
      guidance: ["Local release-media sync state. No LAN transfer is running."],
    },
    manual_cleanup_required: false,
    manual_cleanup_guidance: [],
  };
}

function syncIdentity() {
  return {
    device_id: "release_media_device_local",
    sync_group_id: "release-media-fixture",
    display_name: "Studio Mac",
    public_key: "release-media-public-key",
    created_at: fixtureTimestamp,
    updated_at: fixtureTimestamp,
  };
}

function syncPeers() {
  return [
    {
      device_id: "release_media_device_peer",
      display_name: "Rehearsal Laptop",
      public_key: "release-media-peer-public-key",
      endpoint_hints: ["tuneforge-sync+tcp://127.0.0.1:48625"],
      trusted_at: fixtureTimestamp,
      revoked_at: null,
      created_at: fixtureTimestamp,
      updated_at: fixtureTimestamp,
    },
  ];
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function errorMessage(error) {
  return error instanceof Error && error.message ? error.message : String(error);
}

export {
  buildManifest,
  captureAccounting,
  captureMotionPolicy,
  chords,
  chordBackends,
  createReleaseMediaTunerFixture,
  expectedCatalogEntries,
  manifestItemForCatalogEntry,
  measureMobilePlaybackFollowLayouts,
  overflowToScrollDelta,
  parseOptions,
  releaseMediaCaptureCatalog,
  releaseMediaNativeAudioCapabilities,
  releaseMediaNativeAudioCaptureMetadata,
  releaseMediaNativeAudioMetadata,
  validateReleaseMediaCatalog,
};
