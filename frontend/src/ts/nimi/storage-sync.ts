import type {
  NimiAppScope,
  NimiRequireRuntimeBlockedResult,
} from "@nimiplatform/app-shell";
import { isNimiStorageNotFoundError } from "@nimiplatform/sdk/app";
import {
  getAccountHistory,
  getActiveAccountViewKey,
  hydrateAccountHistoryFromRemote,
  isAccountHistoryHydrated,
  isHistoryEmpty,
  markAccountHistoryHydrated,
  mergeHistoryDocuments,
  sanitizeHistoryDocument,
} from "./history-store";
import {
  guardNimiRuntime,
  isNimiConnectionRequiredResult,
  resolveCanonicalScopeViewKey,
} from "./runtime";
import type { NimiMonkeytypeHistoryV1 } from "./types";

export const NIMI_HISTORY_JSON_PATH = "monkeytype/v1/history.json";
export const NIMI_HISTORY_ASSET_PATH = "monkeytype/v1/history-asset.json";

// Stay safely below Nimi Runtime's 256 KiB single JSON document limit.
const JSON_DOC_MAX_SAFE_BYTES = 200 * 1024;

type RuntimeStorageClient = NimiAppScope["client"]["storage"];

type HistoryAssetPointerV1 = {
  readonly format: "monkeytype.nimi-history-pointer/v1";
  readonly updatedAt: string;
  readonly assetPath: string;
  readonly sizeBytes: number;
};

export type NimiHistorySaveResult =
  | {
      readonly status: "saved";
      readonly updatedAt: string;
      readonly sizeBytes: number;
      readonly storageKind: "json" | "asset";
      readonly history: NimiMonkeytypeHistoryV1;
    }
  | {
      readonly status: "connection-required";
      readonly blocked: NimiRequireRuntimeBlockedResult;
    }
  | { readonly status: "failed"; readonly message: string };

export type NimiHistoryLoadResult =
  | {
      readonly status: "loaded";
      readonly history: NimiMonkeytypeHistoryV1;
      readonly sizeBytes: number;
      readonly storageKind: "json" | "asset";
    }
  | { readonly status: "empty" }
  | {
      readonly status: "connection-required";
      readonly blocked: NimiRequireRuntimeBlockedResult;
    }
  | { readonly status: "failed"; readonly message: string };

async function readAssetText(
  storage: RuntimeStorageClient,
  relativePath: string,
): Promise<{ text: string; sizeBytes: number }> {
  const result = await storage.assets.read({ relativePath });
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of result.body) {
    chunks.push(chunk);
    total += chunk.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    text: new TextDecoder().decode(merged),
    sizeBytes: merged.byteLength,
  };
}

async function readHistoryFromStorage(
  storage: RuntimeStorageClient,
): Promise<NimiHistoryLoadResult> {
  let doc: Awaited<ReturnType<RuntimeStorageClient["readJson"]>>;
  try {
    doc = await storage.readJson(NIMI_HISTORY_JSON_PATH);
  } catch (error) {
    if (isNimiStorageNotFoundError(error)) {
      return { status: "empty" };
    }
    if (isNimiConnectionRequiredResult(error)) {
      return { status: "connection-required", blocked: error };
    }
    return {
      status: "failed",
      message: error instanceof Error ? error.message : String(error),
    };
  }

  try {
    const val = doc.value;
    if (val === null || val === undefined) {
      return { status: "empty" };
    }
    if (typeof val !== "object") {
      return {
        status: "failed",
        message: "Invalid Monkeytype Nimi history document.",
      };
    }

    const maybePointer = val as Partial<HistoryAssetPointerV1>;
    if (
      maybePointer.format === "monkeytype.nimi-history-pointer/v1" &&
      typeof maybePointer.assetPath === "string"
    ) {
      const asset = await readAssetText(storage, maybePointer.assetPath);
      const parsed = sanitizeHistoryDocument(JSON.parse(asset.text));
      return {
        status: "loaded",
        history: parsed,
        sizeBytes: asset.sizeBytes,
        storageKind: "asset",
      };
    }

    const history = sanitizeHistoryDocument(val);
    return {
      status: "loaded",
      history,
      sizeBytes:
        doc.sizeBytes ||
        new TextEncoder().encode(JSON.stringify(history)).byteLength,
      storageKind: "json",
    };
  } catch (error) {
    if (isNimiConnectionRequiredResult(error)) {
      return { status: "connection-required", blocked: error };
    }
    return {
      status: "failed",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function saveHistoryToNimiPc(
  history: NimiMonkeytypeHistoryV1,
): Promise<NimiHistorySaveResult> {
  const initialActiveViewKey = getActiveAccountViewKey();
  const guard = await guardNimiRuntime({
    feature: "Save Typing History to Nimi PC",
    action: "storage",
  });
  if (isNimiConnectionRequiredResult(guard) || !guard.ok) {
    return { status: "connection-required", blocked: guard };
  }

  if (guard.scope.signal?.aborted) {
    return {
      status: "failed",
      message: "Nimi session disconnected before save started.",
    };
  }

  const storage = guard.scope.client.storage;
  const scopeViewKey = resolveCanonicalScopeViewKey(guard.scope);

  if (
    initialActiveViewKey !== null &&
    ((scopeViewKey !== null && scopeViewKey !== initialActiveViewKey) ||
      getActiveAccountViewKey() !== initialActiveViewKey)
  ) {
    return {
      status: "failed",
      message: "Active Nimi account changed before save completed.",
    };
  }

  let historyToSave = history;

  // Guard against silently clobbering existing remote history when initial
  // hydration for this account has not completed yet.
  if (!isAccountHistoryHydrated(scopeViewKey)) {
    const remote = await readHistoryFromStorage(storage);
    if (
      guard.scope.signal?.aborted ||
      (initialActiveViewKey !== null &&
        getActiveAccountViewKey() !== initialActiveViewKey)
    ) {
      return {
        status: "failed",
        message: "Active Nimi session changed before remote history could be verified.",
      };
    }
    if (remote.status === "connection-required") {
      return remote;
    }
    if (remote.status === "failed") {
      return {
        status: "failed",
        message: `Could not verify existing Nimi PC history before saving: ${remote.message}`,
      };
    }

    if (remote.status === "loaded") {
      const currentAccount =
        scopeViewKey !== null && getActiveAccountViewKey() === scopeViewKey
          ? getAccountHistory()
          : null;
      const localBase =
        currentAccount !== null && !isHistoryEmpty(currentAccount)
          ? mergeHistoryDocuments(history, currentAccount)
          : history;
      historyToSave = isHistoryEmpty(localBase)
        ? remote.history
        : mergeHistoryDocuments(localBase, remote.history);

      if (scopeViewKey !== null && getActiveAccountViewKey() === scopeViewKey) {
        hydrateAccountHistoryFromRemote(historyToSave, {
          expectedViewKey: scopeViewKey,
          lastSyncedAt: remote.history.updatedAt,
          sizeBytes: remote.sizeBytes,
          storageKind: remote.storageKind,
          status: "unsynced",
        });
      }
    } else if (scopeViewKey !== null) {
      markAccountHistoryHydrated(scopeViewKey);
    }
  }

  if (
    guard.scope.signal?.aborted ||
    (initialActiveViewKey !== null &&
      getActiveAccountViewKey() !== initialActiveViewKey)
  ) {
    return {
      status: "failed",
      message: "Active Nimi session changed before save completed.",
    };
  }

  try {
    const updatedAt = new Date().toISOString();
    const payload: NimiMonkeytypeHistoryV1 = {
      ...historyToSave,
      updatedAt,
    };
    const encoded = new TextEncoder().encode(JSON.stringify(payload));

    if (encoded.byteLength <= JSON_DOC_MAX_SAFE_BYTES) {
      const writeRes = await storage.writeJson(NIMI_HISTORY_JSON_PATH, payload);
      return {
        status: "saved",
        updatedAt,
        sizeBytes: writeRes.sizeBytes || encoded.byteLength,
        storageKind: "json",
        history: payload,
      };
    }

    const assetRes = await storage.assets.write({
      relativePath: NIMI_HISTORY_ASSET_PATH,
      body: encoded,
      mediaType: "application/json",
      overwrite: true,
    });
    const pointer: HistoryAssetPointerV1 = {
      format: "monkeytype.nimi-history-pointer/v1",
      updatedAt,
      assetPath: NIMI_HISTORY_ASSET_PATH,
      sizeBytes: assetRes.sizeBytes || encoded.byteLength,
    };
    await storage.writeJson(NIMI_HISTORY_JSON_PATH, pointer);
    return {
      status: "saved",
      updatedAt,
      sizeBytes: pointer.sizeBytes,
      storageKind: "asset",
      history: payload,
    };
  } catch (error) {
    if (isNimiConnectionRequiredResult(error)) {
      return { status: "connection-required", blocked: error };
    }
    return {
      status: "failed",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function loadHistoryFromNimiPc(
  options: {
    readonly silent?: boolean;
    readonly expectedViewKey?: string;
  } = {},
): Promise<NimiHistoryLoadResult> {
  const initialActiveViewKey = getActiveAccountViewKey();
  const guard = await guardNimiRuntime({
    feature: "Restore Typing History from Nimi PC",
    action: "storage",
    ...(options.silent ? { silent: true } : {}),
  });
  if (isNimiConnectionRequiredResult(guard) || !guard.ok) {
    return { status: "connection-required", blocked: guard };
  }
  if (guard.scope.signal?.aborted) {
    return {
      status: "failed",
      message: "Nimi session disconnected during history load.",
    };
  }

  const scopeViewKey = resolveCanonicalScopeViewKey(guard.scope);
  if (
    options.expectedViewKey !== undefined &&
    scopeViewKey !== null &&
    scopeViewKey !== options.expectedViewKey
  ) {
    return {
      status: "failed",
      message: "Active Nimi account changed during history load.",
    };
  }
  if (
    initialActiveViewKey !== null &&
    getActiveAccountViewKey() !== initialActiveViewKey
  ) {
    return {
      status: "failed",
      message: "Active Nimi account changed during history load.",
    };
  }

  const result = await readHistoryFromStorage(guard.scope.client.storage);

  if (guard.scope.signal?.aborted) {
    return {
      status: "failed",
      message: "Nimi session disconnected during history load.",
    };
  }
  if (
    options.expectedViewKey !== undefined &&
    getActiveAccountViewKey() !== options.expectedViewKey
  ) {
    return {
      status: "failed",
      message: "Active Nimi account changed during history load.",
    };
  }
  if (
    initialActiveViewKey !== null &&
    getActiveAccountViewKey() !== initialActiveViewKey
  ) {
    return {
      status: "failed",
      message: "Active Nimi account changed during history load.",
    };
  }

  return result;
}
