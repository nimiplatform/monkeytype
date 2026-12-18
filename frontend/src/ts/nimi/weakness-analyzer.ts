import { getMissedWords } from "@monkeytype/event-log/stats";
import type { EventLog, InputEventNoMs } from "@monkeytype/schemas/event-log";
import type {
  MissedKeyStat,
  SlowCharStat,
  TypingWeaknessSummary,
  WeakBigramStat,
} from "./types";

export type CompletedTestMetrics = {
  readonly wpm: number;
  readonly rawWpm: number;
  readonly acc: number;
  readonly consistency: number;
  readonly language: string;
  readonly mode: string;
  readonly mode2: string;
};

type InsertInputEvent = InputEventNoMs & {
  data: {
    inputType:
      | "insertText"
      | "insertCompositionText"
      | "insertFromComposition"
      | "insertLineBreak";
    data: string;
    correct: boolean;
    charIndex: number;
    wordIndex: number;
    commitsWord?: true;
    automatic?: true;
  };
};

function isInsertEvent(
  event: EventLog["events"][number],
): event is InsertInputEvent {
  return (
    event.type === "input" &&
    "data" in event.data &&
    typeof event.data.data === "string" &&
    "correct" in event.data &&
    event.data.automatic !== true
  );
}

/**
 * Extracts missed keys (with substitution pairs), weak bigrams, slow characters,
 * and missed words directly from a completed Monkeytype EventLog.
 */
export function analyzeTypingWeaknesses(
  metrics: CompletedTestMetrics,
  eventLog: EventLog,
): TypingWeaknessSummary {
  const targetWords = eventLog.context.targetWords;
  const missedKeyMap = new Map<
    string,
    { count: number; typos: Map<string, number> }
  >();
  const charLatencyMap = new Map<string, { sumMs: number; count: number }>();
  const bigramMap = new Map<
    string,
    { errors: number; sumMs: number; count: number }
  >();

  let prevExpectedChar: string | null = null;
  let prevTestMs: number | null = null;

  for (const event of eventLog.events) {
    if (!isInsertEvent(event)) continue;
    const { wordIndex, charIndex, data: typed, correct, commitsWord } = event.data;
    if (commitsWord === true) {
      prevExpectedChar = " ";
      prevTestMs = event.testMs;
      continue;
    }

    const targetWord = targetWords[wordIndex];
    const rawExpected =
      targetWord !== undefined && charIndex >= 0 && charIndex < targetWord.length
        ? targetWord[charIndex]
        : undefined;
    const expected = rawExpected?.toLowerCase();

    const deltaMs =
      prevTestMs !== null ? Math.max(0, event.testMs - prevTestMs) : null;
    // Ignore huge pauses (> 2500ms) so AFK gaps don't skew slow-character averages.
    const validDeltaMs =
      deltaMs !== null && deltaMs > 0 && deltaMs <= 2500 ? deltaMs : null;

    if (expected !== undefined && /\S/.test(expected)) {
      if (!correct) {
        let entry = missedKeyMap.get(expected);
        if (!entry) {
          entry = { count: 0, typos: new Map() };
          missedKeyMap.set(expected, entry);
        }
        entry.count += 1;
        const normalizedTyped = typed.toLowerCase() || "?";
        entry.typos.set(
          normalizedTyped,
          (entry.typos.get(normalizedTyped) ?? 0) + 1,
        );
      }

      if (validDeltaMs !== null) {
        const lat = charLatencyMap.get(expected) ?? { sumMs: 0, count: 0 };
        lat.sumMs += validDeltaMs;
        lat.count += 1;
        charLatencyMap.set(expected, lat);
      }

      if (prevExpectedChar !== null && /\S/.test(prevExpectedChar)) {
        const bigram = `${prevExpectedChar}${expected}`;
        const bg = bigramMap.get(bigram) ?? { errors: 0, sumMs: 0, count: 0 };
        if (!correct) bg.errors += 1;
        if (validDeltaMs !== null) {
          bg.sumMs += validDeltaMs;
          bg.count += 1;
        }
        bigramMap.set(bigram, bg);
      }

      prevExpectedChar = expected;
    } else {
      prevExpectedChar = null;
    }
    prevTestMs = event.testMs;
  }

  const missedKeys: MissedKeyStat[] = [...missedKeyMap.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([expected, info]) => ({
      expected,
      count: info.count,
      commonTypos: [...info.typos.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 3)
        .map(([typed, count]) => ({ typed, count })),
    }));

  const slowChars: SlowCharStat[] = [...charLatencyMap.entries()]
    .filter(([, stat]) => stat.count >= 1)
    .map(([char, stat]) => ({
      char,
      avgMs: Math.round(stat.sumMs / stat.count),
      samples: stat.count,
    }))
    .sort((a, b) => b.avgMs - a.avgMs || a.char.localeCompare(b.char))
    .slice(0, 8);

  const weakBigrams: WeakBigramStat[] = [...bigramMap.entries()]
    .filter(([, stat]) => stat.errors > 0 || stat.count > 0)
    .map(([bigram, stat]) => ({
      bigram,
      errors: stat.errors,
      avgMs: stat.count > 0 ? Math.round(stat.sumMs / stat.count) : 0,
    }))
    .sort((a, b) => {
      if (b.errors !== a.errors) return b.errors - a.errors;
      return b.avgMs - a.avgMs;
    })
    .slice(0, 8);

  const rawMissedWords = getMissedWords(eventLog);
  const missedWords = Object.entries(rawMissedWords)
    .filter((entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([word, count]) => ({ word, count }));

  return {
    capturedAt: new Date().toISOString(),
    wpm: Math.round(metrics.wpm),
    rawWpm: Math.round(metrics.rawWpm),
    acc: Math.round(metrics.acc * 100) / 100,
    consistency: Math.round(metrics.consistency * 100) / 100,
    language: metrics.language,
    mode: metrics.mode,
    mode2: metrics.mode2,
    missedKeys,
    weakBigrams,
    slowChars,
    missedWords,
  };
}
