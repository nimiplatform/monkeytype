import { createSignal } from "solid-js";
import type {
  LocalTestHistoryEntry,
  NimiMonkeytypeHistoryV1,
  NimiSyncMeta,
  PersonalBestRecord,
  SavedAiDrill,
} from "./types";

export const GUEST_HISTORY_STORAGE_KEY = "monkeytype-nimi-guest-history-v1";

const MAX_RECENT_TESTS = 100;
const MAX_SAVED_DRILLS = 50;

export function createEmptyHistory(now = new Date().toISOString()): NimiMonkeytypeHistoryV1 {
  return {
    format: "monkeytype.nimi-history/v1",
    schemaVersion: 1,
    updatedAt: now,
    personalBests: {},
    recentTests: [],
    savedDrills: [],
  };
}

export function buildPersonalBestKey(
  mode: string,
  mode2: string,
  language: string,
): string {
  return `${mode}|${mode2}|${language}`;
}

export function isHistoryEmpty(history: NimiMonkeytypeHistoryV1): boolean {
  return (
    Object.keys(history.personalBests).length === 0 &&
    history.recentTests.length === 0 &&
    history.savedDrills.length === 0
  );
}

function sanitizePersonalBest(raw: unknown): PersonalBestRecord | null {
  if (raw === null || typeof raw !== "object") return null;
  const rec = raw as Partial<PersonalBestRecord>;
  if (
    typeof rec.wpm !== "number" ||
    !Number.isFinite(rec.wpm) ||
    typeof rec.acc !== "number" ||
    !Number.isFinite(rec.acc) ||
    typeof rec.mode !== "string" ||
    typeof rec.mode2 !== "string" ||
    typeof rec.language !== "string"
  ) {
    return null;
  }
  return {
    wpm: Math.round(rec.wpm * 100) / 100,
    rawWpm:
      typeof rec.rawWpm === "number" && Number.isFinite(rec.rawWpm)
        ? Math.round(rec.rawWpm * 100) / 100
        : Math.round(rec.wpm * 100) / 100,
    acc: Math.round(rec.acc * 100) / 100,
    consistency:
      typeof rec.consistency === "number" && Number.isFinite(rec.consistency)
        ? Math.round(rec.consistency * 100) / 100
        : 0,
    timestamp:
      typeof rec.timestamp === "number" && Number.isFinite(rec.timestamp)
        ? rec.timestamp
        : Date.now(),
    mode: rec.mode,
    mode2: rec.mode2,
    language: rec.language,
  };
}

function sanitizeTestEntry(raw: unknown): LocalTestHistoryEntry | null {
  if (raw === null || typeof raw !== "object") return null;
  const rec = raw as Partial<LocalTestHistoryEntry>;
  if (
    typeof rec.id !== "string" ||
    !rec.id.trim() ||
    typeof rec.wpm !== "number" ||
    !Number.isFinite(rec.wpm) ||
    typeof rec.acc !== "number" ||
    !Number.isFinite(rec.acc)
  ) {
    return null;
  }
  return {
    id: rec.id,
    timestamp:
      typeof rec.timestamp === "number" && Number.isFinite(rec.timestamp)
        ? rec.timestamp
        : Date.now(),
    wpm: Math.round(rec.wpm * 100) / 100,
    rawWpm:
      typeof rec.rawWpm === "number" && Number.isFinite(rec.rawWpm)
        ? Math.round(rec.rawWpm * 100) / 100
        : Math.round(rec.wpm * 100) / 100,
    acc: Math.round(rec.acc * 100) / 100,
    consistency:
      typeof rec.consistency === "number" && Number.isFinite(rec.consistency)
        ? Math.round(rec.consistency * 100) / 100
        : 0,
    mode: typeof rec.mode === "string" ? rec.mode : "time",
    mode2: typeof rec.mode2 === "string" ? rec.mode2 : "30",
    language: typeof rec.language === "string" ? rec.language : "english",
    testDuration:
      typeof rec.testDuration === "number" && Number.isFinite(rec.testDuration)
        ? Math.round(rec.testDuration * 100) / 100
        : 0,
    isPb: rec.isPb === true,
  };
}

function sanitizeSavedDrill(raw: unknown): SavedAiDrill | null {
  if (raw === null || typeof raw !== "object") return null;
  const rec = raw as Partial<SavedAiDrill>;
  if (
    typeof rec.id !== "string" ||
    !rec.id.trim() ||
    typeof rec.passage !== "string" ||
    !rec.passage.trim()
  ) {
    return null;
  }
  const words = Array.isArray(rec.words)
    ? rec.words.filter((w): w is string => typeof w === "string" && w.trim().length > 0)
    : rec.passage.trim().split(/\s+/).filter(Boolean);
  if (words.length < 3) return null;

  return {
    id: rec.id,
    title:
      typeof rec.title === "string" && rec.title.trim()
        ? rec.title.trim().slice(0, 80)
        : "AI Typing Drill",
    source: rec.source === "weakness" ? "weakness" : "topic",
    topicLabel:
      typeof rec.topicLabel === "string" ? rec.topicLabel.slice(0, 80) : "",
    coachingTips: Array.isArray(rec.coachingTips)
      ? rec.coachingTips
          .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
          .slice(0, 4)
      : [],
    passage: words.join(" "),
    words,
    createdAt:
      typeof rec.createdAt === "string"
        ? rec.createdAt
        : new Date().toISOString(),
  };
}

export function sanitizeHistoryDocument(raw: unknown): NimiMonkeytypeHistoryV1 {
  if (raw === null || typeof raw !== "object") {
    throw new Error("Invalid Monkeytype Nimi history document.");
  }
  const obj = raw as Partial<NimiMonkeytypeHistoryV1>;
  if (obj.format !== "monkeytype.nimi-history/v1") {
    throw new Error("Unsupported Monkeytype Nimi history version.");
  }

  const personalBests: Record<string, PersonalBestRecord> = {};
  if (obj.personalBests && typeof obj.personalBests === "object") {
    for (const [key, value] of Object.entries(obj.personalBests)) {
      const sanitized = sanitizePersonalBest(value);
      if (sanitized) personalBests[key] = sanitized;
    }
  }

  const recentTests = Array.isArray(obj.recentTests)
    ? obj.recentTests
        .map(sanitizeTestEntry)
        .filter((e): e is LocalTestHistoryEntry => e !== null)
        .slice(0, MAX_RECENT_TESTS)
    : [];

  const savedDrills = Array.isArray(obj.savedDrills)
    ? obj.savedDrills
        .map(sanitizeSavedDrill)
        .filter((d): d is SavedAiDrill => d !== null)
        .slice(0, MAX_SAVED_DRILLS)
    : [];

  return {
    format: "monkeytype.nimi-history/v1",
    schemaVersion: 1,
    updatedAt:
      typeof obj.updatedAt === "string"
        ? obj.updatedAt
        : new Date().toISOString(),
    personalBests,
    recentTests,
    savedDrills,
  };
}

export function mergeHistoryDocuments(
  primary: NimiMonkeytypeHistoryV1,
  incoming: NimiMonkeytypeHistoryV1,
): NimiMonkeytypeHistoryV1 {
  const personalBests: Record<string, PersonalBestRecord> = {
    ...primary.personalBests,
  };
  for (const [key, candidate] of Object.entries(incoming.personalBests)) {
    const existing = personalBests[key];
    if (!existing || candidate.wpm > existing.wpm) {
      personalBests[key] = candidate;
    }
  }

  const seenTests = new Set<string>();
  const recentTests: LocalTestHistoryEntry[] = [];
  for (const entry of [...primary.recentTests, ...incoming.recentTests].sort(
    (a, b) => b.timestamp - a.timestamp,
  )) {
    const dedupeKey = `${entry.timestamp}|${entry.wpm}|${entry.mode}|${entry.mode2}`;
    if (seenTests.has(dedupeKey)) continue;
    seenTests.add(dedupeKey);
    recentTests.push(entry);
    if (recentTests.length >= MAX_RECENT_TESTS) break;
  }

  const seenDrills = new Set<string>();
  const savedDrills: SavedAiDrill[] = [];
  for (const drill of [...primary.savedDrills, ...incoming.savedDrills]) {
    if (seenDrills.has(drill.id)) continue;
    seenDrills.add(drill.id);
    savedDrills.push(drill);
    if (savedDrills.length >= MAX_SAVED_DRILLS) break;
  }

  return {
    format: "monkeytype.nimi-history/v1",
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    personalBests,
    recentTests,
    savedDrills,
  };
}

function readGuestHistoryFromStorage(): NimiMonkeytypeHistoryV1 {
  try {
    const raw = localStorage.getItem(GUEST_HISTORY_STORAGE_KEY);
    if (raw === null || raw === "") return createEmptyHistory();
    return sanitizeHistoryDocument(JSON.parse(raw));
  } catch {
    return createEmptyHistory();
  }
}

function writeGuestHistoryToStorage(history: NimiMonkeytypeHistoryV1): void {
  try {
    localStorage.setItem(GUEST_HISTORY_STORAGE_KEY, JSON.stringify(history));
  } catch {
    // Ignore quota or storage restriction errors cleanly.
  }
}

const [activeAccountViewKey, setActiveAccountViewKey] = createSignal<
  string | null
>(null);
const [hydratedAccountViewKey, setHydratedAccountViewKey] = createSignal<
  string | null
>(null);
const [guestHistory, setGuestHistorySignal] =
  createSignal<NimiMonkeytypeHistoryV1>(readGuestHistoryFromStorage());
const [accountHistory, setAccountHistorySignal] =
  createSignal<NimiMonkeytypeHistoryV1>(createEmptyHistory());
const [syncMeta, setSyncMeta] = createSignal<NimiSyncMeta>({
  status: "guest-local",
  lastSyncedAt: null,
  testCount: 0,
  pbCount: 0,
  drillCount: 0,
  sizeBytes: 0,
  storageKind: null,
});

let accountHistoryRevision = 0;
let accountSessionGeneration = 0;
const deletedAccountDrillIds = new Set<string>();

export function getAccountHistoryRevision(): number {
  return accountHistoryRevision;
}

export function getAccountSessionGeneration(): number {
  return accountSessionGeneration;
}

export function filterDeletedAccountDrills(
  history: NimiMonkeytypeHistoryV1,
): NimiMonkeytypeHistoryV1 {
  if (deletedAccountDrillIds.size === 0 || history.savedDrills.length === 0) {
    return history;
  }
  const savedDrills = history.savedDrills.filter(
    (drill) => !deletedAccountDrillIds.has(drill.id),
  );
  if (savedDrills.length === history.savedDrills.length) {
    return history;
  }
  return {
    ...history,
    savedDrills,
  };
}

export function getActiveAccountViewKey(): string | null {
  return activeAccountViewKey();
}

export function getHydratedAccountViewKey(): string | null {
  return hydratedAccountViewKey();
}

export function isAccountHistoryHydrated(
  viewKey: string | null | undefined,
): boolean {
  if (viewKey === null || viewKey === undefined || viewKey === "") {
    return false;
  }
  return (
    activeAccountViewKey() === viewKey && hydratedAccountViewKey() === viewKey
  );
}

export function markAccountHistoryHydrated(viewKey: string): void {
  if (!viewKey || activeAccountViewKey() !== viewKey) return;
  setHydratedAccountViewKey(viewKey);
}

export function getGuestHistory(): NimiMonkeytypeHistoryV1 {
  return guestHistory();
}

export function getAccountHistory(): NimiMonkeytypeHistoryV1 {
  return accountHistory();
}

export function getActiveHistory(): NimiMonkeytypeHistoryV1 {
  return activeAccountViewKey() !== null ? accountHistory() : guestHistory();
}

export function getNimiSyncMeta(): NimiSyncMeta {
  return syncMeta();
}

export function setNimiSyncMeta(next: NimiSyncMeta): void {
  setSyncMeta(next);
}

/**
 * Switches active history bucket to an authenticated Nimi account without ever
 * mutating or silently merging guest localStorage data.
 */
export function activateAccountHistoryBucket(viewKey: string): void {
  if (activeAccountViewKey() === viewKey) {
    return;
  }
  deletedAccountDrillIds.clear();
  accountHistoryRevision += 1;
  accountSessionGeneration += 1;
  setActiveAccountViewKey(viewKey);
  setHydratedAccountViewKey(null);
  setAccountHistorySignal(createEmptyHistory());
  setSyncMeta({
    status: "idle",
    lastSyncedAt: null,
    testCount: 0,
    pbCount: 0,
    drillCount: 0,
    sizeBytes: 0,
    storageKind: null,
  });
}

export function hydrateAccountHistoryFromRemote(
  history: NimiMonkeytypeHistoryV1,
  meta: {
    readonly expectedViewKey?: string;
    readonly lastSyncedAt: string | null;
    readonly sizeBytes: number;
    readonly storageKind: "json" | "asset";
    readonly status?: "synced" | "unsynced";
  },
): boolean {
  const activeKey = activeAccountViewKey();
  if (activeKey === null) {
    return false;
  }
  if (
    meta.expectedViewKey !== undefined &&
    meta.expectedViewKey !== activeKey
  ) {
    return false;
  }
  if (meta.status !== "unsynced") {
    deletedAccountDrillIds.clear();
  }
  accountHistoryRevision += 1;
  setHydratedAccountViewKey(activeKey);
  setAccountHistorySignal(history);
  setSyncMeta({
    status: meta.status ?? "synced",
    lastSyncedAt: meta.lastSyncedAt,
    testCount: history.recentTests.length,
    pbCount: Object.keys(history.personalBests).length,
    drillCount: history.savedDrills.length,
    sizeBytes: meta.sizeBytes,
    storageKind: meta.storageKind,
  });
  return true;
}

/**
 * Immediately purges all authenticated account in-memory caches on sign-out,
 * account switch, or `nimi:revoked`, restoring the isolated guest bucket.
 */
export function purgeAuthenticatedHistoryCache(): void {
  deletedAccountDrillIds.clear();
  accountHistoryRevision += 1;
  accountSessionGeneration += 1;
  setActiveAccountViewKey(null);
  setHydratedAccountViewKey(null);
  setAccountHistorySignal(createEmptyHistory());
  const guest = readGuestHistoryFromStorage();
  setGuestHistorySignal(guest);
  setSyncMeta({
    status: "guest-local",
    lastSyncedAt: null,
    testCount: guest.recentTests.length,
    pbCount: Object.keys(guest.personalBests).length,
    drillCount: guest.savedDrills.length,
    sizeBytes: 0,
    storageKind: null,
  });
}

function updateActiveHistory(
  updater: (prev: NimiMonkeytypeHistoryV1) => NimiMonkeytypeHistoryV1,
): NimiMonkeytypeHistoryV1 {
  if (activeAccountViewKey() !== null) {
    const next = updater(accountHistory());
    accountHistoryRevision += 1;
    setAccountHistorySignal(next);
    setSyncMeta((prev) => ({
      ...prev,
      status: "unsynced",
      testCount: next.recentTests.length,
      pbCount: Object.keys(next.personalBests).length,
      drillCount: next.savedDrills.length,
    }));
    return next;
  }

  const next = updater(guestHistory());
  setGuestHistorySignal(next);
  writeGuestHistoryToStorage(next);
  setSyncMeta((prev) => ({
    ...prev,
    status: "guest-local",
    testCount: next.recentTests.length,
    pbCount: Object.keys(next.personalBests).length,
    drillCount: next.savedDrills.length,
  }));
  return next;
}

export function recordLocalCompletedTest(input: {
  readonly wpm: number;
  readonly rawWpm: number;
  readonly acc: number;
  readonly consistency: number;
  readonly mode: string;
  readonly mode2: string;
  readonly language: string;
  readonly testDuration: number;
  readonly timestamp?: number;
}): { readonly entry: LocalTestHistoryEntry; readonly isPb: boolean } {
  const timestamp = input.timestamp ?? Date.now();
  const pbKey = buildPersonalBestKey(input.mode, input.mode2, input.language);
  const current = getActiveHistory();
  const prevPb = current.personalBests[pbKey];
  const isPb =
    input.mode !== "zen" &&
    input.wpm > 0 &&
    (!prevPb || input.wpm > prevPb.wpm);

  const entry: LocalTestHistoryEntry = {
    id: `mt-${timestamp}-${Math.random().toString(16).slice(2, 8)}`,
    timestamp,
    wpm: Math.round(input.wpm * 100) / 100,
    rawWpm: Math.round(input.rawWpm * 100) / 100,
    acc: Math.round(input.acc * 100) / 100,
    consistency: Math.round(input.consistency * 100) / 100,
    mode: input.mode,
    mode2: input.mode2,
    language: input.language,
    testDuration: Math.round(input.testDuration * 100) / 100,
    isPb,
  };

  updateActiveHistory((prev) => {
    const personalBests = { ...prev.personalBests };
    if (isPb) {
      personalBests[pbKey] = {
        wpm: entry.wpm,
        rawWpm: entry.rawWpm,
        acc: entry.acc,
        consistency: entry.consistency,
        timestamp: entry.timestamp,
        mode: entry.mode,
        mode2: entry.mode2,
        language: entry.language,
      };
    }
    return {
      ...prev,
      updatedAt: new Date().toISOString(),
      personalBests,
      recentTests: [entry, ...prev.recentTests].slice(0, MAX_RECENT_TESTS),
    };
  });

  return { entry, isPb };
}

export function saveAiDrillToHistory(input: {
  readonly title: string;
  readonly source: "weakness" | "topic";
  readonly topicLabel: string;
  readonly coachingTips: readonly string[];
  readonly passage: string;
  readonly words: readonly string[];
}): SavedAiDrill {
  const drill: SavedAiDrill = {
    id: `drill-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    title: input.title.trim() || "AI Typing Drill",
    source: input.source,
    topicLabel: input.topicLabel.trim(),
    coachingTips: [...input.coachingTips],
    passage: input.passage,
    words: [...input.words],
    createdAt: new Date().toISOString(),
  };

  updateActiveHistory((prev) => ({
    ...prev,
    updatedAt: new Date().toISOString(),
    savedDrills: [drill, ...prev.savedDrills].slice(0, MAX_SAVED_DRILLS),
  }));

  return drill;
}

export function deleteSavedDrillFromHistory(drillId: string): void {
  if (activeAccountViewKey() !== null && drillId.length > 0) {
    deletedAccountDrillIds.add(drillId);
  }
  updateActiveHistory((prev) => ({
    ...prev,
    updatedAt: new Date().toISOString(),
    savedDrills: prev.savedDrills.filter((d) => d.id !== drillId),
  }));
}

/** Reset helper for unit tests. */
export function resetHistoryStoreForTest(): void {
  accountHistoryRevision = 0;
  accountSessionGeneration = 0;
  deletedAccountDrillIds.clear();
  setActiveAccountViewKey(null);
  setHydratedAccountViewKey(null);
  setAccountHistorySignal(createEmptyHistory());
  setGuestHistorySignal(readGuestHistoryFromStorage());
  setSyncMeta({
    status: "guest-local",
    lastSyncedAt: null,
    testCount: 0,
    pbCount: 0,
    drillCount: 0,
    sizeBytes: 0,
    storageKind: null,
  });
}
