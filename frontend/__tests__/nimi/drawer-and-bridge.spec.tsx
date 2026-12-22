import { NIMI_CONNECTION_REQUIRED_REASON_CODE } from "@nimiplatform/app-shell";
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/ts/nimi/practice-loader", () => ({
  loadPassageIntoCustomMode: vi.fn(async () => true),
}));

import type { NimiAppScope } from "@nimiplatform/app-shell";

import type { NimiMonkeytypeHistoryV1 } from "../../src/ts/nimi/types";

import {
  closeCoachDrawer,
  lastGeneratedDrill,
  lastTestIsLocalPb,
  lastWeaknessSummary,
  openCoachDrawer,
  setLastGeneratedDrill,
  setLastTestIsLocalPb,
  setLastWeaknessSummary,
} from "../../src/ts/nimi/coach-state";
import {
  activateAccountHistoryBucket,
  createEmptyHistory,
  deleteSavedDrillFromHistory,
  getAccountHistory,
  getActiveAccountViewKey,
  getActiveHistory,
  getGuestHistory,
  getNimiSyncMeta,
  GUEST_HISTORY_STORAGE_KEY,
  hydrateAccountHistoryFromRemote,
  isAccountHistoryHydrated,
  markAccountHistoryHydrated,
  purgeAuthenticatedHistoryCache,
  recordLocalCompletedTest,
  resetHistoryStoreForTest,
  saveAiDrillToHistory,
} from "../../src/ts/nimi/history-store";
import { NimiCoachDrawer } from "../../src/ts/nimi/NimiCoachDrawer";
import { NimiRuntimeBridge } from "../../src/ts/nimi/NimiRuntimeBridge";
import { loadPassageIntoCustomMode } from "../../src/ts/nimi/practice-loader";
import { setRequireRuntimeOverride } from "../../src/ts/nimi/runtime";
import { saveHistoryToNimiPc } from "../../src/ts/nimi/storage-sync";

const activeShellCleanups: (() => void)[] = [];

function mountTestShellForScope(
  viewKey: string,
  scope: NimiAppScope,
): () => void {
  const shell = document.createElement("nimi-shell") as HTMLElement & {
    ready: boolean;
    scope: NimiAppScope | null;
    snapshot: unknown;
    getSlotState: (slotId: string) => null;
  };
  Object.defineProperties(shell, {
    ready: { get: () => true, configurable: true },
    scope: { get: () => scope, configurable: true },
    snapshot: {
      get: () => ({
        revoked: false,
        view: { viewKey, scope },
        identity: {
          status: "signed-in",
          viewKey: "identity-1",
          user: { displayName: "Typist" },
        },
        runtime: { status: "connected", scope },
      }),
      configurable: true,
    },
    getSlotState: { value: () => null, configurable: true },
  });
  const qsSpy = vi
    .spyOn(document, "querySelector")
    .mockImplementation((selector: string) =>
      selector === "nimi-shell" ? shell : null,
    );
  document.body.appendChild(shell);
  let cleaned = false;
  const restore = (): void => {
    if (cleaned) return;
    cleaned = true;
    qsSpy.mockRestore();
    shell.remove();
  };
  activeShellCleanups.push(restore);
  return restore;
}

describe("NimiCoachDrawer & NimiRuntimeBridge Phase 2.2 contract", () => {
  beforeEach(() => {
    localStorage.removeItem(GUEST_HISTORY_STORAGE_KEY);
    closeCoachDrawer();
    setLastGeneratedDrill(null);
    setLastWeaknessSummary(null);
    setLastTestIsLocalPb(false);
    resetHistoryStoreForTest();
  });

  afterEach(() => {
    while (activeShellCleanups.length > 0) {
      activeShellCleanups.pop()?.();
    }
    cleanup();
    closeCoachDrawer();
    setLastGeneratedDrill(null);
    setLastWeaknessSummary(null);
    setLastTestIsLocalPb(false);
    setRequireRuntimeOverride(null);
    localStorage.removeItem(GUEST_HISTORY_STORAGE_KEY);
    resetHistoryStoreForTest();
    document.querySelectorAll("nimi-shell").forEach((el) => el.remove());
  });

  it("renders zero guest-preview badges or forced guest-import banners and returns silently on connection-required", async () => {
    setRequireRuntimeOverride(async () => ({
      ok: false,
      reason: "disconnected",
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: true,
      slotId: "coach",
    }));

    openCoachDrawer("weakness");
    const { container, getByTestId } = render(() => <NimiCoachDrawer />);

    expect(
      container.querySelector("nimi-model-pill[slot-id='coach']"),
    ).not.toBeNull();
    expect(
      container.querySelector("[data-testid='nimi-guest-import-banner']"),
    ).toBeNull();
    expect(container.textContent).not.toMatch(
      /Guest Preview|Guest Local Only|Connected as/i,
    );

    // Triggering AI generation when disconnected returns quietly with zero redundant status banner
    fireEvent.click(getByTestId("nimi-generate-weakness-btn"));
    await Promise.resolve();
    await Promise.resolve();
    expect(container.querySelector("[role='status']")).toBeNull();

    // Switch to History & PC Sync tab: no Guest Local Only / Connected badges, quiet return on save/restore
    const syncTab = container.querySelector<HTMLButtonElement>(
      "[data-coach-tab='sync']",
    );
    expect(syncTab).not.toBeNull();
    if (syncTab) {
      fireEvent.click(syncTab);
    }
    expect(
      container.querySelector("[data-testid='nimi-guest-import-banner']"),
    ).toBeNull();
    expect(container.textContent).not.toMatch(
      /Guest Preview|Guest Local Only|Connected as/i,
    );

    fireEvent.click(getByTestId("nimi-sync-save-btn"));
    await Promise.resolve();
    await Promise.resolve();
    expect(container.querySelector("[role='status']")).toBeNull();

    fireEvent.click(getByTestId("nimi-sync-restore-btn"));
    await Promise.resolve();
    await Promise.resolve();
    expect(container.querySelector("[role='status']")).toBeNull();
  });

  it("preserves active typing drill and history on transient disconnect and only clears private account cache on explicit sign-out", async () => {
    const shell = document.createElement("nimi-shell") as HTMLElement & {
      ready: boolean;
      scope: { viewKey: string } | null;
      snapshot: unknown;
      getSlotState: (slotId: string) => null;
    };
    let currentScope: { viewKey: string } | null = { viewKey: "acct-bridge-1" };
    Object.defineProperties(shell, {
      ready: { get: () => true, configurable: true },
      scope: { get: () => currentScope, configurable: true },
      snapshot: {
        get: () => ({
          revoked: false,
          view: currentScope
            ? { viewKey: currentScope.viewKey, scope: currentScope }
            : null,
          identity: currentScope
            ? {
                status: "signed-in",
                viewKey: currentScope.viewKey,
                user: { displayName: "Typist" },
              }
            : { status: "signed-out" },
          runtime: currentScope
            ? { status: "connected" }
            : { status: "disconnected" },
        }),
        configurable: true,
      },
      getSlotState: { value: () => null, configurable: true },
    });
    const qsSpy = vi
      .spyOn(document, "querySelector")
      .mockImplementation((selector: string) =>
        selector === "nimi-shell" ? shell : null,
      );
    document.body.appendChild(shell);

    // Seed local guest history before connecting
    recordLocalCompletedTest({
      wpm: 88,
      rawWpm: 92,
      acc: 97,
      consistency: 84,
      mode: "time",
      mode2: "30",
      language: "english",
      testDuration: 30,
    });
    expect(getGuestHistory().recentTests).toHaveLength(1);

    setRequireRuntimeOverride(async () => ({
      ok: false,
      reason: "disconnected",
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: false,
    }));

    render(() => <NimiRuntimeBridge />);
    await Promise.resolve();

    // Seed authenticated in-memory history + active AI typing drill
    recordLocalCompletedTest({
      wpm: 118,
      rawWpm: 122,
      acc: 99,
      consistency: 91,
      mode: "time",
      mode2: "30",
      language: "english",
      testDuration: 30,
    });
    setLastGeneratedDrill({
      title: "Bridge Drill",
      coachingTips: ["Keep wrists steady."],
      passage: "steady rhythm keeps accuracy sharp across long passages",
      words: [
        "steady",
        "rhythm",
        "keeps",
        "accuracy",
        "sharp",
        "across",
        "long",
        "passages",
      ],
    });
    expect(getAccountHistory().recentTests).toHaveLength(1);

    // 1. Transient disconnect: MUST preserve both active typing drill AND account history
    currentScope = null;
    shell.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: null,
          viewKey: "acct-bridge-1",
          retained: true,
          reason: "transient-disconnect",
        },
      }),
    );
    expect(getAccountHistory().recentTests).toHaveLength(1);
    expect(getActiveHistory().recentTests).toHaveLength(1);
    expect(lastGeneratedDrill()?.title).toBe("Bridge Drill");

    // 2. Explicit sign-out: clears ONLY private Nimi PC account history cache, preserving guest history and active drill
    shell.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: null,
          viewKey: null,
          retained: false,
          reason: "signed-out",
        },
      }),
    );
    expect(getAccountHistory().recentTests).toHaveLength(0);
    expect(getGuestHistory().recentTests).toHaveLength(1);
    expect(getActiveHistory().recentTests).toHaveLength(1);
    expect(lastGeneratedDrill()?.title).toBe("Bridge Drill");
    qsSpy.mockRestore();
  });

  it("merges in-flight passive Nimi PC hydration without clobbering scores completed during hydration", async () => {
    let resolveRemoteRead!: (value: unknown) => void;
    const remoteReadPromise = new Promise((resolve) => {
      resolveRemoteRead = resolve;
    });

    const shell = document.createElement("nimi-shell") as HTMLElement & {
      ready: boolean;
      scope: NimiAppScope | null;
      snapshot: unknown;
      getSlotState: (slotId: string) => null;
    };
    const currentScope = {
      viewKey: "acct-bridge-merge",
      signal: new AbortController().signal,
      client: {
        storage: {
          readJson: vi.fn(async () => remoteReadPromise),
        },
      },
    } as unknown as NimiAppScope;
    Object.defineProperties(shell, {
      ready: { get: () => true, configurable: true },
      scope: { get: () => currentScope, configurable: true },
      snapshot: {
        get: () => ({
          revoked: false,
          view: { viewKey: currentScope.viewKey, scope: currentScope },
          identity: {
            status: "signed-in",
            viewKey: currentScope.viewKey,
            user: { displayName: "Typist" },
          },
          runtime: { status: "connected" },
        }),
        configurable: true,
      },
      getSlotState: { value: () => null, configurable: true },
    });
    const qsSpy = vi
      .spyOn(document, "querySelector")
      .mockImplementation((selector: string) =>
        selector === "nimi-shell" ? shell : null,
      );
    document.body.appendChild(shell);

    setRequireRuntimeOverride(async () => ({
      ok: true,
      scope: currentScope,
    }));

    render(() => <NimiRuntimeBridge />);
    await Promise.resolve();

    // User finishes a typing test before remote hydration resolves
    recordLocalCompletedTest({
      wpm: 132,
      rawWpm: 136,
      acc: 99.2,
      consistency: 93,
      mode: "time",
      mode2: "30",
      language: "english",
      testDuration: 30,
      timestamp: 1_700_000_002_000,
    });
    expect(getAccountHistory().recentTests).toHaveLength(1);

    // Remote history arrives with an older test
    resolveRemoteRead({
      relativePath: "monkeytype/v1/history.json",
      sizeBytes: 256,
      value: {
        format: "monkeytype.nimi-history/v1",
        schemaVersion: 1,
        updatedAt: "2026-12-20T00:00:00.000Z",
        personalBests: {
          "time|30|english": {
            wpm: 110,
            rawWpm: 115,
            acc: 97,
            consistency: 88,
            timestamp: 1_700_000_001_000,
            mode: "time",
            mode2: "30",
            language: "english",
          },
        },
        recentTests: [
          {
            id: "remote-1",
            timestamp: 1_700_000_001_000,
            wpm: 110,
            rawWpm: 115,
            acc: 97,
            consistency: 88,
            mode: "time",
            mode2: "30",
            language: "english",
            testDuration: 30,
            isPb: true,
          },
        ],
        savedDrills: [],
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(getAccountHistory().recentTests).toHaveLength(2);
    expect(getAccountHistory().personalBests["time|30|english"]?.wpm).toBe(132);
    expect(getNimiSyncMeta().status).toBe("unsynced");
    qsSpy.mockRestore();
  });

  it("renders a visible active-test refusal notice on the sync tab when practicing a saved drill is blocked", async () => {
    vi.mocked(loadPassageIntoCustomMode).mockResolvedValueOnce(false);
    saveAiDrillToHistory({
      title: "Saved Sync Drill",
      source: "weakness",
      topicLabel: "weakness",
      coachingTips: ["Stay relaxed."],
      passage: "steady rhythm builds lasting typing speed",
      words: ["steady", "rhythm", "builds", "lasting", "typing", "speed"],
    });

    openCoachDrawer("sync");
    const { container, getByLabelText } = render(() => <NimiCoachDrawer />);

    fireEvent.click(getByLabelText("Practice Saved Sync Drill"));
    await Promise.resolve();
    await Promise.resolve();

    const statusEl = container.querySelector("[role='status']");
    expect(statusEl).not.toBeNull();
    expect(statusEl?.textContent).toContain(
      "Finish or restart your in-progress typing test before loading a new drill.",
    );
  });

  it("retries passive hydration after connection-required and failed loads on the same viewKey and merges remote + local drills without data loss", async () => {
    const readJson = vi.fn();
    const makeRetryScope = (): NimiAppScope =>
      ({
        viewKey: "acct-retry-1",
        signal: new AbortController().signal,
        client: {
          storage: { readJson },
        },
      }) as unknown as NimiAppScope;
    const shell = document.createElement("nimi-shell") as HTMLElement & {
      ready: boolean;
      scope: NimiAppScope | null;
      snapshot: unknown;
      getSlotState: (slotId: string) => null;
    };
    let currentScope: NimiAppScope | null = makeRetryScope();
    Object.defineProperties(shell, {
      ready: { get: () => true, configurable: true },
      scope: { get: () => currentScope, configurable: true },
      snapshot: {
        get: () => ({
          identity: {
            status: "signed-in",
            viewKey: "acct-retry-1",
            user: { displayName: "Typist" },
          },
          runtime: currentScope
            ? { status: "connected" }
            : { status: "disconnected" },
          revoked: false,
          view: { viewKey: "acct-retry-1", scope: currentScope },
        }),
        configurable: true,
      },
      getSlotState: { value: () => null, configurable: true },
    });
    const qsSpy = vi
      .spyOn(document, "querySelector")
      .mockImplementation((selector: string) =>
        selector === "nimi-shell" ? shell : null,
      );
    document.body.appendChild(shell);

    let runtimeCall = 0;
    setRequireRuntimeOverride(async () => {
      runtimeCall += 1;
      if (runtimeCall === 1 || !currentScope) {
        return {
          ok: false,
          reason: "connecting",
          reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
          prompted: false,
        };
      }
      return {
        ok: true,
        scope: currentScope,
      };
    });

    // Attempt 1 on attach: connection-required -> MUST NOT mark hydrated
    render(() => <NimiRuntimeBridge />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(isAccountHistoryHydrated("acct-retry-1")).toBe(false);

    // User completes a local drill & test while still unhydrated
    recordLocalCompletedTest({
      wpm: 126,
      rawWpm: 130,
      acc: 99,
      consistency: 91,
      mode: "time",
      mode2: "30",
      language: "english",
      testDuration: 30,
      timestamp: 1_700_000_020_000,
    });
    saveAiDrillToHistory({
      title: "Local Offline Drill",
      source: "topic",
      topicLabel: "rust",
      coachingTips: ["Keep steady pace."],
      passage: "fn main prints ownership borrows cleanly",
      words: ["fn", "main", "prints", "ownership", "borrows", "cleanly"],
    });

    // Attempt 2 on transient disconnect + reconnect: storage read fails -> MUST STILL NOT mark hydrated
    readJson.mockRejectedValueOnce(new Error("temporary storage timeout"));
    currentScope = null;
    shell.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: null,
          viewKey: "acct-retry-1",
          retained: true,
          reason: "transient-disconnect",
        },
      }),
    );
    currentScope = makeRetryScope();
    shell.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: currentScope,
          viewKey: "acct-retry-1",
          retained: false,
          reason: "connected",
        },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(readJson).toHaveBeenCalledTimes(1);
    expect(isAccountHistoryHydrated("acct-retry-1")).toBe(false);
    // Local history was preserved across retry!
    expect(getAccountHistory().recentTests).toHaveLength(1);
    expect(getAccountHistory().savedDrills).toHaveLength(1);

    // Attempt 3 on reconnect with the SAME viewKey: succeeds -> merges remote + local and marks hydrated!
    readJson.mockResolvedValueOnce({
      relativePath: "monkeytype/v1/history.json",
      sizeBytes: 400,
      value: {
        format: "monkeytype.nimi-history/v1",
        schemaVersion: 1,
        updatedAt: "2026-12-20T00:00:00.000Z",
        personalBests: {
          "time|15|english": {
            wpm: 140,
            rawWpm: 144,
            acc: 99.5,
            consistency: 95,
            timestamp: 1_700_000_010_000,
            mode: "time",
            mode2: "15",
            language: "english",
          },
        },
        recentTests: [
          {
            id: "remote-hist-1",
            timestamp: 1_700_000_010_000,
            wpm: 140,
            rawWpm: 144,
            acc: 99.5,
            consistency: 95,
            mode: "time",
            mode2: "15",
            language: "english",
            testDuration: 15,
            isPb: true,
          },
        ],
        savedDrills: [
          {
            id: "remote-drill-1",
            title: "Remote Existing Drill",
            source: "weakness",
            topicLabel: "weakness",
            coachingTips: ["Relax shoulders."],
            passage: "alpha beta gamma delta epsilon zeta",
            words: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"],
            createdAt: "2026-12-19T00:00:00.000Z",
          },
        ],
      },
    });

    currentScope = null;
    shell.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: null,
          viewKey: "acct-retry-1",
          retained: true,
          reason: "transient-disconnect",
        },
      }),
    );
    currentScope = makeRetryScope();
    shell.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: currentScope,
          viewKey: "acct-retry-1",
          retained: false,
          reason: "connected",
        },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(readJson).toHaveBeenCalledTimes(2);
    expect(isAccountHistoryHydrated("acct-retry-1")).toBe(true);
    expect(getAccountHistory().recentTests).toHaveLength(2);
    expect(getAccountHistory().savedDrills.map((d) => d.title)).toEqual([
      "Local Offline Drill",
      "Remote Existing Drill",
    ]);
    expect(getAccountHistory().personalBests["time|15|english"]?.wpm).toBe(140);
    expect(getAccountHistory().personalBests["time|30|english"]?.wpm).toBe(126);
    expect(getNimiSyncMeta().status).toBe("unsynced");
    qsSpy.mockRestore();
  });

  it("hydrates when attach observes view.viewKey before runtime connects and runtime later connects via nimi:state-change", async () => {
    const shell = document.createElement("nimi-shell") as HTMLElement & {
      ready: boolean;
      scope: NimiAppScope | null;
      snapshot: unknown;
      getSlotState: (slotId: string) => null;
    };
    let currentScope: NimiAppScope | null = null;
    let runtimeStatus: "connecting" | "connected" = "connecting";
    Object.defineProperties(shell, {
      ready: { get: () => true, configurable: true },
      scope: { get: () => currentScope, configurable: true },
      snapshot: {
        get: () => ({
          identity: {
            status: "signed-in",
            viewKey: "acct-early-attach",
            user: { displayName: "Typist" },
          },
          runtime: { status: runtimeStatus },
          revoked: false,
          view: { viewKey: "acct-early-attach", scope: currentScope },
        }),
        configurable: true,
      },
      getSlotState: { value: () => null, configurable: true },
    });
    const qsSpy = vi
      .spyOn(document, "querySelector")
      .mockImplementation((selector: string) =>
        selector === "nimi-shell" ? shell : null,
      );
    document.body.appendChild(shell);

    const readJson = vi.fn(async () => ({
      relativePath: "monkeytype/v1/history.json",
      sizeBytes: 256,
      value: {
        format: "monkeytype.nimi-history/v1",
        schemaVersion: 1,
        updatedAt: "2026-12-20T00:00:00.000Z",
        personalBests: {},
        recentTests: [
          {
            id: "remote-early-1",
            timestamp: 1_700_000_005_000,
            wpm: 115,
            rawWpm: 118,
            acc: 98,
            consistency: 89,
            mode: "time",
            mode2: "30",
            language: "english",
            testDuration: 30,
            isPb: true,
          },
        ],
        savedDrills: [],
      },
    }));

    setRequireRuntimeOverride(async () => {
      if (!currentScope) {
        return {
          ok: false,
          reason: "disconnected",
          reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
          prompted: false,
        };
      }
      return { ok: true, scope: currentScope };
    });

    render(() => <NimiRuntimeBridge />);
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Bucket activated immediately so local tests stay isolated from guest,
    // while hydration waits for runtime to actually connect.
    expect(getActiveAccountViewKey()).toBe("acct-early-attach");
    expect(isAccountHistoryHydrated("acct-early-attach")).toBe(false);
    expect(readJson).not.toHaveBeenCalled();

    recordLocalCompletedTest({
      wpm: 128,
      rawWpm: 132,
      acc: 99,
      consistency: 92,
      mode: "time",
      mode2: "30",
      language: "english",
      testDuration: 30,
      timestamp: 1_700_000_009_000,
    });

    // Runtime connects via nimi:state-change on the SAME viewKey
    currentScope = {
      viewKey: "acct-early-attach",
      signal: new AbortController().signal,
      client: { storage: { readJson } },
    } as unknown as NimiAppScope;
    runtimeStatus = "connected";
    shell.dispatchEvent(new CustomEvent("nimi:state-change"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(readJson).toHaveBeenCalledTimes(1);
    expect(isAccountHistoryHydrated("acct-early-attach")).toBe(true);
    expect(getAccountHistory().recentTests).toHaveLength(2);
    qsSpy.mockRestore();
  });

  it("marks viewKey hydrated when first load returns not-found, skips redundant reload on reconnect, and saves cleanly", async () => {
    const readJson = vi.fn(async () => {
      const err = new Error("not-found") as Error & { code: string };
      err.name = "BridgeError";
      err.code = "not-found";
      throw err;
    });
    const writeJson = vi.fn(async (_path: string, value: unknown) => ({
      relativePath: "monkeytype/v1/history.json",
      sizeBytes: new TextEncoder().encode(JSON.stringify(value)).byteLength,
    }));
    const makeEmptyScope = (): NimiAppScope =>
      ({
        viewKey: "acct-empty-1",
        signal: new AbortController().signal,
        client: { storage: { readJson, writeJson } },
      }) as unknown as NimiAppScope;

    const shell = document.createElement("nimi-shell") as HTMLElement & {
      ready: boolean;
      scope: NimiAppScope | null;
      snapshot: unknown;
      getSlotState: (slotId: string) => null;
    };
    let currentScope: NimiAppScope | null = makeEmptyScope();
    Object.defineProperties(shell, {
      ready: { get: () => true, configurable: true },
      scope: { get: () => currentScope, configurable: true },
      snapshot: {
        get: () => ({
          identity: {
            status: "signed-in",
            viewKey: "acct-empty-1",
            user: { displayName: "Typist" },
          },
          runtime: currentScope
            ? { status: "connected" }
            : { status: "disconnected" },
          revoked: false,
          view: { viewKey: "acct-empty-1", scope: currentScope },
        }),
        configurable: true,
      },
      getSlotState: { value: () => null, configurable: true },
    });
    const qsSpy = vi
      .spyOn(document, "querySelector")
      .mockImplementation((selector: string) =>
        selector === "nimi-shell" ? shell : null,
      );
    document.body.appendChild(shell);

    setRequireRuntimeOverride(async () => {
      if (!currentScope) {
        return {
          ok: false,
          reason: "disconnected",
          reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
          prompted: false,
        };
      }
      return { ok: true, scope: currentScope };
    });

    render(() => <NimiRuntimeBridge />);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(readJson).toHaveBeenCalledTimes(1);
    expect(isAccountHistoryHydrated("acct-empty-1")).toBe(true);

    // Reconnect on the SAME viewKey must NOT redundantly reload remote history
    currentScope = null;
    shell.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: null,
          viewKey: "acct-empty-1",
          retained: true,
          reason: "transient-disconnect",
        },
      }),
    );
    currentScope = makeEmptyScope();
    shell.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: currentScope,
          viewKey: "acct-empty-1",
          retained: false,
          reason: "connected",
        },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(readJson).toHaveBeenCalledTimes(1);

    // Explicit save from NimiCoachDrawer succeeds cleanly without another readJson
    recordLocalCompletedTest({
      wpm: 108,
      rawWpm: 112,
      acc: 97.5,
      consistency: 88,
      mode: "time",
      mode2: "30",
      language: "english",
      testDuration: 30,
    });
    openCoachDrawer("sync");
    const { getByTestId } = render(() => <NimiCoachDrawer />);
    fireEvent.click(getByTestId("nimi-sync-save-btn"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(readJson).toHaveBeenCalledTimes(1);
    expect(writeJson).toHaveBeenCalledTimes(1);
    expect(getNimiSyncMeta().status).toBe("synced");
    qsSpy.mockRestore();
  });

  it("clears hydrated state and cancels in-flight hydration on account switch, sign-out, and revocation so stale loads cannot leak", async () => {
    let resolveAcctARead!: (value: unknown) => void;
    const acctAReadPromise = new Promise((resolve) => {
      resolveAcctARead = resolve;
    });
    let resolveAcctBRead!: (value: unknown) => void;
    const acctBReadPromise = new Promise((resolve) => {
      resolveAcctBRead = resolve;
    });
    const readJsonAcctA = vi.fn(async () => acctAReadPromise);
    const readJsonAcctB = vi.fn(async () => acctBReadPromise);
    const makeAcctScope = (vk: "acct-A" | "acct-B"): NimiAppScope =>
      ({
        viewKey: vk,
        signal: new AbortController().signal,
        client: {
          storage: {
            readJson: vk === "acct-A" ? readJsonAcctA : readJsonAcctB,
          },
        },
      }) as unknown as NimiAppScope;

    const shell = document.createElement("nimi-shell") as HTMLElement & {
      ready: boolean;
      scope: NimiAppScope | null;
      snapshot: unknown;
      getSlotState: (slotId: string) => null;
    };
    let currentScope: NimiAppScope | null = makeAcctScope("acct-A");
    Object.defineProperties(shell, {
      ready: { get: () => true, configurable: true },
      scope: { get: () => currentScope, configurable: true },
      snapshot: {
        get: () => ({
          identity: currentScope
            ? {
                status: "signed-in",
                viewKey: currentScope.viewKey,
                user: { displayName: "Typist" },
              }
            : { status: "signed-out" },
          runtime: currentScope
            ? { status: "connected" }
            : { status: "disconnected" },
          revoked: false,
          view: currentScope
            ? { viewKey: currentScope.viewKey, scope: currentScope }
            : null,
        }),
        configurable: true,
      },
      getSlotState: { value: () => null, configurable: true },
    });
    const qsSpy = vi
      .spyOn(document, "querySelector")
      .mockImplementation((selector: string) =>
        selector === "nimi-shell" ? shell : null,
      );
    document.body.appendChild(shell);

    setRequireRuntimeOverride(async () => {
      if (!currentScope) {
        return {
          ok: false,
          reason: "disconnected",
          reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
          prompted: false,
        };
      }
      return { ok: true, scope: currentScope };
    });

    render(() => <NimiRuntimeBridge />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(readJsonAcctA).toHaveBeenCalledTimes(1);

    // Switch account acct-A -> acct-B while acct-A load is still in flight
    currentScope = makeAcctScope("acct-B");
    shell.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: currentScope,
          viewKey: "acct-B",
          retained: false,
          reason: "session-changed",
        },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(isAccountHistoryHydrated("acct-A")).toBe(false);
    expect(readJsonAcctB).toHaveBeenCalledTimes(1);

    // Late stale response from acct-A resolves -> MUST NOT apply to acct-B or mark acct-B hydrated
    resolveAcctARead({
      relativePath: "monkeytype/v1/history.json",
      sizeBytes: 256,
      value: {
        format: "monkeytype.nimi-history/v1",
        schemaVersion: 1,
        updatedAt: "2026-12-20T00:00:00.000Z",
        personalBests: {},
        recentTests: [
          {
            id: "secret-acct-A-test",
            timestamp: 1_700_000_001_000,
            wpm: 155,
            rawWpm: 160,
            acc: 99,
            consistency: 95,
            mode: "time",
            mode2: "30",
            language: "english",
            testDuration: 30,
            isPb: true,
          },
        ],
        savedDrills: [],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(getActiveAccountViewKey()).toBe("acct-B");
    expect(isAccountHistoryHydrated("acct-B")).toBe(false);
    expect(getAccountHistory().recentTests).toHaveLength(0);

    // Now revoke while acct-B load is still in flight
    currentScope = null;
    shell.dispatchEvent(new CustomEvent("nimi:revoked"));
    resolveAcctBRead({
      relativePath: "monkeytype/v1/history.json",
      sizeBytes: 256,
      value: {
        format: "monkeytype.nimi-history/v1",
        schemaVersion: 1,
        updatedAt: "2026-12-20T00:00:00.000Z",
        personalBests: {},
        recentTests: [
          {
            id: "secret-acct-B-test",
            timestamp: 1_700_000_002_000,
            wpm: 145,
            rawWpm: 150,
            acc: 98,
            consistency: 93,
            mode: "time",
            mode2: "30",
            language: "english",
            testDuration: 30,
            isPb: true,
          },
        ],
        savedDrills: [],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(getActiveAccountViewKey()).toBeNull();
    expect(isAccountHistoryHydrated("acct-B")).toBe(false);
    expect(getAccountHistory().recentTests).toHaveLength(0);
    expect(getGuestHistory().recentTests).toHaveLength(0);

    // Sign back into acct-B and confirm hydrated, then explicit sign-out clears hydrated state
    readJsonAcctB.mockResolvedValueOnce({
      relativePath: "monkeytype/v1/history.json",
      sizeBytes: 200,
      value: {
        format: "monkeytype.nimi-history/v1",
        schemaVersion: 1,
        updatedAt: "2026-12-20T00:00:00.000Z",
        personalBests: {},
        recentTests: [],
        savedDrills: [],
      },
    });
    currentScope = makeAcctScope("acct-B");
    shell.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: currentScope,
          viewKey: "acct-B",
          retained: false,
          reason: "connected",
        },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(isAccountHistoryHydrated("acct-B")).toBe(true);

    currentScope = null;
    shell.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: null,
          viewKey: null,
          retained: false,
          reason: "signed-out",
        },
      }),
    );
    expect(isAccountHistoryHydrated("acct-B")).toBe(false);
    expect(getActiveAccountViewKey()).toBeNull();
    qsSpy.mockRestore();
  });

  it("merges remote history during explicit Save to Nimi PC in NimiCoachDrawer when initial hydration had not succeeded", async () => {
    const readJson = vi
      .fn()
      .mockRejectedValueOnce(new Error("initial cold read failed"))
      .mockResolvedValueOnce({
        relativePath: "monkeytype/v1/history.json",
        sizeBytes: 300,
        value: {
          format: "monkeytype.nimi-history/v1",
          schemaVersion: 1,
          updatedAt: "2026-12-20T00:00:00.000Z",
          personalBests: {
            "time|60|english": {
              wpm: 118,
              rawWpm: 121,
              acc: 98.5,
              consistency: 90,
              timestamp: 1_700_000_001_000,
              mode: "time",
              mode2: "60",
              language: "english",
            },
          },
          recentTests: [
            {
              id: "remote-saved-1",
              timestamp: 1_700_000_001_000,
              wpm: 118,
              rawWpm: 121,
              acc: 98.5,
              consistency: 90,
              mode: "time",
              mode2: "60",
              language: "english",
              testDuration: 60,
              isPb: true,
            },
          ],
          savedDrills: [],
        },
      });
    const writeJson = vi.fn(async (_path: string, value: unknown) => ({
      relativePath: "monkeytype/v1/history.json",
      sizeBytes: new TextEncoder().encode(JSON.stringify(value)).byteLength,
    }));

    const shell = document.createElement("nimi-shell") as HTMLElement & {
      ready: boolean;
      scope: NimiAppScope | null;
      snapshot: unknown;
      getSlotState: (slotId: string) => null;
    };
    const currentScope = {
      viewKey: "acct-drawer-save",
      signal: new AbortController().signal,
      client: { storage: { readJson, writeJson } },
    } as unknown as NimiAppScope;
    Object.defineProperties(shell, {
      ready: { get: () => true, configurable: true },
      scope: { get: () => currentScope, configurable: true },
      snapshot: {
        get: () => ({
          identity: {
            status: "signed-in",
            viewKey: "acct-drawer-save",
            user: { displayName: "Typist" },
          },
          runtime: { status: "connected" },
          revoked: false,
          view: { viewKey: "acct-drawer-save", scope: currentScope },
        }),
        configurable: true,
      },
      getSlotState: { value: () => null, configurable: true },
    });
    const qsSpy = vi
      .spyOn(document, "querySelector")
      .mockImplementation((selector: string) =>
        selector === "nimi-shell" ? shell : null,
      );
    document.body.appendChild(shell);

    setRequireRuntimeOverride(async () => ({
      ok: true,
      scope: currentScope,
    }));

    render(() => <NimiRuntimeBridge />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(isAccountHistoryHydrated("acct-drawer-save")).toBe(false);

    recordLocalCompletedTest({
      wpm: 130,
      rawWpm: 134,
      acc: 99,
      consistency: 92,
      mode: "time",
      mode2: "30",
      language: "english",
      testDuration: 30,
      timestamp: 1_700_000_005_000,
    });

    openCoachDrawer("sync");
    const { container, getByTestId } = render(() => <NimiCoachDrawer />);
    fireEvent.click(getByTestId("nimi-sync-save-btn"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(writeJson).toHaveBeenCalledTimes(1);
    const writtenDoc = writeJson.mock.calls[0]?.[1] as {
      recentTests: { id: string }[];
      personalBests: Record<string, { wpm: number }>;
    };
    expect(writtenDoc.recentTests).toHaveLength(2);
    expect(writtenDoc.personalBests["time|60|english"]?.wpm).toBe(118);
    expect(writtenDoc.personalBests["time|30|english"]?.wpm).toBe(130);
    expect(isAccountHistoryHydrated("acct-drawer-save")).toBe(true);
    expect(getAccountHistory().recentTests).toHaveLength(2);
    expect(container.querySelector("[role='status']")?.textContent).toContain(
      "Saved 2 PBs, 2 tests, and 0 drills to Nimi PC.",
    );
    qsSpy.mockRestore();
  });

  it("cancels an in-flight hydration on transient disconnect so reconnect immediately retries and ignores stale resolution", async () => {
    let resolveFirstRead!: (value: unknown) => void;
    const firstReadPromise = new Promise((resolve) => {
      resolveFirstRead = resolve;
    });
    const readJson = vi
      .fn()
      .mockImplementationOnce(async () => firstReadPromise)
      .mockResolvedValueOnce({
        relativePath: "monkeytype/v1/history.json",
        sizeBytes: 256,
        value: {
          format: "monkeytype.nimi-history/v1",
          schemaVersion: 1,
          updatedAt: "2026-12-21T00:00:00.000Z",
          personalBests: {},
          recentTests: [
            {
              id: "fresh-reconnect-test",
              timestamp: 1_700_000_050_000,
              wpm: 138,
              rawWpm: 141,
              acc: 99,
              consistency: 93,
              mode: "time",
              mode2: "30",
              language: "english",
              testDuration: 30,
              isPb: true,
            },
          ],
          savedDrills: [],
        },
      });
    const makeInflightScope = (): NimiAppScope =>
      ({
        viewKey: "acct-inflight-1",
        signal: new AbortController().signal,
        client: { storage: { readJson } },
      }) as unknown as NimiAppScope;

    const shell = document.createElement("nimi-shell") as HTMLElement & {
      ready: boolean;
      scope: NimiAppScope | null;
      snapshot: unknown;
      getSlotState: (slotId: string) => null;
    };
    let currentScope: NimiAppScope | null = makeInflightScope();
    Object.defineProperties(shell, {
      ready: { get: () => true, configurable: true },
      scope: { get: () => currentScope, configurable: true },
      snapshot: {
        get: () => ({
          identity: {
            status: "signed-in",
            viewKey: "acct-inflight-1",
            user: { displayName: "Typist" },
          },
          runtime: currentScope
            ? { status: "connected" }
            : { status: "disconnected" },
          revoked: false,
          view: { viewKey: "acct-inflight-1", scope: currentScope },
        }),
        configurable: true,
      },
      getSlotState: { value: () => null, configurable: true },
    });
    const qsSpy = vi
      .spyOn(document, "querySelector")
      .mockImplementation((selector: string) =>
        selector === "nimi-shell" ? shell : null,
      );
    document.body.appendChild(shell);

    setRequireRuntimeOverride(async () => {
      if (!currentScope) {
        return {
          ok: false,
          reason: "disconnected",
          reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
          prompted: false,
        };
      }
      return { ok: true, scope: currentScope };
    });

    render(() => <NimiRuntimeBridge />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(readJson).toHaveBeenCalledTimes(1);
    expect(isAccountHistoryHydrated("acct-inflight-1")).toBe(false);

    // Transient disconnect while Load #1 is still hanging
    currentScope = null;
    shell.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: null,
          viewKey: "acct-inflight-1",
          retained: true,
          reason: "transient-disconnect",
        },
      }),
    );

    // Reconnect on the SAME viewKey BEFORE Load #1 settles -> must start Load #2 immediately
    currentScope = makeInflightScope();
    shell.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: currentScope,
          viewKey: "acct-inflight-1",
          retained: false,
          reason: "connected",
        },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(readJson).toHaveBeenCalledTimes(2);
    expect(isAccountHistoryHydrated("acct-inflight-1")).toBe(true);
    expect(getAccountHistory().recentTests.map((t) => t.id)).toEqual([
      "fresh-reconnect-test",
    ]);

    // Stale Load #1 resolves late -> must be ignored without clobbering Load #2
    resolveFirstRead({
      relativePath: "monkeytype/v1/history.json",
      sizeBytes: 200,
      value: {
        format: "monkeytype.nimi-history/v1",
        schemaVersion: 1,
        updatedAt: "2026-12-18T00:00:00.000Z",
        personalBests: {},
        recentTests: [
          {
            id: "stale-first-test",
            timestamp: 1_700_000_001_000,
            wpm: 80,
            rawWpm: 82,
            acc: 94,
            consistency: 80,
            mode: "time",
            mode2: "30",
            language: "english",
            testDuration: 30,
            isPb: false,
          },
        ],
        savedDrills: [],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(getAccountHistory().recentTests.map((t) => t.id)).toEqual([
      "fresh-reconnect-test",
    ]);
    qsSpy.mockRestore();
  });

  it("handles real Hosted Web view.viewKey ('web-1-1') with rotating scope.viewKey ('connection-1' -> 'connection-2') and synchronous scope-change + state-change across connect, transient disconnect, save, delete, and restore", async () => {
    const shell = document.createElement("nimi-shell") as HTMLElement & {
      ready: boolean;
      scope: import("@nimiplatform/app-shell").NimiAppScope | null;
      snapshot: unknown;
      getSlotState: (slotId: string) => null;
    };

    let remoteDoc: Record<string, unknown> = {
      format: "monkeytype.nimi-history/v1",
      schemaVersion: 1,
      updatedAt: "2026-12-20T00:00:00.000Z",
      personalBests: {
        "time|60|english": {
          wpm: 120,
          rawWpm: 124,
          acc: 98.5,
          consistency: 91,
          timestamp: 1_700_000_001_000,
          mode: "time",
          mode2: "60",
          language: "english",
        },
      },
      recentTests: [
        {
          id: "remote-web-1",
          timestamp: 1_700_000_001_000,
          wpm: 120,
          rawWpm: 124,
          acc: 98.5,
          consistency: 91,
          mode: "time",
          mode2: "60",
          language: "english",
          testDuration: 60,
          isPb: true,
        },
      ],
      savedDrills: [
        {
          id: "remote-web-drill-1",
          title: "Remote Hosted Web Drill",
          source: "weakness",
          topicLabel: "weakness",
          coachingTips: ["Keep even rhythm."],
          passage: "steady fingers guide clean smooth typing flow",
          words: [
            "steady",
            "fingers",
            "guide",
            "clean",
            "smooth",
            "typing",
            "flow",
          ],
          createdAt: "2026-12-19T00:00:00.000Z",
        },
      ],
    };

    const readJson = vi.fn(async () => ({
      relativePath: "monkeytype/v1/history.json",
      sizeBytes: new TextEncoder().encode(JSON.stringify(remoteDoc)).byteLength,
      value: structuredClone(remoteDoc),
    }));
    const writeJson = vi.fn(async (_path: string, value: unknown) => {
      remoteDoc = structuredClone(value as Record<string, unknown>);
      return {
        relativePath: "monkeytype/v1/history.json",
        sizeBytes: new TextEncoder().encode(JSON.stringify(value)).byteLength,
      };
    });

    let ac = new AbortController();
    let currentScope: import("@nimiplatform/app-shell").NimiAppScope | null =
      null;
    let runtimeStatus: "connecting" | "connected" | "recovering" = "connecting";

    Object.defineProperties(shell, {
      ready: { get: () => true, configurable: true },
      scope: { get: () => currentScope, configurable: true },
      snapshot: {
        get: () => ({
          identity: {
            status: "signed-in",
            viewKey: "identity-1",
            user: { displayName: "Hosted Typist" },
          },
          runtime:
            runtimeStatus === "connected" && currentScope
              ? { status: "connected", scope: currentScope }
              : { status: runtimeStatus },
          revoked: false,
          view: { viewKey: "web-1-1", scope: currentScope },
        }),
        configurable: true,
      },
      getSlotState: { value: () => null, configurable: true },
    });
    const qsSpy = vi
      .spyOn(document, "querySelector")
      .mockImplementation((selector: string) =>
        selector === "nimi-shell" ? shell : null,
      );
    document.body.appendChild(shell);

    setRequireRuntimeOverride(async () => {
      if (!currentScope || currentScope.signal.aborted) {
        return {
          ok: false,
          reason: "disconnected",
          reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
          prompted: false,
        };
      }
      return { ok: true, scope: currentScope };
    });

    // (c) Attach while disconnected with retained view.viewKey = "web-1-1"
    render(() => <NimiRuntimeBridge />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getActiveAccountViewKey()).toBe("web-1-1");
    expect(isAccountHistoryHydrated("web-1-1")).toBe(false);
    expect(readJson).not.toHaveBeenCalled();

    // User creates a local drill while still disconnected
    const localDrill = saveAiDrillToHistory({
      title: "Local Pre-Connect Drill",
      source: "topic",
      topicLabel: "async",
      coachingTips: ["Stay relaxed."],
      passage: "async await promise resolve reject cleanly",
      words: ["async", "await", "promise", "resolve", "reject", "cleanly"],
    });
    expect(getAccountHistory().savedDrills).toHaveLength(1);

    // (a) Initial connect with scope.viewKey = "connection-1" & synchronous scope-change + state-change
    currentScope = {
      viewKey: "connection-1",
      signal: ac.signal,
      client: { storage: { readJson, writeJson } },
    } as unknown as import("@nimiplatform/app-shell").NimiAppScope;
    runtimeStatus = "connected";
    shell.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: currentScope,
          viewKey: "web-1-1",
          retained: false,
          reason: "connected",
        },
      }),
    );
    shell.dispatchEvent(new CustomEvent("nimi:state-change"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Must hydrate & merge without wiping local drill or firing spurious account-switched
    expect(readJson).toHaveBeenCalledTimes(1);
    expect(getActiveAccountViewKey()).toBe("web-1-1");
    expect(isAccountHistoryHydrated("web-1-1")).toBe(true);
    expect(getAccountHistory().savedDrills.map((d) => d.title)).toEqual([
      "Local Pre-Connect Drill",
      "Remote Hosted Web Drill",
    ]);
    expect(getAccountHistory().recentTests).toHaveLength(1);

    // (b) Transient disconnect aborts connection-1, retains web-1-1, preserves drills
    ac.abort();
    currentScope = null;
    runtimeStatus = "recovering";
    shell.dispatchEvent(
      new CustomEvent("nimi:disconnected", {
        detail: { manual: false, retained: true },
      }),
    );
    shell.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: null,
          viewKey: "web-1-1",
          retained: true,
          reason: "transient-disconnect",
        },
      }),
    );
    shell.dispatchEvent(new CustomEvent("nimi:state-change"));
    expect(getAccountHistory().savedDrills).toHaveLength(2);

    // Reconnect with rotating scope.viewKey = "connection-2", SAME view.viewKey = "web-1-1"
    ac = new AbortController();
    currentScope = {
      viewKey: "connection-2",
      signal: ac.signal,
      client: { storage: { readJson, writeJson } },
    } as unknown as import("@nimiplatform/app-shell").NimiAppScope;
    runtimeStatus = "connected";
    shell.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: currentScope,
          viewKey: "web-1-1",
          retained: false,
          reason: "connected",
        },
      }),
    );
    shell.dispatchEvent(new CustomEvent("nimi:state-change"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Still hydrated on web-1-1 -> no redundant reload, no wipe
    expect(readJson).toHaveBeenCalledTimes(1);
    expect(isAccountHistoryHydrated("web-1-1")).toBe(true);
    expect(getAccountHistory().savedDrills).toHaveLength(2);

    // (d) & (e) Delete a drill and explicitly Save via NimiCoachDrawer on connection-2:
    // MUST skip redundant pre-read and preserve deletion in remote storage!
    openCoachDrawer("sync");
    const { container, getByTestId } = render(() => <NimiCoachDrawer />);

    fireEvent.click(getByTestId("nimi-sync-save-btn"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(readJson).toHaveBeenCalledTimes(1);
    expect(writeJson).toHaveBeenCalledTimes(1);
    expect(getNimiSyncMeta().status).toBe("synced");

    deleteSavedDrillFromHistory(localDrill.id);
    expect(getAccountHistory().savedDrills).toHaveLength(1);

    fireEvent.click(getByTestId("nimi-sync-save-btn"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(readJson).toHaveBeenCalledTimes(1);
    expect(writeJson).toHaveBeenCalledTimes(2);
    expect(
      (remoteDoc["savedDrills"] as { title: string }[]).map((d) => d.title),
    ).toEqual(["Remote Hosted Web Drill"]);

    // (d) Explicit Restore via NimiCoachDrawer on connection-2 works cleanly with view.viewKey = "web-1-1"
    fireEvent.click(getByTestId("nimi-sync-restore-btn"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(readJson).toHaveBeenCalledTimes(2);
    expect(container.querySelector("[role='status']")?.textContent).toContain(
      "Restored 1 PBs, 1 tests, and 1 drills from Nimi PC.",
    );

    qsSpy.mockRestore();
  });

  describe("manual Restore from PC", () => {
    const viewKey = "acct-restore";

    beforeEach(() => {
      activateAccountHistoryBucket(viewKey);
      saveAiDrillToHistory({
        title: "Steady pace",
        source: "topic",
        topicLabel: "warm-up",
        coachingTips: [],
        passage: "keep a steady pace",
        words: ["keep", "a", "steady", "pace"],
      });
    });

    const startRestore = async (): Promise<{
      drawer: ReturnType<typeof render>;
      writeJson: ReturnType<typeof vi.fn>;
      finish: (history: NimiMonkeytypeHistoryV1 | null) => Promise<void>;
    }> => {
      const started = Promise.withResolvers<undefined>();
      const remote = Promise.withResolvers<NimiMonkeytypeHistoryV1 | null>();
      const writeJson = vi.fn(async () => ({ sizeBytes: 128 }));
      const restoreScope = {
        viewKey: "connection-restore-1",
        signal: new AbortController().signal,
        client: {
          storage: {
            readJson: async () => {
              started.resolve(undefined);
              return { value: await remote.promise, sizeBytes: 256 };
            },
            writeJson,
          },
        },
      } as unknown as NimiAppScope;
      mountTestShellForScope(viewKey, restoreScope);
      setRequireRuntimeOverride(async () => ({
        ok: true,
        scope: restoreScope,
      }));
      openCoachDrawer("sync");
      const drawer = render(() => <NimiCoachDrawer />);
      const button = drawer.getByTestId("nimi-sync-restore-btn");
      fireEvent.click(button);
      await started.promise;
      expect(button).toBeDisabled();
      return {
        drawer,
        writeJson,
        finish: async (history: NimiMonkeytypeHistoryV1 | null) => {
          remote.resolve(history);
          await waitFor(() => expect(button).toBeEnabled());
        },
      };
    };

    it("keeps a drill deleted during restore out of the next save", async () => {
      const snapshot = getAccountHistory();
      const { drawer, finish, writeJson } = await startRestore();
      fireEvent.click(drawer.getByLabelText("Delete Steady pace"));
      await finish(snapshot);

      expect(getAccountHistory().savedDrills).toHaveLength(0);
      expect(getNimiSyncMeta()).toMatchObject({
        status: "unsynced",
        drillCount: 0,
      });
      expect(isAccountHistoryHydrated(viewKey)).toBe(false);
      expect(drawer.getByRole("status")).toHaveTextContent(/restore skipped/i);

      const save = drawer.getByTestId("nimi-sync-save-btn");
      fireEvent.click(save);
      await waitFor(() => expect(save).toBeEnabled());
      expect(writeJson).toHaveBeenCalledWith(
        "monkeytype/v1/history.json",
        expect.objectContaining({ savedDrills: [] }),
      );
      expect(getNimiSyncMeta().status).toBe("synced");
    });

    it("preserves a new score and personal best recorded during restore", async () => {
      markAccountHistoryHydrated(viewKey);
      const snapshot = getAccountHistory();
      const { drawer, finish } = await startRestore();
      const { entry } = recordLocalCompletedTest({
        wpm: 114,
        rawWpm: 119,
        acc: 98,
        consistency: 90,
        mode: "time",
        mode2: "30",
        language: "english",
        testDuration: 30,
      });
      await finish(snapshot);

      expect(getAccountHistory().recentTests).toEqual([entry]);
      expect(getAccountHistory().personalBests["time|30|english"]?.wpm).toBe(
        114,
      );
      expect(getNimiSyncMeta()).toMatchObject({
        status: "unsynced",
        testCount: 1,
        pbCount: 1,
      });
      expect(drawer.getByRole("status")).toHaveTextContent(/restore skipped/i);
    });

    it.each(["loaded", "empty"])(
      "ignores a late %s result after signing out and back into the same account",
      async (outcome) => {
        const snapshot = getAccountHistory();
        const { drawer, finish } = await startRestore();
        purgeAuthenticatedHistoryCache();
        activateAccountHistoryBucket(viewKey);
        await finish(outcome === "loaded" ? snapshot : null);

        expect(getAccountHistory().savedDrills).toHaveLength(0);
        expect(getNimiSyncMeta().status).toBe("idle");
        expect(isAccountHistoryHydrated(viewKey)).toBe(false);
        expect(drawer.queryByRole("status")).toBeNull();
      },
    );

    it("restores a PC snapshot when nothing changed after the click", async () => {
      const { drawer, finish } = await startRestore();
      const snapshot = createEmptyHistory();
      await finish(snapshot);

      expect(getAccountHistory()).toEqual(snapshot);
      expect(getNimiSyncMeta().status).toBe("synced");
      expect(isAccountHistoryHydrated(viewKey)).toBe(true);
      expect(drawer.getByRole("status")).toHaveTextContent("Restored 0 PBs");
    });

    it("confirms a missing PC record without clearing local history", async () => {
      const { drawer, finish } = await startRestore();
      await finish(null);

      expect(getAccountHistory().savedDrills).toHaveLength(1);
      expect(getNimiSyncMeta().status).toBe("unsynced");
      expect(isAccountHistoryHydrated(viewKey)).toBe(true);
      expect(drawer.getByRole("status")).toHaveTextContent(
        "No saved Monkeytype history",
      );
    });
  });

  it("ignores mid-flight revocation during explicit Restore when initialViewKey is null without mutating guest state", async () => {
    // Seed guest history and verify guest-local syncMeta
    recordLocalCompletedTest({
      wpm: 92,
      rawWpm: 95,
      acc: 97,
      consistency: 85,
      mode: "time",
      mode2: "30",
      language: "english",
      testDuration: 30,
    });
    expect(getActiveAccountViewKey()).toBeNull();
    expect(getGuestHistory().recentTests).toHaveLength(1);
    expect(getNimiSyncMeta().status).toBe("guest-local");

    const ac = new AbortController();
    let resolveRead!: (value: unknown) => void;
    const readPromise = new Promise((resolve) => {
      resolveRead = resolve;
    });

    const revokedScope = {
      viewKey: "connection-revoked",
      signal: ac.signal,
      client: {
        storage: {
          readJson: vi.fn(async () => readPromise),
        },
      },
    } as unknown as NimiAppScope;
    mountTestShellForScope("web-revoked-1", revokedScope);
    setRequireRuntimeOverride(async () => ({
      ok: true,
      scope: revokedScope,
    }));

    openCoachDrawer("sync");
    const { container, getByTestId } = render(() => <NimiCoachDrawer />);

    fireEvent.click(getByTestId("nimi-sync-restore-btn"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Mid-flight revocation aborts scope signal while activeAccountViewKey remains null
    ac.abort();
    resolveRead({
      relativePath: "monkeytype/v1/history.json",
      sizeBytes: 256,
      value: {
        format: "monkeytype.nimi-history/v1",
        schemaVersion: 1,
        updatedAt: "2026-12-20T00:00:00.000Z",
        personalBests: {},
        recentTests: [
          {
            id: "revoked-remote-test",
            timestamp: 1_700_000_001_000,
            wpm: 160,
            rawWpm: 165,
            acc: 99,
            consistency: 96,
            mode: "time",
            mode2: "30",
            language: "english",
            testDuration: 30,
            isPb: true,
          },
        ],
        savedDrills: [],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Complete no-op on guest state, account cache, and syncMeta
    expect(getActiveAccountViewKey()).toBeNull();
    expect(getAccountHistory().recentTests).toHaveLength(0);
    expect(getGuestHistory().recentTests).toHaveLength(1);
    expect(getNimiSyncMeta().status).toBe("guest-local");
    expect(container.querySelector("[role='status']")).toBeNull();

    // Direct call to hydrateAccountHistoryFromRemote while guest is also a complete no-op
    const applied = hydrateAccountHistoryFromRemote(getGuestHistory(), {
      lastSyncedAt: "2026-12-20T00:00:00.000Z",
      sizeBytes: 128,
      storageKind: "json",
    });
    expect(applied).toBe(false);
    expect(getAccountHistory().recentTests).toHaveLength(0);
    expect(getNimiSyncMeta().status).toBe("guest-local");
  });

  it("keeps deleted drill removed and leaves syncMeta unsynced when a drill is deleted during an in-flight hydrated save", async () => {
    activateAccountHistoryBucket("acct-hydrated-race");
    markAccountHistoryHydrated("acct-hydrated-race");

    const keepDrill = saveAiDrillToHistory({
      title: "Keep Drill",
      source: "topic",
      topicLabel: "keep",
      coachingTips: [],
      passage: "keep typing steady clean words daily",
      words: ["keep", "typing", "steady", "clean", "words", "daily"],
    });
    const deleteDrill = saveAiDrillToHistory({
      title: "Delete Mid-Save Drill",
      source: "topic",
      topicLabel: "delete",
      coachingTips: [],
      passage: "remove this drill while save runs",
      words: ["remove", "this", "drill", "while", "save", "runs"],
    });

    let resolveWrite!: (value: {
      relativePath: string;
      sizeBytes: number;
    }) => void;
    const writePromise = new Promise<{
      relativePath: string;
      sizeBytes: number;
    }>((resolve) => {
      resolveWrite = resolve;
    });
    const writeJson = vi.fn(async () => writePromise);

    const hydratedRaceScope = {
      viewKey: "connection-hydrated-race",
      signal: new AbortController().signal,
      client: { storage: { writeJson } },
    } as unknown as NimiAppScope;
    mountTestShellForScope("acct-hydrated-race", hydratedRaceScope);
    setRequireRuntimeOverride(async () => ({
      ok: true,
      scope: hydratedRaceScope,
    }));

    openCoachDrawer("sync");
    const { container, getByLabelText, getByTestId } = render(() => (
      <NimiCoachDrawer />
    ));

    fireEvent.click(getByTestId("nimi-sync-save-btn"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(writeJson).toHaveBeenCalledTimes(1);

    // Delete a drill while storage.writeJson is still in flight
    fireEvent.click(getByLabelText(`Delete ${deleteDrill.title}`));
    expect(getAccountHistory().savedDrills.map((d) => d.id)).toEqual([
      keepDrill.id,
    ]);

    resolveWrite({
      relativePath: "monkeytype/v1/history.json",
      sizeBytes: 512,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Drill stays deleted and syncMeta MUST remain unsynced with live counts
    expect(getAccountHistory().savedDrills.map((d) => d.id)).toEqual([
      keepDrill.id,
    ]);
    expect(getNimiSyncMeta().status).toBe("unsynced");
    expect(getNimiSyncMeta().drillCount).toBe(1);
    expect(getNimiSyncMeta().lastSyncedAt).not.toBeNull();
    expect(container.querySelector("[role='status']")?.textContent).toContain(
      "Saved snapshot to Nimi PC, but newer local changes are not yet saved.",
    );
  });

  it("never resurrects a drill deleted during unhydrated save remote read (even when present on remote) and keeps syncMeta unsynced if edited during write", async () => {
    activateAccountHistoryBucket("acct-unhydrated-race");
    expect(isAccountHistoryHydrated("acct-unhydrated-race")).toBe(false);

    const sharedDrill = saveAiDrillToHistory({
      title: "Shared Deleted Drill",
      source: "weakness",
      topicLabel: "weakness",
      coachingTips: ["Focus on accuracy."],
      passage: "alpha beta gamma delta epsilon zeta",
      words: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"],
    });

    let resolveRead!: (value: unknown) => void;
    const readPromise = new Promise((resolve) => {
      resolveRead = resolve;
    });
    let resolveWrite!: (value: {
      relativePath: string;
      sizeBytes: number;
    }) => void;
    const writePromise = new Promise<{
      relativePath: string;
      sizeBytes: number;
    }>((resolve) => {
      resolveWrite = resolve;
    });

    const readJson = vi.fn(async (_path: string) => readPromise);
    const writeJson = vi.fn(
      async (_path: string, _value: unknown) => writePromise,
    );

    const unhydratedRaceScope = {
      viewKey: "connection-unhydrated-race",
      signal: new AbortController().signal,
      client: { storage: { readJson, writeJson } },
    } as unknown as NimiAppScope;
    mountTestShellForScope("acct-unhydrated-race", unhydratedRaceScope);
    setRequireRuntimeOverride(async () => ({
      ok: true,
      scope: unhydratedRaceScope,
    }));

    openCoachDrawer("sync");
    const { container, getByLabelText, getByTestId } = render(() => (
      <NimiCoachDrawer />
    ));

    fireEvent.click(getByTestId("nimi-sync-save-btn"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(readJson).toHaveBeenCalledTimes(1);
    expect(writeJson).not.toHaveBeenCalled();

    // Delete the drill while the unhydrated remote read is in flight
    fireEvent.click(getByLabelText(`Delete ${sharedDrill.title}`));
    expect(getAccountHistory().savedDrills).toHaveLength(0);

    // Remote storage returns BOTH the deleted drill and another remote drill
    resolveRead({
      relativePath: "monkeytype/v1/history.json",
      sizeBytes: 384,
      value: {
        format: "monkeytype.nimi-history/v1",
        schemaVersion: 1,
        updatedAt: "2026-12-20T00:00:00.000Z",
        personalBests: {},
        recentTests: [],
        savedDrills: [
          { ...sharedDrill },
          {
            id: "remote-keep-drill-1",
            title: "Remote Keep Drill",
            source: "topic",
            topicLabel: "remote",
            coachingTips: [],
            passage: "steady fingers rhythm accuracy precision flow",
            words: [
              "steady",
              "fingers",
              "rhythm",
              "accuracy",
              "precision",
              "flow",
            ],
            createdAt: "2026-12-19T00:00:00.000Z",
          },
        ],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Neither live store nor written payload may resurrect sharedDrill
    expect(writeJson).toHaveBeenCalledTimes(1);
    const writtenDoc = writeJson.mock.calls[0]?.[1] as {
      savedDrills: { id: string; title: string }[];
    };
    expect(writtenDoc.savedDrills.map((d) => d.id)).toEqual([
      "remote-keep-drill-1",
    ]);
    expect(getAccountHistory().savedDrills.map((d) => d.id)).toEqual([
      "remote-keep-drill-1",
    ]);

    // Complete a new typing test while storage.writeJson is still in flight
    recordLocalCompletedTest({
      wpm: 124,
      rawWpm: 128,
      acc: 99,
      consistency: 91,
      mode: "time",
      mode2: "30",
      language: "english",
      testDuration: 30,
      timestamp: 1_700_000_099_000,
    });

    resolveWrite({
      relativePath: "monkeytype/v1/history.json",
      sizeBytes: 420,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Live store keeps the new test without resurrecting sharedDrill, and syncMeta stays unsynced
    expect(getAccountHistory().savedDrills.map((d) => d.id)).toEqual([
      "remote-keep-drill-1",
    ]);
    expect(getAccountHistory().recentTests).toHaveLength(1);
    expect(getNimiSyncMeta().status).toBe("unsynced");
    expect(getNimiSyncMeta().testCount).toBe(1);
    expect(getNimiSyncMeta().drillCount).toBe(1);
    expect(container.querySelector("[role='status']")?.textContent).toContain(
      "Saved snapshot to Nimi PC, but newer local changes are not yet saved.",
    );
  });

  it("fails closed without writing or leaking guest history when an account activates during guardNimiRuntime", async () => {
    recordLocalCompletedTest({
      wpm: 96,
      rawWpm: 100,
      acc: 97,
      consistency: 86,
      mode: "time",
      mode2: "30",
      language: "english",
      testDuration: 30,
    });
    saveAiDrillToHistory({
      title: "Guest Private Drill",
      source: "topic",
      topicLabel: "guest",
      coachingTips: [],
      passage: "guest local drill stays isolated always",
      words: ["guest", "local", "drill", "stays", "isolated", "always"],
    });
    expect(getActiveAccountViewKey()).toBeNull();

    const readJson = vi.fn();
    const writeJson = vi.fn();
    const bootstrapScope = {
      viewKey: "connection-bootstrap-1",
      signal: new AbortController().signal,
      client: { storage: { readJson, writeJson } },
    } as unknown as NimiAppScope;
    mountTestShellForScope("acct-bootstrap-1", bootstrapScope);
    setRequireRuntimeOverride(async () => {
      // Simulate <nimi-shell> / NimiRuntimeBridge activating an account mid-guard
      activateAccountHistoryBucket("acct-bootstrap-1");
      return {
        ok: true,
        scope: bootstrapScope,
      };
    });

    openCoachDrawer("sync");
    const { container, getByTestId } = render(() => <NimiCoachDrawer />);

    fireEvent.click(getByTestId("nimi-sync-save-btn"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(readJson).not.toHaveBeenCalled();
    expect(writeJson).not.toHaveBeenCalled();
    expect(getActiveAccountViewKey()).toBe("acct-bootstrap-1");
    expect(getAccountHistory().recentTests).toHaveLength(0);
    expect(getAccountHistory().savedDrills).toHaveLength(0);
    expect(getGuestHistory().recentTests).toHaveLength(1);
    expect(getGuestHistory().savedDrills).toHaveLength(1);
    expect(getNimiSyncMeta().status).toBe("idle");
    expect(container.querySelector("[role='status']")).toBeNull();

    // Direct call from null -> activated account also fails closed
    purgeAuthenticatedHistoryCache();
    const directRes = await saveHistoryToNimiPc(getActiveHistory());
    expect(directRes.status).toBe("failed");
    expect(writeJson).not.toHaveBeenCalled();
  });

  it("ignores stale save completion after ABA sign-out and re-sign-in on the same viewKey during writeJson without clobbering session 2 synced state", async () => {
    activateAccountHistoryBucket("acct-aba");
    markAccountHistoryHydrated("acct-aba");
    saveAiDrillToHistory({
      title: "Session 1 Stale Drill",
      source: "topic",
      topicLabel: "stale",
      coachingTips: [],
      passage: "stale session one drill content words",
      words: ["stale", "session", "one", "drill", "content", "words"],
    });

    let resolveWrite!: (value: {
      relativePath: string;
      sizeBytes: number;
    }) => void;
    const writePromise = new Promise<{
      relativePath: string;
      sizeBytes: number;
    }>((resolve) => {
      resolveWrite = resolve;
    });
    const writeJson = vi.fn(
      async (_path: string, _value: unknown) => writePromise,
    );

    const abaScope1 = {
      viewKey: "connection-aba-1",
      signal: new AbortController().signal,
      client: { storage: { writeJson } },
    } as unknown as NimiAppScope;
    const restoreAba1 = mountTestShellForScope("acct-aba", abaScope1);
    setRequireRuntimeOverride(async () => ({
      ok: true,
      scope: abaScope1,
    }));

    openCoachDrawer("sync");
    const { container, getByTestId } = render(() => <NimiCoachDrawer />);

    fireEvent.click(getByTestId("nimi-sync-save-btn"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(writeJson).toHaveBeenCalledTimes(1);

    // ABA during in-flight writeJson: sign out -> re-sign in to the SAME viewKey -> hydrate cleanly
    purgeAuthenticatedHistoryCache();
    activateAccountHistoryBucket("acct-aba");
    const session2History = {
      ...createEmptyHistory("2026-12-22T00:00:00.000Z"),
      savedDrills: [
        {
          id: "session-2-drill",
          title: "Session 2 Clean Drill",
          source: "weakness" as const,
          topicLabel: "clean",
          coachingTips: [],
          passage: "fresh session two clean synced drill",
          words: ["fresh", "session", "two", "clean", "synced", "drill"],
          createdAt: "2026-12-22T00:00:00.000Z",
        },
      ],
    };
    hydrateAccountHistoryFromRemote(session2History, {
      expectedViewKey: "acct-aba",
      lastSyncedAt: "2026-12-22T00:00:00.000Z",
      sizeBytes: 256,
      storageKind: "json",
      status: "synced",
    });

    // Session 1's writeJson resolves late -> MUST NOT overwrite session 2's clean synced state
    resolveWrite({
      relativePath: "monkeytype/v1/history.json",
      sizeBytes: 999,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(getActiveAccountViewKey()).toBe("acct-aba");
    expect(getAccountHistory().savedDrills.map((d) => d.title)).toEqual([
      "Session 2 Clean Drill",
    ]);
    expect(getNimiSyncMeta()).toMatchObject({
      status: "synced",
      lastSyncedAt: "2026-12-22T00:00:00.000Z",
      sizeBytes: 256,
      drillCount: 1,
    });
    expect(container.querySelector("[role='status']")).toBeNull();

    // Direct saveHistoryToNimiPc also returns failed when scope aborts or ABA occurs during writeJson
    const ac = new AbortController();
    let resolveDirectWrite!: (value: {
      relativePath: string;
      sizeBytes: number;
    }) => void;
    const directWritePromise = new Promise<{
      relativePath: string;
      sizeBytes: number;
    }>((resolve) => {
      resolveDirectWrite = resolve;
    });
    restoreAba1();
    const abaScope2 = {
      viewKey: "connection-aba-2",
      signal: ac.signal,
      client: {
        storage: {
          writeJson: vi.fn(
            async (_path: string, _value: unknown) => directWritePromise,
          ),
        },
      },
    } as unknown as NimiAppScope;
    mountTestShellForScope("acct-aba", abaScope2);
    setRequireRuntimeOverride(async () => ({
      ok: true,
      scope: abaScope2,
    }));

    const pendingSave = saveHistoryToNimiPc(getActiveHistory());
    await new Promise((resolve) => setTimeout(resolve, 0));
    ac.abort();
    resolveDirectWrite({
      relativePath: "monkeytype/v1/history.json",
      sizeBytes: 300,
    });
    const directRes = await pendingSave;
    expect(directRes.status).toBe("failed");
  });

  it("clears personalized coach weakness telemetry on account switch and revocation while preserving it across transient disconnect", async () => {
    const shell = document.createElement("nimi-shell") as HTMLElement & {
      ready: boolean;
      scope: { viewKey: string } | null;
      snapshot: unknown;
      getSlotState: (slotId: string) => null;
    };
    let currentScope: { viewKey: string } | null = { viewKey: "connection-1" };
    let currentViewKey: string | null = "web-acct-a";
    let revoked = false;
    Object.defineProperties(shell, {
      ready: { get: () => true, configurable: true },
      scope: { get: () => currentScope, configurable: true },
      snapshot: {
        get: () => ({
          revoked,
          view:
            !revoked && currentViewKey !== null
              ? { viewKey: currentViewKey, scope: currentScope }
              : null,
          identity:
            currentViewKey !== null
              ? {
                  status: "signed-in",
                  viewKey: "identity-a",
                  user: { displayName: "Account A" },
                }
              : { status: "signed-out" },
          runtime: currentScope
            ? { status: "connected" }
            : { status: "disconnected" },
        }),
        configurable: true,
      },
      getSlotState: { value: () => null, configurable: true },
    });
    const qsSpy = vi
      .spyOn(document, "querySelector")
      .mockImplementation((selector: string) =>
        selector === "nimi-shell" ? shell : null,
      );
    document.body.appendChild(shell);

    setRequireRuntimeOverride(async () => ({
      ok: false,
      reason: "disconnected",
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: false,
    }));

    render(() => <NimiRuntimeBridge />);
    await Promise.resolve();

    const sampleWeakness = {
      capturedAt: "2026-12-22T00:00:00.000Z",
      wpm: 112,
      rawWpm: 118,
      acc: 97,
      consistency: 88,
      mode: "time",
      mode2: "30",
      language: "english",
      missedKeys: [
        { expected: "q", count: 3, commonTypos: [{ typed: "w", count: 2 }] },
      ],
      weakBigrams: [{ bigram: "qu", errors: 2, avgMs: 240 }],
      slowChars: [{ char: "q", avgMs: 220, samples: 4 }],
      missedWords: [{ word: "quick", count: 2 }],
    };
    setLastWeaknessSummary(sampleWeakness);
    setLastTestIsLocalPb(true);

    // Transient disconnect preserves weakness telemetry
    currentScope = null;
    shell.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: null,
          viewKey: "web-acct-a",
          retained: true,
          reason: "transient-disconnect",
        },
      }),
    );
    expect(lastWeaknessSummary()).toEqual(sampleWeakness);
    expect(lastTestIsLocalPb()).toBe(true);

    // Account switch immediately clears Account A's personalized coach telemetry
    currentScope = { viewKey: "connection-2" };
    currentViewKey = "web-acct-b";
    shell.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: currentScope,
          viewKey: "web-acct-b",
          retained: false,
          reason: "connected",
        },
      }),
    );
    expect(lastWeaknessSummary()).toBeNull();
    expect(lastTestIsLocalPb()).toBe(false);

    // Revocation also clears personalized coach telemetry
    setLastWeaknessSummary(sampleWeakness);
    setLastTestIsLocalPb(true);
    revoked = true;
    currentScope = null;
    currentViewKey = null;
    shell.dispatchEvent(new CustomEvent("nimi:revoked"));
    expect(lastWeaknessSummary()).toBeNull();
    expect(lastTestIsLocalPb()).toBe(false);

    qsSpy.mockRestore();
  });
});
