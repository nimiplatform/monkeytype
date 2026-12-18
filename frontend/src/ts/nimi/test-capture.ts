import type { EventLog } from "@monkeytype/schemas/event-log";
import { setLastTestIsLocalPb, setLastWeaknessSummary } from "./coach-state";
import { recordLocalCompletedTest } from "./history-store";
import {
  analyzeTypingWeaknesses,
  type CompletedTestMetrics,
} from "./weakness-analyzer";

export type TestCaptureInput = CompletedTestMetrics & {
  readonly testDuration: number;
  readonly timestamp?: number;
};

/**
 * Captures a completed typing test for the Nimi AI Coach weakness analyzer and
 * local/Nimi-synced personal best + session history store.
 */
export function captureCompletedTestForNimi(
  metrics: TestCaptureInput,
  eventLog: EventLog,
  recordInHistory: boolean,
): { readonly isLocalPb: boolean } {
  const analysis = analyzeTypingWeaknesses(metrics, eventLog);
  setLastWeaknessSummary(analysis);

  if (!recordInHistory) {
    setLastTestIsLocalPb(false);
    return { isLocalPb: false };
  }

  const { isPb } = recordLocalCompletedTest({
    wpm: metrics.wpm,
    rawWpm: metrics.rawWpm,
    acc: metrics.acc,
    consistency: metrics.consistency,
    mode: metrics.mode,
    mode2: metrics.mode2,
    language: metrics.language,
    testDuration: metrics.testDuration,
    timestamp: metrics.timestamp,
  });
  setLastTestIsLocalPb(isPb);
  return { isLocalPb: isPb };
}
