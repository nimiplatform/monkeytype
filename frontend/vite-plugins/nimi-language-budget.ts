import { Plugin } from "vite";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

/**
 * Caps mega-wordlists (100k–650k words) during Nimi packaging so the complete
 * desktop-universal managed-web payload stays comfortably under 64 MiB unpacked
 * and 10,000 entries while keeping every single language entry functional.
 */
export const MAX_NIMI_LANGUAGE_WORDS = 20_000;

type RawLanguageJson = {
  orderedByFrequency?: boolean;
  words?: unknown;
  [key: string]: unknown;
};

export function trimLanguageObjectForNimi<T extends Record<string, unknown>>(
  raw: T,
  maxWords: number = MAX_NIMI_LANGUAGE_WORDS,
): T {
  const candidate = raw as RawLanguageJson;
  if (!Array.isArray(candidate.words) || candidate.words.length <= maxWords) {
    return raw;
  }

  const words = candidate.words as unknown[];
  let trimmed: unknown[];
  if (candidate.orderedByFrequency === true) {
    trimmed = words.slice(0, maxWords);
  } else {
    trimmed = new Array<unknown>(maxWords);
    const step = words.length / maxWords;
    for (let i = 0; i < maxWords; i++) {
      trimmed[i] = words[Math.floor(i * step)];
    }
  }

  return {
    ...raw,
    words: trimmed,
  };
}

const UNUSED_NIMI_OUTPUT_PATHS = [
  "sw.js",
  "manifest.json",
  ".well-known",
  "email-handler.html",
  "404.html",
  "images/merch2.png",
  "images/mtsocial.png",
];

export function nimiLanguageBudgetPlugin(): Plugin {
  let outDir = "";
  return {
    name: "nimi-language-budget",
    apply: "build",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      if (!outDir || !existsSync(outDir)) return;

      for (const rel of UNUSED_NIMI_OUTPUT_PATHS) {
        const target = path.join(outDir, rel);
        if (existsSync(target)) {
          rmSync(target, { recursive: true, force: true });
        }
      }

      const languagesDir = path.join(outDir, "languages");
      if (!existsSync(languagesDir)) return;

      let trimmedCount = 0;
      let savedBytes = 0;

      for (const file of readdirSync(languagesDir)) {
        if (!file.endsWith(".json")) continue;
        const fullPath = path.join(languagesDir, file);
        const original = readFileSync(fullPath, "utf8");
        const parsed = JSON.parse(original) as Record<string, unknown>;
        const trimmed = trimLanguageObjectForNimi(parsed);
        const serialized = JSON.stringify(trimmed);
        if (serialized.length < original.length) {
          savedBytes += Buffer.byteLength(original, "utf8") - Buffer.byteLength(serialized, "utf8");
          if (trimmed !== parsed) trimmedCount += 1;
          writeFileSync(fullPath, serialized, "utf8");
        }
      }

      console.log(
        `\n[nimi-language-budget] Trimmed ${trimmedCount} large wordlist(s), saved ${(savedBytes / 1024 / 1024).toFixed(2)} MiB.`,
      );
    },
  };
}
