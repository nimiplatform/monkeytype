import { JSXElement, onCleanup, onMount } from "solid-js";
import { setLastGeneratedDrill, setNimiSession } from "./coach-state";
import {
  activateAccountHistoryBucket,
  getGuestHistory,
  hasGuestImportDecision,
  hydrateAccountHistoryFromRemote,
  isHistoryEmpty,
  purgeAuthenticatedHistoryCache,
} from "./history-store";
import { startPassiveNimiShellObserver } from "./runtime";
import { loadHistoryFromNimiPc } from "./storage-sync";

/**
 * Passive `<nimi-shell>` lifecycle bridge.
 *
 * - Keeps cold startup completely silent in Guest Preview mode (NEVER calls
 *   `requireNimiRuntime({ silent: false })` or `openCenter()`).
 * - Strictly isolates guest localStorage history from authenticated account
 *   memory and immediately purges authenticated caches on sign-out, account
 *   switch, or `nimi:revoked`.
 */
export function NimiRuntimeBridge(): JSXElement {
  onMount(() => {
    let hydratedViewKey: string | null = null;

    const stop = startPassiveNimiShellObserver({
      onStateChange: (state) => {
        const guestHasData = !isHistoryEmpty(getGuestHistory());
        const pendingGuestImport =
          state.connected &&
          state.viewKey !== null &&
          guestHasData &&
          !hasGuestImportDecision(state.viewKey);
        setNimiSession({
          ...state,
          pendingGuestImport,
        });
      },
      onAccountConnected: (viewKey) => {
        if (hydratedViewKey === viewKey) return;
        hydratedViewKey = viewKey;
        activateAccountHistoryBucket(viewKey);

        // Passively hydrate authenticated account history from Nimi PC into
        // isolated memory if a remote record exists. Never touches guest data.
        void loadHistoryFromNimiPc({ silent: true }).then((result) => {
          if (hydratedViewKey !== viewKey) return;
          if (result.status === "loaded") {
            hydrateAccountHistoryFromRemote(result.history, {
              lastSyncedAt: result.history.updatedAt,
              sizeBytes: result.sizeBytes,
              storageKind: result.storageKind,
            });
          }
        });
      },
      onScopeCleared: () => {
        hydratedViewKey = null;
        setLastGeneratedDrill(null);
        purgeAuthenticatedHistoryCache();
      },
    });

    onCleanup(stop);
  });

  return null;
}
