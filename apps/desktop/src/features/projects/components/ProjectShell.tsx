import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useProjectViewModelContext } from "./useProjectViewModelContext";
import { PlaybackWorkspace } from "./PlaybackWorkspace";
import { ProjectHeader } from "./ProjectHeader";
import { ProjectWorkspace } from "./ProjectWorkspace";

const DRAWER_QUERY = "(max-width: 1100px)";

function subscribeToLayout(onChange: () => void) {
  const media = window.matchMedia(DRAWER_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function useDrawerLayout() {
  return useSyncExternalStore(subscribeToLayout, () => window.matchMedia(DRAWER_QUERY).matches);
}

export function ProjectShell() {
  const {
    activeWorkspace,
    artifactsQuery,
    exportRecoveryNoticeId,
    exportRecoveryNoticeProjectId,
    handleSelectWorkspace,
    isIOSRuntime,
    actions,
    projectId,
    projectQuery,
    selectedPlaybackArtifact,
  } = useProjectViewModelContext();
  const [practiceControlsOpen, setPracticeControlsOpen] = useState(false);
  const [showExportRecoveryNotice, setShowExportRecoveryNotice] = useState(false);
  const screenRef = useRef<HTMLElement>(null);
  const narrow = useDrawerLayout();
  const drawerLayout = narrow || !actions.practiceTimeline;
  const showDrawerTrigger = drawerLayout && activeWorkspace === "playback";
  const mobilePlayback = actions.appBar && activeWorkspace === "playback";
  const closePracticeControls = useCallback(() => setPracticeControlsOpen(false), []);

  useEffect(() => {
    const screen = screenRef.current;
    if (!screen) {
      return;
    }
    const underlay = screen.closest<HTMLElement>(".app-shell") ?? screen;
    if (practiceControlsOpen) {
      underlay.setAttribute("inert", "");
      underlay.setAttribute("aria-hidden", "true");
    } else {
      underlay.removeAttribute("inert");
      underlay.removeAttribute("aria-hidden");
    }
    return () => {
      underlay.removeAttribute("inert");
      underlay.removeAttribute("aria-hidden");
    };
  }, [practiceControlsOpen]);

  useEffect(() => {
    if (!showDrawerTrigger) {
      setPracticeControlsOpen(false);
    }
  }, [showDrawerTrigger]);

  useEffect(() => {
    if (!exportRecoveryNoticeId || exportRecoveryNoticeProjectId !== projectId) {
      setShowExportRecoveryNotice(false);
      return;
    }
    setShowExportRecoveryNotice(true);
    const timeoutId = window.setTimeout(() => setShowExportRecoveryNotice(false), 4000);
    return () => window.clearTimeout(timeoutId);
  }, [exportRecoveryNoticeId, exportRecoveryNoticeProjectId, projectId]);

  if (isIOSRuntime && (projectQuery.isPending || artifactsQuery.isPending)) {
    return <div className="panel" role="status">Loading synced playback...</div>;
  }
  if (isIOSRuntime && (projectQuery.isError || artifactsQuery.isError)) {
    return (
      <div className="panel panel--error" role="alert">
        Could not load synced playback.
        <button
          className="button button--ghost"
          onClick={() => void Promise.all([projectQuery.refetch(), artifactsQuery.refetch()])}
          type="button"
        >
          Retry
        </button>
      </div>
    );
  }
  if (isIOSRuntime && !selectedPlaybackArtifact) {
    return (
      <div className="panel" role="status">
        No registered WAV source or playback proxy is available. Sync WAV playback artifacts from desktop.
      </div>
    );
  }

  return (
    <section
      className={`screen project-screen project-screen--${activeWorkspace}`}
      ref={screenRef}
    >
      <ProjectHeader
        onOpenPracticeControls={showDrawerTrigger ? () => setPracticeControlsOpen(true) : undefined}
      />

      {!mobilePlayback ? (
        <div className="project-workspace-tabs" role="tablist" aria-label="Project workspace">
          {(["project", "playback"] as const).map((workspace) => (
            <button
              key={workspace}
              aria-selected={activeWorkspace === workspace}
              className={`project-workspace-tabs__button${
                activeWorkspace === workspace ? " project-workspace-tabs__button--active" : ""
              }`}
              onClick={() => handleSelectWorkspace(workspace)}
              role="tab"
              type="button"
            >
              {workspace === "project" ? "Project" : "Playback"}
            </button>
          ))}
        </div>
      ) : null}

      {activeWorkspace === "project" ? (
        <ProjectWorkspace />
      ) : (
        <PlaybackWorkspace
          drawerLayout={drawerLayout}
          practiceControlsOpen={drawerLayout && practiceControlsOpen}
          onClosePracticeControls={closePracticeControls}
        />
      )}
      {showExportRecoveryNotice ? (
        <div aria-atomic="true" aria-live="polite" className="project-export-recovery-toast" role="status">
          Saved Export choices were adjusted because this project or device changed.
        </div>
      ) : null}
    </section>
  );
}
