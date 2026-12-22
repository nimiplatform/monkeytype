import {
  getNimiShell,
  isNimiConnectionRequiredResult,
  isNimiSlotReady,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  requireNimiRuntime,
  waitForNimiShell,
  type NimiAppScope,
  type NimiRequireRuntimeOptions,
  type NimiRequireRuntimeResult,
  type NimiScopeChangeReason,
  type NimiShellElement,
} from "@nimiplatform/app-shell";
import type { NimiSessionViewState } from "./types";

export {
  isNimiConnectionRequiredResult,
  isNimiSlotReady,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
};

export type RequireRuntimeFn = (
  options?: NimiRequireRuntimeOptions,
) => Promise<NimiRequireRuntimeResult>;

let customRequireRuntime: RequireRuntimeFn | null = null;
const activeCancelHandlers = new Set<() => void>();

export function setRequireRuntimeOverride(fn: RequireRuntimeFn | null): void {
  customRequireRuntime = fn;
}

export async function guardNimiRuntime(
  options: NimiRequireRuntimeOptions,
): Promise<NimiRequireRuntimeResult> {
  const fn = customRequireRuntime ?? requireNimiRuntime;
  return fn(options);
}

export function registerActiveNimiOperation(cancel: () => void): () => void {
  activeCancelHandlers.add(cancel);
  return () => {
    activeCancelHandlers.delete(cancel);
  };
}

export function abortAllActiveNimiOperations(): number {
  const handlers = [...activeCancelHandlers];
  activeCancelHandlers.clear();
  for (const cancel of handlers) {
    try {
      cancel();
    } catch {
      // Best-effort cancellation during disconnect or teardown.
    }
  }
  return handlers.length;
}

export function getActiveNimiOperationCount(): number {
  return activeCancelHandlers.size;
}

export type NimiScopeClearedReason =
  | "signed-out"
  | "revoked"
  | "manual-disconnect"
  | "account-switched";

export type NimiScopeChangeDetail = {
  readonly scope?: NimiAppScope | null;
  readonly viewKey?: string | null;
  readonly retained?: boolean;
  readonly reason?: NimiScopeChangeReason;
};

/**
 * Returns true only when `nimi:scope-change` with `scope: null` represents an
 * explicit teardown (sign-out, revocation, or manual disconnect) rather than a
 * transient disconnect (`retained: true` or `reason: 'transient-disconnect'`).
 */
export function isExplicitScopeTeardown(
  detail?: Pick<NimiScopeChangeDetail, "retained" | "reason"> | null,
): boolean {
  if (!detail) return false;
  if (detail.retained === true || detail.reason === "transient-disconnect") {
    return false;
  }
  if (
    detail.reason === "signed-out" ||
    detail.reason === "revoked" ||
    detail.reason === "manual-disconnect" ||
    detail.reason === "session-changed"
  ) {
    return true;
  }
  return detail.retained === false;
}

export function resolveCanonicalShellViewKey(
  shell: NimiShellElement | null | undefined,
): string | null {
  const snapshot = shell?.snapshot;
  return snapshot?.revoked ? null : (snapshot?.view?.viewKey ?? null);
}

export function resolveCanonicalScopeViewKey(
  scope: NimiAppScope | null | undefined,
): string | null {
  if (!scope) return null;
  const snapshot = getNimiShell()?.snapshot;
  if (snapshot?.revoked) return null;
  return snapshot?.view?.scope === scope
    ? snapshot.view.viewKey
    : scope.viewKey;
}

export function readPassiveShellState(
  shell: NimiShellElement | null,
): NimiSessionViewState {
  if (!shell) {
    return {
      shellReady: false,
      connected: false,
      viewKey: null,
      displayName: null,
      coachSlot: null,
      coachSlotReady: false,
    };
  }
  const snapshot = shell.snapshot;
  const connected = hasUsableConnectedScope(shell);
  const viewKey = resolveCanonicalShellViewKey(shell);
  const displayName =
    !snapshot?.revoked && snapshot?.identity?.status === "signed-in"
      ? (snapshot.identity.user?.displayName ??
        snapshot.runtime?.displayName ??
        null)
      : null;
  const coachSlot =
    typeof shell.getSlotState === "function"
      ? shell.getSlotState("coach")
      : null;

  return {
    shellReady: shell.ready,
    connected,
    viewKey,
    displayName,
    coachSlot,
    coachSlotReady: isNimiSlotReady(coachSlot),
  };
}

export type PassiveShellObserverOptions = {
  readonly onStateChange: (
    state: NimiSessionViewState,
    shell: NimiShellElement | null,
  ) => void;
  readonly onScopeCleared: (reason: NimiScopeClearedReason) => void;
  readonly onAccountViewActivated?: (viewKey: string) => void;
  readonly onAccountConnected?: (viewKey: string) => void;
  readonly resolveShell?: () => Promise<NimiShellElement | null>;
};

function hasUsableConnectedScope(shell: NimiShellElement): boolean {
  const snapshot = shell.snapshot;
  const scope = snapshot?.view?.scope;
  return Boolean(scope && !scope.signal?.aborted && !snapshot.revoked);
}

/**
 * Observes `<nimi-shell>` completely passively on startup.
 * NEVER calls `requireNimiRuntime({ silent: false })` or `openCenter()`.
 */
export function startPassiveNimiShellObserver(
  options: PassiveShellObserverOptions,
): () => void {
  let disposed = false;
  let attachedShell: NimiShellElement | null = null;
  let previousViewKey: string | null = null;
  let wasConnected = false;
  let revoked = false;

  const emitState = (): void => {
    if (disposed) return;
    options.onStateChange(readPassiveShellState(attachedShell), attachedShell);
  };

  const handleScopeChange = (event: Event): void => {
    const detail = (event as CustomEvent<NimiScopeChangeDetail | null>).detail;
    const hasExplicitScope =
      detail !== null &&
      detail !== undefined &&
      Object.prototype.hasOwnProperty.call(detail, "scope");
    const nextScope = hasExplicitScope
      ? (detail.scope ?? null)
      : (attachedShell?.scope ?? null);
    const nextViewKey =
      detail?.viewKey ?? resolveCanonicalShellViewKey(attachedShell);
    if (detail?.reason === "revoked" || attachedShell?.snapshot?.revoked) {
      handleRevoked();
      return;
    }
    revoked = false;

    if (!nextScope) {
      wasConnected = false;
      abortAllActiveNimiOperations();
      if (isExplicitScopeTeardown(detail)) {
        previousViewKey = null;
        const clearReason: NimiScopeClearedReason =
          detail?.reason === "manual-disconnect"
            ? "manual-disconnect"
            : detail?.reason === "session-changed"
              ? "account-switched"
              : "signed-out";
        options.onScopeCleared(clearReason);
      }
      emitState();
      return;
    }

    if (nextScope.signal?.aborted) {
      wasConnected = false;
      abortAllActiveNimiOperations();
      emitState();
      return;
    }

    if (
      previousViewKey !== null &&
      nextViewKey !== null &&
      previousViewKey !== nextViewKey
    ) {
      abortAllActiveNimiOperations();
      options.onScopeCleared("account-switched");
    }
    previousViewKey = nextViewKey;
    wasConnected = true;
    if (nextViewKey !== null) {
      options.onAccountConnected?.(nextViewKey);
    }
    emitState();
  };

  const handleRevoked = (): void => {
    if (revoked) return;
    revoked = true;
    wasConnected = false;
    abortAllActiveNimiOperations();
    previousViewKey = null;
    options.onScopeCleared("revoked");
    emitState();
  };

  const handleDisconnected = (): void => {
    wasConnected = false;
    abortAllActiveNimiOperations();
    emitState();
  };

  const handleStateOrReady = (): void => {
    if (!attachedShell) {
      emitState();
      return;
    }
    const snapshot = attachedShell.snapshot;
    if (snapshot?.revoked) {
      handleRevoked();
      return;
    }
    revoked = false;
    if (
      previousViewKey !== null &&
      snapshot?.identity.status === "signed-out"
    ) {
      wasConnected = false;
      previousViewKey = null;
      abortAllActiveNimiOperations();
      options.onScopeCleared("signed-out");
    }

    const connected = hasUsableConnectedScope(attachedShell);
    const activeViewKey = resolveCanonicalShellViewKey(attachedShell);

    if (!connected) {
      if (wasConnected) {
        wasConnected = false;
        abortAllActiveNimiOperations();
      }
      if (activeViewKey !== null && activeViewKey !== previousViewKey) {
        if (previousViewKey !== null) {
          abortAllActiveNimiOperations();
          options.onScopeCleared("account-switched");
        }
        previousViewKey = activeViewKey;
        options.onAccountViewActivated?.(activeViewKey);
      }
      emitState();
      return;
    }

    if (
      previousViewKey !== null &&
      activeViewKey !== null &&
      previousViewKey !== activeViewKey
    ) {
      abortAllActiveNimiOperations();
      options.onScopeCleared("account-switched");
    }

    const shouldNotifyConnected =
      activeViewKey !== null &&
      (!wasConnected || previousViewKey !== activeViewKey);
    previousViewKey = activeViewKey;
    wasConnected = true;
    if (shouldNotifyConnected) {
      options.onAccountConnected?.(activeViewKey);
    }
    emitState();
  };

  const handleSlotChange = (): void => {
    emitState();
  };

  const attach = (shell: NimiShellElement): void => {
    if (disposed) return;
    attachedShell = shell;
    shell.addEventListener("nimi:ready", handleStateOrReady);
    shell.addEventListener("nimi:state-change", handleStateOrReady);
    shell.addEventListener("nimi:slot-change", handleSlotChange);
    shell.addEventListener("nimi:scope-change", handleScopeChange);
    shell.addEventListener("nimi:revoked", handleRevoked);
    shell.addEventListener("nimi:disconnected", handleDisconnected);

    handleStateOrReady();
  };

  const candidateShell = options.resolveShell ? null : getNimiShell();
  const immediateShell =
    candidateShell &&
    typeof candidateShell.addEventListener === "function" &&
    typeof candidateShell.getSlotState === "function"
      ? candidateShell
      : null;
  if (immediateShell) {
    attach(immediateShell);
  } else {
    const resolver =
      options.resolveShell ??
      (async () =>
        waitForNimiShell({ timeoutMs: 4000 }).catch(() => {
          return null;
        }));
    void resolver().then((shell) => {
      if (disposed) return;
      if (shell) {
        attach(shell);
      } else {
        emitState();
      }
    });
  }

  return () => {
    disposed = true;
    if (attachedShell) {
      attachedShell.removeEventListener("nimi:ready", handleStateOrReady);
      attachedShell.removeEventListener(
        "nimi:state-change",
        handleStateOrReady,
      );
      attachedShell.removeEventListener("nimi:slot-change", handleSlotChange);
      attachedShell.removeEventListener("nimi:scope-change", handleScopeChange);
      attachedShell.removeEventListener("nimi:revoked", handleRevoked);
      attachedShell.removeEventListener(
        "nimi:disconnected",
        handleDisconnected,
      );
    }
  };
}
