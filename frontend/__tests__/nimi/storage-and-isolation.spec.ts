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
  getAccountHistory,
  getActiveHistory,
  getGuestHistory,
  GUEST_HISTORY_STORAGE_KEY,
  mergeHistoryDocuments,
  purgeAuthenticatedHistoryCache,
  recordLocalCompletedTest,
  resetHistoryStoreForTest,
  saveAiDrillToHistory,
} from "../../src/ts/nimi/history-store";
import { setRequireRuntimeOverride } from "../../src/ts/nimi/runtime";
import {
  loadHistoryFromNimiPc,
  NIMI_HISTORY_ASSET_PATH,
  NIMI_HISTORY_JSON_PATH,
  saveHistoryToNimiPc,
} from "../../src/ts/nimi/storage-sync";

// oxlint-disable-next-line typescript/explicit-function-return-type
function createInMemoryStorageScope() {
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
    viewKey: "acct-sync-1",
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

  return { scope, jsonDocs, assets, readJson, writeJson, assetsWrite, assetsRead };
}

describe("Nimi PC typing history sync and strict guest/account isolation", () => {
  beforeEach(() => {
    localStorage.removeItem(GUEST_HISTORY_STORAGE_KEY);
    setLastGeneratedDrill(null);
    resetHistoryStoreForTest();
  });

  afterEach(() => {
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
      words: ["jump", "pump", "kiln", "polyphony", "union", "minimum", "opinion"],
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
      expect(loadRes.history.savedDrills[0]?.title).toBe("Right Hand Precision");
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
});
