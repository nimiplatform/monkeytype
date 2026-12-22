import { JSXElement, onCleanup, onMount } from "solid-js";
import { setNimiSession } from "./coach-state";
import {
  activateAccountHistoryBucket,
  getAccountHistory,
  hydrateAccountHistoryFromRemote,
  isHistoryEmpty,
  mergeHistoryDocuments,
  purgeAuthenticatedHistoryCache,
} from "./history-store";
import { startPassiveNimiShellObserver } from "./runtime";
import { loadHistoryFromNimiPc } from "./storage-sync";

/**
 * Passive `<nimi-shell>` lifecycle bridge.
 *
 * - Keeps cold startup completely silent in Guest Preview mode (NEVER calls
 *   `requireNimiRuntime({ silent: false })` or `openCenter()`).
 * - Preserves active typing drills and local history across transient
 *   disconnects (`retained: true` / `reason: 'transient-disconnect'`).
 * - Clears only the in-memory private Nimi PC history cache on explicit
 *   sign-out, account switch, or `nimi:revoked`.
 */
export function NimiRuntimeBridge(): JSXElement {
  onMount(() => {
    let hydratedViewKey: string | null = null;

    const stop = startPassiveNimiShellObserver({
      onStateChange: (state) => {
        setNimiSession(state);
      },
      onAccountConnected: (viewKey) => {
        if (hydratedViewKey === viewKey) return;
        hydratedViewKey = viewKey;
        activateAccountHistoryBucket(viewKey);

        // Passively hydrate authenticated account history from Nimi PC into
        // isolated memory if a remote record exists. Never touches guest data
        // and never clobbers a test completed while hydration was in flight.
        void loadHistoryFromNimiPc({ silent: true }).then((result) => {
          if (hydratedViewKey !== viewKey) return;
          if (result.status === "loaded") {
            const currentAccount = getAccountHistory();
            if (isHistoryEmpty(currentAccount)) {
              hydrateAccountHistoryFromRemote(result.history, {
                lastSyncedAt: result.history.updatedAt,
                sizeBytes: result.sizeBytes,
                storageKind: result.storageKind,
              });
            } else {
              hydrateAccountHistoryFromRemote(
                mergeHistoryDocuments(currentAccount, result.history),
                {
                  lastSyncedAt: result.history.updatedAt,
                  sizeBytes: result.sizeBytes,
                  storageKind: result.storageKind,
                  status: "unsynced",
                },
              );
            }
          }
        });
      },
      onScopeCleared: () => {
        hydratedViewKey = null;
        purgeAuthenticatedHistoryCache();
      },
    });

    onCleanup(stop);
  });

  return null;
}
