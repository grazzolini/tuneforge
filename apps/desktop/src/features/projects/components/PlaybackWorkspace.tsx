import { PlaybackPracticeRail } from "./PlaybackPracticeRail";
import { PlaybackPracticeControlsDrawer } from "./PlaybackPracticeControlsDrawer";
import { PlaybackPracticeSurface } from "./PlaybackPracticeSurface";
import { PlaybackTransport } from "./PlaybackTransport";
import { useProjectViewModelContext } from "./useProjectViewModelContext";

export function PlaybackWorkspace({
  drawerLayout,
  onClosePracticeControls,
  practiceControlsOpen,
}: {
  drawerLayout: boolean;
  onClosePracticeControls: () => void;
  practiceControlsOpen: boolean;
}) {
  const {
    handleSeek,
    handleSeekTo,
    handleResetPlaybackTempo,
    handleTogglePlaybackLoop,
    actions,
    isPlaying,
    loopRange,
    loopStatusMessage,
    playbackDurationSeconds,
    playbackTransportRef,
    playbackTimeSeconds,
    projectOutputGain,
    projectOutputMuted,
    projectOutputSaveError,
    pendingLoopStartSeconds,
    projectQuery,
    seekAnimationRevision,
    stopPlayback,
    setProjectOutputGain,
    setProjectOutputMuted,
    tempoDisplayBpm,
    tempoTargetBpm,
    togglePlayback,
  } = useProjectViewModelContext();
  const maxSeconds = playbackDurationSeconds || projectQuery.data?.duration_seconds || 0;

  return (
    <div className={`playback-workspace playback-workspace--practice${isPlaying ? " playback-workspace--focus" : ""}`}>
      {!drawerLayout ? <PlaybackPracticeRail /> : null}
      {actions.practiceTimeline ? <PlaybackPracticeSurface /> : null}
      <div className="panel playback-transport-dock" ref={playbackTransportRef}>
        <PlaybackTransport
          compact
          mobile={actions.appBar && drawerLayout}
          isPlaying={isPlaying}
          loopRange={loopRange}
          loopStatusMessage={loopStatusMessage}
          maxSeconds={maxSeconds}
          pendingLoopStartSeconds={pendingLoopStartSeconds}
          playbackTimeSeconds={playbackTimeSeconds}
          seekAnimationRevision={seekAnimationRevision}
          tempoDisplayBpm={tempoDisplayBpm}
          tempoTargetBpm={tempoTargetBpm}
          projectOutputGain={projectOutputGain}
          projectOutputMuted={projectOutputMuted}
          onSeek={handleSeek}
          onSeekTo={handleSeekTo}
          onResetTempo={handleResetPlaybackTempo}
          onStop={stopPlayback}
          onToggleLoop={handleTogglePlaybackLoop}
          onTogglePlayback={togglePlayback}
          onProjectOutputGainChange={setProjectOutputGain}
          onProjectOutputMutedChange={setProjectOutputMuted}
        />
        {projectOutputSaveError ? <p className="field-error" role="alert">{projectOutputSaveError}</p> : null}
      </div>
      <PlaybackPracticeControlsDrawer
        open={practiceControlsOpen}
        onDismiss={onClosePracticeControls}
      />
    </div>
  );
}
