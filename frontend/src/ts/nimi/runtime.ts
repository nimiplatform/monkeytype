import {
  getNimiShell,
  isNimiConnectionRequiredResult,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  requireNimiRuntime,
  waitForNimiShell,
  type NimiRequireRuntimeBlockedResult,
  type NimiRequireRuntimeOptions,
  type NimiRequireRuntimeReason,
  type NimiRequireRuntimeResult,
  type NimiShellElement,
} from "@nimiplatform/app-shell";
import type { NimiSessionViewState } from "./types";

export { isNimiConnectionRequiredResult, NIMI_CONNECTION_REQUIRED_REASON_CODE };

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
      // Best-effort cancellation during sign-out or revocation teardown.
    }
  }
  return handlers.length;
}

export function getActiveNimiOperationCount(): number {
  return activeCancelHandlers.size;
}

/**
 * Matches Nimi Runtime storage not-found errors across transports, including
 * live Runtime's `BridgeError` with hyphenated `code: 'not-found'` and no
 * `.status` property.
 */
export function isNotFoundError(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  const rec = error as {
    status?: unknown;
    code?: unknown;
    reasonCode?: unknown;
    message?: unknown;
  };
  if (rec.status === 404) return true;
  const part = (v: unknown): string => (typeof v === "string" ? v : "");
  const combined =
    `${part(rec.code)} ${part(rec.reasonCode)} ${part(rec.message)}`.toLowerCase();
  return (
    combined.includes("not-found") ||
    combined.includes("not_found") ||
    combined.includes("not found") ||
    combined.includes("enoent") ||
    combined.includes("missing")
  );
}

export function formatConnectionRequiredMessage(
  reason: NimiRequireRuntimeReason,
  feature?: string,
  slotId?: string,
): string {
  if (reason === "slot-unconfigured" || reason === "slot-blocked") {
    const label =
      slotId !== undefined && slotId !== ""
        ? `AI Coach (${slotId})`
        : "AI Coach (coach)";
    return `Configure a model for "${label}" in Nimi Center to use ${feature ?? "this action"}.`;
  }
  if (reason === "revoked") {
    return "Nimi PC authorization was revoked or paused. Reconnect in Nimi Center to continue.";
  }
  if (reason === "connecting") {
    return "Connecting to your Nimi PC. Please try again in a moment.";
  }
  return `Connect your Nimi PC in Nimi Center to use ${feature ?? "this feature"}.`;
}

export function describeBlockedResult(
  result: NimiRequireRuntimeBlockedResult,
  feature?: string,
): string {
  return formatConnectionRequiredMessage(result.reason, feature, result.slotId);
}

export function readPassiveShellState(
  shell: NimiShellElement | null,
  pendingGuestImport = false,
): NimiSessionViewState {
  if (!shell) {
    return {
      shellReady: false,
      connected: false,
      viewKey: null,
      displayName: null,
      coachSlot: null,
      pendingGuestImport: false,
    };
  }
  const scope = shell.scope;
  const snapshot = shell.snapshot;
  const connected = Boolean(
    scope && snapshot?.runtime?.status === "connected",
  );
  const viewKey =
    scope?.viewKey ??
    (snapshot?.identity?.status === "signed-in"
      ? snapshot.identity.viewKey
      : null);
  const displayName =
    snapshot?.identity?.status === "signed-in"
      ? (snapshot.identity.user?.displayName ??
        snapshot.runtime?.displayName ??
        null)
      : null;

  return {
    shellReady: shell.ready,
    connected,
    viewKey,
    displayName,
    coachSlot:
      typeof shell.getSlotState === "function"
        ? shell.getSlotState("coach")
        : null,
    pendingGuestImport: connected && pendingGuestImport,
  };
}

export type PassiveShellObserverOptions = {
  readonly onStateChange: (
    state: NimiSessionViewState,
    shell: NimiShellElement | null,
  ) => void;
  readonly onScopeCleared: (
    reason: "scope-null" | "revoked" | "account-switched",
  ) => void;
  readonly onAccountConnected?: (viewKey: string) => void;
  readonly resolveShell?: () => Promise<NimiShellElement | null>;
};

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

  const emitState = (): void => {
    if (disposed) return;
    options.onStateChange(readPassiveShellState(attachedShell), attachedShell);
  };

  const handleScopeChange = (event: Event): void => {
    const detail = (
      event as CustomEvent<{ scope: unknown; viewKey: string | null }>
    ).detail;
    const nextScope = detail?.scope ?? attachedShell?.scope ?? null;
    const nextViewKey =
      detail?.viewKey ??
      (nextScope ? (attachedShell?.scope?.viewKey ?? null) : null);

    if (!nextScope) {
      abortAllActiveNimiOperations();
      previousViewKey = null;
      options.onScopeCleared("scope-null");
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
    if (nextViewKey !== null) {
      options.onAccountConnected?.(nextViewKey);
    }
    emitState();
  };

  const handleRevoked = (): void => {
    abortAllActiveNimiOperations();
    previousViewKey = null;
    options.onScopeCleared("revoked");
    emitState();
  };

  const handleDisconnected = (): void => {
    abortAllActiveNimiOperations();
    emitState();
  };

  const handleGenericChange = (): void => {
    emitState();
  };

  const attach = (shell: NimiShellElement): void => {
    if (disposed) return;
    attachedShell = shell;
    previousViewKey = shell.scope?.viewKey ?? null;
    shell.addEventListener("nimi:ready", handleGenericChange);
    shell.addEventListener("nimi:state-change", handleGenericChange);
    shell.addEventListener("nimi:slot-change", handleGenericChange);
    shell.addEventListener("nimi:scope-change", handleScopeChange);
    shell.addEventListener("nimi:revoked", handleRevoked);
    shell.addEventListener("nimi:disconnected", handleDisconnected);

    if (previousViewKey !== null) {
      options.onAccountConnected?.(previousViewKey);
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
      attachedShell.removeEventListener("nimi:ready", handleGenericChange);
      attachedShell.removeEventListener("nimi:state-change", handleGenericChange);
      attachedShell.removeEventListener("nimi:slot-change", handleGenericChange);
      attachedShell.removeEventListener("nimi:scope-change", handleScopeChange);
      attachedShell.removeEventListener("nimi:revoked", handleRevoked);
      attachedShell.removeEventListener("nimi:disconnected", handleDisconnected);
    }
  };
}
