import { createSignal } from "solid-js";
import { setNimiCoachOpenFlag } from "./keyboard-guard";
import type {
  NimiCoachTab,
  NimiSessionViewState,
  ParsedCoachDrill,
  TypingWeaknessSummary,
} from "./types";

const [coachDrawerOpen, setCoachDrawerOpenSignal] = createSignal(false);
const [coachActiveTab, setCoachActiveTab] =
  createSignal<NimiCoachTab>("weakness");
const [lastWeaknessSummary, setLastWeaknessSummary] =
  createSignal<TypingWeaknessSummary | null>(null);
const [lastGeneratedDrill, setLastGeneratedDrill] =
  createSignal<ParsedCoachDrill | null>(null);
const [lastTestIsLocalPb, setLastTestIsLocalPb] = createSignal(false);
const [nimiSession, setNimiSession] = createSignal<NimiSessionViewState>({
  shellReady: false,
  connected: false,
  viewKey: null,
  displayName: null,
  coachSlot: null,
  pendingGuestImport: false,
});

export function isCoachDrawerOpen(): boolean {
  return coachDrawerOpen();
}

export function openCoachDrawer(tab?: NimiCoachTab): void {
  if (tab) setCoachActiveTab(tab);
  setNimiCoachOpenFlag(true);
  setCoachDrawerOpenSignal(true);
}

export function closeCoachDrawer(): void {
  setNimiCoachOpenFlag(false);
  setCoachDrawerOpenSignal(false);
}

export function toggleCoachDrawer(tab?: NimiCoachTab): void {
  if (coachDrawerOpen()) {
    closeCoachDrawer();
  } else {
    openCoachDrawer(tab);
  }
}

export {
  coachActiveTab,
  setCoachActiveTab,
  lastWeaknessSummary,
  setLastWeaknessSummary,
  lastGeneratedDrill,
  setLastGeneratedDrill,
  lastTestIsLocalPb,
  setLastTestIsLocalPb,
  nimiSession,
  setNimiSession,
};
