import { setConfig } from "../config/setters";
import { getConfig } from "../config/store";
import { navigate } from "../router/navigate";
import { setCustomTextIndicator } from "../states/core";
import { getRoutePage } from "../states/router";
import { getLoadedChallenge, setLoadedChallenge } from "../states/test";
import * as CustomText from "../test/engine/custom-text";
import * as PractiseWords from "../test/engine/practise-words";
import { isTestActive } from "../test/engine/state";
import { restartTest } from "../test/test-logic";
import { closeCoachDrawer } from "./coach-state";

/**
 * Loads an AI-generated typing passage directly into Monkeytype's native custom
 * text engine and starts a fresh typing test immediately.
 */
export async function loadPassageIntoCustomMode(
  words: readonly string[],
  label = "AI Coach",
): Promise<boolean> {
  // Never reset or clobber an in-progress typing test.
  if (isTestActive()) return false;
  const cleanWords = words.map((w) => w.trim()).filter((w) => w.length > 0);
  if (cleanWords.length === 0) return false;

  CustomText.setMode("repeat");
  CustomText.setPipeDelimiter(false);
  CustomText.setText(cleanWords);
  CustomText.setLimitMode("word");
  CustomText.setLimitValue(cleanWords.length);
  setCustomTextIndicator({
    name: label.trim().slice(0, 32) || "AI Coach",
    isLong: false,
  });

  if (getLoadedChallenge() !== null) {
    setLoadedChallenge(null);
  }
  if (getConfig.mode !== "custom") {
    setConfig("mode", "custom");
  }
  PractiseWords.resetBefore();

  closeCoachDrawer();

  if (getRoutePage() !== "test") {
    await navigate({ to: "/" });
  }
  await restartTest();
  return true;
}
