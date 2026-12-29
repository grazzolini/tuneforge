import { useCallback } from "react";
import { usePreferences, type DefaultChordBackend } from "../../../lib/preferences";

export type ChordBackendActionSelection = {
  backend: DefaultChordBackend;
  backend_fallback_from?: DefaultChordBackend;
};

export function useChordBackendActionSelection() {
  const { defaultChordBackend, engineReports } = usePreferences();
  const chordBackendForImport = useCallback((): ChordBackendActionSelection => {
    const selected = engineReports.chords?.backends.find((backend) => backend.id === defaultChordBackend);
    return !engineReports.mobile && selected?.available === false
      ? { backend: "tuneforge-fast", backend_fallback_from: defaultChordBackend }
      : { backend: defaultChordBackend };
  }, [defaultChordBackend, engineReports]);

  const chordBackendForAction = useCallback(async (): Promise<ChordBackendActionSelection> => (
    { backend: defaultChordBackend }
  ), [defaultChordBackend]);

  return { chordBackendForAction, chordBackendForImport };
}
