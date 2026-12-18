import { describe, expect, it } from "vitest";
import {
  MAX_NIMI_LANGUAGE_WORDS,
  trimLanguageObjectForNimi,
} from "../../vite-plugins/nimi-language-budget";

describe("Nimi language bundle budget trimmer", () => {
  it("leaves standard wordlists under limit untouched", () => {
    const lang = {
      name: "english_1k",
      orderedByFrequency: true,
      words: ["the", "be", "of", "and"],
    };
    const out = trimLanguageObjectForNimi(lang);
    expect(out).toBe(lang);
  });

  it("preserves top-frequency words for orderedByFrequency mega-wordlists", () => {
    const words = Array.from({ length: MAX_NIMI_LANGUAGE_WORDS + 500 }, (_, i) => `w${i}`);
    const out = trimLanguageObjectForNimi({
      name: "english_450k",
      orderedByFrequency: true,
      words,
    });
    expect(out.words).toHaveLength(MAX_NIMI_LANGUAGE_WORDS);
    expect(out.words[0]).toBe("w0");
    expect(out.words[MAX_NIMI_LANGUAGE_WORDS - 1]).toBe(
      `w${MAX_NIMI_LANGUAGE_WORDS - 1}`,
    );
  });

  it("evenly samples unordered mega-wordlists deterministically", () => {
    const words = Array.from({ length: 100 }, (_, i) => `u${i}`);
    const out = trimLanguageObjectForNimi(
      {
        name: "custom_unordered",
        orderedByFrequency: false,
        words,
      },
      10,
    );
    expect(out.words).toEqual([
      "u0",
      "u10",
      "u20",
      "u30",
      "u40",
      "u50",
      "u60",
      "u70",
      "u80",
      "u90",
    ]);
  });
});
