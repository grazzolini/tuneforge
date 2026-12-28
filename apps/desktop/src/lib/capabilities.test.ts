import { describe, expect, it } from "vitest";
import type { MobileCapabilities } from "@tuneforge/shared-types";
import { DEFAULT_PREFERENCES } from "./preferences";
import { clientActions, processingSupport, recommendedEngines, restoreDevicePreferences } from "./capabilities";

const android: MobileCapabilities = {
  platform: "android", mediaBackend: "android_media_codec", isEmulator: true, gpuBackend: null,
  analysisAvailable: true, basicChordsAvailable: true, beatThisAvailable: true, cremaAvailable: true,
  beatThisModelStatus: "download-required", cremaModelStatus: "corrupt",
  whisperAvailable: true, whisperModelStatus: "unchecked", stemSeparationAvailable: true,
  recommendedBeatBackend: "beat-this", recommendedChordBackend: "crema-advanced",
  maxRecommendedModel: "large-v3-turbo", cpuFallbackAllowed: true, generationTestingAvailable: true,
};

describe("client capability mapping", () => {
  it("distinguishes supported Android engines from missing or damaged cached weights", () => {
    const engines = recommendedEngines({ mobile: android });
    expect(engines).toEqual({
      defaultBeatAnalysisBackend: "beat-this", defaultChordBackend: "crema-advanced", defaultStemModel: "htdemucs_6s",
    });
    expect(processingSupport({ mobile: android }, engines)).toEqual({
      analyze: true, chords: true, stems: true, lyrics: true, sections: false,
    });
    expect(restoreDevicePreferences(DEFAULT_PREFERENCES, android)).toEqual(DEFAULT_PREFERENCES);
    expect(processingSupport({ mobile: { ...android, whisperAvailable: false } }, engines).lyrics).toBe(false);
    expect(clientActions("android")).toMatchObject({ importTracks: true, bulkJobs: false });
    expect(clientActions("ios")).toMatchObject({ importTracks: false, practiceTimeline: false });
  });

  it("normalizes only unsupported settings once and leaves pending or failed reports alone", () => {
    const saved = {
      ...DEFAULT_PREFERENCES,
      autoProcessImports: false,
      defaultBeatAnalysisBackend: "built-in" as const,
      defaultChordBackend: "lv-chordia-submission" as const,
      defaultStemModel: "htdemucs_ft" as const,
      defaultOutputDeviceId: "studio", defaultTunerInputDeviceId: "mic",
      defaultDurableAudioFormat: "flac" as const,
    };
    expect(restoreDevicePreferences(saved, undefined)).toBe(saved);
    expect(restoreDevicePreferences(saved, null)).toBe(saved);
    const restored = restoreDevicePreferences(saved, android);
    expect(restored).toEqual({
      ...saved, defaultChordBackend: "crema-advanced", defaultStemModel: "htdemucs_6s",
      defaultOutputDeviceId: null, defaultTunerInputDeviceId: null,
    });
    expect(restoreDevicePreferences(restored, android)).toEqual(restored);
    const builtIn = { ...restored, defaultChordBackend: "tuneforge-fast" as const };
    expect(restoreDevicePreferences(builtIn, android)).toEqual(builtIn);
  });
});
