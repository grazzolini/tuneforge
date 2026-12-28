import type { BeatBackendsResponse, ChordBackendsResponse, RuntimeCapabilities, StemModelsResponse } from "./api";
import type { AnalysisPreferences, UiPreferences } from "./preferences";

// Adapter support is independent of screen size, cache state and active jobs.
export function clientActions(platform: "android" | "ios" | null | undefined) {
  const desktop = platform == null;
  return {
    importTracks: platform !== "ios",
    importDownloadNotice: platform === "android",
    bulkJobs: desktop,
    sections: desktop,
    refineStems: desktop,
    practiceTimeline: platform !== "ios",
    appBar: !desktop,
  };
}

export type EngineReports = {
  mobile?: RuntimeCapabilities;
  beats?: BeatBackendsResponse;
  chords?: ChordBackendsResponse;
  stems?: StemModelsResponse;
};

export function recommendedEngines(reports: EngineReports): AnalysisPreferences {
  const { mobile, beats, chords, stems } = reports;
  const beat = mobile?.recommendedBeatBackend ?? beats?.recommended_backend;
  const chord = mobile?.recommendedChordBackend ?? chords?.recommended_backend;
  const stem = stems?.models.find((model) => model.default && model.available)?.id;
  return {
    defaultBeatAnalysisBackend: beat === "built-in" ? beat : "beat-this",
    defaultChordBackend: chord === "tuneforge-fast" || chord === "lv-chordia-submission" ? chord : "crema-advanced",
    defaultStemModel: stem === "htdemucs_ft" ? stem : "htdemucs_6s",
  };
}

export function restoreDevicePreferences(value: UiPreferences, mobile: RuntimeCapabilities | undefined): UiPreferences {
  if (mobile?.platform !== "android") return value;
  const defaults = recommendedEngines({ mobile });
  return {
    ...value,
    defaultBeatAnalysisBackend: value.defaultBeatAnalysisBackend === "beat-this" && mobile.beatThisAvailable === false
      ? mobile.recommendedBeatBackend ?? "built-in" : value.defaultBeatAnalysisBackend,
    defaultChordBackend: value.defaultChordBackend === "lv-chordia-submission"
      || (value.defaultChordBackend === "crema-advanced" && mobile.cremaAvailable === false)
      ? mobile.cremaAvailable === false ? "tuneforge-fast" : defaults.defaultChordBackend
      : value.defaultChordBackend,
    defaultStemModel: defaults.defaultStemModel,
    defaultOutputDeviceId: null,
    defaultTunerInputDeviceId: null,
  };
}

export function processingSupport(reports: EngineReports, selected: AnalysisPreferences) {
  const { mobile, beats, chords, stems } = reports;
  const beat = beats?.backends.find((item) => item.id === selected.defaultBeatAnalysisBackend);
  const chord = chords?.backends.find((item) => item.id === selected.defaultChordBackend);
  const stem = stems?.models.find((item) => item.id === selected.defaultStemModel);
  return {
    analyze: mobile ? mobile.analysisAvailable && (selected.defaultBeatAnalysisBackend === "built-in"
      || mobile.beatThisAvailable === true) : beat?.available !== false,
    chords: mobile ? (selected.defaultChordBackend === "tuneforge-fast"
      ? mobile.basicChordsAvailable : selected.defaultChordBackend === "crema-advanced" && mobile.cremaAvailable === true)
      : chord?.available !== false,
    stems: mobile ? mobile.stemSeparationAvailable : stem?.available !== false,
    lyrics: !mobile || mobile.whisperAvailable,
    sections: !mobile && !stems?.sections_unavailable_reason,
  };
}
