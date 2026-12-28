import { useEffect, useId, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, getRuntimePlatform } from "./lib/api";
import { Activity, Library, Music2, Settings, Wrench } from "lucide-react";
import { Link, NavLink, Route, Routes, matchPath, useLocation } from "react-router-dom";
import { ActivityView } from "./features/activity/ActivityView";
import { LibraryView } from "./features/projects/LibraryView";
import { ProjectView } from "./features/projects/ProjectView";
import { usePlayback } from "./features/projects/playback-context";
import { PlaybackProvider } from "./features/projects/playback";
import { SettingsView } from "./features/settings/SettingsView";
import { ThemeStudioView } from "./features/settings/ThemeStudioView";
import { ChordDictionaryFollowArmProvider } from "./features/tools/chordDictionaryFollowArm";
import { MetronomeProvider } from "./features/tools/metronome";
import { ToolsView } from "./features/tools/ToolsView";
import { PreferencesProvider } from "./lib/preferences";
import { AudioOutputProvider } from "./lib/AudioOutputProvider";
import { useAudioOutput } from "./lib/audioOutputContext";
import { OutputVolumeControl } from "./components/OutputVolumeControl";
import { usePackageIdentity } from "./lib/packageIdentity";
import { ThemeProvider } from "./lib/theme";
import { JobLifecycleProvider } from "./features/projects/hooks/useActiveJobPolling";

function MiniMetallicGlyphDefs({ gradientId }: { gradientId: string }) {
  return (
    <defs>
      <linearGradient id={gradientId} x1="8%" y1="8%" x2="92%" y2="92%">
        <stop offset="0%" stopColor="#FFFBEB" />
        <stop offset="20%" stopColor="#F8FAFC" />
        <stop offset="48%" stopColor="#CBD5E1" />
        <stop offset="76%" stopColor="#64748B" />
        <stop offset="100%" stopColor="#F8FAFC" />
      </linearGradient>
    </defs>
  );
}

function MiniPlayPauseGlyph({ isPlaying }: { isPlaying: boolean }) {
  const gradientId = useId();
  const fill = `url(#${gradientId})`;

  return (
    <svg
      aria-hidden="true"
      className="background-playback__icon background-playback__icon--playpause"
      focusable="false"
      viewBox="0 0 40 40"
    >
      <MiniMetallicGlyphDefs gradientId={gradientId} />
      {isPlaying ? (
        <>
          <rect
            fill={fill}
            height="17"
            rx="2.4"
            stroke="currentColor"
            strokeWidth="1.8"
            width="5.8"
            x="11.45"
            y="11.5"
          />
          <rect
            fill={fill}
            height="17"
            rx="2.4"
            stroke="currentColor"
            strokeWidth="1.8"
            width="5.8"
            x="22.75"
            y="11.5"
          />
        </>
      ) : (
        <path
          d="M13.2 10.2L28.9 20L13.2 29.8Z"
          fill={fill}
          stroke="currentColor"
          strokeLinejoin="round"
          strokeWidth="1.8"
        />
      )}
    </svg>
  );
}

function MiniStopGlyph() {
  const gradientId = useId();
  const fill = `url(#${gradientId})`;

  return (
    <svg
      aria-hidden="true"
      className="background-playback__icon background-playback__icon--stop"
      focusable="false"
      viewBox="0 0 40 40"
    >
      <MiniMetallicGlyphDefs gradientId={gradientId} />
      <rect
        fill={fill}
        height="14.5"
        rx="4"
        stroke="currentColor"
        strokeWidth="1.8"
        width="14.5"
        x="12.75"
        y="12.75"
      />
    </svg>
  );
}

function BackgroundPlaybackCard() {
  const location = useLocation();
  const {
    dismissSession,
    isPlaying,
    projectOutputSaveError,
    session,
    setProjectOutputGain,
    setProjectOutputMuted,
    togglePlayback,
  } = usePlayback();
  const routeProjectId =
    matchPath("/projects/:projectId", location.pathname)?.params.projectId ?? null;

  if (!session || routeProjectId === session.projectId) {
    return null;
  }

  return (
    <div className="background-playback">
      <Link
        aria-label={`Open ${session.projectName} project`}
        className="background-playback__resume"
        to={`/projects/${session.projectId}`}
      >
        <span className="metric-label">Background Playback</span>
        <strong>{session.projectName}</strong>
        <p className="artifact-meta">{session.stageTitle}</p>
      </Link>
      <OutputVolumeControl
        gain={session.projectOutputGain}
        label="Project volume"
        muted={session.projectOutputMuted}
        onGainChange={setProjectOutputGain}
        onMutedChange={setProjectOutputMuted}
      />
      {projectOutputSaveError ? <p className="field-error" role="alert">{projectOutputSaveError}</p> : null}
      <div className="background-playback__controls">
        <button
          aria-label={isPlaying ? "Pause background playback" : "Play background playback"}
          className="background-playback__control"
          type="button"
          onClick={() => void togglePlayback()}
        >
          <MiniPlayPauseGlyph isPlaying={isPlaying} />
        </button>
        <button
          aria-label="Stop background playback"
          className="background-playback__control"
          type="button"
          onClick={dismissSession}
        >
          <MiniStopGlyph />
        </button>
      </div>
    </div>
  );
}

function AppChrome() {
  const packageIdentity = usePackageIdentity();
  const testVisuals = packageIdentity?.isTestPackage || (import.meta.env.DEV && import.meta.env.VITE_TUNEFORGE_DEV_TEST_VISUALS === "1");
  const location = useLocation();
  const { dismissSession, session } = usePlayback();
  const routeProjectId =
    matchPath("/projects/:projectId", location.pathname)?.params.projectId ?? null;
  const compactChrome = Boolean(routeProjectId);
  const appOutput = useAudioOutput();

  useEffect(() => {
    if (!routeProjectId || !session || routeProjectId === session.projectId) {
      return;
    }

    dismissSession();
  }, [dismissSession, routeProjectId, session]);

  return (
    <div className={`app-shell${compactChrome ? " app-shell--compact" : ""}`}>
      <aside className="sidebar">
        <Link
          aria-label="TuneForge library"
          aria-describedby={testVisuals ? "test-build-description" : undefined}
          className="brand"
          title={testVisuals ? "TuneForge Test" : "TuneForge"}
          to="/"
        >
          <span className="brand__mark" aria-hidden="true">
            <Music2 className="brand__icon" />
            {testVisuals && <span className="brand__test-tab">TEST</span>}
          </span>
          {testVisuals && <span className="sr-only" id="test-build-description">Test build</span>}
          <span className="brand__copy">
            <span className="brand__eyebrow">TuneForge</span>
            <strong>Local Practice Rig</strong>
          </span>
        </Link>
        <BackgroundPlaybackCard />
        <nav className="nav">
          <NavLink
            aria-label="Library"
            className={({ isActive }) => (isActive ? "active" : undefined)}
            title="Library"
            to="/"
            end
          >
            <Library aria-hidden="true" className="nav__icon" />
            <span className="nav__label">Library</span>
          </NavLink>
          <NavLink
            aria-label="Tools"
            className={({ isActive }) => (isActive ? "active" : undefined)}
            title="Tools"
            to="/tools"
          >
            <Wrench aria-hidden="true" className="nav__icon" />
            <span className="nav__label">Tools</span>
          </NavLink>
          <NavLink
            aria-label="Activity"
            className={({ isActive }) => (isActive ? "active" : undefined)}
            title="Activity"
            to="/activity"
          >
            <Activity aria-hidden="true" className="nav__icon" />
            <span className="nav__label">Activity</span>
          </NavLink>
          <NavLink
            aria-label="Settings"
            className={({ isActive }) => (isActive ? "active" : undefined)}
            title="Settings"
            to="/settings"
          >
            <Settings aria-hidden="true" className="nav__icon" />
            <span className="nav__label">Settings</span>
          </NavLink>
        </nav>
        <div className="sidebar__app-output">
          <div className="sidebar__app-output-full">
            <OutputVolumeControl
              gain={appOutput.appOutputGain}
              label="App volume"
              muted={appOutput.appOutputMuted}
              onGainChange={appOutput.setAppOutputGain}
              onMutedChange={appOutput.setAppOutputMuted}
              showLabel={!compactChrome}
            />
            {appOutput.outputSaveError ? (
              <p className="field-error" role="alert">{appOutput.outputSaveError}</p>
            ) : null}
          </div>
          <div className="sidebar__app-output-narrow">
            <OutputVolumeControl
              gain={appOutput.appOutputGain}
              label="App volume"
              muted={appOutput.appOutputMuted}
              onGainChange={appOutput.setAppOutputGain}
              onMutedChange={appOutput.setAppOutputMuted}
              showLabel={false}
            />
            <details>
              <summary aria-label="Open app volume">{Math.round(appOutput.appOutputGain * 100)}%</summary>
              <div className="sidebar__app-output-popover">
                <OutputVolumeControl
                  gain={appOutput.appOutputGain}
                  label="App volume"
                  muted={appOutput.appOutputMuted}
                  onGainChange={appOutput.setAppOutputGain}
                  showLabel={false}
                />
                {appOutput.outputSaveError ? (
                  <p className="field-error" role="alert">{appOutput.outputSaveError}</p>
                ) : null}
              </div>
            </details>
          </div>
        </div>
      </aside>
      <main className="main-content">
        <Routes>
          <Route path="/" element={<LibraryView />} />
          <Route path="/projects/:projectId" element={<ProjectView />} />
          <Route path="/tools" element={<ToolsView />} />
          <Route path="/activity" element={<ActivityView />} />
          <Route path="/settings" element={<SettingsView />} />
          <Route path="/settings/theme-studio" element={<ThemeStudioView />} />
          <Route path="/settings/theme-preview" element={<ThemeStudioView />} />
        </Routes>
      </main>
    </div>
  );
}

export default function App() {
  const { data: mobile } = useQuery({
    queryKey: ["runtime", "mobile-capabilities"], queryFn: api.getMobileCapabilities, staleTime: Infinity,
  });
  const desktop = getRuntimePlatform() == null && mobile == null;
  const { data: beats } = useQuery({
    queryKey: ["beat-backends"], queryFn: api.listBeatBackends, enabled: desktop, staleTime: Infinity,
  });
  const { data: chords } = useQuery({
    queryKey: ["chord-backends"], queryFn: api.listChordBackends, enabled: desktop, staleTime: Infinity,
  });
  const { data: stems } = useQuery({
    queryKey: ["stem-models"], queryFn: api.listStemModels, enabled: desktop, staleTime: Infinity,
  });
  const reports = useMemo(() => ({ mobile, beats, chords, stems }), [mobile, beats, chords, stems]);
  return (
    <JobLifecycleProvider><ThemeProvider>
      <PreferencesProvider reports={reports}>
        <AudioOutputProvider>
          <PlaybackProvider>
            <MetronomeProvider>
              <ChordDictionaryFollowArmProvider>
                <AppChrome />
              </ChordDictionaryFollowArmProvider>
            </MetronomeProvider>
          </PlaybackProvider>
        </AudioOutputProvider>
      </PreferencesProvider>
    </ThemeProvider></JobLifecycleProvider>
  );
}
