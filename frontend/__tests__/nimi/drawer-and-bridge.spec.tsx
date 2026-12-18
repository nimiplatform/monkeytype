import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NIMI_CONNECTION_REQUIRED_REASON_CODE } from "@nimiplatform/app-shell";

vi.mock("../../src/ts/nimi/practice-loader", () => ({
  loadPassageIntoCustomMode: vi.fn(async () => true),
}));

import {
  closeCoachDrawer,
  lastGeneratedDrill,
  openCoachDrawer,
  setLastGeneratedDrill,
} from "../../src/ts/nimi/coach-state";
import {
  getAccountHistory,
  getActiveHistory,
  getGuestHistory,
  GUEST_HISTORY_STORAGE_KEY,
  recordLocalCompletedTest,
  resetHistoryStoreForTest,
} from "../../src/ts/nimi/history-store";
import { NimiCoachDrawer } from "../../src/ts/nimi/NimiCoachDrawer";
import { NimiRuntimeBridge } from "../../src/ts/nimi/NimiRuntimeBridge";
import { setRequireRuntimeOverride } from "../../src/ts/nimi/runtime";

describe("NimiCoachDrawer & NimiRuntimeBridge Phase 2.2 contract", () => {
  beforeEach(() => {
    localStorage.removeItem(GUEST_HISTORY_STORAGE_KEY);
    closeCoachDrawer();
    setLastGeneratedDrill(null);
    resetHistoryStoreForTest();
  });

  afterEach(() => {
    cleanup();
    closeCoachDrawer();
    setLastGeneratedDrill(null);
    setRequireRuntimeOverride(null);
    localStorage.removeItem(GUEST_HISTORY_STORAGE_KEY);
    resetHistoryStoreForTest();
    document.querySelectorAll("nimi-shell").forEach((el) => el.remove());
  });

  it("renders zero guest-preview badges or forced guest-import banners and returns silently on connection-required", async () => {
    setRequireRuntimeOverride(async () => ({
      ok: false,
      reason: "disconnected",
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: true,
      slotId: "coach",
    }));

    openCoachDrawer("weakness");
    const { container, getByTestId } = render(() => <NimiCoachDrawer />);

    expect(container.querySelector("nimi-model-pill[slot-id='coach']")).not.toBeNull();
    expect(container.querySelector("[data-testid='nimi-guest-import-banner']")).toBeNull();
    expect(container.textContent).not.toMatch(/Guest Preview|Guest Local Only|Connected as/i);

    // Triggering AI generation when disconnected returns quietly with zero redundant status banner
    fireEvent.click(getByTestId("nimi-generate-weakness-btn"));
    await Promise.resolve();
    await Promise.resolve();
    expect(container.querySelector("[role='status']")).toBeNull();

    // Switch to History & PC Sync tab: no Guest Local Only / Connected badges, quiet return on save/restore
    const syncTab = container.querySelector<HTMLButtonElement>("[data-coach-tab='sync']");
    expect(syncTab).not.toBeNull();
    if (syncTab) {
      fireEvent.click(syncTab);
    }
    expect(container.querySelector("[data-testid='nimi-guest-import-banner']")).toBeNull();
    expect(container.textContent).not.toMatch(/Guest Preview|Guest Local Only|Connected as/i);

    fireEvent.click(getByTestId("nimi-sync-save-btn"));
    await Promise.resolve();
    await Promise.resolve();
    expect(container.querySelector("[role='status']")).toBeNull();

    fireEvent.click(getByTestId("nimi-sync-restore-btn"));
    await Promise.resolve();
    await Promise.resolve();
    expect(container.querySelector("[role='status']")).toBeNull();
  });

  it("preserves active typing drill and history on transient disconnect and only clears private account cache on explicit sign-out", async () => {
    const shell = document.createElement("nimi-shell") as HTMLElement & {
      ready: boolean;
      scope: { viewKey: string } | null;
      snapshot: unknown;
      getSlotState: (slotId: string) => null;
    };
    let currentScope: { viewKey: string } | null = { viewKey: "acct-bridge-1" };
    Object.defineProperties(shell, {
      ready: { get: () => true, configurable: true },
      scope: { get: () => currentScope, configurable: true },
      snapshot: {
        get: () => ({
          identity: currentScope
            ? {
                status: "signed-in",
                viewKey: currentScope.viewKey,
                user: { displayName: "Typist" },
              }
            : { status: "signed-out" },
          runtime: currentScope
            ? { status: "connected" }
            : { status: "disconnected" },
        }),
        configurable: true,
      },
      getSlotState: { value: () => null, configurable: true },
    });
    const qsSpy = vi
      .spyOn(document, "querySelector")
      .mockImplementation((selector: string) =>
        selector === "nimi-shell" ? shell : null,
      );
    document.body.appendChild(shell);

    // Seed local guest history before connecting
    recordLocalCompletedTest({
      wpm: 88,
      rawWpm: 92,
      acc: 97,
      consistency: 84,
      mode: "time",
      mode2: "30",
      language: "english",
      testDuration: 30,
    });
    expect(getGuestHistory().recentTests).toHaveLength(1);

    setRequireRuntimeOverride(async () => ({
      ok: false,
      reason: "disconnected",
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: false,
    }));

    render(() => <NimiRuntimeBridge />);
    await Promise.resolve();

    // Seed authenticated in-memory history + active AI typing drill
    recordLocalCompletedTest({
      wpm: 118,
      rawWpm: 122,
      acc: 99,
      consistency: 91,
      mode: "time",
      mode2: "30",
      language: "english",
      testDuration: 30,
    });
    setLastGeneratedDrill({
      title: "Bridge Drill",
      coachingTips: ["Keep wrists steady."],
      passage: "steady rhythm keeps accuracy sharp across long passages",
      words: ["steady", "rhythm", "keeps", "accuracy", "sharp", "across", "long", "passages"],
    });
    expect(getAccountHistory().recentTests).toHaveLength(1);

    // 1. Transient disconnect: MUST preserve both active typing drill AND account history
    currentScope = null;
    shell.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: null,
          viewKey: "acct-bridge-1",
          retained: true,
          reason: "transient-disconnect",
        },
      }),
    );
    expect(getAccountHistory().recentTests).toHaveLength(1);
    expect(getActiveHistory().recentTests).toHaveLength(1);
    expect(lastGeneratedDrill()?.title).toBe("Bridge Drill");

    // 2. Explicit sign-out: clears ONLY private Nimi PC account history cache, preserving guest history and active drill
    shell.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: null,
          viewKey: null,
          retained: false,
          reason: "signed-out",
        },
      }),
    );
    expect(getAccountHistory().recentTests).toHaveLength(0);
    expect(getGuestHistory().recentTests).toHaveLength(1);
    expect(getActiveHistory().recentTests).toHaveLength(1);
    expect(lastGeneratedDrill()?.title).toBe("Bridge Drill");
    qsSpy.mockRestore();
  });
});
