import type { NimiRequireRuntimeBlockedResult } from "@nimiplatform/app-shell";
import type {
  NimiLocalAppTextMessage,
  NimiLocalAppTextTurnEvent,
  NimiLocalAppTextTurnInput,
} from "@nimiplatform/sdk/app";
import {
  guardNimiRuntime,
  isNimiConnectionRequiredResult,
  registerActiveNimiOperation,
} from "./runtime";
import type {
  NimiDrillStyle,
  ParsedCoachDrill,
  TypingWeaknessSummary,
} from "./types";

export type NimiCoachStreamOutcome =
  | {
      readonly status: "completed";
      readonly rawText: string;
      readonly drill: ParsedCoachDrill;
    }
  | { readonly status: "cancelled"; readonly partialText: string }
  | {
      readonly status: "connection-required";
      readonly blocked: NimiRequireRuntimeBlockedResult;
    }
  | {
      readonly status: "failed";
      readonly message: string;
      readonly code?: string;
      readonly partialText: string;
    };

export function normalizePassageForTyping(rawPassage: string): {
  passage: string;
  words: string[];
} {
  const cleaned = rawPassage
    .replace(/```[a-z0-9_-]*\s*/gi, "")
    .replace(/```/g, "")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[—–]/g, "-")
    .replace(/…/g, "...")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const words = cleaned
    .split(" ")
    .map((w) => w.trim())
    .filter((w) => w.length > 0);

  return {
    passage: words.join(" "),
    words,
  };
}

/**
 * Parses the AI Coach streamed response into a title, concise ergonomic/accuracy
 * tips, and a clean playable typing passage. Falls back gracefully if a local
 * model omits section labels.
 */
export function parseCoachDrillResponse(
  rawText: string,
  fallbackTitle = "AI Typing Drill",
): ParsedCoachDrill {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error("AI Coach returned an empty response.");
  }

  let title = fallbackTitle;
  const coachingTips: string[] = [];
  let passageRaw = "";

  const titleMatch = /^TITLE:\s*(.+)$/im.exec(trimmed);
  const titleText = titleMatch?.[1]?.trim();
  if (titleText !== undefined && titleText.length > 0) {
    title = titleText.replace(/^["'`]+|["'`]+$/g, "").slice(0, 64);
  }

  const passageSplit = /(?:^|\n)(?:PASSAGE|DRILL):\s*([\s\S]+)$/i.exec(trimmed);
  const passageCandidate = passageSplit?.[1]?.trim();
  if (passageCandidate !== undefined && passageCandidate.length > 0) {
    passageRaw = passageCandidate;
  }

  const tipsSectionMatch =
    /(?:^|\n)TIPS:\s*([\s\S]*?)(?=(?:\n(?:PASSAGE|DRILL):)|$)/i.exec(trimmed);
  const tipsBody = tipsSectionMatch?.[1];
  if (tipsBody !== undefined && tipsBody.length > 0) {
    for (const line of tipsBody.split(/\r?\n/)) {
      const cleaned = line
        .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "")
        .trim();
      if (cleaned.length >= 4) {
        coachingTips.push(cleaned);
      }
    }
  }

  if (!passageRaw) {
    // Fallback: strip TITLE/TIPS lines and treat remaining body as the passage.
    const bodyLines = trimmed
      .split(/\r?\n/)
      .filter((line) => !/^(?:TITLE|TIPS):/i.test(line.trim()))
      .filter((line) => !/^\s*(?:[-*•]|\d+[.)])\s*/.test(line));
    passageRaw = bodyLines.join(" ").trim() || trimmed;
  }

  const { passage, words } = normalizePassageForTyping(passageRaw);
  if (words.length < 4) {
    throw new Error(
      "AI Coach did not return enough words for a playable typing passage.",
    );
  }

  return {
    title,
    coachingTips: coachingTips.slice(0, 4),
    passage,
    words,
  };
}

export function buildWeaknessDrillMessages(
  analysis: TypingWeaknessSummary | null,
  options: {
    readonly style?: NimiDrillStyle;
    readonly wordCount?: number;
  } = {},
): NimiLocalAppTextMessage[] {
  const wordCount = Math.max(20, Math.min(90, Math.floor(options.wordCount ?? 45)));
  const style = options.style ?? "prose";

  const styleGuidance =
    style === "code"
      ? "Write a clean, realistic single-line-friendly programming drill (variable names, keywords, common syntax, no multi-line markdown fences)."
      : style === "quotes"
        ? "Write natural, inspiring quote-style sentences with clear rhythm and punctuation."
        : style === "mixed"
          ? "Blend crisp prose with light technical terms and realistic punctuation."
          : "Write natural, flowing English prose using standard ASCII punctuation.";

  const systemPrompt = [
    "You are Monkeytype's AI Typing Coach.",
    "Respond strictly in this exact 3-part plain-text format (no markdown code fences):",
    "TITLE: <short 3-6 word drill name>",
    "TIPS:",
    "- <concise ergonomic or finger-placement tip 1>",
    "- <concise accuracy/rhythm tip 2>",
    "PASSAGE:",
    `<a single clean paragraph of roughly ${wordCount} words engineered to heavily practice the user's weak keys, bigrams, and missed words>`,
    "Rules for PASSAGE: plain ASCII punctuation only, single spaces between words, no bullet lists, no line breaks, no commentary after the passage.",
  ].join("\n");

  const statsSummary = analysis
    ? [
        `Last test metrics: ${analysis.wpm} WPM (raw ${analysis.rawWpm}), ${analysis.acc}% accuracy, ${analysis.consistency}% consistency (${analysis.mode} ${analysis.mode2}, language: ${analysis.language}).`,
        analysis.missedKeys.length > 0
          ? `Missed keys: ${analysis.missedKeys
              .map((k) => {
                const typos = k.commonTypos
                  .map((t) => `${t.typed}x${t.count}`)
                  .join("/");
                return `'${k.expected}' (${k.count}x${typos ? `, typed ${typos}` : ""})`;
              })
              .join(", ")}`
          : "Missed keys: none recorded (focus on rhythm and speed consistency).",
        analysis.weakBigrams.length > 0
          ? `Weak/slow bigrams: ${analysis.weakBigrams
              .map((b) => `'${b.bigram}' (${b.errors} err, ${b.avgMs}ms)`)
              .join(", ")}`
          : "",
        analysis.slowChars.length > 0
          ? `Slowest characters: ${analysis.slowChars
              .slice(0, 6)
              .map((c) => `'${c.char}' (${c.avgMs}ms)`)
              .join(", ")}`
          : "",
        analysis.missedWords.length > 0
          ? `Missed words: ${analysis.missedWords
              .slice(0, 8)
              .map((w) => w.word)
              .join(", ")}`
          : "",
      ]
        .filter(Boolean)
        .join("\n")
    : "No completed test telemetry yet. Create a balanced warm-up drill covering common English bigrams (th, er, in, on, st, qu) and alternating-hand rhythm.";

  return [
    { role: "system", text: systemPrompt },
    {
      role: "user",
      text: `${statsSummary}\n\nStyle preference: ${styleGuidance}\nTarget passage length: ~${wordCount} words.`,
    },
  ];
}

export function buildTopicDrillMessages(input: {
  readonly topic: string;
  readonly style: NimiDrillStyle;
  readonly wordCount: number;
}): NimiLocalAppTextMessage[] {
  const wordCount = Math.max(20, Math.min(90, Math.floor(input.wordCount)));
  const styleDesc =
    input.style === "code"
      ? "clean, typer-friendly code tokens and statements (single-spaced, no markdown fences)"
      : input.style === "quotes"
        ? "memorable quote-style prose (can include concise bilingual phrasing if requested)"
        : input.style === "mixed"
          ? "crisp technical prose with occasional symbols and numbers"
          : "smooth, engaging prose optimized for typing flow";

  const systemPrompt = [
    "You are Monkeytype's AI Custom Typing Passage Generator.",
    "Respond strictly in this exact 3-part plain-text format (no markdown code fences):",
    "TITLE: <short 3-6 word drill name>",
    "TIPS:",
    "- <one concise typing focus tip for this topic/style>",
    "- <one concise rhythm/accuracy tip>",
    "PASSAGE:",
    `<a single clean paragraph of roughly ${wordCount} words ready to be typed directly in Monkeytype>`,
    "Rules for PASSAGE: use standard ASCII punctuation, single spaces between words, no bullet points, no markdown, no extra text after the passage.",
  ].join("\n");

  const userPrompt = [
    `Topic or language: ${input.topic.trim().slice(0, 400)}`,
    `Style: ${styleDesc}`,
    `Target length: approximately ${wordCount} words.`,
  ].join("\n");

  return [
    { role: "system", text: systemPrompt },
    { role: "user", text: userPrompt },
  ];
}

async function runCoachStreamTurn(input: {
  readonly feature: string;
  readonly fallbackTitle: string;
  readonly messages: NimiLocalAppTextMessage[];
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly signal?: AbortSignal;
  readonly onDelta?: (delta: string, accumulated: string) => void;
}): Promise<NimiCoachStreamOutcome> {
  const guard = await guardNimiRuntime({
    feature: input.feature,
    action: "ai",
    slotId: "coach",
  });
  if (isNimiConnectionRequiredResult(guard) || !guard.ok) {
    return { status: "connection-required", blocked: guard };
  }

  const scope = guard.scope;
  if (scope.signal.aborted || input.signal?.aborted) {
    return { status: "cancelled", partialText: "" };
  }

  let cancelled = false;
  let streamCancel: (() => Promise<void>) | null = null;
  const triggerCancel = (): void => {
    if (cancelled) return;
    cancelled = true;
    void streamCancel?.().catch(() => undefined);
  };

  const unregister = registerActiveNimiOperation(triggerCancel);
  const onCallerAbort = (): void => triggerCancel();
  const onScopeAbort = (): void => triggerCancel();
  input.signal?.addEventListener("abort", onCallerAbort, { once: true });
  scope.signal.addEventListener("abort", onScopeAbort, { once: true });

  let accumulated = "";
  let sawTerminal = false;

  try {
    const turnInput: NimiLocalAppTextTurnInput = {
      selection: { slotId: "coach" },
      messages: input.messages,
      ...(input.temperature !== undefined
        ? { temperature: input.temperature }
        : {}),
      ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
    };

    const stream = await scope.client.ai.text.streamTurn(turnInput);
    streamCancel = async () => stream.cancel();

    if (cancelled || scope.signal.aborted || input.signal?.aborted) {
      await stream.cancel().catch(() => undefined);
      return { status: "cancelled", partialText: accumulated };
    }

    for await (const event of stream as AsyncIterable<NimiLocalAppTextTurnEvent>) {
      if (cancelled || scope.signal.aborted || input.signal?.aborted) {
        await stream.cancel().catch(() => undefined);
        return { status: "cancelled", partialText: accumulated };
      }

      if (event.type === "delta") {
        accumulated += event.text;
        input.onDelta?.(event.text, accumulated);
      } else if (event.type === "completed") {
        sawTerminal = true;
        break;
      } else if (event.type === "failed") {
        sawTerminal = true;
        const msg = event.actionHint
          ? `${event.reasonCode}: ${event.actionHint}`
          : `AI execution failed (${event.reasonCode})`;
        return {
          status: "failed",
          code: event.reasonCode,
          message: msg,
          partialText: accumulated,
        };
      }
    }

    if (cancelled || scope.signal.aborted || input.signal?.aborted) {
      return { status: "cancelled", partialText: accumulated };
    }
    if (!sawTerminal && accumulated.trim().length === 0) {
      return {
        status: "failed",
        message: "Nimi Runtime stream ended before producing a passage.",
        partialText: accumulated,
      };
    }

    const drill = parseCoachDrillResponse(accumulated, input.fallbackTitle);
    return {
      status: "completed",
      rawText: accumulated,
      drill,
    };
  } catch (error) {
    if (cancelled || scope.signal.aborted || input.signal?.aborted) {
      return { status: "cancelled", partialText: accumulated };
    }
    if (isNimiConnectionRequiredResult(error)) {
      return { status: "connection-required", blocked: error };
    }
    return {
      status: "failed",
      message: error instanceof Error ? error.message : String(error),
      partialText: accumulated,
    };
  } finally {
    unregister();
    input.signal?.removeEventListener("abort", onCallerAbort);
    scope.signal.removeEventListener("abort", onScopeAbort);
  }
}

export async function streamWeaknessDrill(input: {
  readonly analysis: TypingWeaknessSummary | null;
  readonly style?: NimiDrillStyle;
  readonly wordCount?: number;
  readonly signal?: AbortSignal;
  readonly onDelta?: (delta: string, accumulated: string) => void;
}): Promise<NimiCoachStreamOutcome> {
  const messages = buildWeaknessDrillMessages(input.analysis, {
    style: input.style,
    wordCount: input.wordCount,
  });
  return runCoachStreamTurn({
    feature: "AI Weakness Typing Drill",
    fallbackTitle: "Targeted Weakness Drill",
    messages,
    temperature: 0.55,
    maxTokens: 700,
    signal: input.signal,
    onDelta: input.onDelta,
  });
}

export async function streamTopicDrill(input: {
  readonly topic: string;
  readonly style?: NimiDrillStyle;
  readonly wordCount?: number;
  readonly signal?: AbortSignal;
  readonly onDelta?: (delta: string, accumulated: string) => void;
}): Promise<NimiCoachStreamOutcome> {
  const topic = input.topic.trim();
  if (!topic) {
    return {
      status: "failed",
      message: "Enter a topic, theme, or programming language first.",
      partialText: "",
    };
  }
  const style = input.style ?? "prose";
  const wordCount = input.wordCount ?? 45;
  const messages = buildTopicDrillMessages({ topic, style, wordCount });

  return runCoachStreamTurn({
    feature: "AI Custom Topic Drill",
    fallbackTitle: `${topic.slice(0, 32)} Drill`,
    messages,
    temperature: 0.65,
    maxTokens: 750,
    signal: input.signal,
    onDelta: input.onDelta,
  });
}
