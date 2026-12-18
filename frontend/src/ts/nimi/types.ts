import type { NimiShellSlotState } from "@nimiplatform/app-shell";

export type NimiCoachTab = "weakness" | "topic" | "sync";

export type NimiDrillStyle = "prose" | "code" | "quotes" | "mixed";

export type NimiSessionViewState = {
  readonly shellReady: boolean;
  readonly connected: boolean;
  readonly viewKey: string | null;
  readonly displayName: string | null;
  readonly coachSlot: NimiShellSlotState | null;
  readonly pendingGuestImport: boolean;
};

export type MissedKeyStat = {
  readonly expected: string;
  readonly count: number;
  readonly commonTypos: readonly { readonly typed: string; readonly count: number }[];
};

export type WeakBigramStat = {
  readonly bigram: string;
  readonly errors: number;
  readonly avgMs: number;
};

export type SlowCharStat = {
  readonly char: string;
  readonly avgMs: number;
  readonly samples: number;
};

export type TypingWeaknessSummary = {
  readonly capturedAt: string;
  readonly wpm: number;
  readonly rawWpm: number;
  readonly acc: number;
  readonly consistency: number;
  readonly language: string;
  readonly mode: string;
  readonly mode2: string;
  readonly missedKeys: readonly MissedKeyStat[];
  readonly weakBigrams: readonly WeakBigramStat[];
  readonly slowChars: readonly SlowCharStat[];
  readonly missedWords: readonly { readonly word: string; readonly count: number }[];
};

export type ParsedCoachDrill = {
  readonly title: string;
  readonly coachingTips: readonly string[];
  readonly passage: string;
  readonly words: readonly string[];
};

export type SavedAiDrill = {
  readonly id: string;
  readonly title: string;
  readonly source: "weakness" | "topic";
  readonly topicLabel: string;
  readonly coachingTips: readonly string[];
  readonly passage: string;
  readonly words: readonly string[];
  readonly createdAt: string;
};

export type LocalTestHistoryEntry = {
  readonly id: string;
  readonly timestamp: number;
  readonly wpm: number;
  readonly rawWpm: number;
  readonly acc: number;
  readonly consistency: number;
  readonly mode: string;
  readonly mode2: string;
  readonly language: string;
  readonly testDuration: number;
  readonly isPb: boolean;
};

export type PersonalBestRecord = {
  readonly wpm: number;
  readonly rawWpm: number;
  readonly acc: number;
  readonly consistency: number;
  readonly timestamp: number;
  readonly mode: string;
  readonly mode2: string;
  readonly language: string;
};

export type NimiMonkeytypeHistoryV1 = {
  readonly format: "monkeytype.nimi-history/v1";
  readonly schemaVersion: 1;
  readonly updatedAt: string;
  readonly personalBests: Record<string, PersonalBestRecord>;
  readonly recentTests: readonly LocalTestHistoryEntry[];
  readonly savedDrills: readonly SavedAiDrill[];
};

export type NimiSyncStatus =
  | "guest-local"
  | "idle"
  | "syncing"
  | "synced"
  | "unsynced"
  | "error";

export type NimiSyncMeta = {
  readonly status: NimiSyncStatus;
  readonly lastSyncedAt: string | null;
  readonly testCount: number;
  readonly pbCount: number;
  readonly drillCount: number;
  readonly sizeBytes: number;
  readonly storageKind: "json" | "asset" | null;
  readonly message?: string;
};
