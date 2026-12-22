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

/**
 * Resolves the canonical account viewKey from `<nimi-shell>`, matching
 * `nimi-shell` 0.27 precedence: `snapshot.webView.viewKey` (stable Hosted Web
 * viewKey such as `"web-1-1"`) takes precedence over per-connection
 * `scope.viewKey` (such as `"connection-1"`).
 */
export function resolveCanonicalShellViewKey(
  shell: NimiShellElement | null | undefined,
  options?: {
    readonly detailViewKey?: string | null;
    readonly explicitScope?: NimiAppScope | null;
    readonly hasExplicitScope?: boolean;
    readonly includeSignedInIdentity?: boolean;
  },
): string | null {
  if (
    typeof options?.detailViewKey === "string" &&
    options.detailViewKey.length > 0
  ) {
    return options.detailViewKey;
  }
  const webViewKey = shell?.snapshot?.webView?.viewKey;
  if (typeof webViewKey === "string" && webViewKey.length > 0) {
    return webViewKey;
  }
  const effectiveScope = options?.hasExplicitScope
    ? (options.explicitScope ?? null)
    : (options?.explicitScope ?? shell?.scope ?? null);
  if (
    typeof effectiveScope?.viewKey === "string" &&
    effectiveScope.viewKey.length > 0
  ) {
    return effectiveScope.viewKey;
  }
  if (
    options?.includeSignedInIdentity &&
    shell?.snapshot?.identity?.status === "signed-in" &&
    typeof shell.snapshot.identity.viewKey === "string" &&
    shell.snapshot.identity.viewKey.length > 0
  ) {
    return shell.snapshot.identity.viewKey;
  }
  return null;
}

/**
 * Resolves the canonical account viewKey corresponding to a granted
 * `NimiAppScope`. On Hosted Web, `scope.viewKey` rotates per connection
 * (`"connection-1"`, `"connection-2"`), whereas the active `<nimi-shell>`
 * exposes the stable `snapshot.webView.viewKey` (`"web-1-1"`).
 */
export function resolveCanonicalScopeViewKey(
  scope: NimiAppScope | null | undefined,
): string | null {
  if (!scope) return null;
  const shell = getNimiShell();
  const webView = shell?.snapshot?.webView;
  if (
    shell &&
    webView &&
    typeof webView.viewKey === "string" &&
    webView.viewKey.length > 0 &&
    !shell.snapshot?.pendingRevocation
  ) {
    const scopeMatchesShell =
      shell.scope === scope ||
      webView.scope === scope ||
      (typeof scope.viewKey === "string" &&
        scope.viewKey.length > 0 &&
        (shell.scope?.viewKey === scope.viewKey ||
          webView.scope?.viewKey === scope.viewKey));
    if (scopeMatchesShell) {
      return webView.viewKey;
    }
  }
  return typeof scope.viewKey === "string" && scope.viewKey.length > 0
    ? scope.viewKey
    : null;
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
  const scope = shell.scope;
  const snapshot = shell.snapshot;
  const connected = Boolean(
    scope &&
      !scope.signal?.aborted &&
      snapshot?.runtime?.status === "connected" &&
      !snapshot.pendingRevocation,
  );
  const viewKey = resolveCanonicalShellViewKey(shell, {
    includeSignedInIdentity: true,
  });
  const displayName =
    snapshot?.identity?.status === "signed-in"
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
  if (shell.snapshot?.pendingRevocation) return false;
  if (!shell.scope) return false;
  if (shell.scope.signal?.aborted) return false;
  const runtimeStatus = shell.snapshot?.runtime?.status;
  return runtimeStatus === undefined || runtimeStatus === "connected";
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
    const nextViewKey = resolveCanonicalShellViewKey(attachedShell, {
      detailViewKey: detail?.viewKey,
      explicitScope: nextScope,
      hasExplicitScope,
    });

    if (!nextScope) {
      wasConnected = false;
      abortAllActiveNimiOperations();
      if (isExplicitScopeTeardown(detail)) {
        previousViewKey = null;
        const clearReason: NimiScopeClearedReason =
          detail?.reason === "revoked"
            ? "revoked"
            : detail?.reason === "manual-disconnect"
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
    if (attachedShell.snapshot?.pendingRevocation) {
      wasConnected = false;
      emitState();
      return;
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
    const initialViewKey = resolveCanonicalShellViewKey(shell);
    const connected = hasUsableConnectedScope(shell);
    previousViewKey = initialViewKey;
    wasConnected = connected;

    shell.addEventListener("nimi:ready", handleStateOrReady);
    shell.addEventListener("nimi:state-change", handleStateOrReady);
    shell.addEventListener("nimi:slot-change", handleSlotChange);
    shell.addEventListener("nimi:scope-change", handleScopeChange);
    shell.addEventListener("nimi:revoked", handleRevoked);
    shell.addEventListener("nimi:disconnected", handleDisconnected);

    if (initialViewKey !== null) {
      if (connected) {
        options.onAccountConnected?.(initialViewKey);
      } else {
        options.onAccountViewActivated?.(initialViewKey);
      }
    }
    emitState();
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
      attachedShell.removeEventListener("nimi:state-change", handleStateOrReady);
      attachedShell.removeEventListener("nimi:slot-change", handleSlotChange);
      attachedShell.removeEventListener("nimi:scope-change", handleScopeChange);
      attachedShell.removeEventListener("nimi:revoked", handleRevoked);
      attachedShell.removeEventListener("nimi:disconnected", handleDisconnected);
    }
  };
}
