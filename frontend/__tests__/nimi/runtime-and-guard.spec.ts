import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  NimiShellElement,
  NimiShellSlotState,
} from "@nimiplatform/app-shell";
import { isNimiStorageNotFoundError } from "@nimiplatform/sdk/app";
import {
  destroyResultAds,
  reinstateAds,
  renderResultAds,
  showConsentPopup,
} from "../../src/ts/integrations/ads";
import { initEgAds, reinstateEgAds } from "../../src/ts/integrations/ads/eg";
import { initPwAds, reinstatePwAds } from "../../src/ts/integrations/ads/pw";
import { isNimiRuntimeBuild } from "../../src/ts/nimi/asset-url";
import {
  isNimiCoachOpen,
  setNimiCoachOpenFlag,
  shouldIgnoreGlobalTypingKey,
} from "../../src/ts/nimi/keyboard-guard";
import { loadPassageIntoCustomMode } from "../../src/ts/nimi/practice-loader";
import { setTestPhase } from "../../src/ts/test/engine/state";
import {
  getActiveNimiOperationCount,
  isExplicitScopeTeardown,
  isNimiSlotReady,
  readPassiveShellState,
  registerActiveNimiOperation,
  setRequireRuntimeOverride,
  startPassiveNimiShellObserver,
} from "../../src/ts/nimi/runtime";

function createMockShell(
  initialScope: { viewKey: string } | null = null,
  initialCoachSlot: NimiShellSlotState | null = null,
): {
  shell: NimiShellElement;
  emit: (name: string, detail?: unknown) => void;
  setScope: (scope: { viewKey: string } | null) => void;
  setCoachSlot: (slot: NimiShellSlotState | null) => void;
  openCenterSpy: ReturnType<typeof vi.fn>;
  requireRuntimeSpy: ReturnType<typeof vi.fn>;
} {
  const target = new EventTarget();
  let scope = initialScope;
  let coachSlot = initialCoachSlot;
  const openCenterSpy = vi.fn();
  const requireRuntimeSpy = vi.fn();

  const shell = {
    ready: true,
    get scope() {
      return scope;
    },
    get snapshot() {
      return {
        revoked: false,
        view: scope ? { viewKey: scope.viewKey, scope } : null,
        identity: scope
          ? {
              status: "signed-in",
              viewKey: "identity-1",
              user: { displayName: "Typist" },
            }
          : { status: "signed-out" },
        runtime: scope ? { status: "connected" } : { status: "disconnected" },
      };
    },
    getSlotState: vi.fn((slotId: string) =>
      slotId === "coach" ? coachSlot : null,
    ),
    openCenter: openCenterSpy,
    requireRuntime: requireRuntimeSpy,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
  } as unknown as NimiShellElement;

  return {
    shell,
    emit: (name: string, detail?: unknown) => {
      target.dispatchEvent(new CustomEvent(name, { detail }));
    },
    setScope: (next: { viewKey: string } | null) => {
      scope = next;
    },
    setCoachSlot: (next: NimiShellSlotState | null) => {
      coachSlot = next;
    },
    openCenterSpy,
    requireRuntimeSpy,
  };
}

describe("Nimi passive startup, keyboard guard, and scope lifecycle", () => {
  afterEach(() => {
    setTestPhase("idle");
    setNimiCoachOpenFlag(false);
    setRequireRuntimeOverride(null);
  });

  it("stays silent on cold guest-preview startup without calling requireRuntime or openCenter", async () => {
    const mock = createMockShell(null);
    const guardSpy = vi.fn();
    setRequireRuntimeOverride(guardSpy);

    const states: {
      connected: boolean;
      viewKey: string | null;
      coachSlotReady: boolean;
    }[] = [];
    const clearedReasons: string[] = [];

    const stop = startPassiveNimiShellObserver({
      onStateChange: (s) =>
        states.push({
          connected: s.connected,
          viewKey: s.viewKey,
          coachSlotReady: s.coachSlotReady,
        }),
      onScopeCleared: (r) => clearedReasons.push(r),
      resolveShell: async () => mock.shell,
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(states.length).toBeGreaterThan(0);
    expect(states.at(-1)).toEqual({
      connected: false,
      viewKey: null,
      coachSlotReady: false,
    });
    expect(mock.openCenterSpy).not.toHaveBeenCalled();
    expect(mock.requireRuntimeSpy).not.toHaveBeenCalled();
    expect(guardSpy).not.toHaveBeenCalled();
    expect(clearedReasons).toEqual([]);

    stop();
  });

  it("clears revoked access on attach and state changes without using an identity as an admitted view", async () => {
    const mock = createMockShell();
    let revoked = true;
    Object.defineProperty(mock.shell, "snapshot", {
      get: () => ({
        revoked,
        view: null,
        identity: { status: "signed-in", viewKey: "identity-1" },
        runtime: { status: "disconnected" },
      }),
    });
    const cleared = vi.fn();
    const activated = vi.fn();
    const stop = startPassiveNimiShellObserver({
      onStateChange: () => undefined,
      onScopeCleared: cleared,
      onAccountViewActivated: activated,
      resolveShell: async () => mock.shell,
    });
    await Promise.resolve();
    expect(cleared).toHaveBeenCalledWith("revoked");
    mock.emit("nimi:revoked");
    revoked = false;
    mock.emit("nimi:state-change");
    expect(cleared).toHaveBeenCalledTimes(1);
    expect(readPassiveShellState(mock.shell).viewKey).toBeNull();
    expect(activated).not.toHaveBeenCalled();
    const cancel = vi.fn();
    registerActiveNimiOperation(cancel);
    revoked = true;
    mock.emit("nimi:state-change");
    expect(cancel).toHaveBeenCalledOnce();
    expect(cleared).toHaveBeenCalledTimes(2);
    stop();
  });

  it("preserves user state on transient nimi:scope-change disconnect while aborting in-flight streams", async () => {
    const mock = createMockShell({ viewKey: "acct-alpha" });
    const cleared: string[] = [];
    const connected: string[] = [];

    const stop = startPassiveNimiShellObserver({
      onStateChange: () => undefined,
      onScopeCleared: (r) => cleared.push(r),
      onAccountConnected: (vk) => connected.push(vk),
      resolveShell: async () => mock.shell,
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(connected).toEqual(["acct-alpha"]);

    // Transient disconnect with retained: true & reason: 'transient-disconnect'
    const cancelTransient = vi.fn();
    registerActiveNimiOperation(cancelTransient);
    mock.setScope(null);
    mock.emit("nimi:scope-change", {
      scope: null,
      viewKey: "acct-alpha",
      retained: true,
      reason: "transient-disconnect",
    });

    expect(cancelTransient).toHaveBeenCalledTimes(1);
    expect(cleared).toEqual([]);

    // Ambiguous scope: null without retained: false or explicit teardown reason also preserves state
    const cancelAmbiguous = vi.fn();
    registerActiveNimiOperation(cancelAmbiguous);
    mock.emit("nimi:scope-change", {
      scope: null,
      viewKey: null,
    });
    expect(cancelAmbiguous).toHaveBeenCalledTimes(1);
    expect(cleared).toEqual([]);

    // Reconnecting to the same account must NOT trigger account-switched teardown
    mock.setScope({ viewKey: "acct-alpha" });
    mock.emit("nimi:scope-change", {
      scope: { viewKey: "acct-alpha" },
      viewKey: "acct-alpha",
      retained: false,
      reason: "connected",
    });
    expect(cleared).toEqual([]);

    stop();
  });

  it("aborts in-flight operations and notifies cleanup on explicit sign-out, account switch, and nimi:revoked", async () => {
    const mock = createMockShell({ viewKey: "acct-alpha" });
    const cleared: string[] = [];
    const connected: string[] = [];

    const stop = startPassiveNimiShellObserver({
      onStateChange: () => undefined,
      onScopeCleared: (r) => cleared.push(r),
      onAccountConnected: (vk) => connected.push(vk),
      resolveShell: async () => mock.shell,
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(connected).toEqual(["acct-alpha"]);

    const cancel1 = vi.fn();
    registerActiveNimiOperation(cancel1);
    expect(getActiveNimiOperationCount()).toBe(1);

    mock.setScope({ viewKey: "acct-beta" });
    mock.emit("nimi:scope-change", {
      scope: { viewKey: "acct-beta" },
      viewKey: "acct-beta",
      retained: false,
      reason: "session-changed",
    });
    expect(cancel1).toHaveBeenCalledTimes(1);
    expect(cleared).toContain("account-switched");
    expect(connected).toContain("acct-beta");

    const cancel2 = vi.fn();
    registerActiveNimiOperation(cancel2);
    mock.setScope(null);
    mock.emit("nimi:revoked");
    expect(cancel2).toHaveBeenCalledTimes(1);
    expect(cleared).toContain("revoked");

    const cancel3 = vi.fn();
    registerActiveNimiOperation(cancel3);
    mock.emit("nimi:scope-change", {
      scope: null,
      viewKey: null,
      retained: false,
      reason: "signed-out",
    });
    expect(cancel3).toHaveBeenCalledTimes(1);
    expect(cleared).toContain("signed-out");

    const cancel4 = vi.fn();
    registerActiveNimiOperation(cancel4);
    mock.emit("nimi:scope-change", {
      scope: null,
      viewKey: null,
      retained: false,
      reason: "manual-disconnect",
    });
    expect(cancel4).toHaveBeenCalledTimes(1);
    expect(cleared).toContain("manual-disconnect");

    // 0.27 session-changed with scope: null & retained: false tears down private cache
    mock.setScope({ viewKey: "acct-gamma" });
    mock.emit("nimi:scope-change", {
      scope: { viewKey: "acct-gamma" },
      retained: false,
      reason: "connected",
    });
    expect(connected).toContain("acct-gamma");

    const cancel5 = vi.fn();
    registerActiveNimiOperation(cancel5);
    mock.setScope(null);
    mock.emit("nimi:scope-change", {
      scope: null,
      viewKey: null,
      retained: false,
      reason: "session-changed",
    });
    expect(cancel5).toHaveBeenCalledTimes(1);
    expect(cleared.filter((r) => r === "account-switched")).toHaveLength(2);

    stop();
  });

  it("classifies explicit teardown vs retained transient disconnect accurately", () => {
    expect(
      isExplicitScopeTeardown({
        retained: true,
        reason: "transient-disconnect",
      }),
    ).toBe(false);
    expect(isExplicitScopeTeardown({ retained: true })).toBe(false);
    expect(isExplicitScopeTeardown({ reason: "transient-disconnect" })).toBe(
      false,
    );
    expect(isExplicitScopeTeardown({})).toBe(false);
    expect(isExplicitScopeTeardown(null)).toBe(false);
    expect(
      isExplicitScopeTeardown({ retained: false, reason: "signed-out" }),
    ).toBe(true);
    expect(
      isExplicitScopeTeardown({ retained: false, reason: "revoked" }),
    ).toBe(true);
    expect(
      isExplicitScopeTeardown({
        retained: false,
        reason: "manual-disconnect",
      }),
    ).toBe(true);
    expect(
      isExplicitScopeTeardown({
        retained: false,
        reason: "session-changed",
      }),
    ).toBe(true);
    expect(isExplicitScopeTeardown({ retained: false })).toBe(true);
  });

  it("uses isNimiSlotReady to compute coachSlotReady in passive shell state", () => {
    const readySlot = {
      slotId: "coach",
      posture: "local-configured",
      ready: true,
    } as unknown as NimiShellSlotState;
    const unconfiguredSlot = {
      slotId: "coach",
      posture: "unconfigured",
      ready: false,
    } as unknown as NimiShellSlotState;

    const mock = createMockShell({ viewKey: "acct-1" }, readySlot);
    expect(isNimiSlotReady(readySlot)).toBe(true);
    expect(readPassiveShellState(mock.shell).coachSlotReady).toBe(true);

    mock.setCoachSlot(unconfiguredSlot);
    expect(isNimiSlotReady(unconfiguredSlot)).toBe(false);
    expect(readPassiveShellState(mock.shell).coachSlotReady).toBe(false);

    mock.setCoachSlot(null);
    expect(readPassiveShellState(mock.shell).coachSlotReady).toBe(false);
  });

  it("guards global typing handlers when coach drawer or nimi-shell/inputs are active, without blocking wordsInput", () => {
    const wordsInput = document.createElement("textarea");
    wordsInput.id = "wordsInput";
    document.body.appendChild(wordsInput);

    const normalEvent = new KeyboardEvent("keydown", { key: "a" });
    Object.defineProperty(normalEvent, "target", { value: wordsInput });

    expect(isNimiCoachOpen()).toBe(false);
    expect(shouldIgnoreGlobalTypingKey(normalEvent)).toBe(false);

    // Drawer open blocks global typing capture completely
    setNimiCoachOpenFlag(true);
    expect(isNimiCoachOpen()).toBe(true);
    expect(shouldIgnoreGlobalTypingKey(normalEvent)).toBe(true);
    setNimiCoachOpenFlag(false);

    // Textarea inside drawer / form input blocks global typing capture
    const topicBox = document.createElement("textarea");
    const inputEvent = new KeyboardEvent("keydown", { key: "r" });
    Object.defineProperty(inputEvent, "target", { value: topicBox });
    expect(shouldIgnoreGlobalTypingKey(inputEvent)).toBe(true);

    // Composed path inside <nimi-shell> shadow DOM blocks global typing capture
    const shellHost = document.createElement("nimi-shell");
    const shadowEvent = new KeyboardEvent("keydown", { key: "k" });
    Object.defineProperty(shadowEvent, "composedPath", {
      value: () => [document.createElement("div"), shellHost, document.body],
    });
    expect(shouldIgnoreGlobalTypingKey(shadowEvent)).toBe(true);

    wordsInput.remove();
  });

  it("recognizes Nimi Runtime not-found errors via SDK isNimiStorageNotFoundError", () => {
    const bridgeErr = Object.assign(new Error("not-found"), {
      name: "BridgeError",
      code: "not-found",
    });
    expect(isNimiStorageNotFoundError(bridgeErr)).toBe(true);
    expect(
      isNimiStorageNotFoundError({ reasonCode: "APP_STORAGE_ENTRY_NOT_FOUND" }),
    ).toBe(true);
    expect(
      isNimiStorageNotFoundError({
        reasonCode: "ELECTRON_STANDARD_STORAGE_JSON_NOT_FOUND",
      }),
    ).toBe(true);
    expect(isNimiStorageNotFoundError({ code: "NOT_FOUND" })).toBe(true);
    expect(isNimiStorageNotFoundError({ grpcCode: 5 })).toBe(true);
    expect(
      isNimiStorageNotFoundError({
        code: "permission-denied",
        message: "forbidden",
      }),
    ).toBe(false);
  });

  it("refuses to load an AI drill over an active in-progress typing test", async () => {
    setTestPhase("active");
    const loaded = await loadPassageIntoCustomMode(
      ["steady", "rhythm", "keeps", "accuracy"],
      "Active Test Guard",
    );
    expect(loaded).toBe(false);
    setTestPhase("idle");
  });

  it("only treats a real <nimi-shell> tag (not mock-dom's stub <div>) as a Nimi runtime build", () => {
    expect(isNimiRuntimeBuild()).toBe(false);

    const shellEl = document.createElement("nimi-shell");
    const qsSpy = vi
      .spyOn(document, "querySelector")
      .mockImplementation((selector: string) =>
        selector === "nimi-shell" ? shellEl : null,
      );
    expect(isNimiRuntimeBuild()).toBe(true);
    qsSpy.mockRestore();
  });

  it("defers onAccountConnected until runtime is usable when attach sees view.viewKey before connect, then notifies on scope-change or state-change", async () => {
    const target = new EventTarget();
    let scope: { viewKey: string } | null = null;
    let runtimeStatus: "connecting" | "connected" | "disconnected" =
      "connecting";

    const shell = {
      ready: true,
      get scope() {
        return scope;
      },
      get snapshot() {
        return {
          identity: {
            status: "signed-in",
            viewKey: "acct-pending",
            user: { displayName: "Typist" },
          },
          runtime: { status: runtimeStatus },
          revoked: false,
          view: { viewKey: "acct-pending", scope },
        };
      },
      getSlotState: vi.fn(() => null),
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
    } as unknown as NimiShellElement;

    const activated: string[] = [];
    const connected: string[] = [];
    const cleared: string[] = [];

    const stop = startPassiveNimiShellObserver({
      onStateChange: () => undefined,
      onScopeCleared: (reason) => cleared.push(reason),
      onAccountViewActivated: (vk) => activated.push(vk),
      onAccountConnected: (vk) => connected.push(vk),
      resolveShell: async () => shell,
    });

    await Promise.resolve();
    await Promise.resolve();

    // Retained view activates the isolated account bucket, but runtime is
    // not connected yet so onAccountConnected must wait.
    expect(activated).toEqual(["acct-pending"]);
    expect(connected).toEqual([]);
    expect(cleared).toEqual([]);

    // Runtime transitions to connected via nimi:state-change on the SAME viewKey
    scope = { viewKey: "acct-pending" };
    runtimeStatus = "connected";
    target.dispatchEvent(new CustomEvent("nimi:state-change"));

    expect(connected).toEqual(["acct-pending"]);
    expect(cleared).toEqual([]);

    // Subsequent transient disconnect + reconnect via nimi:state-change fires again
    scope = null;
    runtimeStatus = "disconnected";
    target.dispatchEvent(new CustomEvent("nimi:disconnected"));
    scope = { viewKey: "acct-pending" };
    runtimeStatus = "connected";
    target.dispatchEvent(new CustomEvent("nimi:state-change"));

    expect(connected).toEqual(["acct-pending", "acct-pending"]);
    expect(cleared).toEqual([]);

    stop();
  });

  it("uses canonical Hosted Web view.viewKey across rotating scope.viewKey connections and synchronous scope-change + state-change events, and rejects aborted scopes", async () => {
    const target = new EventTarget();
    let ac = new AbortController();
    let scope: { viewKey: string; signal: AbortSignal } | null = null;
    let runtimeStatus:
      | "connecting"
      | "connected"
      | "recovering"
      | "disconnected" = "connecting";

    const shell = {
      ready: true,
      get scope() {
        return scope;
      },
      get snapshot() {
        return {
          identity: {
            status: "signed-in",
            viewKey: "identity-1",
            user: { displayName: "Typist" },
          },
          runtime:
            runtimeStatus === "connected" && scope
              ? { status: "connected", scope }
              : { status: runtimeStatus },
          revoked: false,
          view: { viewKey: "web-1-1", scope },
        };
      },
      getSlotState: vi.fn(() => null),
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
    } as unknown as NimiShellElement;

    const activated: string[] = [];
    const connected: string[] = [];
    const cleared: string[] = [];

    const stop = startPassiveNimiShellObserver({
      onStateChange: () => undefined,
      onScopeCleared: (reason) => cleared.push(reason),
      onAccountViewActivated: (vk) => activated.push(vk),
      onAccountConnected: (vk) => connected.push(vk),
      resolveShell: async () => shell,
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(activated).toEqual(["web-1-1"]);
    expect(connected).toEqual([]);
    expect(cleared).toEqual([]);

    // Connect with scope.viewKey = "connection-1" while view.viewKey = "web-1-1"
    // Real nimi-shell dispatches nimi:scope-change AND nimi:state-change synchronously
    scope = { viewKey: "connection-1", signal: ac.signal };
    runtimeStatus = "connected";
    target.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope,
          viewKey: "web-1-1",
          retained: false,
          reason: "connected",
        },
      }),
    );
    target.dispatchEvent(new CustomEvent("nimi:state-change"));

    expect(connected).toEqual(["web-1-1"]);
    expect(cleared).toEqual([]);
    expect(readPassiveShellState(shell).viewKey).toBe("web-1-1");
    expect(readPassiveShellState(shell).connected).toBe(true);

    // Transient disconnect aborts connection-1 while retaining web-1-1
    ac.abort();
    scope = null;
    runtimeStatus = "recovering";
    target.dispatchEvent(
      new CustomEvent("nimi:disconnected", {
        detail: { manual: false, retained: true },
      }),
    );
    target.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: null,
          viewKey: "web-1-1",
          retained: true,
          reason: "transient-disconnect",
        },
      }),
    );
    target.dispatchEvent(new CustomEvent("nimi:state-change"));

    expect(cleared).toEqual([]);

    // Reconnect with rotating scope.viewKey = "connection-2", SAME view.viewKey = "web-1-1"
    const ac2 = new AbortController();
    scope = { viewKey: "connection-2", signal: ac2.signal };
    runtimeStatus = "connected";
    target.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope,
          viewKey: "web-1-1",
          retained: false,
          reason: "connected",
        },
      }),
    );
    target.dispatchEvent(new CustomEvent("nimi:state-change"));

    expect(connected).toEqual(["web-1-1", "web-1-1"]);
    expect(cleared).toEqual([]);

    // Already-aborted scope must NOT be treated as connected or trigger spurious teardown
    const abortedController = new AbortController();
    abortedController.abort();
    scope = { viewKey: "connection-3", signal: abortedController.signal };
    runtimeStatus = "connected";
    expect(readPassiveShellState(shell).connected).toBe(false);
    target.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope,
          viewKey: "web-1-1",
          retained: false,
          reason: "connected",
        },
      }),
    );
    target.dispatchEvent(new CustomEvent("nimi:state-change"));

    expect(connected).toEqual(["web-1-1", "web-1-1"]);
    expect(cleared).toEqual([]);

    stop();
  });

  it("completely disables third-party Playwire/Intergient/EG ad scripts and tracker globals in Nimi runtime builds", async () => {
    const shellEl = document.createElement("nimi-shell");
    const qsSpy = vi
      .spyOn(document, "querySelector")
      .mockImplementation((selector: string) =>
        selector === "nimi-shell" ? shellEl : null,
      );

    const win = window as unknown as Record<string, unknown>;
    delete win["ramp"];
    delete win["gtag"];
    delete win["_pwGA4PageviewId"];
    const headScriptsBefore = document.head.querySelectorAll("script").length;
    const bodyScriptsBefore = document.body.querySelectorAll("script").length;

    initPwAds();
    initEgAds();
    await Promise.resolve(reinstatePwAds());
    expect(reinstateEgAds()).toBe(false);
    expect(await reinstateAds()).toBe(false);
    await renderResultAds();
    showConsentPopup();
    destroyResultAds();

    expect(document.head.querySelectorAll("script").length).toBe(
      headScriptsBefore,
    );
    expect(document.body.querySelectorAll("script").length).toBe(
      bodyScriptsBefore,
    );
    expect(win["ramp"]).toBeUndefined();
    expect(win["gtag"]).toBeUndefined();
    expect(win["_pwGA4PageviewId"]).toBeUndefined();
    const trackerKeys = Object.keys(localStorage).filter(
      (k) => k.startsWith("PageOS_") || k.startsWith("pw_"),
    );
    expect(trackerKeys).toEqual([]);

    qsSpy.mockRestore();
  });
});
