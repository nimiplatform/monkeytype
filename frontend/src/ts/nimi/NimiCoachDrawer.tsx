import {
  createEffect,
  createMemo,
  createSignal,
  For,
  JSXElement,
  onCleanup,
  Show,
} from "solid-js";
import { Fa } from "../components/common/Fa";
import { blurInputElement } from "../input/input-element";
import { streamTopicDrill, streamWeaknessDrill } from "./coach-ai";
import {
  closeCoachDrawer,
  coachActiveTab,
  isCoachDrawerOpen,
  lastGeneratedDrill,
  lastWeaknessSummary,
  nimiSession,
  setCoachActiveTab,
  setLastGeneratedDrill,
  setNimiSession,
} from "./coach-state";
import {
  deleteSavedDrillFromHistory,
  getActiveHistory,
  getGuestHistory,
  getNimiSyncMeta,
  hydrateAccountHistoryFromRemote,
  importGuestHistoryIntoActiveAccount,
  keepGuestHistorySeparate,
  saveAiDrillToHistory,
  setNimiSyncMeta,
} from "./history-store";
import { loadPassageIntoCustomMode } from "./practice-loader";
import { describeBlockedResult } from "./runtime";
import { loadHistoryFromNimiPc, saveHistoryToNimiPc } from "./storage-sync";
import type { NimiDrillStyle, ParsedCoachDrill, SavedAiDrill } from "./types";

const TOPIC_PRESETS: readonly {
  readonly label: string;
  readonly topic: string;
  readonly style: NimiDrillStyle;
}[] = [
  {
    label: "TypeScript Async",
    topic: "TypeScript async/await, generics, interfaces, and Promise error handling",
    style: "code",
  },
  {
    label: "Rust Ownership",
    topic: "Rust ownership, lifetimes, Result, Option, and iterator chains",
    style: "code",
  },
  {
    label: "Python Data",
    topic: "Python list comprehensions, dataclasses, type hints, and dict pipelines",
    style: "code",
  },
  {
    label: "Home-Row Flow",
    topic: "Smooth alternating-hand English prose emphasizing home-row precision and rhythm",
    style: "prose",
  },
  {
    label: "Symbols & Numbers",
    topic: "Technical changelog with brackets, percentages, version numbers, and punctuation",
    style: "mixed",
  },
  {
    label: "Classic Quotes",
    topic: "Concise timeless quotes about focus, craft, and deliberate practice",
    style: "quotes",
  },
];

function formatShortTime(iso: string | null): string {
  if (iso === null || iso === "") return "Never";
  try {
    const date = new Date(iso);
    return date.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export function NimiCoachDrawer(): JSXElement {
  const [weaknessStyle, setWeaknessStyle] = createSignal<NimiDrillStyle>("prose");
  const [wordCount, setWordCount] = createSignal<number>(45);
  const [topicInput, setTopicInput] = createSignal<string>("");
  const [topicStyle, setTopicStyle] = createSignal<NimiDrillStyle>("prose");

  const [streaming, setStreaming] = createSignal<boolean>(false);
  const [streamPreview, setStreamPreview] = createSignal<string>("");
  const [activeDrillSource, setActiveDrillSource] = createSignal<
    "weakness" | "topic"
  >("weakness");
  const [activeDrillTopicLabel, setActiveDrillTopicLabel] = createSignal<string>(
    "Weakness Drill",
  );
  const [notice, setNotice] = createSignal<{
    kind: "info" | "success" | "error";
    text: string;
  } | null>(null);
  const [syncBusy, setSyncBusy] = createSignal<boolean>(false);
  const [syncNotice, setSyncNotice] = createSignal<{
    kind: "info" | "success" | "error";
    text: string;
  } | null>(null);

  let activeAbort: AbortController | null = null;

  const cancelActiveStream = (): void => {
    if (activeAbort) {
      activeAbort.abort();
      activeAbort = null;
    }
  };

  createEffect(() => {
    if (!isCoachDrawerOpen()) return;
    blurInputElement();
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeCoachDrawer();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    onCleanup(() => window.removeEventListener("keydown", onKeyDown, true));
  });

  onCleanup(() => {
    cancelActiveStream();
  });

  const handleGenerateWeaknessDrill = async (): Promise<void> => {
    cancelActiveStream();
    const controller = new AbortController();
    activeAbort = controller;
    setStreaming(true);
    setStreamPreview("");
    setNotice(null);

    const summary = lastWeaknessSummary();
    const outcome = await streamWeaknessDrill({
      analysis: summary,
      style: weaknessStyle(),
      wordCount: wordCount(),
      signal: controller.signal,
      onDelta: (_delta, acc) => setStreamPreview(acc),
    });

    if (activeAbort === controller) {
      activeAbort = null;
    }
    setStreaming(false);

    if (outcome.status === "connection-required") {
      setNotice({
        kind: "info",
        text: describeBlockedResult(outcome.blocked, "AI Weakness Typing Drill"),
      });
      return;
    }
    if (outcome.status === "cancelled") {
      setNotice({ kind: "info", text: "Generation cancelled." });
      return;
    }
    if (outcome.status === "failed") {
      setNotice({ kind: "error", text: outcome.message });
      return;
    }

    setLastGeneratedDrill(outcome.drill);
    setActiveDrillSource("weakness");
    setActiveDrillTopicLabel(
      summary
        ? `${summary.wpm} WPM · ${summary.acc}% acc weakness drill`
        : "Warm-up weakness drill",
    );
    setStreamPreview("");
    setNotice({
      kind: "success",
      text: `Ready: ${outcome.drill.words.length} words generated.`,
    });
  };

  const handleGenerateTopicDrill = async (): Promise<void> => {
    const topic = topicInput().trim();
    if (!topic) {
      setNotice({
        kind: "error",
        text: "Enter a topic, theme, or programming language first.",
      });
      return;
    }
    cancelActiveStream();
    const controller = new AbortController();
    activeAbort = controller;
    setStreaming(true);
    setStreamPreview("");
    setNotice(null);

    const outcome = await streamTopicDrill({
      topic,
      style: topicStyle(),
      wordCount: wordCount(),
      signal: controller.signal,
      onDelta: (_delta, acc) => setStreamPreview(acc),
    });

    if (activeAbort === controller) {
      activeAbort = null;
    }
    setStreaming(false);

    if (outcome.status === "connection-required") {
      setNotice({
        kind: "info",
        text: describeBlockedResult(outcome.blocked, "AI Custom Topic Drill"),
      });
      return;
    }
    if (outcome.status === "cancelled") {
      setNotice({ kind: "info", text: "Generation cancelled." });
      return;
    }
    if (outcome.status === "failed") {
      setNotice({ kind: "error", text: outcome.message });
      return;
    }

    setLastGeneratedDrill(outcome.drill);
    setActiveDrillSource("topic");
    setActiveDrillTopicLabel(topic.slice(0, 64));
    setStreamPreview("");
    setNotice({
      kind: "success",
      text: `Ready: ${outcome.drill.words.length} words generated.`,
    });
  };

  const handlePracticeDrill = async (
    drill: ParsedCoachDrill | SavedAiDrill,
  ): Promise<void> => {
    await loadPassageIntoCustomMode(drill.words, drill.title);
  };

  const handleSaveCurrentDrill = (): void => {
    const drill = lastGeneratedDrill();
    if (!drill) return;
    saveAiDrillToHistory({
      title: drill.title,
      source: activeDrillSource(),
      topicLabel: activeDrillTopicLabel(),
      coachingTips: drill.coachingTips,
      passage: drill.passage,
      words: drill.words,
    });
    setNotice({
      kind: "success",
      text: nimiSession().connected
        ? "Saved drill to account cache (click Save to Nimi PC in Sync tab to back up)."
        : "Saved drill locally in Guest mode.",
    });
  };

  const handleSaveToNimiPc = async (): Promise<void> => {
    setSyncBusy(true);
    setSyncNotice(null);
    const active = getActiveHistory();
    const result = await saveHistoryToNimiPc(active);
    setSyncBusy(false);

    if (result.status === "connection-required") {
      setSyncNotice({
        kind: "info",
        text: describeBlockedResult(
          result.blocked,
          "Save Typing History to Nimi PC",
        ),
      });
      return;
    }
    if (result.status === "failed") {
      setNimiSyncMeta({
        ...getNimiSyncMeta(),
        status: "error",
        message: result.message,
      });
      setSyncNotice({ kind: "error", text: result.message });
      return;
    }

    setNimiSyncMeta({
      status: "synced",
      lastSyncedAt: result.updatedAt,
      testCount: active.recentTests.length,
      pbCount: Object.keys(active.personalBests).length,
      drillCount: active.savedDrills.length,
      sizeBytes: result.sizeBytes,
      storageKind: result.storageKind,
    });
    setSyncNotice({
      kind: "success",
      text: `Saved ${Object.keys(active.personalBests).length} PBs, ${active.recentTests.length} tests, and ${active.savedDrills.length} drills to Nimi PC.`,
    });
  };

  const handleRestoreFromNimiPc = async (): Promise<void> => {
    setSyncBusy(true);
    setSyncNotice(null);
    const result = await loadHistoryFromNimiPc({ silent: false });
    setSyncBusy(false);

    if (result.status === "connection-required") {
      setSyncNotice({
        kind: "info",
        text: describeBlockedResult(
          result.blocked,
          "Restore Typing History from Nimi PC",
        ),
      });
      return;
    }
    if (result.status === "empty") {
      setSyncNotice({
        kind: "info",
        text: "No saved Monkeytype history found on your Nimi PC yet.",
      });
      return;
    }
    if (result.status === "failed") {
      setSyncNotice({ kind: "error", text: result.message });
      return;
    }

    hydrateAccountHistoryFromRemote(result.history, {
      lastSyncedAt: result.history.updatedAt,
      sizeBytes: result.sizeBytes,
      storageKind: result.storageKind,
    });
    setSyncNotice({
      kind: "success",
      text: `Restored ${Object.keys(result.history.personalBests).length} PBs, ${result.history.recentTests.length} tests, and ${result.history.savedDrills.length} drills from Nimi PC.`,
    });
  };

  const handleImportGuestData = (): void => {
    const viewKey = nimiSession().viewKey;
    if (viewKey === null || viewKey === "") return;
    importGuestHistoryIntoActiveAccount(viewKey);
    setNimiSession((prev) => ({ ...prev, pendingGuestImport: false }));
    setSyncNotice({
      kind: "success",
      text: "Imported guest PBs, tests, and drills into this session. Click Save to Nimi PC to confirm backup.",
    });
  };

  const handleKeepGuestSeparate = (): void => {
    const viewKey = nimiSession().viewKey;
    if (viewKey === null || viewKey === "") return;
    keepGuestHistorySeparate(viewKey);
    setNimiSession((prev) => ({ ...prev, pendingGuestImport: false }));
    setSyncNotice({
      kind: "info",
      text: "Kept guest local history separate from your Nimi PC account.",
    });
  };

  const activeHistory = createMemo(() => getActiveHistory());
  const topPbs = createMemo(() =>
    Object.values(activeHistory().personalBests)
      .sort((a, b) => b.wpm - a.wpm)
      .slice(0, 6),
  );
  const guestCounts = createMemo(() => {
    const g = getGuestHistory();
    return {
      tests: g.recentTests.length,
      pbs: Object.keys(g.personalBests).length,
      drills: g.savedDrills.length,
    };
  });

  const tabButtonStyle = (active: boolean): Record<string, string> => ({
    background: active ? "var(--main-color)" : "var(--sub-alt-color)",
    color: active ? "var(--bg-color)" : "var(--sub-color)",
    border: "1px solid transparent",
    "border-radius": "0.5rem",
    padding: "0.45rem 0.75rem",
    "font-size": "0.8rem",
    "font-weight": "600",
    cursor: "pointer",
    display: "inline-flex",
    "align-items": "center",
    gap: "0.4rem",
  });

  return (
    <Show when={isCoachDrawerOpen()}>
      <div
        id="nimiCoachBackdrop"
        data-nimi-coach-root="true"
        role="dialog"
        aria-modal="true"
        aria-label="Nimi AI Typing Coach"
        onClick={(e) => {
          if (e.target === e.currentTarget) closeCoachDrawer();
        }}
        style={{
          position: "fixed",
          inset: "0",
          "z-index": "950",
          background: "rgba(0, 0, 0, 0.52)",
          display: "flex",
          "justify-content": "flex-end",
        }}
      >
        <aside
          data-nimi-coach-root="true"
          style={{
            width: "min(460px, 94vw)",
            height: "100%",
            background: "var(--bg-color)",
            color: "var(--text-color)",
            "border-left": "1px solid var(--sub-alt-color)",
            display: "flex",
            "flex-direction": "column",
            "box-shadow": "-8px 0 32px rgba(0, 0, 0, 0.35)",
            overflow: "hidden",
          }}
        >
          {/* Header */}
          <div
            style={{
              padding: "1rem 1.25rem",
              "border-bottom": "1px solid var(--sub-alt-color)",
              display: "flex",
              "align-items": "center",
              "justify-content": "space-between",
              gap: "0.75rem",
            }}
          >
            <div style={{ display: "flex", "align-items": "center", gap: "0.6rem" }}>
              <Fa icon="fa-robot" fixedWidth class="text-main" />
              <div>
                <div style={{ "font-weight": "700", "font-size": "1rem" }}>
                  Nimi AI Typing Coach
                </div>
                <div style={{ "font-size": "0.72rem", color: "var(--sub-color)" }}>
                  Targeted drills &amp; Nimi PC history sync
                </div>
              </div>
            </div>
            <div style={{ display: "flex", "align-items": "center", gap: "0.5rem" }}>
              <nimi-model-pill slot-id="coach"></nimi-model-pill>
              <button
                type="button"
                aria-label="Close AI Typing Coach"
                onClick={closeCoachDrawer}
                style={{
                  background: "var(--sub-alt-color)",
                  color: "var(--text-color)",
                  border: "none",
                  "border-radius": "0.5rem",
                  width: "2rem",
                  height: "2rem",
                  cursor: "pointer",
                  display: "inline-flex",
                  "align-items": "center",
                  "justify-content": "center",
                }}
              >
                <Fa icon="fa-times" />
              </button>
            </div>
          </div>

          {/* Tab Strip */}
          <div
            style={{
              padding: "0.75rem 1.25rem",
              display: "flex",
              gap: "0.5rem",
              "border-bottom": "1px solid var(--sub-alt-color)",
              "flex-wrap": "wrap",
            }}
          >
            <button
              type="button"
              data-coach-tab="weakness"
              style={tabButtonStyle(coachActiveTab() === "weakness")}
              onClick={() => setCoachActiveTab("weakness")}
            >
              <Fa icon="fa-bolt" fixedWidth />
              Weakness Drill
            </button>
            <button
              type="button"
              data-coach-tab="topic"
              style={tabButtonStyle(coachActiveTab() === "topic")}
              onClick={() => setCoachActiveTab("topic")}
            >
              <Fa icon="fa-code" fixedWidth />
              Topic / Code
            </button>
            <button
              type="button"
              data-coach-tab="sync"
              style={tabButtonStyle(coachActiveTab() === "sync")}
              onClick={() => setCoachActiveTab("sync")}
            >
              <Fa icon="fa-history" fixedWidth />
              History &amp; PC Sync
            </button>
          </div>

          {/* Scrollable Body */}
          <div
            style={{
              flex: "1",
              "overflow-y": "auto",
              padding: "1rem 1.25rem",
              display: "flex",
              "flex-direction": "column",
              gap: "1rem",
            }}
          >
            {/* Guest Import One-Time Prompt */}
            <Show when={nimiSession().pendingGuestImport}>
              <div
                data-testid="nimi-guest-import-banner"
                style={{
                  background: "var(--sub-alt-color)",
                  border: "1px solid var(--main-color)",
                  "border-radius": "0.65rem",
                  padding: "0.85rem",
                  display: "flex",
                  "flex-direction": "column",
                  gap: "0.55rem",
                }}
              >
                <div style={{ "font-size": "0.82rem", "font-weight": "600" }}>
                  Local Guest History Detected
                </div>
                <div style={{ "font-size": "0.76rem", color: "var(--sub-color)" }}>
                  Found {guestCounts().pbs} PB(s), {guestCounts().tests} test(s), and{" "}
                  {guestCounts().drills} saved drill(s) from Guest Preview. Import them
                  into your connected Nimi account or keep them separate?
                </div>
                <div style={{ display: "flex", gap: "0.5rem" }}>
                  <button
                    type="button"
                    onClick={handleImportGuestData}
                    style={{
                      background: "var(--main-color)",
                      color: "var(--bg-color)",
                      border: "none",
                      "border-radius": "0.45rem",
                      padding: "0.4rem 0.7rem",
                      "font-size": "0.76rem",
                      "font-weight": "600",
                      cursor: "pointer",
                    }}
                  >
                    Import Guest Data
                  </button>
                  <button
                    type="button"
                    onClick={handleKeepGuestSeparate}
                    style={{
                      background: "transparent",
                      color: "var(--text-color)",
                      border: "1px solid var(--sub-color)",
                      "border-radius": "0.45rem",
                      padding: "0.4rem 0.7rem",
                      "font-size": "0.76rem",
                      cursor: "pointer",
                    }}
                  >
                    Keep Separate
                  </button>
                </div>
              </div>
            </Show>

            {/* Tab 1: Targeted Weakness Drill */}
            <Show when={coachActiveTab() === "weakness"}>
              <div
                style={{
                  background: "var(--sub-alt-color)",
                  "border-radius": "0.65rem",
                  padding: "0.85rem",
                  display: "flex",
                  "flex-direction": "column",
                  gap: "0.6rem",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    "justify-content": "space-between",
                    "align-items": "center",
                  }}
                >
                  <span style={{ "font-size": "0.82rem", "font-weight": "600" }}>
                    Recent Test Telemetry
                  </span>
                  <Show when={lastWeaknessSummary()}>
                    {(s) => (
                      <span style={{ "font-size": "0.75rem", color: "var(--main-color)" }}>
                        {s().wpm} WPM · {s().acc}% acc · {s().consistency}% cons
                      </span>
                    )}
                  </Show>
                </div>

                <Show
                  when={lastWeaknessSummary()}
                  fallback={
                    <div style={{ "font-size": "0.78rem", color: "var(--sub-color)" }}>
                      Complete any typing test to capture missed keys, weak bigrams,
                      and slow characters—or generate a balanced warm-up drill now.
                    </div>
                  }
                >
                  {(summary) => (
                    <div
                      style={{
                        display: "flex",
                        "flex-direction": "column",
                        gap: "0.5rem",
                        "font-size": "0.76rem",
                      }}
                    >
                      <Show when={summary().missedKeys.length > 0}>
                        <div>
                          <div style={{ color: "var(--sub-color)", "margin-bottom": "0.25rem" }}>
                            Missed Keys
                          </div>
                          <div style={{ display: "flex", "flex-wrap": "wrap", gap: "0.35rem" }}>
                            <For each={summary().missedKeys.slice(0, 6)}>
                              {(k) => (
                                <span
                                  style={{
                                    background: "var(--bg-color)",
                                    color: "var(--error-color)",
                                    padding: "0.2rem 0.45rem",
                                    "border-radius": "0.35rem",
                                    "font-family": "var(--font)",
                                  }}
                                >
                                  {k.expected} ({k.count}x)
                                </span>
                              )}
                            </For>
                          </div>
                        </div>
                      </Show>

                      <Show when={summary().weakBigrams.length > 0}>
                        <div>
                          <div style={{ color: "var(--sub-color)", "margin-bottom": "0.25rem" }}>
                            Weak / Slow Bigrams
                          </div>
                          <div style={{ display: "flex", "flex-wrap": "wrap", gap: "0.35rem" }}>
                            <For each={summary().weakBigrams.slice(0, 6)}>
                              {(b) => (
                                <span
                                  style={{
                                    background: "var(--bg-color)",
                                    color: "var(--main-color)",
                                    padding: "0.2rem 0.45rem",
                                    "border-radius": "0.35rem",
                                    "font-family": "var(--font)",
                                  }}
                                >
                                  {b.bigram} ({b.avgMs}ms)
                                </span>
                              )}
                            </For>
                          </div>
                        </div>
                      </Show>

                      <Show when={summary().missedWords.length > 0}>
                        <div style={{ color: "var(--sub-color)" }}>
                          Missed words:{" "}
                          <span style={{ color: "var(--text-color)" }}>
                            {summary()
                              .missedWords.slice(0, 6)
                              .map((w) => w.word)
                              .join(", ")}
                          </span>
                        </div>
                      </Show>
                    </div>
                  )}
                </Show>
              </div>

              {/* Controls */}
              <div style={{ display: "flex", gap: "0.6rem", "flex-wrap": "wrap" }}>
                <label style={{ flex: "1", "min-width": "130px", "font-size": "0.75rem" }}>
                  <span style={{ display: "block", color: "var(--sub-color)", "margin-bottom": "0.25rem" }}>
                    Drill Style
                  </span>
                  <select
                    value={weaknessStyle()}
                    onChange={(e) =>
                      setWeaknessStyle(e.currentTarget.value as NimiDrillStyle)
                    }
                    style={{
                      width: "100%",
                      background: "var(--sub-alt-color)",
                      color: "var(--text-color)",
                      border: "1px solid transparent",
                      "border-radius": "0.45rem",
                      padding: "0.45rem 0.6rem",
                    }}
                  >
                    <option value="prose">Flowing Prose</option>
                    <option value="code">Code Tokens</option>
                    <option value="quotes">Quotes</option>
                    <option value="mixed">Technical Mixed</option>
                  </select>
                </label>

                <label style={{ flex: "1", "min-width": "130px", "font-size": "0.75rem" }}>
                  <span style={{ display: "block", color: "var(--sub-color)", "margin-bottom": "0.25rem" }}>
                    Passage Length
                  </span>
                  <select
                    value={wordCount()}
                    onChange={(e) => setWordCount(Number(e.currentTarget.value))}
                    style={{
                      width: "100%",
                      background: "var(--sub-alt-color)",
                      color: "var(--text-color)",
                      border: "1px solid transparent",
                      "border-radius": "0.45rem",
                      padding: "0.45rem 0.6rem",
                    }}
                  >
                    <option value={25}>Short (~25 words)</option>
                    <option value={45}>Medium (~45 words)</option>
                    <option value={70}>Long (~70 words)</option>
                  </select>
                </label>
              </div>

              <div style={{ display: "flex", gap: "0.5rem" }}>
                <button
                  type="button"
                  data-testid="nimi-generate-weakness-btn"
                  disabled={streaming()}
                  onClick={() => void handleGenerateWeaknessDrill()}
                  style={{
                    flex: "1",
                    background: "var(--main-color)",
                    color: "var(--bg-color)",
                    border: "none",
                    "border-radius": "0.5rem",
                    padding: "0.65rem 0.9rem",
                    "font-weight": "700",
                    "font-size": "0.84rem",
                    cursor: streaming() ? "wait" : "pointer",
                    display: "inline-flex",
                    "align-items": "center",
                    "justify-content": "center",
                    gap: "0.45rem",
                    opacity: streaming() ? "0.75" : "1",
                  }}
                >
                  <Fa icon="fa-magic" fixedWidth />
                  {streaming() ? "Generating Drill..." : "Generate Weakness Drill"}
                </button>
                <Show when={streaming()}>
                  <button
                    type="button"
                    onClick={cancelActiveStream}
                    style={{
                      background: "var(--error-color)",
                      color: "var(--bg-color)",
                      border: "none",
                      "border-radius": "0.5rem",
                      padding: "0.65rem 0.85rem",
                      "font-weight": "700",
                      cursor: "pointer",
                      display: "inline-flex",
                      "align-items": "center",
                      gap: "0.35rem",
                    }}
                  >
                    <Fa icon="fa-stop" />
                    Stop
                  </button>
                </Show>
              </div>
            </Show>

            {/* Tab 2: Topic / Code Generator */}
            <Show when={coachActiveTab() === "topic"}>
              <div style={{ display: "flex", "flex-direction": "column", gap: "0.7rem" }}>
                <div style={{ display: "flex", "flex-wrap": "wrap", gap: "0.35rem" }}>
                  <For each={TOPIC_PRESETS}>
                    {(preset) => (
                      <button
                        type="button"
                        onClick={() => {
                          setTopicInput(preset.topic);
                          setTopicStyle(preset.style);
                        }}
                        style={{
                          background: "var(--sub-alt-color)",
                          color: "var(--text-color)",
                          border: "1px solid transparent",
                          "border-radius": "999px",
                          padding: "0.25rem 0.65rem",
                          "font-size": "0.74rem",
                          cursor: "pointer",
                        }}
                      >
                        {preset.label}
                      </button>
                    )}
                  </For>
                </div>

                <label style={{ "font-size": "0.76rem" }}>
                  <span style={{ display: "block", color: "var(--sub-color)", "margin-bottom": "0.3rem" }}>
                    Topic, Domain, or Programming Language
                  </span>
                      <textarea
                        data-testid="nimi-topic-input"
                        rows={3}
                        placeholder="e.g. TypeScript generics & async streams, Rust borrow checker, space exploration quotes, Linux CLI commands..."
                        value={topicInput()}
                        onInput={(e) => setTopicInput(e.currentTarget.value)}
                        style={{
                          width: "100%",
                          background: "var(--sub-alt-color)",
                          color: "var(--text-color)",
                          border: "1px solid var(--sub-color)",
                          "border-radius": "0.5rem",
                          padding: "0.6rem 0.75rem",
                          "font-size": "0.82rem",
                          resize: "vertical",
                        }}
                      ></textarea>
                </label>

                <div style={{ display: "flex", gap: "0.6rem" }}>
                  <label style={{ flex: "1", "font-size": "0.75rem" }}>
                    <span style={{ display: "block", color: "var(--sub-color)", "margin-bottom": "0.25rem" }}>
                      Style
                    </span>
                    <select
                      value={topicStyle()}
                      onChange={(e) =>
                        setTopicStyle(e.currentTarget.value as NimiDrillStyle)
                      }
                      style={{
                        width: "100%",
                        background: "var(--sub-alt-color)",
                        color: "var(--text-color)",
                        border: "none",
                        "border-radius": "0.45rem",
                        padding: "0.45rem 0.6rem",
                      }}
                    >
                      <option value="prose">Prose</option>
                      <option value="code">Code Snippet</option>
                      <option value="quotes">Quotes</option>
                      <option value="mixed">Technical Mixed</option>
                    </select>
                  </label>
                  <label style={{ flex: "1", "font-size": "0.75rem" }}>
                    <span style={{ display: "block", color: "var(--sub-color)", "margin-bottom": "0.25rem" }}>
                      Length
                    </span>
                    <select
                      value={wordCount()}
                      onChange={(e) => setWordCount(Number(e.currentTarget.value))}
                      style={{
                        width: "100%",
                        background: "var(--sub-alt-color)",
                        color: "var(--text-color)",
                        border: "none",
                        "border-radius": "0.45rem",
                        padding: "0.45rem 0.6rem",
                      }}
                    >
                      <option value={25}>~25 words</option>
                      <option value={45}>~45 words</option>
                      <option value={70}>~70 words</option>
                    </select>
                  </label>
                </div>

                <div style={{ display: "flex", gap: "0.5rem" }}>
                  <button
                    type="button"
                    data-testid="nimi-generate-topic-btn"
                    disabled={streaming()}
                    onClick={() => void handleGenerateTopicDrill()}
                    style={{
                      flex: "1",
                      background: "var(--main-color)",
                      color: "var(--bg-color)",
                      border: "none",
                      "border-radius": "0.5rem",
                      padding: "0.65rem 0.9rem",
                      "font-weight": "700",
                      "font-size": "0.84rem",
                      cursor: streaming() ? "wait" : "pointer",
                      display: "inline-flex",
                      "align-items": "center",
                      "justify-content": "center",
                      gap: "0.45rem",
                    }}
                  >
                    <Fa icon="fa-code" fixedWidth />
                    {streaming() ? "Generating..." : "Generate Custom Passage"}
                  </button>
                  <Show when={streaming()}>
                    <button
                      type="button"
                      onClick={cancelActiveStream}
                      style={{
                        background: "var(--error-color)",
                        color: "var(--bg-color)",
                        border: "none",
                        "border-radius": "0.5rem",
                        padding: "0.65rem 0.85rem",
                        "font-weight": "700",
                        cursor: "pointer",
                      }}
                    >
                      <Fa icon="fa-stop" /> Stop
                    </button>
                  </Show>
                </div>
              </div>
            </Show>

            {/* Shared Stream / Result Card (for Weakness & Topic tabs) */}
            <Show when={coachActiveTab() !== "sync"}>
              <Show when={notice()}>
                {(n) => (
                  <div
                    role="status"
                    style={{
                      padding: "0.65rem 0.8rem",
                      "border-radius": "0.5rem",
                      "font-size": "0.78rem",
                      background: "var(--sub-alt-color)",
                      color:
                        n().kind === "error"
                          ? "var(--error-color)"
                          : n().kind === "success"
                            ? "var(--main-color)"
                            : "var(--text-color)",
                    }}
                  >
                    {n().text}
                  </div>
                )}
              </Show>

              <Show when={streaming() && streamPreview().length > 0}>
                <div
                  style={{
                    background: "var(--sub-alt-color)",
                    "border-radius": "0.65rem",
                    padding: "0.85rem",
                    "font-size": "0.78rem",
                    "white-space": "pre-wrap",
                    "font-family": "var(--font)",
                    color: "var(--text-color)",
                  }}
                >
                  {streamPreview()}
                </div>
              </Show>

              <Show when={!streaming() && lastGeneratedDrill()}>
                {(drill) => (
                  <div
                    data-testid="nimi-generated-drill-card"
                    style={{
                      background: "var(--sub-alt-color)",
                      "border-radius": "0.65rem",
                      padding: "0.95rem",
                      display: "flex",
                      "flex-direction": "column",
                      gap: "0.7rem",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        "justify-content": "space-between",
                        "align-items": "center",
                        gap: "0.5rem",
                      }}
                    >
                      <span style={{ "font-weight": "700", "font-size": "0.9rem" }}>
                        {drill().title}
                      </span>
                      <span style={{ "font-size": "0.72rem", color: "var(--sub-color)" }}>
                        {drill().words.length} words
                      </span>
                    </div>

                    <Show when={drill().coachingTips.length > 0}>
                      <ul
                        style={{
                          margin: "0",
                          "padding-left": "1.1rem",
                          "font-size": "0.76rem",
                          color: "var(--sub-color)",
                          display: "flex",
                          "flex-direction": "column",
                          gap: "0.25rem",
                        }}
                      >
                        <For each={drill().coachingTips}>
                          {(tip) => <li>{tip}</li>}
                        </For>
                      </ul>
                    </Show>

                    <div
                      style={{
                        background: "var(--bg-color)",
                        "border-radius": "0.5rem",
                        padding: "0.75rem",
                        "font-family": "var(--font)",
                        "font-size": "0.82rem",
                        "line-height": "1.6",
                        color: "var(--text-color)",
                      }}
                    >
                      {drill().passage}
                    </div>

                    <div style={{ display: "flex", gap: "0.5rem" }}>
                      <button
                        type="button"
                        data-testid="nimi-practice-now-btn"
                        onClick={() => void handlePracticeDrill(drill())}
                        style={{
                          flex: "1",
                          background: "var(--main-color)",
                          color: "var(--bg-color)",
                          border: "none",
                          "border-radius": "0.5rem",
                          padding: "0.6rem 0.85rem",
                          "font-weight": "700",
                          "font-size": "0.82rem",
                          cursor: "pointer",
                          display: "inline-flex",
                          "align-items": "center",
                          "justify-content": "center",
                          gap: "0.4rem",
                        }}
                      >
                        <Fa icon="fa-play" fixedWidth />
                        Practice This Passage Now
                      </button>
                      <button
                        type="button"
                        onClick={handleSaveCurrentDrill}
                        style={{
                          background: "var(--bg-color)",
                          color: "var(--text-color)",
                          border: "1px solid var(--sub-color)",
                          "border-radius": "0.5rem",
                          padding: "0.6rem 0.8rem",
                          "font-size": "0.8rem",
                          cursor: "pointer",
                          display: "inline-flex",
                          "align-items": "center",
                          gap: "0.35rem",
                        }}
                      >
                        <Fa icon="fa-bookmark" fixedWidth />
                        Save
                      </button>
                    </div>
                  </div>
                )}
              </Show>
            </Show>

            {/* Tab 3: History & Nimi PC Sync */}
            <Show when={coachActiveTab() === "sync"}>
              <div
                style={{
                  background: "var(--sub-alt-color)",
                  "border-radius": "0.65rem",
                  padding: "0.9rem",
                  display: "flex",
                  "flex-direction": "column",
                  gap: "0.65rem",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    "justify-content": "space-between",
                    "align-items": "center",
                  }}
                >
                  <span style={{ "font-weight": "700", "font-size": "0.86rem" }}>
                    Nimi PC History Sync
                  </span>
                  <span style={{ "font-size": "0.74rem", color: "var(--main-color)" }}>
                    {nimiSession().connected
                      ? getNimiSyncMeta().status === "synced"
                        ? "Synced"
                        : getNimiSyncMeta().status === "unsynced"
                          ? "Unsaved local changes"
                          : "Ready"
                      : "Guest Local Only"}
                  </span>
                </div>
                <div style={{ "font-size": "0.76rem", color: "var(--sub-color)" }}>
                  {nimiSession().connected
                    ? `Connected as ${nimiSession().displayName ?? "Nimi account"} · Last confirmed sync: ${formatShortTime(getNimiSyncMeta().lastSyncedAt)}`
                    : "Your personal bests, session history, and saved drills are stored locally in this browser. Connect Nimi PC to back up explicitly."}
                </div>
                <div style={{ display: "flex", gap: "0.5rem" }}>
                  <button
                    type="button"
                    data-testid="nimi-sync-save-btn"
                    disabled={syncBusy()}
                    onClick={() => void handleSaveToNimiPc()}
                    style={{
                      flex: "1",
                      background: "var(--main-color)",
                      color: "var(--bg-color)",
                      border: "none",
                      "border-radius": "0.5rem",
                      padding: "0.55rem 0.75rem",
                      "font-weight": "700",
                      "font-size": "0.78rem",
                      cursor: syncBusy() ? "wait" : "pointer",
                      display: "inline-flex",
                      "align-items": "center",
                      "justify-content": "center",
                      gap: "0.4rem",
                    }}
                  >
                    <Fa icon="fa-cloud-upload-alt" fixedWidth />
                    Save to Nimi PC
                  </button>
                  <button
                    type="button"
                    data-testid="nimi-sync-restore-btn"
                    disabled={syncBusy()}
                    onClick={() => void handleRestoreFromNimiPc()}
                    style={{
                      flex: "1",
                      background: "var(--bg-color)",
                      color: "var(--text-color)",
                      border: "1px solid var(--sub-color)",
                      "border-radius": "0.5rem",
                      padding: "0.55rem 0.75rem",
                      "font-weight": "600",
                      "font-size": "0.78rem",
                      cursor: syncBusy() ? "wait" : "pointer",
                      display: "inline-flex",
                      "align-items": "center",
                      "justify-content": "center",
                      gap: "0.4rem",
                    }}
                  >
                    <Fa icon="fa-cloud-download-alt" fixedWidth />
                    Restore from PC
                  </button>
                </div>
                <Show when={syncNotice()}>
                  {(sn) => (
                    <div
                      role="status"
                      style={{
                        "font-size": "0.75rem",
                        color:
                          sn().kind === "error"
                            ? "var(--error-color)"
                            : sn().kind === "success"
                              ? "var(--main-color)"
                              : "var(--text-color)",
                      }}
                    >
                      {sn().text}
                    </div>
                  )}
                </Show>
              </div>

              {/* Personal Bests */}
              <div style={{ display: "flex", "flex-direction": "column", gap: "0.45rem" }}>
                <div style={{ "font-weight": "700", "font-size": "0.82rem", display: "flex", "align-items": "center", gap: "0.4rem" }}>
                  <Fa icon="fa-trophy" class="text-main" />
                  Personal Bests ({Object.keys(activeHistory().personalBests).length})
                </div>
                <Show
                  when={topPbs().length > 0}
                  fallback={
                    <div style={{ "font-size": "0.76rem", color: "var(--sub-color)" }}>
                      Finish a typing test to record your first local Personal Best.
                    </div>
                  }
                >
                  <div
                    style={{
                      display: "grid",
                      "grid-template-columns": "repeat(2, minmax(0, 1fr))",
                      gap: "0.5rem",
                    }}
                  >
                    <For each={topPbs()}>
                      {(pb) => (
                        <div
                          style={{
                            background: "var(--sub-alt-color)",
                            "border-radius": "0.5rem",
                            padding: "0.6rem 0.75rem",
                          }}
                        >
                          <div style={{ "font-size": "0.7rem", color: "var(--sub-color)" }}>
                            {pb.mode} {pb.mode2} · {pb.language}
                          </div>
                          <div
                            style={{
                              "font-size": "1.1rem",
                              "font-weight": "700",
                              color: "var(--main-color)",
                            }}
                          >
                            {Math.round(pb.wpm)} WPM
                          </div>
                          <div style={{ "font-size": "0.72rem", color: "var(--sub-color)" }}>
                            {pb.acc}% acc
                          </div>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              </div>

              {/* Saved AI Drills */}
              <div style={{ display: "flex", "flex-direction": "column", gap: "0.45rem" }}>
                <div style={{ "font-weight": "700", "font-size": "0.82rem" }}>
                  Saved AI Drills ({activeHistory().savedDrills.length})
                </div>
                <Show
                  when={activeHistory().savedDrills.length > 0}
                  fallback={
                    <div style={{ "font-size": "0.76rem", color: "var(--sub-color)" }}>
                      Generate a drill and click Save to build your reusable practice library.
                    </div>
                  }
                >
                  <div style={{ display: "flex", "flex-direction": "column", gap: "0.45rem" }}>
                    <For each={activeHistory().savedDrills}>
                      {(drill) => (
                        <div
                          style={{
                            background: "var(--sub-alt-color)",
                            "border-radius": "0.5rem",
                            padding: "0.65rem 0.75rem",
                            display: "flex",
                            "justify-content": "space-between",
                            "align-items": "center",
                            gap: "0.5rem",
                          }}
                        >
                          <div style={{ "min-width": "0", flex: "1" }}>
                            <div
                              style={{
                                "font-weight": "600",
                                "font-size": "0.8rem",
                                "white-space": "nowrap",
                                overflow: "hidden",
                                "text-overflow": "ellipsis",
                              }}
                            >
                              {drill.title}
                            </div>
                            <div style={{ "font-size": "0.7rem", color: "var(--sub-color)" }}>
                              {drill.words.length} words · {drill.source}
                            </div>
                          </div>
                          <div style={{ display: "flex", gap: "0.35rem" }}>
                            <button
                              type="button"
                              aria-label={`Practice ${drill.title}`}
                              onClick={() => void handlePracticeDrill(drill)}
                              style={{
                                background: "var(--main-color)",
                                color: "var(--bg-color)",
                                border: "none",
                                "border-radius": "0.4rem",
                                padding: "0.35rem 0.55rem",
                                "font-size": "0.74rem",
                                cursor: "pointer",
                              }}
                            >
                              <Fa icon="fa-play" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete ${drill.title}`}
                              onClick={() => deleteSavedDrillFromHistory(drill.id)}
                              style={{
                                background: "transparent",
                                color: "var(--sub-color)",
                                border: "1px solid var(--sub-color)",
                                "border-radius": "0.4rem",
                                padding: "0.35rem 0.5rem",
                                "font-size": "0.74rem",
                                cursor: "pointer",
                              }}
                            >
                              <Fa icon="fa-trash" />
                            </button>
                          </div>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              </div>

              {/* Recent Sessions */}
              <div style={{ display: "flex", "flex-direction": "column", gap: "0.45rem" }}>
                <div style={{ "font-weight": "700", "font-size": "0.82rem" }}>
                  Recent Tests ({activeHistory().recentTests.length})
                </div>
                <Show
                  when={activeHistory().recentTests.length > 0}
                  fallback={
                    <div style={{ "font-size": "0.76rem", color: "var(--sub-color)" }}>
                      No completed tests recorded yet.
                    </div>
                  }
                >
                  <div style={{ display: "flex", "flex-direction": "column", gap: "0.35rem" }}>
                    <For each={activeHistory().recentTests.slice(0, 10)}>
                      {(item) => (
                        <div
                          style={{
                            background: "var(--sub-alt-color)",
                            "border-radius": "0.45rem",
                            padding: "0.45rem 0.7rem",
                            display: "flex",
                            "justify-content": "space-between",
                            "align-items": "center",
                            "font-size": "0.76rem",
                          }}
                        >
                          <div>
                            <strong style={{ color: "var(--main-color)" }}>
                              {Math.round(item.wpm)} WPM
                            </strong>{" "}
                            · {item.acc}% acc
                            <Show when={item.isPb}>
                              <span
                                style={{
                                  "margin-left": "0.4rem",
                                  color: "var(--main-color)",
                                  "font-weight": "700",
                                  "font-size": "0.68rem",
                                }}
                              >
                                PB
                              </span>
                            </Show>
                          </div>
                          <div style={{ color: "var(--sub-color)", "font-size": "0.72rem" }}>
                            {item.mode} {item.mode2}
                          </div>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
            </Show>
          </div>
        </aside>
      </div>
    </Show>
  );
}
