import { useCallback, useMemo } from "react";
import { getRuntimePlatform } from "../../../lib/api";
import { isAndroidRuntime } from "../../../lib/nativeAudio";
import { usePreferences, type DefaultBeatAnalysisBackend } from "../../../lib/preferences";

declare const __TUNEFORGE_BEAT_THIS_INCLUDED__: boolean;

export const ADVANCED_BEAT_UNAVAILABLE_MESSAGE =
  "Advanced Beat Analysis is unavailable on this device. Choose Built-in Beat Analysis in Settings.";

export type BeatBackendActionSelection = {
  beat_backend?: DefaultBeatAnalysisBackend;
};

type BeatBackendRuntime = {
  androidRuntime: boolean;
  beatThisIncluded: boolean;
  beatBackendResolved: boolean;
};

export function resolveBeatBackendActionSelection(
  defaultBeatAnalysisBackend: DefaultBeatAnalysisBackend,
  runtime: BeatBackendRuntime,
): BeatBackendActionSelection {
  if (!runtime.androidRuntime && !runtime.beatThisIncluded) return { beat_backend: "built-in" };
  if (!runtime.androidRuntime && !runtime.beatBackendResolved) return {};
  return { beat_backend: defaultBeatAnalysisBackend };
}

export function useBeatBackendActionSelection() {
  const { defaultBeatAnalysisBackend, beatBackendResolved, engineReports } = usePreferences();
  const mobileCapabilities = engineReports.mobile;
  const androidRuntime = getRuntimePlatform() === "android" || mobileCapabilities?.platform === "android" || isAndroidRuntime();
  const selection = useMemo(() => resolveBeatBackendActionSelection(defaultBeatAnalysisBackend, {
    androidRuntime, beatBackendResolved, beatThisIncluded: __TUNEFORGE_BEAT_THIS_INCLUDED__,
  }), [androidRuntime, beatBackendResolved, defaultBeatAnalysisBackend]);
  const beatBackendForAction = useCallback(async (): Promise<BeatBackendActionSelection> => {
    if (
      (androidRuntime || mobileCapabilities != null) &&
      defaultBeatAnalysisBackend === "beat-this" &&
      (mobileCapabilities?.platform !== "android" || mobileCapabilities.beatThisAvailable !== true)
    ) {
      throw new Error(ADVANCED_BEAT_UNAVAILABLE_MESSAGE);
    }
    return selection;
  }, [androidRuntime, defaultBeatAnalysisBackend, mobileCapabilities, selection]);

  return {
    beatBackendForAction,
    beatBackendForImport: selection,
    effectiveBeatBackend: selection.beat_backend ?? defaultBeatAnalysisBackend,
  };
}
