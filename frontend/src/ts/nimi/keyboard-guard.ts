let coachDrawerOpenFlag = false;

export function setNimiCoachOpenFlag(open: boolean): void {
  coachDrawerOpenFlag = open;
}

export function isNimiCoachOpen(): boolean {
  return coachDrawerOpenFlag;
}

function isNimiOrEditableNode(node: EventTarget | null): boolean {
  if (!node || typeof node !== "object") return false;
  const el = node as Partial<HTMLElement>;
  const id = typeof el.id === "string" ? el.id : "";
  // Monkeytype's own hidden typing textarea MUST stay allowed when the drawer is closed.
  if (id === "wordsInput") return false;

  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    tag === "NIMI-SHELL" ||
    tag === "NIMI-MODEL-PILL"
  ) {
    return true;
  }
  if (el.isContentEditable === true) {
    return true;
  }
  if (typeof el.getAttribute === "function") {
    if (el.getAttribute("data-nimi-coach-root") === "true") {
      return true;
    }
    const role = el.getAttribute("role");
    if (role === "textbox" || role === "combobox" || role === "dialog") {
      return true;
    }
  }
  return false;
}

export function isNimiShellFocused(): boolean {
  if (typeof document === "undefined") return false;
  const active = document.activeElement;
  if (!active) return false;
  const tag = active.tagName?.toUpperCase();
  return tag === "NIMI-SHELL" || tag === "NIMI-MODEL-PILL";
}

/**
 * Guards Monkeytype's global keydown listeners (autofocusWords, quickRestart,
 * commandline) so they NEVER intercept typing inside the Nimi AI Coach drawer,
 * `<nimi-shell>` / Nimi Center shadow DOM, or any non-wordsInput editable field.
 */
export function shouldIgnoreGlobalTypingKey(event?: KeyboardEvent): boolean {
  if (coachDrawerOpenFlag) {
    return true;
  }
  if (isNimiShellFocused()) {
    return true;
  }
  if (!event) {
    return false;
  }
  if (isNimiOrEditableNode(event.target)) {
    return true;
  }
  if (typeof document !== "undefined" && isNimiOrEditableNode(document.activeElement)) {
    return true;
  }
  if (typeof event.composedPath === "function") {
    for (const node of event.composedPath()) {
      if (isNimiOrEditableNode(node)) {
        return true;
      }
    }
  }
  return false;
}
