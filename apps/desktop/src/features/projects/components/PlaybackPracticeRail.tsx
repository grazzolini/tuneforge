import {
  forwardRef,
  type KeyboardEvent,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ArrowUpDown,
  AudioLines,
  Drumstick,
  Gauge,
  Layers,
} from "lucide-react";
import {
  LOOP_ALIGNMENT_MODES,
  type LoopAlignmentMode,
} from "../../../lib/timingGrid";
import {
  artifactLabel,
  artifactSummary,
  formatArtifactTimestamp,
} from "../projectViewUtils";
import { TargetKeySelector } from "./TargetKeySelector";
import { VocalStemGroupControls } from "./VocalStemGroupControls";
import { isVocalSubstem } from "../vocalStemGroup";
import { useProjectViewModelContext } from "./useProjectViewModelContext";
import { OutputVolumeControl } from "../../../components/OutputVolumeControl";
import { useAudioOutput } from "../../../lib/audioOutputContext";
import { useMetronome } from "../../tools/metronome-context";
import { OutputRoutingPanel, ProjectOutputRoute, RoutingTabs } from "./OutputRoutingControls";

export type PlaybackPracticeRailHandle = {
  flushPendingTempo: () => void;
};

export const PlaybackPracticeRail = forwardRef<
  PlaybackPracticeRailHandle,
  { variant?: "desktop" | "drawer" }
>(function PlaybackPracticeRail({ variant = "desktop" }, ref) {
  const discoveryNoticeId = `playback-output-discovery-${variant}`;
  const appOutput = useAudioOutput();
  const { errorMessage: metronomeError, followPlayback, isRunning: metronomeRunning,
    setFollowPlaybackEnabled, startMetronome, stopMetronome } = useMetronome();
  const {
    capoKey,
    capoOptionRefs,
    capoSelectionSummary,
    capoSelectorOpen,
    capoSelectorRef,
    capoSemitones,
    capoShiftSummary,
    capoSourceKey,
    enharmonicDisplayMode,
    canUseTempo,
    handleSetPlaybackTempo,
    handleSetLoopAlignmentMode,
    handleResetPlaybackTempo,
    handleResetStemControls,
    handleSelectPrimaryArtifact,
    handleSelectStemArtifact,
    higherCapoPreview,
    higherCapoShiftOptions,
    handleSetPrecountClickCount,
    handleSetPrecountEnabled,
    handleSetPrecountLoopEnabled,
    practiceAvailability,
    informationDensity,
    hasActiveStemControls,
    actions,
    isIOSRuntime,
    isStemPlayback,
    lowerCapoPreview,
    lowerCapoShiftOptions,
    loopAlignmentMode,
    precountClickCount,
    precountDisabledReason,
    precountEnabled,
    precountLoopEnabled,
    precountMaxClickCount,
    precountMinClickCount,
    precountTempoBpm,
    canUsePrecount,
    previewArtifacts,
    selectedArtifactId,
    selectedArtifactTimestamp,
    selectedPlaybackArtifact,
    selectedPrimaryArtifact,
    setCapoSelectorOpen,
    setCapoTransposeSemitones,
    sourceArtifact,
    stageModeLabel,
    stageSummary,
    stageTitle,
    stemControls,
    projectOutputGain,
    projectOutputMuted,
    setProjectOutputGain,
    setProjectOutputMuted,
    setStemGain,
    tempoDisplayBpm,
    tempoMaxBpm,
    tempoMinBpm,
    tempoOriginalBpm,
    tempoPlaybackRate,
    tempoTargetBpm,
    toggleStemControl,
    visibleStemArtifacts,
    coarseVisibleStemArtifacts,
    drumGroup,
    drumMode,
    drumGroupExpanded,
    vocalGroup,
    vocalMode,
    vocalGroupExpanded,
    handleSetDrumMode,
    handleToggleDrumExpanded,
    nativeDesktopRuntime,
  } = useProjectViewModelContext();
  const displayStemArtifacts = coarseVisibleStemArtifacts.flatMap((artifact) =>
    artifact.type === "drums_stem" && drumGroupExpanded && drumGroup
      ? [artifact, ...drumGroup.includedChildren]
      : artifact.id === vocalGroup?.parent.id && vocalGroupExpanded ? [artifact, ...vocalGroup.includedChildren] : [artifact],
  );
  const showHeaderDetails = informationDensity === "detailed";
  const tempoSummary =
    canUseTempo && tempoDisplayBpm !== null && tempoOriginalBpm !== null
      ? tempoTargetBpm === null
        ? `Original ${tempoOriginalBpm.toFixed(1)} BPM`
        : `${tempoTargetBpm.toFixed(0)} BPM (${tempoPlaybackRate.toFixed(3)}x)`
      : "Waiting for tempo analysis";
  const stemEmptyCopy =
    practiceAvailability.stems === "sync"
      ? "Stems are unavailable on this device. Sync desktop-generated stems to practice individual parts."
      : practiceAvailability.stems === "generate"
        ? "Generate stems from Project workspace for source track or selected mix."
        : "Check the source and processing options in Project to generate stems.";
  const loopAlignmentLabel = (mode: LoopAlignmentMode) => {
    if (mode === "beat") return "Beat";
    if (mode === "bar") return "Bar";
    return "Exact";
  };
  const [tempoDraftText, setTempoDraftText] = useState(() =>
    tempoDisplayBpm === null
      ? ""
      : Number.isInteger(tempoDisplayBpm)
        ? tempoDisplayBpm.toFixed(0)
        : tempoDisplayBpm.toFixed(1),
  );
  const tempoCommitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const railRef = useRef<HTMLElement>(null);
  const pointerFocusRef = useRef(false);
  const [routingTab, setRoutingTab] = useState<"stems" | "outputs">("stems");
  const [followError, setFollowError] = useState<string | null>(null);
  const tempoDraftDirty = useRef(false);
  const flushTempoDraftRef = useRef<() => void>(() => undefined);
  const skipNextTempoBlurCommit = useRef(false);

  const clampTempoBpm = (value: number) =>
    Math.max(tempoMinBpm, Math.min(tempoMaxBpm, Math.round(value)));

  const formatTempoDraftText = (value: number | null) =>
    value === null ? "" : Number.isInteger(value) ? value.toFixed(0) : value.toFixed(1);

  useEffect(() => {
    tempoDraftDirty.current = false;
    setTempoDraftText(
      tempoDisplayBpm === null ? "" : formatTempoDraftText(tempoDisplayBpm),
    );
  }, [tempoDisplayBpm]);

  useEffect(() => () => {
    flushTempoDraftRef.current();
  }, []);

  useLayoutEffect(() => {
    const rail = railRef.current;
    return () => {
      if (variant === "desktop" && rail?.contains(document.activeElement)) {
        window.setTimeout(() => {
          document.querySelector<HTMLElement>("[aria-label='Open Practice Controls']")?.focus({ preventScroll: true });
        }, 0);
      }
    };
  }, [variant]);

  const clearTempoCommitTimer = () => {
    if (tempoCommitTimer.current !== null) {
      clearTimeout(tempoCommitTimer.current);
      tempoCommitTimer.current = null;
    }
  };

  const restoreTempoDraft = () => {
    setTempoDraftText(tempoDisplayBpm === null ? "" : formatTempoDraftText(tempoDisplayBpm));
  };

  const commitTempoFromInput = (updateDraft = true) => {
    if (!tempoDraftDirty.current) {
      return;
    }
    const trimmedDraft = tempoDraftText.trim();
    const parsed = Number(trimmedDraft);
    if (!Number.isFinite(parsed) || trimmedDraft === "") {
      clearTempoCommitTimer();
      tempoDraftDirty.current = false;
      if (updateDraft) {
        restoreTempoDraft();
      }
      return;
    }
    clearTempoCommitTimer();
    const target = clampTempoBpm(parsed);
    tempoDraftDirty.current = false;
    if (updateDraft) {
      setTempoDraftText(formatTempoDraftText(target));
    }
    handleSetPlaybackTempo(target);
  };

  const scheduleTempoCommit = (value: number) => {
    const target = clampTempoBpm(value);
    tempoDraftDirty.current = true;
    setTempoDraftText(formatTempoDraftText(target));
    clearTempoCommitTimer();
    tempoCommitTimer.current = setTimeout(() => {
      tempoCommitTimer.current = null;
      tempoDraftDirty.current = false;
      handleSetPlaybackTempo(target);
    }, 250);
  };

  const flushTempoDraft = (updateDraft = true) => {
    commitTempoFromInput(updateDraft);
  };

  flushTempoDraftRef.current = () => flushTempoDraft(false);
  useImperativeHandle(ref, () => ({
    flushPendingTempo: flushTempoDraft,
  }));

  const handleTempoInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commitTempoFromInput();
      event.currentTarget.blur();
    }
    if (event.key === "Escape") {
      if (variant === "drawer") {
        return;
      }
      event.preventDefault();
      clearTempoCommitTimer();
      tempoDraftDirty.current = false;
      restoreTempoDraft();
      skipNextTempoBlurCommit.current = true;
      event.currentTarget.blur();
    }
  };

  const trimmedDraftTempoText = tempoDraftText.trim();
  const draftTempoValue = Number(trimmedDraftTempoText);
  const tempoDraftNumeric = trimmedDraftTempoText !== "" && Number.isFinite(draftTempoValue)
    ? draftTempoValue
    : tempoDisplayBpm ?? tempoMinBpm;
  const canDecreaseTempo = canUseTempo && tempoDraftNumeric > tempoMinBpm;
  const canIncreaseTempo = canUseTempo && tempoDraftNumeric < tempoMaxBpm;

  const handleTempoReset = () => {
    clearTempoCommitTimer();
    tempoDraftDirty.current = false;
    handleResetPlaybackTempo();
    setTempoDraftText(formatTempoDraftText(tempoOriginalBpm ?? tempoDisplayBpm ?? null));
  };

  return (
    <aside
      className={`panel playback-practice-rail playback-practice-rail--${variant}`}
      aria-label={variant === "desktop" ? "Practice Controls" : undefined}
      data-practice-controls-variant={variant}
      tabIndex={-1}
      ref={railRef}
      onPointerDownCapture={() => { pointerFocusRef.current = true; }}
      onKeyDownCapture={() => { pointerFocusRef.current = false; }}
      onPointerLeave={(event) => {
        if (event.pointerType === "touch") return;
        if (pointerFocusRef.current && railRef.current?.contains(document.activeElement)) {
          (document.activeElement as HTMLElement).blur();
        }
      }}
      onBlur={(event) => {
        const nextTarget = event.relatedTarget;
        if (!(nextTarget instanceof Node) || !event.currentTarget.contains(nextTarget)) {
          flushTempoDraft();
        }
      }}
    >
      <div
        aria-label="Playback rail shortcuts"
        className="playback-practice-rail__focus-icons"
        tabIndex={0}
      >
        {!isIOSRuntime ? <span title="Transpose / Capo">
          <ArrowUpDown aria-hidden="true" />
        </span> : null}
        {!isIOSRuntime ? <span title="Pre-count">
          <Drumstick aria-hidden="true" />
        </span> : null}
        {!isIOSRuntime ? <span title="Tempo">
          <Gauge aria-hidden="true" />
        </span> : null}
        <span title="Source and Mixes">
          <Layers aria-hidden="true" />
        </span>
        <span title="Stem Practice">
          <AudioLines aria-hidden="true" />
        </span>
      </div>
      <div className="playback-practice-rail__content">
      {variant === "drawer" && actions.appBar ? (
        <section className="playback-picker-group playback-levels">
          <OutputVolumeControl
            gain={projectOutputGain}
            label="Project volume"
            muted={projectOutputMuted}
            onGainChange={setProjectOutputGain}
            onMutedChange={setProjectOutputMuted}
          />
        </section>
      ) : null}
      <div className="playback-practice-rail__header">
        <p className="metric-label">Playback</p>
        <h2>{stageTitle}</h2>
        {showHeaderDetails ? <p className="artifact-meta">{stageSummary}</p> : null}
        {showHeaderDetails ? (
          <div className="playback-workspace__summary-meta playback-workspace__summary-meta--inline">
            <span>{stageModeLabel}</span>
            {selectedArtifactTimestamp ? <span>{selectedArtifactTimestamp}</span> : null}
            {selectedPlaybackArtifact ? (
              <span>
                {artifactSummary(selectedPlaybackArtifact) ||
                  formatArtifactTimestamp(selectedPlaybackArtifact.created_at)}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      {!isIOSRuntime ? <>
      <section className="playback-capo-control">
        <TargetKeySelector
          currentKey={capoKey}
          currentMeta={capoSelectionSummary}
          enharmonicDisplayMode={enharmonicDisplayMode}
          headingLabel="Transpose / Capo"
          higherButtonLabel="Raise capo shift"
          higherPreview={higherCapoPreview}
          higherTargetShiftOptions={higherCapoShiftOptions}
          isOpen={capoSelectorOpen}
          listboxLabel="Capo shift options"
          lowerButtonLabel="Lower capo shift"
          lowerPreview={lowerCapoPreview}
          lowerTargetShiftOptions={lowerCapoShiftOptions}
          optionRefs={capoOptionRefs}
          selectorLabel="Capo Shift"
          selectorRef={capoSelectorRef}
          setIsOpen={setCapoSelectorOpen}
          setSemitones={setCapoTransposeSemitones}
          showCompactControls
          sourceKey={capoSourceKey}
          value={capoSemitones}
        />
        <p className="artifact-meta playback-capo-control__summary">{capoShiftSummary}</p>
      </section>

      <section
        className={`playback-precount-control${
          canUsePrecount ? "" : " playback-precount-control--disabled"
        }`}
        aria-labelledby="playback-precount-heading"
      >
        <div className="playback-precount-control__header">
          <div>
            <p className="metric-label">Pre-count</p>
            <h3 id="playback-precount-heading">Count-in</h3>
          </div>
          <label className="playback-precount-control__toggle">
            <input
              aria-label="Enable pre-count"
              checked={precountEnabled}
              disabled={!canUsePrecount}
              onChange={(event) => handleSetPrecountEnabled(event.target.checked)}
              type="checkbox"
            />
            <span>{precountEnabled ? "On" : "Off"}</span>
          </label>
        </div>
        <label className="playback-precount-control__toggle">
          <input
            aria-label="Enable loop pre-count"
            checked={precountLoopEnabled}
            disabled={!canUsePrecount}
            onChange={(event) => handleSetPrecountLoopEnabled(event.target.checked)}
            type="checkbox"
          />
          <span>{precountLoopEnabled ? "Loop on" : "Loop off"}</span>
        </label>
        <div className="playback-precount-control__stepper" role="group" aria-label="Pre-count clicks">
          <button
            aria-label="Decrease pre-count clicks"
            disabled={!canUsePrecount || precountClickCount <= precountMinClickCount}
            onClick={() => handleSetPrecountClickCount(precountClickCount - 1)}
            type="button"
          >
            -
          </button>
          <strong aria-live="polite">{precountClickCount}</strong>
          <button
            aria-label="Increase pre-count clicks"
            disabled={!canUsePrecount || precountClickCount >= precountMaxClickCount}
            onClick={() => handleSetPrecountClickCount(precountClickCount + 1)}
            type="button"
          >
            +
          </button>
        </div>
        <p className="artifact-meta playback-precount-control__summary">
          {canUsePrecount && precountTempoBpm !== null
            ? `${precountClickCount} clicks at ${precountTempoBpm.toFixed(1)} BPM`
            : precountDisabledReason}
        </p>
        <OutputVolumeControl
          gain={appOutput.countInOutputGain}
          label="Count-in volume"
          muted={appOutput.countInOutputMuted}
          onGainChange={appOutput.setCountInOutputGain}
          onMutedChange={appOutput.setCountInOutputMuted}
          showLabel={false}
        />
      </section>

      <section className="playback-loop-alignment-control" aria-labelledby="playback-loop-alignment-heading">
        <div>
          <p className="metric-label">Loop</p>
          <h3 id="playback-loop-alignment-heading">Alignment</h3>
        </div>
        <div className="playback-loop-alignment-control__segments" role="group" aria-label="Loop alignment">
          {LOOP_ALIGNMENT_MODES.map((mode) => (
            <button
              aria-pressed={loopAlignmentMode === mode}
              className="button button--ghost button--small"
              key={mode}
              onClick={() => handleSetLoopAlignmentMode(mode)}
              type="button"
            >
              {loopAlignmentLabel(mode)}
            </button>
          ))}
        </div>
      </section>

      <section
        className={`playback-tempo-control${
          canUseTempo ? "" : " playback-tempo-control--disabled"
        }`}
        aria-labelledby="playback-tempo-heading"
      >
        <div className="playback-tempo-control__header">
          <div>
            <p className="metric-label">Tempo</p>
            <h3 id="playback-tempo-heading">Playback BPM</h3>
          </div>
          <button
            className="button button--ghost button--small"
            disabled={!canUseTempo || tempoTargetBpm === null}
            onClick={handleTempoReset}
            type="button"
          >
            Reset
          </button>
        </div>
        <div className="playback-tempo-control__stepper" role="group" aria-label="Playback tempo BPM">
          <button
            aria-label="Decrease playback tempo"
            disabled={!canDecreaseTempo}
            onClick={() => scheduleTempoCommit(tempoDraftNumeric - 1)}
            type="button"
          >
            -
          </button>
          <label aria-label="Playback BPM input" className="playback-tempo-control__input-wrap">
            <input
              aria-live="polite"
              aria-label="Playback BPM"
              className="playback-tempo-control__input"
              disabled={!canUseTempo || tempoDisplayBpm === null}
              max={tempoMaxBpm}
              min={tempoMinBpm}
              onBlur={() => {
                if (skipNextTempoBlurCommit.current) {
                  skipNextTempoBlurCommit.current = false;
                  return;
                }
                commitTempoFromInput();
              }}
              onChange={(event) => {
                clearTempoCommitTimer();
                tempoDraftDirty.current = true;
                setTempoDraftText(event.target.value);
              }}
              onKeyDown={handleTempoInputKeyDown}
              step={1}
              type="number"
              value={tempoDraftText}
            />
            <span>BPM</span>
          </label>
          <button
            aria-label="Increase playback tempo"
            disabled={!canIncreaseTempo}
            onClick={() => scheduleTempoCommit(tempoDraftNumeric + 1)}
            type="button"
          >
            +
          </button>
        </div>
        <p className="artifact-meta playback-tempo-control__summary">{tempoSummary}</p>
      </section>
      </> : null}

      <section className="playback-picker-group playback-picker-group--compact">
        <div className="playback-picker-group__header">
          <div>
            <p className="metric-label">Source and Mixes</p>
            <h3>Base</h3>
          </div>
        </div>
        <div className="artifact-selector" role="group" aria-label="Playback source and mix list">
          {sourceArtifact ? (
            <button
              className={`artifact-pill${
                selectedPrimaryArtifact?.id === sourceArtifact.id ? " artifact-pill--active" : ""
              }`}
              onClick={() => handleSelectPrimaryArtifact(sourceArtifact)}
              type="button"
            >
              <span className="artifact-pill__title">Source Track</span>
              <span className="artifact-pill__meta">{artifactSummary(sourceArtifact)}</span>
            </button>
          ) : null}
          <ProjectOutputRoute noticeId={discoveryNoticeId} />
          {previewArtifacts.map((artifact) => (
            <button
              key={artifact.id}
              className={`artifact-pill${
                selectedPrimaryArtifact?.id === artifact.id ? " artifact-pill--active" : ""
              }`}
              onClick={() => handleSelectPrimaryArtifact(artifact)}
              type="button"
            >
              <span className="artifact-pill__title">{artifactLabel(artifact)}</span>
              <span className="artifact-pill__meta">
                {artifactSummary(artifact) || formatArtifactTimestamp(artifact.created_at)}
              </span>
            </button>
          ))}
        </div>
      </section>

      <RoutingTabs active={routingTab} label="Playback routes and stems" onChange={setRoutingTab} />
      {routingTab === "stems" ? <section className="playback-picker-group playback-picker-group--compact playback-picker-group--stems">
        <div className="playback-picker-group__header">
          <div>
            <p className="metric-label">Stem Practice</p>
            <h3>Stems</h3>
          </div>
        </div>

        {visibleStemArtifacts.length ? (
          <>
            <div className="button-row">
              <button
                aria-pressed={!isStemPlayback}
                className={`chip${!isStemPlayback ? " chip--active" : ""}`}
                disabled={!selectedPrimaryArtifact}
                onClick={() => {
                  if (selectedPrimaryArtifact) {
                    handleSelectPrimaryArtifact(selectedPrimaryArtifact);
                  }
                }}
                type="button"
              >
                Full Mix
              </button>
              <button
                aria-label="Reset stem mute and solo"
                className="chip"
                disabled={!hasActiveStemControls}
                onClick={handleResetStemControls}
                type="button"
              >
                Reset
              </button>
            </div>

            <div className="playback-stem-grid playback-stem-grid--compact" role="group" aria-label="Playback stem list">
              {displayStemArtifacts.map((artifact) => {
                const state = stemControls[artifact.id] ?? { muted: false, solo: false, gain: 1 };
                const vocalChild = isVocalSubstem(artifact);
                const childDisabled = Boolean(artifact.metadata?.parent_artifact_id && (vocalChild ? vocalMode : drumMode) !== "split");
                return (
                  <div className={`playback-stem-card${artifact.metadata?.parent_artifact_id ? " playback-stem-card--child" : ""}`} key={artifact.id}
                    aria-disabled={childDisabled || undefined}
                    title={childDisabled ? "Select Split to control these parts." : undefined}>
                    <button
                      className={`artifact-pill${
                        selectedArtifactId === artifact.id ? " artifact-pill--active" : ""
                      }`}
                      onClick={() => void handleSelectStemArtifact(artifact)}
                      disabled={childDisabled}
                      type="button"
                    >
                      <span className="artifact-pill__title">{artifactLabel(artifact)}</span>
                      <span className="artifact-pill__meta">Live</span>
                    </button>
                    <div className="playback-stem-card__controls">
                      <button
                        className={`chip${state.muted ? " chip--active" : ""}`}
                        aria-label={`Mute ${artifactLabel(artifact)}`}
                        aria-pressed={state.muted}
                        disabled={childDisabled}
                        onClick={() => toggleStemControl(artifact, "muted")}
                        type="button"
                      >
                        M
                      </button>
                      <button
                        className={`chip${state.solo ? " chip--active" : ""}`}
                        aria-label={`Solo ${artifactLabel(artifact)}`}
                        aria-pressed={state.solo}
                        disabled={childDisabled}
                        onClick={() => toggleStemControl(artifact, "solo")}
                        type="button"
                      >
                        S
                      </button>
                      {!vocalChild ? <OutputVolumeControl
                        disabled={childDisabled}
                        gain={state.gain ?? 1}
                        label={`${artifactLabel(artifact)} volume`}
                        muted={state.muted}
                        onGainChange={(gain) => setStemGain(artifact.id, gain)}
                        onInteractionStart={() => {
                          if (selectedArtifactId !== artifact.id) {
                            void handleSelectStemArtifact(artifact);
                          }
                        }}
                        showLabel={false}
                      /> : null}
                    </div>
                    {artifact.id === vocalGroup?.parent.id ? <VocalStemGroupControls playback /> : null}
                    {artifact.type === "drums_stem" && drumGroup ? (
                      <div className="stem-group__details">
                        <div className="stem-group__actions">
                          {drumGroup.children.length ? <button aria-expanded={drumGroupExpanded}
                            className="button button--ghost button--small"
                            onClick={handleToggleDrumExpanded} type="button">
                            {drumGroupExpanded ? "Hide Parts" : "Show Parts"}
                          </button> : null}
                          <div className="button-row" role="group" aria-label="Drums playback mode">
                            <button aria-pressed={drumMode === "original"} className={`chip${drumMode === "original" ? " chip--active" : ""}`}
                              onClick={() => handleSetDrumMode("original", true)} type="button">Original</button>
                            <button aria-pressed={drumMode === "split"} className={`chip${drumMode === "split" ? " chip--active" : ""}`}
                              disabled={!nativeDesktopRuntime || !drumGroup.splitAvailable}
                              onClick={() => handleSetDrumMode("split", true)} type="button">Split</button>
                          </div>
                        </div>
                        {drumGroup.children.length ? (
                          <span className="artifact-meta">{drumGroup.includedChildren.length} of 4 parts</span>
                        ) : null}
                        {drumGroup.recoveryNeeded ? (
                          <p className="artifact-meta">Refinement unavailable; check files or rebuild.</p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <p className="artifact-meta">{stemEmptyCopy}</p>
        )}
      </section> : <OutputRoutingPanel stemArtifacts={displayStemArtifacts} noticeId={discoveryNoticeId} />}
      <section className="playback-picker-group playback-global-level">
        <div className="button-row">
          <label className="playback-metronome-follow">
            <input
              aria-label="Metronome Follow"
              checked={followPlayback}
              onChange={(event) => {
                setFollowError(null);
                void setFollowPlaybackEnabled(event.target.checked).catch(() => {
                  setFollowError("Metronome Follow could not be changed. Try again.");
                });
              }}
              type="checkbox"
            />
            <span>Metronome Follow</span>
          </label>
          <button
            aria-label={metronomeRunning ? "Stop metronome" : "Start metronome"}
            className="button button--ghost button--small"
            onClick={() => {
              if (metronomeRunning) stopMetronome();
              else void startMetronome();
            }}
            type="button"
          >
            {metronomeRunning ? "Stop" : "Start"}
          </button>
        </div>
        {metronomeError ? <p className="field-error" role="alert">{metronomeError}</p> : null}
        {followError ? <p className="field-error" role="alert">{followError}</p> : null}
        <OutputVolumeControl
          gain={appOutput.metronomeOutputGain}
          label="Metronome volume"
          muted={appOutput.metronomeOutputMuted}
          onGainChange={appOutput.setMetronomeOutputGain}
          onMutedChange={appOutput.setMetronomeOutputMuted}
          resetGain={0.8}
        />
      </section>
      <section className="playback-picker-group playback-global-level">
        <OutputVolumeControl
          gain={appOutput.appOutputGain}
          label="App volume"
          muted={appOutput.appOutputMuted}
          onGainChange={appOutput.setAppOutputGain}
          onMutedChange={appOutput.setAppOutputMuted}
        />
        {appOutput.outputSaveError ? (
          <p className="field-error" role="alert">{appOutput.outputSaveError}</p>
        ) : null}
      </section>
      </div>
    </aside>
  );
});
