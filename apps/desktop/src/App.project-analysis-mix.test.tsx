import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LyricsResponse } from "./lib/api";
import { processingSupport } from "./lib/capabilities";
import { DEFAULT_ANALYSIS_PREFERENCES } from "./lib/preferences";
import { resolveBeatBackendActionSelection } from "./features/projects/hooks/useBeatBackendActionSelection";
import {
  resetAppTestHarness,
  findAudioByArtifactId,
  getAllByAriaKeyLabel,
  getByAriaKeyLabel,
  getMockAudioContexts,
  markAudioReady,
  mockAnalyzeProject,
  mockConfirm,
  mockAcceptTabImport,
  mockCreateSections,
  mockGetRuntimePlatform,
  mockCreateChords,
  mockCreateLyrics,
  mockCreatePreview,
  mockCreateStems,
  mockCreateTabImport,
  mockDeleteProject,
  mockCreateExport,
  mockGetLyrics,
  mockListBeatBackends,
  mockListSections,
  mockUpdateLyrics,
  mockUpdateProject,
  renderApp,
  setBeatBackends,
  setChordBackends,
  setProjectAnalysis,
  setProjectChords,
  setProjectLyrics,
  setProjects,
  setProjectArtifacts,
  setJobs,
} from "./test/appTestHarness";

describe("Desktop app project analysis mix", () => {
  beforeEach(resetAppTestHarness);

  it("forces Built-in only when Beat This was intentionally excluded from the package", () => {
    const saved = { ...DEFAULT_ANALYSIS_PREFERENCES, defaultBeatAnalysisBackend: "beat-this" as const };
    const beats = {
      recommended_backend: "built-in",
      backends: ["built-in", "beat-this"].map((id) => ({
        id, label: id, description: id, experimental: false, desktopOnly: false,
        availability: id === "built-in" ? "available" : "unavailable", available: id === "built-in",
      })),
    };
    for (const beatThisIncluded of [false, true]) {
      const { beat_backend } = resolveBeatBackendActionSelection(saved.defaultBeatAnalysisBackend, {
        androidRuntime: false, beatThisIncluded, beatBackendResolved: true,
      });
      expect(beat_backend).toBe(beatThisIncluded ? "beat-this" : "built-in");
      const selected = { ...saved, defaultBeatAnalysisBackend: beat_backend ?? saved.defaultBeatAnalysisBackend };
      expect(processingSupport({ beats }, selected).analyze).toBe(!beatThisIncluded);
    }
    expect(resolveBeatBackendActionSelection("beat-this", {
      androidRuntime: false, beatThisIncluded: false, beatBackendResolved: false,
    })).toEqual({ beat_backend: "built-in" });
  });

  it.each(["built-in", "beat-this"] as const)(
    "preserves the explicit %s analysis choice on Android",
    (backend) => {
      expect(resolveBeatBackendActionSelection(backend, {
        androidRuntime: true,
        beatThisIncluded: false,
        beatBackendResolved: true,
      })).toEqual({ beat_backend: backend });
    },
  );

  async function openPlaybackWorkspace(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("tab", { name: "Playback" }));
  }

  async function openProjectPanel(
    user: ReturnType<typeof userEvent.setup>,
    name: "Studio" | "Analysis" | "Export",
  ) {
    const tab = screen.getByRole("tab", { name });
    if (tab.getAttribute("aria-selected") !== "true") {
      await user.click(tab);
    }
  }

  async function openStudioPanel(user: ReturnType<typeof userEvent.setup>) {
    await openProjectPanel(user, "Studio");
  }

  async function openAnalysisPanel(user: ReturnType<typeof userEvent.setup>) {
    await openProjectPanel(user, "Analysis");
  }

  async function switchToLyricsOnly(user: ReturnType<typeof userEvent.setup>) {
    const lyricsToggle = screen.getByRole("button", { name: "Lyrics" });
    const chordsToggle = screen.getByRole("button", { name: "Chords" });
    const lyricsPressed = lyricsToggle.getAttribute("aria-pressed") === "true";
    const chordsPressed = chordsToggle.getAttribute("aria-pressed") === "true";
    if (!lyricsPressed && chordsPressed) {
      await user.click(lyricsToggle);
      await user.click(chordsToggle);
      return;
    }
    if (lyricsPressed && chordsPressed) {
      await user.click(chordsToggle);
    }
  }

  async function switchToChordsOnly(user: ReturnType<typeof userEvent.setup>) {
    const lyricsToggle = screen.getByRole("button", { name: "Lyrics" });
    const chordsToggle = screen.getByRole("button", { name: "Chords" });
    const lyricsPressed = lyricsToggle.getAttribute("aria-pressed") === "true";
    const chordsPressed = chordsToggle.getAttribute("aria-pressed") === "true";
    if (lyricsPressed && !chordsPressed) {
      await user.click(chordsToggle);
      await user.click(lyricsToggle);
      return;
    }
    if (lyricsPressed && chordsPressed) {
      await user.click(lyricsToggle);
    }
  }

  async function ensureInspectorVisible(user: ReturnType<typeof userEvent.setup>) {
    const showInspectorButton = screen.queryByRole("button", { name: "Show Inspector" });
    if (showInspectorButton) {
      await user.click(showInspectorButton);
    }
  }

  function setTimingGridAnalysis(source = "detected") {
    setProjectAnalysis("proj_123", {
      project_id: "proj_123",
      estimated_key: "G major",
      key_confidence: 0.82,
      estimated_reference_hz: 440,
      tuning_offset_cents: 0,
      tempo_bpm: 121.48,
      timing: {
        beats_per_bar: 4,
        meter: "4/4",
        source,
        downbeat_source: "source_stems",
        downbeat_confidence: 0.86,
        meter_confidence: 0.91,
        beats: [
          { index: 0, seconds: 0, bar_index: 0, beat_in_bar: 1 },
          { index: 1, seconds: 0.5, bar_index: 0, beat_in_bar: 2 },
          { index: 2, seconds: 1, bar_index: 0, beat_in_bar: 3 },
          { index: 3, seconds: 1.5, bar_index: 0, beat_in_bar: 4 },
          { index: 4, seconds: 2, bar_index: 1, beat_in_bar: 1 },
        ],
        bars: [
          { index: 0, start_seconds: 0, end_seconds: 2 },
          { index: 1, start_seconds: 2, end_seconds: 4 },
        ],
      },
      analysis_version: "v1",
      created_at: "2026-04-18T13:16:00.000Z",
    });
  }

  function installScrollMock(element: HTMLElement, axis: "vertical" | "horizontal" = "vertical") {
    const scrollTo = vi.fn();
    Object.defineProperty(element, "scrollTo", {
      configurable: true,
      value: scrollTo,
    });
    if (axis === "vertical") {
      Object.defineProperty(element, "clientHeight", {
        configurable: true,
        value: 100,
      });
      Object.defineProperty(element, "scrollHeight", {
        configurable: true,
        value: 500,
      });
      element.scrollTop = 200;
    } else {
      Object.defineProperty(element, "clientWidth", {
        configurable: true,
        value: 100,
      });
      Object.defineProperty(element, "scrollWidth", {
        configurable: true,
        value: 500,
      });
      element.scrollLeft = 200;
    }
    return scrollTo;
  }

  function sectionArtifacts(sourceId = "art_source", model = "htdemucs_6s") {
    return [
      { id: "art_source", project_id: "proj_123", type: "source_audio", format: "wav", path: "/tmp/demo.wav", metadata: {}, created_at: "2026-04-18T13:16:00.000Z" },
      { id: "art_preview", project_id: "proj_123", type: "preview_mix", format: "wav", path: "/tmp/mix.wav", metadata: {}, created_at: "2026-04-18T13:16:00.000Z" },
      ...["vocal_stem", "drums_stem", "bass_stem", "guitar_stem", "piano_stem", "other_stem"].map((type) => ({
        id: `art_${type}`, project_id: "proj_123", type, format: "wav", path: `/tmp/generation/${type}.wav`,
        metadata: { stem_model: model, source_artifact_id: sourceId }, created_at: "2026-04-18T13:16:00.000Z",
      })),
    ];
  }

  it("detects sections from canonical source stems even with a practice mix selected", async () => {
    const user = userEvent.setup();
    setProjectArtifacts("proj_123", sectionArtifacts());
    renderApp(["/projects/proj_123"]);
    await screen.findByRole("heading", { name: "Demo Song" });
    await openStudioPanel(user);
    await user.click(screen.getByRole("button", { name: "Detect Sections" }));
    expect(mockConfirm).toHaveBeenCalledWith(
      expect.stringMatching(/^Detect sections\?.*discards their edits/),
      expect.objectContaining({ title: "Detect Sections", okLabel: "Detect Sections" }),
    );
    expect(mockCreateSections).toHaveBeenCalledExactlyOnceWith("proj_123");
    expect(await screen.findByRole("button", { name: "Detecting Sections..." })).toBeDisabled();

    const savedResult = { sections: [], has_detected_sections: true };
    mockListSections.mockResolvedValueOnce(savedResult);
    const { job } = await mockCreateSections.mock.results[0].value;
    setJobs([{ ...job, status: "completed", progress: 100 }]);
    expect(await screen.findByRole("button", { name: "Refresh Sections" }, { timeout: 5000 })).toBeEnabled();
  });

  it("offers to refresh saved detection without a successful job in history", async () => {
    const user = userEvent.setup();
    setProjectArtifacts("proj_123", sectionArtifacts());
    const savedResult = { sections: [], has_detected_sections: true };
    mockListSections.mockResolvedValueOnce(savedResult);
    setJobs([{ id: "failed_sections", project_id: "proj_123", type: "sections", status: "failed", progress: 32 }]);
    mockConfirm.mockResolvedValueOnce(false);
    renderApp(["/projects/proj_123"]);
    await screen.findByRole("heading", { name: "Demo Song" });
    await openStudioPanel(user);
    await user.click(await screen.findByRole("button", { name: "Refresh Sections" }));
    expect(mockConfirm).toHaveBeenCalledWith(
      expect.stringMatching(/^Refresh sections\?.*discards their edits/),
      expect.objectContaining({ title: "Refresh Sections", okLabel: "Refresh Sections" }),
    );
    expect(mockCreateSections).not.toHaveBeenCalled();
  });

  it("cancels section detection before submission", async () => {
    const user = userEvent.setup();
    setProjectArtifacts("proj_123", sectionArtifacts());
    mockConfirm.mockResolvedValueOnce(false);
    renderApp(["/projects/proj_123"]);
    await screen.findByRole("heading", { name: "Demo Song" });
    await openStudioPanel(user);
    await user.click(screen.getByRole("button", { name: "Detect Sections" }));
    expect(mockCreateSections).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Detect Sections" })).toBeEnabled();
  });

  it.each(["missing", "mix", "model", "duplicate"])("disables section detection for %s source stems", async (reason) => {
    const user = userEvent.setup();
    const artifacts = sectionArtifacts(reason === "mix" ? "art_preview" : "art_source", reason === "model" ? "htdemucs_ft" : "htdemucs_6s");
    if (reason === "missing") artifacts.pop();
    if (reason === "duplicate") artifacts.push({ ...artifacts[2], id: "duplicate" });
    setProjectArtifacts("proj_123", artifacts);
    renderApp(["/projects/proj_123"]);
    await screen.findByRole("heading", { name: "Demo Song" });
    await openStudioPanel(user);
    expect(screen.getByRole("button", { name: "Detect Sections" })).toBeDisabled();
    expect(mockCreateSections).not.toHaveBeenCalled();
  });

  it.each(["pending", "running"])("disables duplicate section detection during a %s job", async (status) => {
    const user = userEvent.setup();
    setProjectArtifacts("proj_123", sectionArtifacts());
    setJobs([{ id: "active_sections", project_id: "proj_123", type: "sections", status, progress: 32 }]);
    renderApp(["/projects/proj_123"]);
    await screen.findByRole("heading", { name: "Demo Song" });
    await openStudioPanel(user);
    expect(await screen.findByRole("button", { name: "Detecting Sections..." })).toBeDisabled();
    expect(screen.getByRole("group", { name: "Section detection" })).toHaveTextContent("32%");
    expect(mockCreateSections).not.toHaveBeenCalled();
  });

  it("prevents duplicate section submissions while the request is pending", async () => {
    const user = userEvent.setup();
    setProjectArtifacts("proj_123", sectionArtifacts());
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const create = mockCreateSections.getMockImplementation()!;
    mockCreateSections.mockImplementationOnce(async (projectId) => { await pending; return create(projectId); });
    renderApp(["/projects/proj_123"]);
    await screen.findByRole("heading", { name: "Demo Song" });
    await openStudioPanel(user);
    await user.click(screen.getByRole("button", { name: "Detect Sections" }));
    const pendingButton = await screen.findByRole("button", { name: "Detecting Sections..." });
    expect(pendingButton).toBeDisabled();
    fireEvent.click(pendingButton);
    expect(mockCreateSections).toHaveBeenCalledTimes(1);
    await act(async () => { release(); });
  });

  it("shows section submission failures", async () => {
    const user = userEvent.setup();
    setProjectArtifacts("proj_123", sectionArtifacts());
    mockCreateSections.mockRejectedValueOnce(new Error("Section inputs changed; retry detection."));
    renderApp(["/projects/proj_123"]);
    await screen.findByRole("heading", { name: "Demo Song" });
    await openStudioPanel(user);
    await user.click(screen.getByRole("button", { name: "Detect Sections" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Section inputs changed; retry detection.");
    expect(screen.getByRole("button", { name: "Detect Sections" })).toBeEnabled();
  });

  it("waits for source stem generation before detecting sections", async () => {
    const user = userEvent.setup();
    setProjectArtifacts("proj_123", sectionArtifacts());
    setJobs([{ id: "source_stems", project_id: "proj_123", type: "stems", source_artifact_id: "art_source", status: "running", progress: 32 }]);
    renderApp(["/projects/proj_123"]);
    await screen.findByRole("heading", { name: "Demo Song" });
    await openStudioPanel(user);
    expect(screen.getByRole("button", { name: "Detect Sections" })).toBeDisabled();
  });

  it("disables section detection for an otherwise eligible sync-locked project", async () => {
    const user = userEvent.setup();
    setProjectArtifacts("proj_123", sectionArtifacts());
    setProjects([
      {
        id: "proj_123",
        display_name: "Demo Song",
        source_key_override: null,
        source_path: "/tmp/demo.wav",
        imported_path: "/tmp/app/demo-song.wav",
        duration_seconds: 182,
        sample_rate: 44100,
        channels: 2,
        created_at: "2026-04-18T13:16:00.000Z",
        updated_at: "2026-04-18T13:16:00.000Z",
        sync_status: "remote_available",
        sync_editable: false,
        sync_status_reason: "Download source audio before editing.",
      },
    ]);
    renderApp(["/projects/proj_123"]);
    await screen.findByRole("heading", { name: "Demo Song" });
    await openStudioPanel(user);
    const button = screen.getByRole("button", { name: "Detect Sections" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("title", "Download source audio before editing.");
    fireEvent.click(button);
    expect(mockCreateSections).not.toHaveBeenCalled();
  });

  it("hides section detection on mobile", async () => {
    const user = userEvent.setup();
    mockGetRuntimePlatform.mockReturnValue("android");
    setProjectArtifacts("proj_123", sectionArtifacts());
    try {
      renderApp(["/projects/proj_123"]);
      await screen.findByRole("heading", { name: "Demo Song" });
      await openStudioPanel(user);
      expect(screen.queryByRole("button", { name: "Detect Sections" })).not.toBeInTheDocument();
    } finally {
      mockGetRuntimePlatform.mockReturnValue(null);
    }
  });

  it("analyzes track from processing panel", async () => {
    const user = userEvent.setup();
    setProjectAnalysis("proj_123", null);

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openStudioPanel(user);
    await user.click(screen.getByRole("button", { name: "Analyze Track" }));

    expect(mockAnalyzeProject).toHaveBeenCalledWith("proj_123", { beat_backend: "beat-this" });
  });

  it.each([
    ["pending", undefined], ["failed", undefined], ["pending", "built-in"],
  ] as const)("analyzes with a %s beat catalog and saved choice %s", async (status, saved) => {
    const user = userEvent.setup();
    if (saved) window.localStorage.setItem("tuneforge.ui-preferences", JSON.stringify({ defaultBeatAnalysisBackend: saved }));
    if (status === "pending") mockListBeatBackends.mockReturnValueOnce(new Promise(() => {}));
    else mockListBeatBackends.mockRejectedValueOnce(new Error("Catalog unavailable"));
    renderApp(["/projects/proj_123"]);
    await screen.findByRole("heading", { name: "Demo Song" });
    await openStudioPanel(user);
    await user.click(screen.getByRole("button", { name: "Analyze Track" }));
    await waitFor(() => expect(mockAnalyzeProject).toHaveBeenCalledTimes(1));
    expect(mockAnalyzeProject.mock.calls[0]).toStrictEqual(["proj_123", saved ? { beat_backend: saved } : {}]);
  });

  it("uses the selected default beat backend when analyzing track", async () => {
    const user = userEvent.setup();
    setProjectAnalysis("proj_123", null);
    window.localStorage.setItem(
      "tuneforge.ui-preferences",
      JSON.stringify({ defaultBeatAnalysisBackend: "beat-this", defaultSourcesRailCollapsed: false }),
    );

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openStudioPanel(user);
    await user.click(screen.getByRole("button", { name: "Analyze Track" }));

    expect(mockAnalyzeProject).toHaveBeenCalledWith("proj_123", { beat_backend: "beat-this" });
  });

  it("keeps an unavailable saved beat choice without submitting it", async () => {
    const user = userEvent.setup();
    setProjectAnalysis("proj_123", null);
    window.localStorage.setItem(
      "tuneforge.ui-preferences",
      JSON.stringify({ defaultBeatAnalysisBackend: "beat-this", defaultSourcesRailCollapsed: false }),
    );
    setBeatBackends([
      { id: "built-in", available: true },
      { id: "beat-this", available: false },
    ]);

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openStudioPanel(user);
    await user.click(screen.getByRole("button", { name: "Analyze Track" }));

    expect(screen.getByRole("button", { name: "Analyze Track" })).toBeDisabled();
    expect(mockAnalyzeProject).not.toHaveBeenCalled();
  });

  it("keeps Android analysis explicitly on Built-in", async () => {
    const user = userEvent.setup();
    const userAgent = vi
      .spyOn(window.navigator, "userAgent", "get")
      .mockReturnValue("Mozilla/5.0 (Linux; Android 15)");
    setProjectAnalysis("proj_123", null);
    window.localStorage.setItem(
      "tuneforge.ui-preferences",
      JSON.stringify({ defaultBeatAnalysisBackend: "built-in" }),
    );

    try {
      renderApp(["/projects/proj_123"]);
      expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
      await openStudioPanel(user);
      await user.click(screen.getByRole("button", { name: "Analyze Track" }));

      expect(mockAnalyzeProject).toHaveBeenCalledWith("proj_123", { beat_backend: "built-in" });
    } finally {
      userAgent.mockRestore();
    }
  });

  it("does not show the timing status panel in the playback rail", async () => {
    const user = userEvent.setup();
    setTimingGridAnalysis();

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openPlaybackWorkspace(user);

    expect(screen.queryByRole("heading", { name: /Timing\s+Grid/i })).not.toBeInTheDocument();
  });

  it("shows sync lock reason and disables project mutation controls for locked projects", async () => {
    const user = userEvent.setup();
    setProjects([
      {
        id: "proj_123",
        display_name: "Demo Song",
        source_key_override: null,
        source_path: "/tmp/demo.wav",
        imported_path: "/tmp/app/demo-song.wav",
        duration_seconds: 182,
        sample_rate: 44100,
        channels: 2,
        created_at: "2026-04-18T13:16:00.000Z",
        updated_at: "2026-04-18T13:16:00.000Z",
        sync_status: "remote_available",
        sync_editable: false,
        sync_status_reason: "Download source audio before editing.",
      },
    ]);

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    expect(screen.getByText("Not on this device")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Download source audio before editing.");

    const renameButton = screen.getByRole("button", { name: "Rename" });
    expect(renameButton).toBeDisabled();
    fireEvent.click(renameButton);
    expect(mockUpdateProject).not.toHaveBeenCalled();

    await openStudioPanel(user);
    const analyzeButton = screen.getByRole("button", { name: "Analyze Track" });
    expect(analyzeButton).toBeDisabled();
    fireEvent.click(analyzeButton);
    expect(mockAnalyzeProject).not.toHaveBeenCalled();

    expect(screen.getByRole("button", { name: "Refresh Chords" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Refresh Lyrics" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Generate Stems" })).toBeDisabled();
    const sectionsButton = screen.getByRole("button", { name: "Detect Sections" });
    expect(sectionsButton).toBeDisabled();
    fireEvent.click(sectionsButton);
    expect(mockCreateSections).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Create Mix" })).toBeDisabled();

    await openAnalysisPanel(user);
    const sourceKeyButton = screen.getByRole("button", { name: "Project Source Key" });
    expect(sourceKeyButton).toBeDisabled();
    fireEvent.click(sourceKeyButton);
    expect(screen.queryByRole("listbox", { name: "Project Source Key options" })).not.toBeInTheDocument();

    expect(screen.queryByRole("heading", { name: "Export" })).not.toBeInTheDocument();
    await openProjectPanel(user, "Export");
    const exportButton = screen.getByRole("button", { name: "Export 1 file" });
    expect(exportButton).toBeDisabled();
    fireEvent.click(exportButton);
    expect(mockCreateExport).not.toHaveBeenCalled();

    await openAnalysisPanel(user);
    const deleteProjectButton = screen.getByRole("button", { name: "Delete Project" });
    expect(deleteProjectButton).toBeDisabled();
    fireEvent.click(deleteProjectButton);
    expect(mockDeleteProject).not.toHaveBeenCalled();

    await openPlaybackWorkspace(user);
    expect(screen.getByRole("button", { name: "Edit Lyrics" })).toBeDisabled();
    const importTabButton = screen.getByRole("button", { name: "Import Tab" });
    expect(importTabButton).toBeDisabled();
    fireEvent.click(importTabButton);
    expect(mockCreateTabImport).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Import tab suggestions" })).not.toBeInTheDocument();
  });

  it("surfaces detected tempo in the analysis panel", async () => {
    const user = userEvent.setup();
    setProjectAnalysis("proj_123", {
      project_id: "proj_123",
      estimated_key: "G major",
      key_confidence: 0.82,
      estimated_reference_hz: 440,
      tuning_offset_cents: 0,
      tempo_bpm: 121.48,
      analysis_version: "v1",
      created_at: "2026-04-18T13:16:00.000Z",
    });

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openAnalysisPanel(user);
    expect(screen.getByText("121.5")).toBeInTheDocument();
    expect(screen.getByText("BPM")).toBeInTheDocument();
  });

  it("does not leave tuning pending when mobile analysis omits reference pitch", async () => {
    const user = userEvent.setup();
    setProjectAnalysis("proj_123", {
      project_id: "proj_123",
      estimated_key: "E minor",
      key_confidence: 0.06,
      estimated_reference_hz: null,
      tuning_offset_cents: null,
      tempo_bpm: null,
      analysis_version: "mobile-cpu-v1",
      created_at: "2026-05-04T17:43:00.000Z",
    });

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openAnalysisPanel(user);
    expect(screen.getByText("Not detected")).toBeInTheDocument();
    expect(screen.queryByText("Pending")).not.toBeInTheDocument();
  });

  it("refreshes existing chords with force enabled", async () => {
    const user = userEvent.setup();
    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openStudioPanel(user);
    await user.click(screen.getByRole("button", { name: "Refresh Chords" }));

    expect(mockCreateChords).toHaveBeenCalledWith("proj_123", {
      backend: "crema-advanced",
      force: true,
      overwrite_user_edits: false,
    });
  });

  it("uses the selected default chord backend for chord and stem jobs", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(
      "tuneforge.ui-preferences",
      JSON.stringify({ defaultChordBackend: "crema-advanced", defaultSourcesRailCollapsed: false }),
    );

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openStudioPanel(user);
    await user.click(screen.getByRole("button", { name: "Refresh Chords" }));
    await user.click(screen.getByRole("button", { name: "Generate Stems" }));

    expect(mockCreateChords).toHaveBeenCalledWith("proj_123", {
      backend: "crema-advanced",
      force: true,
      overwrite_user_edits: false,
    });
    expect(mockCreateStems).toHaveBeenCalledWith(
      "proj_123",
      expect.objectContaining({ chord_backend: "crema-advanced" }),
    );
  });

  it("keeps the saved chord backend for explicit generation when unavailable", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(
      "tuneforge.ui-preferences",
      JSON.stringify({ defaultChordBackend: "crema-advanced", defaultSourcesRailCollapsed: false }),
    );
    setChordBackends([
      {
        availability: "available",
        available: true,
        capabilities: {},
        desktopOnly: false,
        experimental: false,
        id: "tuneforge-fast",
        label: "Built-in Chords",
        unavailable_reason: null,
      },
      {
        availability: "unavailable",
        available: false,
        capabilities: {},
        desktopOnly: true,
        experimental: true,
        id: "crema-advanced",
        label: "Advanced Chords",
        unavailable_reason: "crema is not installed",
      },
    ]);

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openStudioPanel(user);
    await user.click(screen.getByRole("button", { name: "Refresh Chords" }));
    await user.click(screen.getByRole("button", { name: "Generate Stems" }));

    expect(screen.getByRole("button", { name: "Refresh Chords" })).toBeDisabled();
    expect(mockCreateChords).not.toHaveBeenCalled();
    expect(mockCreateStems).toHaveBeenCalledWith(
      "proj_123",
      expect.objectContaining({ chord_backend: "crema-advanced" }),
    );
  });

  it("generates lyrics when transcript is empty", async () => {
    const user = userEvent.setup();
    setProjectLyrics("proj_123", {
      project_id: "proj_123",
      backend: null,
      source_artifact_id: null,
      source_kind: null,
      source_segments: [],
      segments: [],
      has_user_edits: false,
      created_at: null,
      updated_at: null,
    });

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openStudioPanel(user);
    await user.click(screen.getByRole("button", { name: "Generate Lyrics" }));

    expect(mockCreateLyrics).toHaveBeenCalledWith("proj_123", {
      force: false,
      language_override: null,
    });
  });

  it("generates lyrics with a selected Portuguese override", async () => {
    const user = userEvent.setup();
    setProjectLyrics("proj_123", {
      project_id: "proj_123",
      backend: null,
      source_artifact_id: null,
      source_kind: null,
      source_segments: [],
      segments: [],
      has_user_edits: false,
      created_at: null,
      updated_at: null,
    });

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openStudioPanel(user);
    await user.selectOptions(screen.getByLabelText("Lyrics language"), "pt");
    await user.click(screen.getByRole("button", { name: "Generate Lyrics" }));

    expect(mockCreateLyrics).toHaveBeenCalledWith("proj_123", {
      force: false,
      language_override: "pt",
    });
  });

  it("marks an existing transcript as instrumental without running lyrics", async () => {
    const user = userEvent.setup();
    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openStudioPanel(user);
    await user.selectOptions(screen.getByLabelText("Lyrics language"), "none");
    await user.click(screen.getByRole("button", { name: "Clear Lyrics" }));

    expect(mockConfirm).toHaveBeenCalledWith(
      "Clear lyrics? This removes the current transcript and marks the project as having no lyrics.",
      expect.objectContaining({
        title: "Clear lyrics",
        kind: "warning",
      }),
    );
    expect(mockCreateLyrics).toHaveBeenCalledWith("proj_123", {
      force: true,
      language_override: "none",
    });
  });

  it("keeps a manual lyrics override when the initial lyrics query settles later", async () => {
    const user = userEvent.setup();
    let resolveLyrics: (lyrics: LyricsResponse) => void = () => {};
    mockGetLyrics.mockImplementationOnce(
      () =>
        new Promise<LyricsResponse>((resolve) => {
          resolveLyrics = resolve;
        }),
    );

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openStudioPanel(user);
    await user.selectOptions(screen.getByLabelText("Lyrics language"), "pt");

    await act(async () => {
      resolveLyrics({
        project_id: "proj_123",
        backend: null,
        source_artifact_id: null,
        source_kind: null,
        language_override: null,
        source_segments: [],
        segments: [],
        has_user_edits: false,
        created_at: null,
        updated_at: null,
      });
    });

    await waitFor(() => expect(screen.getByLabelText("Lyrics language")).toHaveValue("pt"));
    await user.click(screen.getByRole("button", { name: "Generate Lyrics" }));

    expect(mockCreateLyrics).toHaveBeenCalledWith("proj_123", {
      force: false,
      language_override: "pt",
    });
  });

  it("shows effective lyrics language metadata", async () => {
    const user = userEvent.setup();
    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openStudioPanel(user);

    expect(
      screen.getByText("Whisper · Not reported · Requested: Auto-detect · Detected: English"),
    ).toBeInTheDocument();
  });

  it.each([
    ["mps", "MPS"],
    ["cuda", "CUDA"],
    ["cpu", "CPU"],
    ["vulkan", "Vulkan"],
    [undefined, "Not reported"],
    ["future-device", "Not reported"],
    ["constructor", "Not reported"],
    ["__proto__", "Not reported"],
  ])("shows %s lyrics device from fresh and cached responses", async (device, label) => {
    const user = userEvent.setup();
    const fixture = { ...await mockGetLyrics("proj_123"), device };
    setProjectLyrics("proj_123", fixture);
    const { queryClient } = renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openStudioPanel(user);
    const metadata = `Whisper · ${label} · Requested: Auto-detect · Detected: English`;
    expect(await screen.findByText(metadata)).toBeInTheDocument();

    queryClient.setQueryData(["lyrics", "proj_123"], { ...fixture, device: "cpu" });
    expect(await screen.findByText("Whisper · CPU · Requested: Auto-detect · Detected: English"))
      .toBeInTheDocument();
    queryClient.setQueryData(["lyrics", "proj_123"], fixture);
    expect(await screen.findByText(metadata)).toBeInTheDocument();
  });

  it("shows lyrics override metadata when effective language differs", async () => {
    const user = userEvent.setup();
    setProjectLyrics("proj_123", {
      project_id: "proj_123",
      backend: "openai-whisper",
      source_artifact_id: "art_source",
      source_kind: "ai",
      language: "en",
      language_override: "pt",
      device: "cpu",
      source_segments: [
        {
          start_seconds: 0,
          end_seconds: 8,
          text: "Original lyric line",
          words: [],
        },
      ],
      segments: [
        {
          start_seconds: 0,
          end_seconds: 8,
          text: "Original lyric line",
          words: [],
        },
      ],
      has_user_edits: false,
      created_at: "2026-04-18T13:16:00.000Z",
      updated_at: "2026-04-18T13:16:00.000Z",
    });

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openStudioPanel(user);

    expect(
      screen.getByText("Whisper · CPU · Requested: Portuguese · Detected: English"),
    ).toBeInTheDocument();
  });

  it("renders active lyrics and saves in-app edits", async () => {
    const user = userEvent.setup();
    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openPlaybackWorkspace(user);
    await switchToLyricsOnly(user);
    const lyricsTranscript = screen.getByRole("group", { name: "Lyrics transcript" });
    const activeLyric = within(lyricsTranscript).getByRole("button", { name: /0:00/i });
    expect(lyricsTranscript.className).toContain("lead-sheet");
    expect(activeLyric.className).toContain("lead-sheet__row--lyrics");
    expect(activeLyric.className).toContain("lead-sheet__row--active");

    await user.click(screen.getByRole("button", { name: "Edit Lyrics" }));
    const firstTextarea = screen.getByLabelText("Lyric segment 1");
    await user.clear(firstTextarea);
    await user.type(firstTextarea, "Edited lyric line");
    await user.click(screen.getByRole("button", { name: "Save Lyrics" }));

    expect(mockUpdateLyrics).toHaveBeenCalledWith("proj_123", {
      segments: [
        { text: "Edited lyric line" },
        { text: "Second lyric line stays steady" },
      ],
    });
    const editedWord = await screen.findByText("Edited");
    expect(editedWord).toHaveClass("lyrics-word");
  });

  it("reviews pasted tab suggestions before applying accepted changes", async () => {
    const user = userEvent.setup();
    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openPlaybackWorkspace(user);
    expect(screen.getByRole("group", { name: "Lyrics and chords lead sheet" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Import Tab" }));
    const dialog = await screen.findByRole("dialog", { name: "Import tab suggestions" });
    fireEvent.change(within(dialog).getByLabelText("Tab text"), {
      target: { value: "[Verse]\nF#\nHello from the fast line" },
    });
    await user.click(within(dialog).getByRole("button", { name: "Create Suggestions" }));

    expect(mockCreateTabImport).toHaveBeenCalledWith("proj_123", {
      raw_text: "[Verse]\nF#\nHello from the fast line",
    });
    expect(await within(dialog).findByRole("heading", { name: "Lyrics" })).toBeInTheDocument();
    expect(within(dialog).getByRole("heading", { name: "Chords" })).toBeInTheDocument();
    expect(within(dialog).getByRole("heading", { name: "Sections" })).toBeInTheDocument();
    expect(within(dialog).getByRole("heading", { name: "Key" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Apply Accepted (0)" })).toBeDisabled();

    const lyricCheckbox = within(dialog).getByLabelText("Accept Update lyric segment 1");
    const lyricSuggestion = lyricCheckbox.closest(".tab-import-suggestion");
    expect(lyricSuggestion).not.toBeNull();
    expect(within(lyricSuggestion as HTMLElement).getByText("Hello from the first line")).toBeInTheDocument();
    expect(within(lyricSuggestion as HTMLElement).getByText("Hello from the fast line")).toBeInTheDocument();
    expect(lyricCheckbox).not.toBeChecked();
    await user.click(lyricCheckbox);
    const chordGroup = within(dialog).getByRole("heading", { name: "Chords" }).closest("section");
    expect(chordGroup).not.toBeNull();
    await user.click(within(chordGroup as HTMLElement).getByRole("button", { name: "Accept Group" }));
    await user.click(within(dialog).getByRole("button", { name: "Apply Accepted (2)" }));

    await waitFor(() =>
      expect(mockAcceptTabImport).toHaveBeenCalledWith("proj_123", "tab_200", {
        accepted_suggestion_ids: ["tab_200_lyrics_1", "tab_200_chord_1"],
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Import tab suggestions" })).not.toBeInTheDocument(),
    );

    const leadSheet = screen.getByRole("group", { name: "Lyrics and chords lead sheet" });
    const fastWord = await within(leadSheet).findByText("fast");
    expect(fastWord).toHaveClass("lyrics-word");
    expect(getByAriaKeyLabel(leadSheet, "F#")).toBeInTheDocument();
  });

  it.each([
    { mode: "Lyrics", bodyRange: 0 },
    { mode: "Both", bodyRange: 0 },
    { mode: "Both", bodyRange: 80 },
  ])("follows the active row in the $mode sheet with $bodyRange px of outer scroll range", async ({
    mode, bodyRange,
  }) => {
    const user = userEvent.setup();
    renderApp(["/projects/proj_123"]);
    await screen.findByRole("heading", { name: "Demo Song" });
    markAudioReady(findAudioByArtifactId("art_source"));
    await openPlaybackWorkspace(user);
    if (mode === "Lyrics") await switchToLyricsOnly(user);

    const sheet = screen.getByRole("group", {
      name: mode === "Lyrics" ? "Lyrics transcript" : "Lyrics and chords lead sheet",
    });
    const body = sheet.closest<HTMLElement>(".playback-practice-body") as HTMLElement;
    body.style.overflowY = "auto";
    sheet.style.overflowY = "auto";
    const bodyScroll = vi.fn();
    Object.defineProperties(body, {
      clientHeight: { value: 100 },
      scrollHeight: { value: 100 + bodyRange },
      scrollTo: { value: bodyScroll },
    });
    const sheetScroll = installScrollMock(sheet);
    sheet.scrollTop = 0;
    const row = within(sheet).getByRole("button", { name: /0:08/i });
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 250, 100, 20));

    await user.click(row);
    await user.click(screen.getByRole("button", { name: "Play playback" }));
    await waitFor(() => expect(sheetScroll).toHaveBeenCalledWith({ behavior: "smooth", top: 210 }));
    expect(bodyScroll).not.toHaveBeenCalled();
  });

  it("hard follows lyrics during playback after manual scroll", async () => {
    const user = userEvent.setup();
    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    const sourceAudio = findAudioByArtifactId("art_source");
    markAudioReady(sourceAudio);
    await openPlaybackWorkspace(user);
    await switchToLyricsOnly(user);

    const lyricsTranscript = screen.getByRole("group", { name: "Lyrics transcript" });
    const scrollTo = installScrollMock(lyricsTranscript);
    await user.click(screen.getByRole("button", { name: "Play playback" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Pause playback" })).toBeInTheDocument(),
    );
    scrollTo.mockClear();

    fireEvent.wheel(lyricsTranscript, { deltaY: 320 });
    await user.click(within(lyricsTranscript).getByRole("button", { name: /0:08/i }));

    await waitFor(() => expect(scrollTo).toHaveBeenCalled());
    expect(within(lyricsTranscript).getByRole("button", { name: /0:08/i }).className).toContain(
      "lead-sheet__row--active",
    );
  });

  it("lets users browse follow views while playback is stopped", async () => {
    const user = userEvent.setup();
    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openPlaybackWorkspace(user);

    const leadSheet = screen.getByRole("group", { name: "Lyrics and chords lead sheet" });
    const leadSheetScrollTo = installScrollMock(leadSheet);
    const secondLeadSheetRow = Array.from(
      leadSheet.querySelectorAll<HTMLElement>(".lead-sheet__row--lyrics"),
    ).find((row) => row.textContent?.includes("Second") && row.textContent.includes("steady"));
    expect(secondLeadSheetRow).not.toBeNull();
    fireEvent.wheel(leadSheet, { deltaY: 320 });
    await user.click(secondLeadSheetRow as HTMLElement);
    await waitFor(() =>
      expect((secondLeadSheetRow as HTMLElement).className).toContain("lead-sheet__row--active"),
    );
    expect(leadSheetScrollTo).not.toHaveBeenCalled();

    await switchToLyricsOnly(user);
    const lyricsTranscript = screen.getByRole("group", { name: "Lyrics transcript" });
    const lyricsScrollTo = installScrollMock(lyricsTranscript);
    const firstLyric = within(lyricsTranscript).getByRole("button", { name: /0:00/i });
    fireEvent.wheel(lyricsTranscript, { deltaY: -320 });
    await user.click(firstLyric);
    await waitFor(() =>
      expect(firstLyric.className).toContain("lead-sheet__row--active"),
    );
    expect(lyricsScrollTo).not.toHaveBeenCalled();

    await switchToChordsOnly(user);
    const chordTimeline = screen.getByRole("group", { name: "Chord timeline" });
    const chordScrollTo = installScrollMock(chordTimeline, "horizontal");
    const secondChord = within(chordTimeline).getByRole("button", { name: /D\s*0:16/ });
    fireEvent.wheel(chordTimeline, { deltaX: 320 });
    await user.click(secondChord);
    await waitFor(() => expect(secondChord).toHaveAttribute("aria-pressed", "true"));
    expect(chordScrollTo).not.toHaveBeenCalled();
  });

  it("keeps lyric highlights current when lyrics follow is off", async () => {
    const user = userEvent.setup();
    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openPlaybackWorkspace(user);
    await switchToLyricsOnly(user);
    await user.click(screen.getByRole("button", { name: "Lyrics Follow" }));

    const lyricsTranscript = screen.getByRole("group", { name: "Lyrics transcript" });
    const scrollTo = installScrollMock(lyricsTranscript);
    const secondLyric = within(lyricsTranscript).getByRole("button", { name: /0:08/i });

    fireEvent.wheel(lyricsTranscript, { deltaY: 320 });
    await user.click(secondLyric);

    await waitFor(() =>
      expect(secondLyric.className).toContain("lead-sheet__row--active"),
    );
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("activates clicked lyric rows when transcript segment timings overlap", async () => {
    const user = userEvent.setup();
    const segments = [
      {
        start_seconds: 0,
        end_seconds: 12,
        text: "First overlapping phrase",
        words: [],
      },
      {
        start_seconds: 8,
        end_seconds: 16,
        text: "Second overlapping phrase",
        words: [],
      },
    ];
    setProjectLyrics("proj_123", {
      project_id: "proj_123",
      backend: "openai-whisper",
      source_artifact_id: "art_source",
      source_kind: "ai",
      source_segments: segments,
      segments,
      has_user_edits: false,
      created_at: "2026-04-18T13:16:00.000Z",
      updated_at: "2026-04-18T13:16:00.000Z",
    });

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openPlaybackWorkspace(user);

    const leadSheet = screen.getByRole("group", { name: "Lyrics and chords lead sheet" });
    const combinedSecond = within(leadSheet).getByRole("button", {
      name: /Second overlapping phrase/i,
    });
    await user.click(combinedSecond);
    await waitFor(() => expect(combinedSecond.className).toContain("lead-sheet__row--active"));

    await switchToLyricsOnly(user);
    const lyricsTranscript = screen.getByRole("group", { name: "Lyrics transcript" });
    const lyricsFirst = within(lyricsTranscript).getByRole("button", {
      name: /First overlapping phrase/i,
    });
    const lyricsSecond = within(lyricsTranscript).getByRole("button", {
      name: /Second overlapping phrase/i,
    });
    await user.click(lyricsFirst);
    await waitFor(() => expect(lyricsFirst.className).toContain("lead-sheet__row--active"));

    await user.click(lyricsSecond);
    await waitFor(() => expect(lyricsSecond.className).toContain("lead-sheet__row--active"));
  });

  it("renders a combined lead sheet with lyric chords and instrumental rows", async () => {
    const user = userEvent.setup();
    setProjectChords("proj_123", {
      project_id: "proj_123",
      backend: "default",
      source_artifact_id: "art_source",
      created_at: "2026-04-18T13:16:00.000Z",
      timeline: [
        { start_seconds: 0.5, end_seconds: 2, label: "G", confidence: 0.81, pitch_class: 7, quality: "major" },
        { start_seconds: 20, end_seconds: 24, label: "D", confidence: 0.79, pitch_class: 2, quality: "major" },
      ],
    });

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openPlaybackWorkspace(user);
    const leadSheet = screen.getByRole("group", { name: "Lyrics and chords lead sheet" });

    expect(within(leadSheet).getByText("Hello")).toBeInTheDocument();
    expect(getByAriaKeyLabel(leadSheet, "G")).toBeInTheDocument();
    expect(within(leadSheet).getByText("Instrumental")).toBeInTheDocument();
    expect(getByAriaKeyLabel(leadSheet, "D")).toBeInTheDocument();
  });

  it("hard follows combined lead sheet during playback after manual scroll", async () => {
    const user = userEvent.setup();
    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    const sourceAudio = findAudioByArtifactId("art_source");
    markAudioReady(sourceAudio);
    await openPlaybackWorkspace(user);

    const leadSheet = screen.getByRole("group", { name: "Lyrics and chords lead sheet" });
    const scrollTo = installScrollMock(leadSheet);
    const secondLyricRow = Array.from(
      leadSheet.querySelectorAll<HTMLElement>(".lead-sheet__row--lyrics"),
    ).find((row) => row.textContent?.includes("Second") && row.textContent.includes("steady"));
    expect(secondLyricRow).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Play playback" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Pause playback" })).toBeInTheDocument(),
    );
    scrollTo.mockClear();

    fireEvent.wheel(leadSheet, { deltaY: 320 });
    await user.click(secondLyricRow as HTMLElement);

    await waitFor(() => expect(scrollTo).toHaveBeenCalled());
    expect((secondLyricRow as HTMLElement).className).toContain("lead-sheet__row--active");
  });

  it("hard follows chords during playback after manual timeline scroll", async () => {
    const user = userEvent.setup();
    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    const sourceAudio = findAudioByArtifactId("art_source");
    markAudioReady(sourceAudio);
    await openPlaybackWorkspace(user);
    await switchToChordsOnly(user);

    const chordTimeline = screen.getByRole("group", { name: "Chord timeline" });
    const scrollTo = installScrollMock(chordTimeline, "horizontal");
    const secondChord = within(chordTimeline).getByRole("button", { name: /D\s*0:16/ });
    await user.click(screen.getByRole("button", { name: "Play playback" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Pause playback" })).toBeInTheDocument(),
    );
    scrollTo.mockClear();

    fireEvent.wheel(chordTimeline, { deltaX: 320 });
    await user.click(secondChord);

    await waitFor(() => expect(scrollTo).toHaveBeenCalled());
    expect(secondChord).toHaveAttribute("aria-pressed", "true");
  });

  it("refreshes lyrics with the persisted language override", async () => {
    const user = userEvent.setup();
    setProjectLyrics("proj_123", {
      project_id: "proj_123",
      backend: "openai-whisper",
      source_artifact_id: "art_source",
      source_kind: "ai",
      language: "pt",
      language_override: "pt",
      source_segments: [
        {
          start_seconds: 0,
          end_seconds: 8,
          text: "Linha original",
          words: [],
        },
      ],
      segments: [
        {
          start_seconds: 0,
          end_seconds: 8,
          text: "Linha original",
          words: [],
        },
      ],
      has_user_edits: false,
      created_at: "2026-04-18T13:16:00.000Z",
      updated_at: "2026-04-18T13:16:00.000Z",
    });

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openStudioPanel(user);
    await waitFor(() => expect(screen.getByLabelText("Lyrics language")).toHaveValue("pt"));
    await user.click(screen.getByRole("button", { name: "Refresh Lyrics" }));

    expect(mockConfirm).toHaveBeenCalledWith(
      "Refresh lyrics? This replaces the current transcript with a new pass and clears the current tab import.",
      expect.objectContaining({
        title: "Refresh lyrics",
        kind: "warning",
      }),
    );
    expect(mockCreateLyrics).toHaveBeenCalledWith("proj_123", {
      force: true,
      language_override: "pt",
    });
  });

  it("refreshes edited lyrics with confirmation", async () => {
    const user = userEvent.setup();
    setProjectLyrics("proj_123", {
      project_id: "proj_123",
      backend: "openai-whisper",
      source_artifact_id: "art_source",
      source_kind: "ai",
      source_segments: [
        {
          start_seconds: 0,
          end_seconds: 8,
          text: "Original lyric line",
          words: [],
        },
      ],
      segments: [
        {
          start_seconds: 0,
          end_seconds: 8,
          text: "Edited lyric line",
          words: [],
        },
      ],
      has_user_edits: true,
      created_at: "2026-04-18T13:16:00.000Z",
      updated_at: "2026-04-18T13:16:00.000Z",
    });

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openStudioPanel(user);
    await user.selectOptions(screen.getByLabelText("Lyrics language"), "pt");
    await user.click(screen.getByRole("button", { name: "Refresh Lyrics" }));

    expect(mockConfirm).toHaveBeenCalledWith(
      "Refresh lyrics? This replaces the current transcript and discards your edits, including accepted tab suggestions.",
      expect.objectContaining({
        title: "Refresh lyrics",
        kind: "warning",
      }),
    );
    expect(mockCreateLyrics).toHaveBeenCalledWith("proj_123", {
      force: true,
      language_override: "pt",
    });
  });

  it("refreshes edited chords with confirmation", async () => {
    const user = userEvent.setup();
    const timeline = [
      { start_seconds: 0, end_seconds: 16, label: "G", confidence: 0.81, pitch_class: 7, quality: "major" },
    ];
    setProjectChords("proj_123", {
      project_id: "proj_123",
      backend: "librosa",
      source_artifact_id: "art_source",
      source_segments: timeline,
      timeline,
      has_user_edits: true,
      created_at: "2026-04-18T13:16:00.000Z",
      updated_at: "2026-04-18T13:16:00.000Z",
    });

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openStudioPanel(user);
    await user.click(screen.getByRole("button", { name: "Refresh Chords" }));

    expect(mockConfirm).toHaveBeenCalledWith(
      "Refresh chords? This replaces the current chord timeline and discards your edits, including accepted tab suggestions.",
      expect.objectContaining({
        title: "Refresh chords",
        kind: "warning",
      }),
    );
    expect(mockCreateChords).toHaveBeenCalledWith(
      "proj_123",
      expect.objectContaining({ force: true, overwrite_user_edits: true }),
    );
  });

  it("renders single-label enharmonic spellings by default", async () => {
    const user = userEvent.setup();
    setProjectAnalysis("proj_123", {
      project_id: "proj_123",
      estimated_key: "Eb minor",
      key_confidence: 0.82,
      estimated_reference_hz: 431.9,
      tuning_offset_cents: -32,
      tempo_bpm: null,
      analysis_version: "v1",
      created_at: "2026-04-18T13:16:00.000Z",
    });
    setProjectChords("proj_123", {
      project_id: "proj_123",
      backend: "default",
      source_artifact_id: "art_source",
      created_at: "2026-04-18T13:16:00.000Z",
      timeline: [
        { start_seconds: 0, end_seconds: 16, label: "legacy", confidence: 0.81, pitch_class: 3, quality: "minor" },
        { start_seconds: 16, end_seconds: 32, label: "legacy", confidence: 0.79, pitch_class: 10, quality: "major" },
      ],
    });

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openPlaybackWorkspace(user);
    await switchToChordsOnly(user);
    expect(getByAriaKeyLabel(screen.getByRole("group", { name: "Current chord card" }), "Ebm")).toBeInTheDocument();
    expect(getByAriaKeyLabel(screen.getByRole("group", { name: "Next chord card" }), "Bb")).toBeInTheDocument();
    expect(screen.queryByText("D#/Ebm")).not.toBeInTheDocument();
    expect(screen.queryByText("A#/Bb")).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Project" }));
    await openStudioPanel(user);
    await ensureInspectorVisible(user);
    expect(
      getByAriaKeyLabel(screen.getByText("Source Key", { selector: "span" }).closest("div") as HTMLElement, "Ebm"),
    ).toBeInTheDocument();
    await user.click(screen.getByLabelText("Target Key"));
    const targetKeyList = screen.getByRole("listbox", { name: "Target key options" });
    expect(getAllByAriaKeyLabel(targetKeyList as HTMLElement, "Bbm").length).toBeGreaterThan(0);
    expect(within(targetKeyList).queryByText("D#/Ebm")).not.toBeInTheDocument();
  });

  it("uses sharp-first dual labels across key and chord surfaces", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(
      "tuneforge.ui-preferences",
      JSON.stringify({
        defaultSourcesRailCollapsed: false,
        enharmonicDisplayMode: "dual",
      }),
    );
    setProjectAnalysis("proj_123", {
      project_id: "proj_123",
      estimated_key: "Eb minor",
      key_confidence: 0.82,
      estimated_reference_hz: 431.9,
      tuning_offset_cents: -32,
      tempo_bpm: null,
      analysis_version: "v1",
      created_at: "2026-04-18T13:16:00.000Z",
    });
    setProjectChords("proj_123", {
      project_id: "proj_123",
      backend: "default",
      source_artifact_id: "art_source",
      created_at: "2026-04-18T13:16:00.000Z",
      timeline: [
        { start_seconds: 0, end_seconds: 16, label: "legacy", confidence: 0.81, pitch_class: 3, quality: "minor" },
      ],
    });

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openPlaybackWorkspace(user);
    await switchToChordsOnly(user);
    expect(getByAriaKeyLabel(screen.getByRole("group", { name: "Current chord card" }), "D#m / Ebm")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Project" }));
    await openStudioPanel(user);
    await ensureInspectorVisible(user);
    const sourceKeyCard = screen.getByText("Source Key", { selector: "span" }).closest("div") as HTMLElement;
    expect(getByAriaKeyLabel(sourceKeyCard, "D#m / Ebm")).toBeInTheDocument();
    await openAnalysisPanel(user);
    const estimatedKeyCard = screen.getByText("Estimated Key", { selector: "span" }).closest("div") as HTMLElement;
    expect(getByAriaKeyLabel(estimatedKeyCard, "D#m / Ebm")).toBeInTheDocument();

    await openStudioPanel(user);
    await user.click(screen.getByLabelText("Target Key"));
    const targetKeyList = screen.getByRole("listbox", { name: "Target key options" });
    expect(getAllByAriaKeyLabel(targetKeyList as HTMLElement, "D#m / Ebm").length).toBeGreaterThan(0);
  });

  it("preserves the relative target shift when the detected source key is corrected", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(
      "tuneforge.ui-preferences",
      JSON.stringify({
        defaultSourcesRailCollapsed: false,
        enharmonicDisplayMode: "sharps",
      }),
    );
    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await ensureInspectorVisible(user);
    await user.click(screen.getByLabelText("Raise target key"));

    const targetKeyCard = screen.getAllByText("Target Key", { selector: "span" })[0]?.closest("div") as HTMLElement;
    expect(within(targetKeyCard).getByText("G#")).toBeInTheDocument();

    await openAnalysisPanel(user);
    await user.click(screen.getByText("Correct source key for this project"));
    await user.click(screen.getByLabelText("Project Source Key"));
    await user.click(screen.getByRole("option", { name: "G#" }));

    await openStudioPanel(user);
    const sourceKeyCard = screen.getByText("Source Key", { selector: "span" }).closest("div") as HTMLElement;
    const updatedTargetKeyCard = screen
      .getAllByText("Target Key", { selector: "span" })[0]
      ?.closest("div") as HTMLElement;
    expect(mockUpdateProject).toHaveBeenCalledWith("proj_123", { source_key_override: "8:major" });
    expect(within(sourceKeyCard).getByText("G#")).toBeInTheDocument();
    expect(within(updatedTargetKeyCard).getByText("A")).toBeInTheDocument();
  });

  it("creates a new mix from the project source key override and target controls", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(
      "tuneforge.ui-preferences",
      JSON.stringify({ defaultDurableAudioFormat: "flac" }),
    );
    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await ensureInspectorVisible(user);
    const sourceList = screen.getByRole("group", { name: "Source and mix list" });
    await user.click(within(sourceList).getByRole("button", { name: /Source Track/i }));
    await openAnalysisPanel(user);
    await user.click(screen.getByText("Correct source key for this project"));
    await user.click(screen.getByLabelText("Project Source Key"));
    await user.click(screen.getByRole("option", { name: "A" }));
    await openStudioPanel(user);
    await user.click(screen.getByLabelText("Raise target key"));
    await user.click(screen.getByRole("button", { name: "Create Mix" }));

    expect(mockCreatePreview).toHaveBeenCalledWith(
      "proj_123",
      expect.objectContaining({
        output_format: "flac",
        transpose: { semitones: 1 },
      }),
    );
  });

  it("shifts displayed chords when the detected source key is corrected", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(
      "tuneforge.ui-preferences",
      JSON.stringify({
        defaultSourcesRailCollapsed: false,
        enharmonicDisplayMode: "sharps",
      }),
    );
    setProjectAnalysis("proj_123", {
      project_id: "proj_123",
      estimated_key: "G major",
      key_confidence: 0.82,
      estimated_reference_hz: 431.9,
      tuning_offset_cents: -32,
      tempo_bpm: null,
      analysis_version: "v1",
      created_at: "2026-04-18T13:16:00.000Z",
    });
    setProjectChords("proj_123", {
      project_id: "proj_123",
      backend: "default",
      source_artifact_id: "art_source",
      created_at: "2026-04-18T13:16:00.000Z",
      timeline: [
        { start_seconds: 0, end_seconds: 16, label: "legacy", confidence: 0.81, pitch_class: 7, quality: "major" },
      ],
    });

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await ensureInspectorVisible(user);
    await openAnalysisPanel(user);
    await user.click(screen.getByText("Correct source key for this project"));
    await user.click(screen.getByLabelText("Project Source Key"));
    await user.click(screen.getByRole("option", { name: "A" }));

    await openPlaybackWorkspace(user);
    await switchToChordsOnly(user);
    expect(getByAriaKeyLabel(screen.getByRole("group", { name: "Current chord card" }), "A")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Project" }));
    await openStudioPanel(user);
    const savedMixList = screen.getByRole("group", { name: "Saved mix list" });
    await user.click(within(savedMixList).getByRole("button", { name: /Practice Mix/i }));

    await openPlaybackWorkspace(user);
    await switchToChordsOnly(user);
    expect(getByAriaKeyLabel(screen.getByRole("group", { name: "Current chord card" }), "B")).toBeInTheDocument();
  });

  it("opens project first, then remembers playback workspace and display mode per project", async () => {
    const user = userEvent.setup();
    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Project" })).toHaveAttribute("aria-selected", "true");

    await openPlaybackWorkspace(user);
    await switchToChordsOnly(user);

    expect(screen.getByRole("tab", { name: "Playback" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: "Lyrics" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Chords" })).toHaveAttribute("aria-pressed", "true");
    expect(
      JSON.parse(window.localStorage.getItem("tuneforge.project-playback-state") ?? "{}"),
    ).toMatchObject({
      proj_123: {
        activeWorkspace: "playback",
        playbackDisplayMode: "chords",
      },
    });

    await user.click(screen.getAllByRole("link", { name: "Library" })[0]);
    const reopenDemoLinks = screen.getAllByRole("link", { name: "Open Demo Song project" });
    await user.click(reopenDemoLinks[reopenDemoLinks.length - 1] as HTMLElement);

    expect(await screen.findByRole("tab", { name: "Playback" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: "Lyrics" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Chords" })).toHaveAttribute("aria-pressed", "true");
  });

  it("resolves auto playback display to the available practice view", async () => {
    const user = userEvent.setup();
    setProjectLyrics("proj_123", {
      project_id: "proj_123",
      backend: null,
      source_artifact_id: null,
      source_kind: null,
      source_segments: [],
      segments: [],
      has_user_edits: false,
      created_at: null,
      updated_at: null,
    });

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openPlaybackWorkspace(user);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Lyrics" })).toHaveAttribute("aria-pressed", "false"),
    );
    expect(screen.getByRole("button", { name: "Chords" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("group", { name: "Current chord card" })).toBeInTheDocument();
  });

  it("persists playback follow toggles per project", async () => {
    const user = userEvent.setup();
    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openPlaybackWorkspace(user);

    const lyricsFollow = screen.getByRole("button", { name: "Lyrics Follow" });
    await user.click(lyricsFollow);

    expect(lyricsFollow).toHaveAttribute("aria-pressed", "false");
    expect(
      JSON.parse(window.localStorage.getItem("tuneforge.project-playback-state") ?? "{}"),
    ).toMatchObject({
      proj_123: {
        lyricsFollowEnabled: false,
        chordsFollowEnabled: true,
      },
    });

    await user.click(screen.getAllByRole("link", { name: "Library" })[0]);
    const reopenDemoLinks = screen.getAllByRole("link", { name: "Open Demo Song project" });
    await user.click(reopenDemoLinks[reopenDemoLinks.length - 1] as HTMLElement);

    expect(await screen.findByRole("button", { name: "Lyrics Follow" })).toHaveAttribute("aria-pressed", "false");
    await switchToChordsOnly(user);
    expect(screen.getByRole("button", { name: "Chords Follow" })).toHaveAttribute("aria-pressed", "true");
  });

  it("scrolls the page to transport when playback starts from the playback workspace", async () => {
    const user = userEvent.setup();
    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openPlaybackWorkspace(user);
    await switchToLyricsOnly(user);

    const sourceAudio = findAudioByArtifactId("art_source");
    markAudioReady(sourceAudio);
    const scrollIntoView = vi.mocked(window.HTMLElement.prototype.scrollIntoView);
    scrollIntoView.mockClear();

    await user.click(screen.getByRole("button", { name: "Play playback" }));

    await waitFor(() =>
      expect(scrollIntoView).toHaveBeenCalledWith({
        behavior: "smooth",
        block: "end",
      }),
    );
  });

  it("plays from the focused lyric when space starts playback", async () => {
    const user = userEvent.setup();
    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    const sourceAudio = findAudioByArtifactId("art_source");
    markAudioReady(sourceAudio);
    await openPlaybackWorkspace(user);
    await switchToLyricsOnly(user);

    const lyricsTranscript = screen.getByRole("group", { name: "Lyrics transcript" });
    const secondLyric = within(lyricsTranscript).getByRole("button", { name: /0:08/i });
    await user.click(secondLyric);

    expect(sourceAudio.currentTime).toBeCloseTo(8, 3);
    expect(secondLyric).toHaveFocus();
    fireEvent.keyDown(secondLyric, { code: "Space", key: " " });

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Pause playback" })).toBeInTheDocument(),
    );
    expect(sourceAudio.currentTime).toBeCloseTo(8, 3);

    sourceAudio.currentTime = 12.5;
    fireEvent.timeUpdate(sourceAudio);
    fireEvent.keyDown(secondLyric, { code: "Space", key: " " });

    expect(screen.getByRole("button", { name: "Pause playback" })).toBeInTheDocument();
    expect(sourceAudio.currentTime).toBeCloseTo(8, 3);
  });

  it("starts transport playback from a stopped lyric selection", async () => {
    const user = userEvent.setup();
    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    const sourceAudio = findAudioByArtifactId("art_source");
    markAudioReady(sourceAudio);
    await openPlaybackWorkspace(user);
    await switchToLyricsOnly(user);

    const lyricsTranscript = screen.getByRole("group", { name: "Lyrics transcript" });
    const secondLyric = within(lyricsTranscript).getByRole("button", { name: /0:08/i });
    await user.click(secondLyric);
    sourceAudio.currentTime = 0;

    await user.click(screen.getByRole("button", { name: "Play playback" }));

    await waitFor(() => expect(getMockAudioContexts()[0]?.createdSources).toHaveLength(1));
    expect(getMockAudioContexts()[0]?.createdSources[0]?.start.mock.calls[0]?.[1]).toBeCloseTo(
      8,
      3,
    );
    expect(screen.getByRole("button", { name: "Pause playback" })).toBeInTheDocument();
  });

  it("starts transport playback from a stopped chord selection", async () => {
    const user = userEvent.setup();
    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    const sourceAudio = findAudioByArtifactId("art_source");
    markAudioReady(sourceAudio);
    await openPlaybackWorkspace(user);
    await switchToChordsOnly(user);

    const chordTimeline = screen.getByRole("group", { name: "Chord timeline" });
    const secondChord = within(chordTimeline).getByRole("button", { name: /D\s*0:16/ });
    await user.click(secondChord);
    sourceAudio.currentTime = 0;

    await user.click(screen.getByRole("button", { name: "Play playback" }));

    await waitFor(() => expect(getMockAudioContexts()[0]?.createdSources).toHaveLength(1));
    expect(getMockAudioContexts()[0]?.createdSources[0]?.start.mock.calls[0]?.[1]).toBeCloseTo(
      16,
      3,
    );
    expect(screen.getByRole("button", { name: "Pause playback" })).toBeInTheDocument();
  });

  it("does not duplicate the detected key inside the project source key selector", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(
      "tuneforge.ui-preferences",
      JSON.stringify({
        defaultSourcesRailCollapsed: false,
        enharmonicDisplayMode: "sharps",
      }),
    );
    setProjectAnalysis("proj_123", {
      project_id: "proj_123",
      estimated_key: "G# minor",
      key_confidence: 0.82,
      estimated_reference_hz: 431.9,
      tuning_offset_cents: -32,
      tempo_bpm: null,
      analysis_version: "v1",
      created_at: "2026-04-18T13:16:00.000Z",
    });

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await ensureInspectorVisible(user);
    await openAnalysisPanel(user);
    await user.click(screen.getByText("Correct source key for this project"));
    await user.click(screen.getByLabelText("Project Source Key"));

    const sourceKeyList = screen.getByRole("listbox", { name: "Project Source Key options" });
    expect(getAllByAriaKeyLabel(sourceKeyList as HTMLElement, "G#m").length).toBe(1);
  });

  it("caps target key stepping at one octave in either direction", async () => {
    const user = userEvent.setup();
    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await ensureInspectorVisible(user);

    const raiseTargetKeyButton = screen.getByLabelText("Raise target key");
    for (let index = 0; index < 16; index += 1) {
      await user.click(raiseTargetKeyButton);
    }

    expect(raiseTargetKeyButton).toBeDisabled();
    const targetKeyCard = screen
      .getAllByText("Target Key", { selector: "span" })[0]
      ?.closest(".key-shift__card") as HTMLElement;
    expect(within(targetKeyCard).getByText("Shift +12 semitones")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Create Mix" }));

    expect(mockCreatePreview).toHaveBeenCalledWith(
      "proj_123",
      expect.objectContaining({
        output_format: "wav",
        transpose: { semitones: 12 },
      }),
    );
  });

  it("honors the collapsed sources rail preference and expands on demand", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(
      "tuneforge.ui-preferences",
      JSON.stringify({ defaultSourcesRailCollapsed: true }),
    );

    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand sources rail" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Source and mix list" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Expand sources rail" }));

    expect(screen.getByRole("button", { name: "Collapse sources rail" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Source and mix list" })).toBeInTheDocument();
  });

  it("keeps raw artifact summaries compact at minimal information density", async () => {
    const user = userEvent.setup();
    renderApp(["/projects/proj_123"]);

    expect(await screen.findByRole("heading", { name: "Demo Song" })).toBeInTheDocument();
    await openStudioPanel(user);
    await user.click(screen.getByRole("button", { name: "Generate Stems" }));
    await openAnalysisPanel(user);
    await user.click(screen.getByText("Show raw artifacts and processing history"));

    const jobHistory = screen.getByText("Show raw artifacts and processing history").closest("details");
    expect(jobHistory).not.toBeNull();
    expect(within(jobHistory as HTMLElement).queryByText(/Vocal stem \/ two_stem \/ demucs/i)).not.toBeInTheDocument();
    expect(
      within(jobHistory as HTMLElement).queryByText(/Instrumental stem \/ two_stem \/ demucs/i),
    ).not.toBeInTheDocument();
  });
});
