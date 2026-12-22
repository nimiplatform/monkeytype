import { JSXElement, onCleanup, onMount } from "solid-js";

import {
  setLastTestIsLocalPb,
  setLastWeaknessSummary,
  setNimiSession,
} from "./coach-state";
import {
  activateAccountHistoryBucket,
  filterDeletedAccountDrills,
  getAccountHistory,
  getActiveAccountViewKey,
  hydrateAccountHistoryFromRemote,
  isAccountHistoryHydrated,
  isHistoryEmpty,
  markAccountHistoryHydrated,
  mergeHistoryDocuments,
  purgeAuthenticatedHistoryCache,
} from "./history-store";
import {
  registerActiveNimiOperation,
  startPassiveNimiShellObserver,
} from "./runtime";
import { loadHistoryFromNimiPc } from "./storage-sync";

/**
 * Passive `<nimi-shell>` lifecycle bridge.
 *
 * - Keeps cold startup completely silent in Guest Preview mode (NEVER calls
 *   `requireNimiRuntime({ silent: false })` or `openCenter()`).
 * - Preserves active typing drills and local history across transient
 *   disconnects (`retained: true` / `reason: 'transient-disconnect'`).
 * - Confirms initial hydration complete only after a remote read succeeds or
 *   explicitly confirms no remote record exists, retrying automatically when
 *   connection recovers on the same `viewKey`.
 * - Clears only the in-memory private Nimi PC history cache on explicit
 *   sign-out, account switch, or `nimi:revoked`.
 */
export function NimiRuntimeBridge(): JSXElement {
  onMount(() => {
    let disposed = false;
    let loadGeneration = 0;
    let inFlightLoad: {
      readonly viewKey: string;
      readonly generation: number;
      readonly unregisterCancel: () => void;
    } | null = null;

    const cancelInFlightHydration = (): void => {
      loadGeneration += 1;
      if (inFlightLoad !== null) {
        const previous = inFlightLoad;
        inFlightLoad = null;
        previous.unregisterCancel();
      }
    };

    const startPassiveHydration = (viewKey: string): void => {
      if (disposed) return;
      activateAccountHistoryBucket(viewKey);

      if (isAccountHistoryHydrated(viewKey)) return;
      if (inFlightLoad?.viewKey === viewKey) return;

      cancelInFlightHydration();
      const generation = ++loadGeneration;
      const unregisterCancel = registerActiveNimiOperation(() => {
        if (inFlightLoad?.generation === generation) {
          inFlightLoad = null;
          loadGeneration += 1;
        }
      });
      inFlightLoad = { viewKey, generation, unregisterCancel };

      // Passively hydrate authenticated account history from Nimi PC into
      // isolated memory if a remote record exists. Never touches guest data,
      // never clobbers tests completed while hydration was in flight, and only
      // confirms hydration complete after `loaded` or explicit `empty`.
      void (async () => {
        try {
          const result = await loadHistoryFromNimiPc({
            silent: true,
            expectedViewKey: viewKey,
          });
          if (
            disposed ||
            generation !== loadGeneration ||
            getActiveAccountViewKey() !== viewKey ||
            isAccountHistoryHydrated(viewKey)
          ) {
            return;
          }

          if (result.status === "loaded") {
            const currentAccount = getAccountHistory();
            const remoteHistory = filterDeletedAccountDrills(result.history);
            const hasLocalDeletions =
              remoteHistory.savedDrills.length !==
              result.history.savedDrills.length;
            if (isHistoryEmpty(currentAccount)) {
              hydrateAccountHistoryFromRemote(remoteHistory, {
                expectedViewKey: viewKey,
                lastSyncedAt: result.history.updatedAt,
                sizeBytes: result.sizeBytes,
                storageKind: result.storageKind,
                status: hasLocalDeletions ? "unsynced" : "synced",
              });
            } else {
              hydrateAccountHistoryFromRemote(
                mergeHistoryDocuments(currentAccount, remoteHistory),
                {
                  expectedViewKey: viewKey,
                  lastSyncedAt: result.history.updatedAt,
                  sizeBytes: result.sizeBytes,
                  storageKind: result.storageKind,
                  status: "unsynced",
                },
              );
            }
            markAccountHistoryHydrated(viewKey);
            return;
          }

          if (result.status === "empty") {
            markAccountHistoryHydrated(viewKey);
          }
        } catch {
          // Leave viewKey unhydrated so the next reconnect retries cleanly.
        } finally {
          if (inFlightLoad?.generation === generation) {
            inFlightLoad = null;
          }
          unregisterCancel();
        }
      })();
    };

    const stop = startPassiveNimiShellObserver({
      onStateChange: (state) => {
        setNimiSession(state);
      },
      onAccountViewActivated: (viewKey) => {
        if (disposed) return;
        activateAccountHistoryBucket(viewKey);
      },
      onAccountConnected: (viewKey) => {
        startPassiveHydration(viewKey);
      },
      onScopeCleared: (reason) => {
        cancelInFlightHydration();
        purgeAuthenticatedHistoryCache();
        if (reason === "account-switched" || reason === "revoked") {
          setLastWeaknessSummary(null);
          setLastTestIsLocalPb(false);
        }
      },
    });

    onCleanup(() => {
      disposed = true;
      cancelInFlightHydration();
      stop();
    });
  });

  return null;
}
