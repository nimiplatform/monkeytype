import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isNimiConnectionRequiredResult,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  type NimiAppScope,
} from "@nimiplatform/app-shell";
import {
  lastGeneratedDrill,
  setLastGeneratedDrill,
} from "../../src/ts/nimi/coach-state";
import {
  activateAccountHistoryBucket,
  createEmptyHistory,
  deleteSavedDrillFromHistory,
  getAccountHistory,
  getActiveHistory,
  getGuestHistory,
  getNimiSyncMeta,
  GUEST_HISTORY_STORAGE_KEY,
  hydrateAccountHistoryFromRemote,
  isAccountHistoryHydrated,
  markAccountHistoryHydrated,
  mergeHistoryDocuments,
  purgeAuthenticatedHistoryCache,
  recordLocalCompletedTest,
  resetHistoryStoreForTest,
  saveAiDrillToHistory,
} from "../../src/ts/nimi/history-store";
import {
  resolveCanonicalScopeViewKey,
  setRequireRuntimeOverride,
} from "../../src/ts/nimi/runtime";
import {
  loadHistoryFromNimiPc,
  NIMI_HISTORY_ASSET_PATH,
  NIMI_HISTORY_JSON_PATH,
  saveHistoryToNimiPc,
} from "../../src/ts/nimi/storage-sync";

const activeShellCleanups: (() => void)[] = [];

// oxlint-disable-next-line typescript/explicit-function-return-type
function mountMockNimiShell(options: {
  readonly scope: NimiAppScope | null;
  readonly viewKey?: string | null;
  readonly revoked?: boolean;
}) {
  let currentScope = options.scope;
  let currentViewKey =
    options.viewKey !== undefined
      ? options.viewKey
      : (options.scope?.viewKey ?? null);
  let isRevoked = options.revoked ?? false;

  const shell = document.createElement("nimi-shell") as HTMLElement & {
    ready: boolean;
    scope: NimiAppScope | null;
    snapshot: unknown;
    getSlotState: (slotId: string) => null;
  };
  Object.defineProperties(shell, {
    ready: { get: () => true, configurable: true },
    scope: { get: () => (isRevoked ? null : currentScope), configurable: true },
    snapshot: {
      get: () => ({
        revoked: isRevoked,
        view:
          !isRevoked && currentViewKey !== null
            ? { viewKey: currentViewKey, scope: currentScope }
            : null,
        identity:
          currentViewKey !== null
            ? { status: "signed-in", viewKey: "identity-1" }
            : { status: "signed-out" },
        runtime: {
          status: isRevoked
            ? "unavailable"
            : currentScope
              ? "connected"
              : "disconnected",
        },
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

  return {
    shell,
    setSnapshot: (next: {
      readonly scope?: NimiAppScope | null;
      readonly viewKey?: string | null;
      readonly revoked?: boolean;
    }): void => {
      if ("scope" in next) currentScope = next.scope ?? null;
      if ("viewKey" in next) currentViewKey = next.viewKey ?? null;
      if ("revoked" in next) isRevoked = next.revoked ?? false;
    },
    restore,
  };
}

// oxlint-disable-next-line typescript/explicit-function-return-type
function createInMemoryStorageScope(options?: {
  readonly viewKey?: string;
  readonly scopeViewKey?: string;
  readonly mountShell?: boolean;
}) {
  const jsonDocs = new Map<string, unknown>();
  const assets = new Map<string, Uint8Array>();

  const readJson = vi.fn(async (relativePath: string) => {
    if (!jsonDocs.has(relativePath)) {
      const err = new Error("not-found") as Error & { code: string };
      err.name = "BridgeError";
      err.code = "not-found";
      throw err;
    }
    const value = jsonDocs.get(relativePath);
    return {
      relativePath,
      value,
      sizeBytes: new TextEncoder().encode(JSON.stringify(value)).byteLength,
    };
  });

  const writeJson = vi.fn(async (relativePath: string, value: unknown) => {
    jsonDocs.set(relativePath, value);
    return {
      relativePath,
      sizeBytes: new TextEncoder().encode(JSON.stringify(value)).byteLength,
    };
  });

  const assetsWrite = vi.fn(
    async (input: { relativePath: string; body: Uint8Array }) => {
      assets.set(input.relativePath, input.body);
      return {
        relativePath: input.relativePath,
        sizeBytes: input.body.byteLength,
      };
    },
  );

  const assetsRead = vi.fn(async (input: { relativePath: string }) => {
    const body = assets.get(input.relativePath);
    if (!body) {
      const err = new Error("not-found") as Error & { code: string };
      err.name = "BridgeError";
      err.code = "not-found";
      throw err;
    }
    return {
      relativePath: input.relativePath,
      async *[Symbol.asyncIterator]() {
        yield body;
      },
      body: {
        async *[Symbol.asyncIterator]() {
          yield body;
        },
      },
    };
  });

  const scope = {
    viewKey: options?.scopeViewKey ?? "connection-sync-1",
    signal: new AbortController().signal,
    client: {
      storage: {
        readJson,
        writeJson,
        assets: {
          write: assetsWrite,
          read: assetsRead,
        },
      },
    },
  } as unknown as NimiAppScope;

  if (options?.mountShell !== false) {
    mountMockNimiShell({
      scope,
      viewKey: options?.viewKey ?? "acct-sync-1",
      revoked: false,
    });
  }

  return {
    scope,
    jsonDocs,
    assets,
    readJson,
    writeJson,
    assetsWrite,
    assetsRead,
  };
}

describe("Nimi PC typing history sync and strict guest/account isolation", () => {
  beforeEach(() => {
    localStorage.removeItem(GUEST_HISTORY_STORAGE_KEY);
    setLastGeneratedDrill(null);
    resetHistoryStoreForTest();
  });

  afterEach(() => {
    while (activeShellCleanups.length > 0) {
      activeShellCleanups.pop()?.();
    }
    setRequireRuntimeOverride(null);
    localStorage.removeItem(GUEST_HISTORY_STORAGE_KEY);
    setLastGeneratedDrill(null);
    resetHistoryStoreForTest();
  });

  it("treats live Runtime BridgeError and APP_STORAGE_ENTRY_NOT_FOUND as empty history via isNimiStorageNotFoundError", async () => {
    const mock = createInMemoryStorageScope();
    setRequireRuntimeOverride(async () => ({ ok: true, scope: mock.scope }));

    const result = await loadHistoryFromNimiPc({ silent: true });
    expect(result).toEqual({ status: "empty" });
    expect(mock.readJson).toHaveBeenCalledWith(NIMI_HISTORY_JSON_PATH);

    mock.readJson.mockRejectedValueOnce({
      reasonCode: "APP_STORAGE_ENTRY_NOT_FOUND",
      message: "missing record",
    });
    const grpcNotFoundResult = await loadHistoryFromNimiPc({ silent: true });
    expect(grpcNotFoundResult).toEqual({ status: "empty" });
  });

  it("returns connection-required cleanly on save and restore when requireNimiRuntime blocks", async () => {
    setRequireRuntimeOverride(async () => ({
      ok: false,
      reason: "disconnected",
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: true,
    }));

    const saveRes = await saveHistoryToNimiPc(createEmptyHistory());
    expect(saveRes.status).toBe("connection-required");
    if (saveRes.status === "connection-required") {
      expect(isNimiConnectionRequiredResult(saveRes.blocked)).toBe(true);
    }

    const loadRes = await loadHistoryFromNimiPc({ silent: false });
    expect(loadRes.status).toBe("connection-required");
    if (loadRes.status === "connection-required") {
      expect(isNimiConnectionRequiredResult(loadRes.blocked)).toBe(true);
    }
  });

  it("saves and restores personal bests, session stats, and AI drills via monkeytype/v1/history.json", async () => {
    const mock = createInMemoryStorageScope();
    setRequireRuntimeOverride(async () => ({ ok: true, scope: mock.scope }));

    recordLocalCompletedTest({
      wpm: 112.5,
      rawWpm: 118,
      acc: 98.4,
      consistency: 86.2,
      mode: "time",
      mode2: "30",
      language: "english",
      testDuration: 30,
      timestamp: 1_700_000_000_000,
    });
    saveAiDrillToHistory({
      title: "Right Hand Precision",
      source: "weakness",
      topicLabel: "weakness",
      coachingTips: ["Keep wrist neutral."],
      passage: "jump pump kiln polyphony union minimum opinion",
      words: [
        "jump",
        "pump",
        "kiln",
        "polyphony",
        "union",
        "minimum",
        "opinion",
      ],
    });

    const saveRes = await saveHistoryToNimiPc(getActiveHistory());
    expect(saveRes.status).toBe("saved");
    if (saveRes.status === "saved") {
      expect(saveRes.storageKind).toBe("json");
    }
    expect(mock.writeJson).toHaveBeenCalledWith(
      NIMI_HISTORY_JSON_PATH,
      expect.objectContaining({
        format: "monkeytype.nimi-history/v1",
      }),
    );

    const loadRes = await loadHistoryFromNimiPc();
    expect(loadRes.status).toBe("loaded");
    if (loadRes.status === "loaded") {
      expect(loadRes.history.personalBests["time|30|english"]?.wpm).toBe(112.5);
      expect(loadRes.history.recentTests).toHaveLength(1);
      expect(loadRes.history.savedDrills[0]?.title).toBe(
        "Right Hand Precision",
      );
    }
  });

  it("falls back to storage.assets cleanly when serialized history exceeds safe JSON doc budget", async () => {
    const mock = createInMemoryStorageScope();
    setRequireRuntimeOverride(async () => ({ ok: true, scope: mock.scope }));

    const hugeWords = Array.from({ length: 1200 }, (_, i) => `word${i}`);
    const hugePassage = hugeWords.join(" ");
    const base = createEmptyHistory();
    const bigHistory = {
      ...base,
      savedDrills: Array.from({ length: 30 }, (_, idx) => ({
        id: `big-${idx}`,
        title: `Large Drill ${idx}`,
        source: "topic" as const,
        topicLabel: "large",
        coachingTips: ["Pace evenly."],
        passage: hugePassage,
        words: hugeWords,
        createdAt: new Date().toISOString(),
      })),
    };

    const saveRes = await saveHistoryToNimiPc(bigHistory);
    expect(saveRes.status).toBe("saved");
    if (saveRes.status === "saved") {
      expect(saveRes.storageKind).toBe("asset");
    }
    expect(mock.assetsWrite).toHaveBeenCalledWith(
      expect.objectContaining({ relativePath: NIMI_HISTORY_ASSET_PATH }),
    );

    const loadRes = await loadHistoryFromNimiPc();
    expect(loadRes.status).toBe("loaded");
    if (loadRes.status === "loaded") {
      expect(loadRes.storageKind).toBe("asset");
      expect(loadRes.history.savedDrills).toHaveLength(30);
    }
  });

  it("strictly isolates guest localStorage from authenticated account cache and purges private cache on sign-out without wiping active drill", () => {
    // 1. Record guest test & drill
    recordLocalCompletedTest({
      wpm: 94,
      rawWpm: 97,
      acc: 96,
      consistency: 82,
      mode: "time",
      mode2: "15",
      language: "english",
      testDuration: 15,
    });
    saveAiDrillToHistory({
      title: "Guest Drill",
      source: "topic",
      topicLabel: "guest",
      coachingTips: [],
      passage: "alpha beta gamma delta epsilon",
      words: ["alpha", "beta", "gamma", "delta", "epsilon"],
    });
    setLastGeneratedDrill({
      title: "Active Typing Drill",
      coachingTips: ["Keep fingers relaxed."],
      passage: "quick brown fox jumps over lazy dog",
      words: ["quick", "brown", "fox", "jumps", "over", "lazy", "dog"],
    });
    expect(getGuestHistory().recentTests).toHaveLength(1);
    expect(getGuestHistory().savedDrills).toHaveLength(1);

    // 2. Connect account -> account bucket starts isolated & empty (no silent merge!)
    activateAccountHistoryBucket("acct-user-1");
    expect(getAccountHistory().recentTests).toHaveLength(0);
    expect(getAccountHistory().savedDrills).toHaveLength(0);

    // Record an authenticated test & verify merge helper
    recordLocalCompletedTest({
      wpm: 120,
      rawWpm: 124,
      acc: 99,
      consistency: 90,
      mode: "time",
      mode2: "15",
      language: "english",
      testDuration: 15,
    });
    expect(getAccountHistory().recentTests).toHaveLength(1);
    expect(
      mergeHistoryDocuments(getAccountHistory(), getGuestHistory()).recentTests,
    ).toHaveLength(2);

    // 3. Sign out / revoke immediately purges private account cache without losing guest localStorage or active drill
    purgeAuthenticatedHistoryCache();
    expect(getAccountHistory().recentTests).toHaveLength(0);
    expect(getAccountHistory().savedDrills).toHaveLength(0);
    expect(getGuestHistory().recentTests).toHaveLength(1);
    expect(lastGeneratedDrill()?.title).toBe("Active Typing Drill");
  });

  it("reads and merges existing remote history before writing when explicit save runs while unhydrated", async () => {
    const mock = createInMemoryStorageScope();
    setRequireRuntimeOverride(async () => ({ ok: true, scope: mock.scope }));

    // Seed remote Nimi PC history that has not yet been hydrated locally
    mock.jsonDocs.set(NIMI_HISTORY_JSON_PATH, {
      format: "monkeytype.nimi-history/v1",
      schemaVersion: 1,
      updatedAt: "2026-12-20T00:00:00.000Z",
      personalBests: {
        "time|60|english": {
          wpm: 125,
          rawWpm: 130,
          acc: 99,
          consistency: 91,
          timestamp: 1_700_000_001_000,
          mode: "time",
          mode2: "60",
          language: "english",
        },
      },
      recentTests: [
        {
          id: "remote-existing-1",
          timestamp: 1_700_000_001_000,
          wpm: 125,
          rawWpm: 130,
          acc: 99,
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
          id: "remote-drill-keep",
          title: "Remote Drill To Keep",
          source: "weakness",
          topicLabel: "weakness",
          coachingTips: ["Focus on accuracy."],
          passage: "steady fingers never rush difficult words",
          words: ["steady", "fingers", "never", "rush", "difficult", "words"],
          createdAt: "2026-12-19T00:00:00.000Z",
        },
      ],
    });

    activateAccountHistoryBucket("acct-sync-1");
    expect(isAccountHistoryHydrated("acct-sync-1")).toBe(false);

    // User completes one local test and saves one local drill before hydration succeeded
    recordLocalCompletedTest({
      wpm: 114,
      rawWpm: 118,
      acc: 98,
      consistency: 87,
      mode: "time",
      mode2: "30",
      language: "english",
      testDuration: 30,
      timestamp: 1_700_000_010_000,
    });
    saveAiDrillToHistory({
      title: "Local Drill Before Hydrate",
      source: "topic",
      topicLabel: "typescript",
      coachingTips: ["Watch brackets."],
      passage: "const result equals await fetch data",
      words: ["const", "result", "equals", "await", "fetch", "data"],
    });

    const saveRes = await saveHistoryToNimiPc(getActiveHistory());
    expect(saveRes.status).toBe("saved");
    expect(mock.readJson).toHaveBeenCalledTimes(1);
    expect(mock.writeJson).toHaveBeenCalledTimes(1);
    expect(isAccountHistoryHydrated("acct-sync-1")).toBe(true);

    // Both remote AND local records are preserved in storage and in account store
    const stored = mock.jsonDocs.get(NIMI_HISTORY_JSON_PATH) as {
      recentTests: { id: string }[];
      savedDrills: { title: string }[];
      personalBests: Record<string, { wpm: number }>;
    };
    expect(stored.recentTests).toHaveLength(2);
    expect(stored.savedDrills.map((d) => d.title)).toEqual([
      "Local Drill Before Hydrate",
      "Remote Drill To Keep",
    ]);
    expect(stored.personalBests["time|60|english"]?.wpm).toBe(125);
    expect(stored.personalBests["time|30|english"]?.wpm).toBe(114);
    expect(getAccountHistory().recentTests).toHaveLength(2);
    expect(getAccountHistory().savedDrills).toHaveLength(2);
  });

  it("refuses to overwrite remote history when unhydrated explicit save fails to read remote storage", async () => {
    const mock = createInMemoryStorageScope();
    setRequireRuntimeOverride(async () => ({ ok: true, scope: mock.scope }));

    const remoteOriginal = {
      format: "monkeytype.nimi-history/v1",
      schemaVersion: 1,
      updatedAt: "2026-12-20T00:00:00.000Z",
      personalBests: {},
      recentTests: [
        {
          id: "must-not-be-clobbered",
          timestamp: 1_700_000_001_000,
          wpm: 150,
          rawWpm: 155,
          acc: 99.5,
          consistency: 95,
          mode: "time",
          mode2: "30",
          language: "english",
          testDuration: 30,
          isPb: true,
        },
      ],
      savedDrills: [],
    };
    mock.jsonDocs.set(NIMI_HISTORY_JSON_PATH, remoteOriginal);
    mock.readJson.mockRejectedValueOnce(new Error("storage I/O failure"));

    activateAccountHistoryBucket("acct-sync-1");
    recordLocalCompletedTest({
      wpm: 90,
      rawWpm: 94,
      acc: 96,
      consistency: 82,
      mode: "time",
      mode2: "30",
      language: "english",
      testDuration: 30,
    });

    const saveRes = await saveHistoryToNimiPc(getActiveHistory());
    expect(saveRes.status).toBe("failed");
    expect(mock.writeJson).not.toHaveBeenCalled();
    expect(mock.assetsWrite).not.toHaveBeenCalled();
    expect(isAccountHistoryHydrated("acct-sync-1")).toBe(false);
    expect(mock.jsonDocs.get(NIMI_HISTORY_JSON_PATH)).toEqual(remoteOriginal);
  });

  it("treats a dangling asset pointer as a failed load rather than empty history", async () => {
    const mock = createInMemoryStorageScope();
    setRequireRuntimeOverride(async () => ({ ok: true, scope: mock.scope }));

    mock.jsonDocs.set(NIMI_HISTORY_JSON_PATH, {
      format: "monkeytype.nimi-history-pointer/v1",
      updatedAt: "2026-12-20T00:00:00.000Z",
      assetPath: NIMI_HISTORY_ASSET_PATH,
      sizeBytes: 512000,
    });

    const loadRes = await loadHistoryFromNimiPc({ silent: true });
    expect(loadRes.status).toBe("failed");

    activateAccountHistoryBucket("acct-sync-1");
    const saveRes = await saveHistoryToNimiPc(getActiveHistory());
    expect(saveRes.status).toBe("failed");
    expect(mock.writeJson).not.toHaveBeenCalled();
  });

  it("writes directly without resurrecting deleted drills once the account is already hydrated", async () => {
    const mock = createInMemoryStorageScope();
    setRequireRuntimeOverride(async () => ({ ok: true, scope: mock.scope }));

    activateAccountHistoryBucket("acct-sync-1");
    markAccountHistoryHydrated("acct-sync-1");

    const drill = saveAiDrillToHistory({
      title: "Temporary Drill",
      source: "topic",
      topicLabel: "temp",
      coachingTips: [],
      passage: "one two three four five six",
      words: ["one", "two", "three", "four", "five", "six"],
    });
    const firstSave = await saveHistoryToNimiPc(getActiveHistory());
    expect(firstSave.status).toBe("saved");
    expect(mock.readJson).not.toHaveBeenCalled();

    deleteSavedDrillFromHistory(drill.id);
    const secondSave = await saveHistoryToNimiPc(getActiveHistory());
    expect(secondSave.status).toBe("saved");
    expect(mock.readJson).not.toHaveBeenCalled();
    const stored = mock.jsonDocs.get(NIMI_HISTORY_JSON_PATH) as {
      savedDrills: unknown[];
    };
    expect(stored.savedDrills).toHaveLength(0);
  });

  it("fails closed when loadHistoryFromNimiPc scope aborts mid-flight and refuses hydrateAccountHistoryFromRemote when signed out or viewKey mismatches", async () => {
    const ac = new AbortController();
    let resolveRead!: (value: unknown) => void;
    const readPromise = new Promise((resolve) => {
      resolveRead = resolve;
    });
    const abortScope = {
      viewKey: "connection-abort-1",
      signal: ac.signal,
      client: {
        storage: {
          readJson: vi.fn(async () => readPromise),
        },
      },
    } as unknown as NimiAppScope;
    mountMockNimiShell({
      scope: abortScope,
      viewKey: "web-abort-1",
      revoked: false,
    });
    setRequireRuntimeOverride(async () => ({
      ok: true,
      scope: abortScope,
    }));

    const loadPromise = loadHistoryFromNimiPc({ silent: true });
    await Promise.resolve();
    ac.abort();
    resolveRead({
      relativePath: NIMI_HISTORY_JSON_PATH,
      sizeBytes: 128,
      value: createEmptyHistory(),
    });
    const loadResult = await loadPromise;
    expect(loadResult.status).toBe("failed");

    // When signed out (activeAccountViewKey === null), hydrateAccountHistoryFromRemote is a complete no-op
    expect(
      hydrateAccountHistoryFromRemote(createEmptyHistory(), {
        lastSyncedAt: "2026-12-20T00:00:00.000Z",
        sizeBytes: 128,
        storageKind: "json",
      }),
    ).toBe(false);
    expect(getNimiSyncMeta().status).toBe("guest-local");

    // When expectedViewKey mismatches activeAccountViewKey, hydrateAccountHistoryFromRemote is also a no-op
    activateAccountHistoryBucket("web-1-1");
    expect(
      hydrateAccountHistoryFromRemote(createEmptyHistory(), {
        expectedViewKey: "web-2-1",
        lastSyncedAt: "2026-12-20T00:00:00.000Z",
        sizeBytes: 128,
        storageKind: "json",
      }),
    ).toBe(false);
    expect(isAccountHistoryHydrated("web-1-1")).toBe(false);
  });

  it("fails closed on save and load when shell.snapshot.revoked === true without touching storage, and rejects ABA session swap during loadHistoryFromNimiPc", async () => {
    const mock = createInMemoryStorageScope({ mountShell: false });
    const shell = document.createElement("nimi-shell") as HTMLElement & {
      ready: boolean;
      scope: NimiAppScope | null;
      snapshot: unknown;
      getSlotState: (slotId: string) => null;
    };
    let isRevoked = true;
    Object.defineProperties(shell, {
      ready: { get: () => true, configurable: true },
      scope: { get: () => null, configurable: true },
      snapshot: {
        get: () => ({
          revoked: isRevoked,
          view: isRevoked ? null : { viewKey: "web-1-1", scope: mock.scope },
          identity: { status: "signed-in", viewKey: "identity-1" },
          runtime: { status: isRevoked ? "unavailable" : "connected" },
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

    activateAccountHistoryBucket("web-1-1");
    setRequireRuntimeOverride(async () => ({ ok: true, scope: mock.scope }));

    // 1. Revoked snapshot must fail closed on both save & load with zero storage I/O
    const revokedSave = await saveHistoryToNimiPc(getActiveHistory());
    const revokedLoad = await loadHistoryFromNimiPc({
      silent: true,
      expectedViewKey: "web-1-1",
    });
    expect(revokedSave.status).toBe("failed");
    expect(revokedLoad.status).toBe("failed");
    expect(mock.readJson).not.toHaveBeenCalled();
    expect(mock.writeJson).not.toHaveBeenCalled();

    // 2. Direct loadHistoryFromNimiPc fails closed on ABA sign-out + re-sign-in to same viewKey mid-read
    isRevoked = false;
    type ReadJsonResult = {
      relativePath: string;
      value: unknown;
      sizeBytes: number;
    };
    let resolveRead!: (value: ReadJsonResult) => void;
    const readPromise = new Promise<ReadJsonResult>((resolve) => {
      resolveRead = resolve;
    });
    mock.readJson.mockImplementationOnce(async () => readPromise);

    const abaLoadPromise = loadHistoryFromNimiPc({
      silent: true,
      expectedViewKey: "web-1-1",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mock.readJson).toHaveBeenCalledTimes(1);

    purgeAuthenticatedHistoryCache();
    activateAccountHistoryBucket("web-1-1");
    resolveRead({
      relativePath: NIMI_HISTORY_JSON_PATH,
      sizeBytes: 128,
      value: createEmptyHistory(),
    });
    const abaLoadRes = await abaLoadPromise;
    expect(abaLoadRes.status).toBe("failed");

    qsSpy.mockRestore();
    shell.remove();
  });

  it("never falls back to ephemeral scope.viewKey when snapshot.view is null or superseded, aborting save and load with zero storage I/O", async () => {
    const staleMock = createInMemoryStorageScope({
      scopeViewKey: "connection-stale-1",
      mountShell: false,
    });
    const activeMock = createInMemoryStorageScope({
      scopeViewKey: "connection-active-2",
      mountShell: false,
    });

    // 1. No <nimi-shell> mounted -> fail closed (null), never ephemeral scope.viewKey
    expect(resolveCanonicalScopeViewKey(staleMock.scope)).toBeNull();

    // 2. snapshot.view is superseded (snapshot.view.scope !== staleMock.scope, revoked: false)
    const mounted = mountMockNimiShell({
      scope: activeMock.scope,
      viewKey: "web-1-1",
      revoked: false,
    });
    expect(resolveCanonicalScopeViewKey(activeMock.scope)).toBe("web-1-1");
    expect(resolveCanonicalScopeViewKey(staleMock.scope)).toBeNull();

    activateAccountHistoryBucket("web-1-1");
    markAccountHistoryHydrated("web-1-1");
    setRequireRuntimeOverride(async () => ({
      ok: true,
      scope: staleMock.scope,
    }));

    const supersededSave = await saveHistoryToNimiPc(getActiveHistory());
    const supersededLoad = await loadHistoryFromNimiPc({
      silent: true,
      expectedViewKey: "web-1-1",
    });
    expect(supersededSave.status).toBe("failed");
    expect(supersededLoad.status).toBe("failed");
    expect(staleMock.readJson).not.toHaveBeenCalled();
    expect(staleMock.writeJson).not.toHaveBeenCalled();
    expect(staleMock.assetsWrite).not.toHaveBeenCalled();

    // 3. snapshot.view === null (revoked: false) -> fail closed with zero storage I/O
    mounted.setSnapshot({ scope: null, viewKey: null, revoked: false });
    expect(resolveCanonicalScopeViewKey(staleMock.scope)).toBeNull();
    expect(resolveCanonicalScopeViewKey(activeMock.scope)).toBeNull();

    const nullViewSave = await saveHistoryToNimiPc(getActiveHistory());
    const nullViewLoad = await loadHistoryFromNimiPc({ silent: true });
    expect(nullViewSave.status).toBe("failed");
    expect(nullViewLoad.status).toBe("failed");
    expect(staleMock.readJson).not.toHaveBeenCalled();
    expect(staleMock.writeJson).not.toHaveBeenCalled();
    expect(staleMock.assetsWrite).not.toHaveBeenCalled();
  });
});
