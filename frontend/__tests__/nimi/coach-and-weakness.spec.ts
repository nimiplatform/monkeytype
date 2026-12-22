import { afterEach, describe, expect, it, vi } from "vitest";
import type { EventLog } from "@monkeytype/schemas/event-log";
import {
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  type NimiAppScope,
  type NimiRequireRuntimeResult,
} from "@nimiplatform/app-shell";
import {
  normalizePassageForTyping,
  parseCoachDrillResponse,
  streamTopicDrill,
  streamWeaknessDrill,
} from "../../src/ts/nimi/coach-ai";
import { setRequireRuntimeOverride } from "../../src/ts/nimi/runtime";
import { analyzeTypingWeaknesses } from "../../src/ts/nimi/weakness-analyzer";

function buildSampleEventLog(): EventLog {
  return {
    version: 1,
    context: {
      targetWords: ["quiet", "river", "tempo"],
      mode: "words",
      mode2: "10",
      bailedOut: false,
      hasKorean: false,
    },
    events: [
      {
        type: "input",
        testMs: 100,
        data: {
          inputType: "insertText",
          wordIndex: 0,
          charIndex: 0,
          inputValue: "q",
          data: "q",
          correct: true,
        },
      },
      {
        type: "input",
        testMs: 360,
        data: {
          inputType: "insertText",
          wordIndex: 0,
          charIndex: 1,
          inputValue: "qi",
          data: "i",
          correct: false,
        },
      },
      {
        type: "input",
        testMs: 520,
        data: {
          inputType: "insertText",
          wordIndex: 0,
          charIndex: 1,
          inputValue: "qu",
          data: "u",
          correct: true,
        },
      },
      {
        type: "input",
        testMs: 640,
        data: {
          inputType: "insertText",
          wordIndex: 0,
          charIndex: 2,
          inputValue: "qui",
          data: "i",
          correct: true,
        },
      },
      {
        type: "input",
        testMs: 900,
        data: {
          inputType: "insertText",
          wordIndex: 0,
          charIndex: 3,
          inputValue: "quir",
          data: "r",
          correct: false,
        },
      },
      {
        type: "input",
        testMs: 1040,
        data: {
          inputType: "insertText",
          wordIndex: 0,
          charIndex: 3,
          inputValue: "quie",
          data: "e",
          correct: true,
        },
      },
      {
        type: "input",
        testMs: 1120,
        data: {
          inputType: "insertText",
          wordIndex: 0,
          charIndex: 4,
          inputValue: "quiet",
          data: "t",
          correct: true,
        },
      },
      {
        type: "input",
        testMs: 1200,
        data: {
          inputType: "insertText",
          wordIndex: 0,
          charIndex: 5,
          inputValue: "quiet ",
          data: " ",
          correct: true,
          commitsWord: true,
        },
      },
      {
        type: "input",
        testMs: 1350,
        data: {
          inputType: "insertText",
          wordIndex: 1,
          charIndex: 0,
          inputValue: "r",
          data: "r",
          correct: true,
        },
      },
      {
        type: "input",
        testMs: 1620,
        data: {
          inputType: "insertText",
          wordIndex: 1,
          charIndex: 1,
          inputValue: "ri",
          data: "i",
          correct: true,
        },
      },
      {
        type: "input",
        testMs: 1920,
        data: {
          inputType: "insertText",
          wordIndex: 1,
          charIndex: 2,
          inputValue: "rb",
          data: "b",
          correct: false,
        },
      },
    ],
  };
}

describe("AI Typing Coach analyzer, parser, and streaming guard", () => {
  afterEach(() => {
    setRequireRuntimeOverride(null);
  });

  it("extracts missed keys, substitution typos, weak bigrams, and slow chars from EventLog", () => {
    const summary = analyzeTypingWeaknesses(
      {
        wpm: 82.4,
        rawWpm: 88.2,
        acc: 91.5,
        consistency: 79.3,
        language: "english",
        mode: "words",
        mode2: "10",
      },
      buildSampleEventLog(),
    );

    expect(summary.wpm).toBe(82);
    expect(summary.missedKeys.map((k) => k.expected)).toEqual(
      expect.arrayContaining(["u", "e", "v"]),
    );
    const eStat = summary.missedKeys.find((k) => k.expected === "e");
    expect(eStat?.commonTypos[0]).toEqual({ typed: "r", count: 1 });
    expect(summary.weakBigrams.some((b) => b.bigram === "qu" && b.errors === 1)).toBe(true);
    expect(summary.slowChars.length).toBeGreaterThan(0);
    expect(summary.missedWords.some((w) => w.word === "quiet")).toBe(true);
  });

  it("parses structured coach responses and normalizes typography for typing", () => {
    const raw = [
      "TITLE: Quiet Vowel Flow",
      "TIPS:",
      "- Keep your left ring finger anchored before reaching for 'q' and 'e'.",
      "- Slow down slightly across 'qu' and 'ie' transitions.",
      "PASSAGE:",
      "```text",
      "Quiet rivers quiver under evening light—keep “steady” rhythm, never rushing every quick sequence.",
      "```",
    ].join("\n");

    const parsed = parseCoachDrillResponse(raw);
    expect(parsed.title).toBe("Quiet Vowel Flow");
    expect(parsed.coachingTips).toHaveLength(2);
    expect(parsed.passage).toContain('"steady"');
    expect(parsed.passage).toContain("light-keep");
    expect(parsed.words.length).toBeGreaterThanOrEqual(10);

    const normalized = normalizePassageForTyping("  alpha\n\tbeta   gamma  ");
    expect(normalized.words).toEqual(["alpha", "beta", "gamma"]);
  });

  it("cancels cleanly when requireNimiRuntime reports connection-required", async () => {
    setRequireRuntimeOverride(async () => ({
      ok: false,
      reason: "disconnected",
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: true,
      slotId: "coach",
    }));

    const outcome = await streamWeaknessDrill({ analysis: null });
    expect(outcome.status).toBe("connection-required");
    if (outcome.status === "connection-required") {
      expect(outcome.blocked.reasonCode).toBe(NIMI_CONNECTION_REQUIRED_REASON_CODE);
      expect(outcome.blocked.slotId).toBe("coach");
    }
  });

  it("streams custom topic drills via scope.client.ai.text.streamTurn on coach slot", async () => {
    const streamTurnSpy = vi.fn(async (_input: unknown) => {
      const chunks = [
        "TITLE: Async Streams\n",
        "TIPS:\n- Relax pinky on brackets.\n",
        "PASSAGE:\nconst run = async (items: string[]) => items.map((v) => v.trim());",
      ];
      return {
        cancel: vi.fn(async () => undefined),
        async *[Symbol.asyncIterator]() {
          for (const text of chunks) {
            yield { type: "delta" as const, text };
          }
          yield { type: "completed" as const };
        },
      };
    });

    const mockScope = {
      viewKey: "acct-1",
      signal: new AbortController().signal,
      client: {
        ai: {
          text: {
            streamTurn: streamTurnSpy,
          },
        },
      },
    } as unknown as NimiAppScope;

    setRequireRuntimeOverride(
      async (): Promise<NimiRequireRuntimeResult> => ({
        ok: true,
        scope: mockScope,
      }),
    );

    const deltas: string[] = [];
    const outcome = await streamTopicDrill({
      topic: "TypeScript async streams",
      style: "code",
      wordCount: 30,
      onDelta: (d) => deltas.push(d),
    });

    expect(streamTurnSpy).toHaveBeenCalledTimes(1);
    expect(streamTurnSpy.mock.calls[0]?.[0]).toMatchObject({
      selection: { slotId: "coach" },
    });
    expect(deltas.length).toBe(3);
    expect(outcome.status).toBe("completed");
    if (outcome.status === "completed") {
      expect(outcome.drill.title).toBe("Async Streams");
      expect(outcome.drill.words.length).toBeGreaterThan(5);
    }
  });

  it("cancels stream cleanly when AbortSignal fires mid-stream", async () => {
    const cancelSpy = vi.fn(async () => undefined);
    const controller = new AbortController();

    const mockScope = {
      viewKey: "acct-1",
      signal: new AbortController().signal,
      client: {
        ai: {
          text: {
            streamTurn: async () => ({
              cancel: cancelSpy,
              async *[Symbol.asyncIterator]() {
                yield { type: "delta" as const, text: "TITLE: Partial\n" };
                controller.abort();
                yield { type: "delta" as const, text: "PASSAGE: should stop" };
              },
            }),
          },
        },
      },
    } as unknown as NimiAppScope;

    setRequireRuntimeOverride(async () => ({ ok: true, scope: mockScope }));

    const outcome = await streamTopicDrill({
      topic: "Rust ownership",
      signal: controller.signal,
    });

    expect(outcome.status).toBe("cancelled");
    expect(cancelSpy).toHaveBeenCalled();
  });
});
