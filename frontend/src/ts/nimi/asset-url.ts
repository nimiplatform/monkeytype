declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- global interface augmentation
  interface ImportMetaEnv {
    readonly VITE_NIMI_MODE?: string;
  }
}

export function isNimiRuntimeBuild(): boolean {
  if (
    typeof globalThis !== "undefined" &&
    Boolean(
      (globalThis as { __NIMI_APP_SHELL_BOOTSTRAP__?: unknown })
        .__NIMI_APP_SHELL_BOOTSTRAP__,
    )
  ) {
    return true;
  }
  if (
    typeof document !== "undefined" &&
    document.querySelector("nimi-shell")?.tagName.toUpperCase() === "NIMI-SHELL"
  ) {
    return true;
  }
  return import.meta.env?.VITE_NIMI_MODE === "1";
}

/**
 * Resolves static public asset URLs cleanly across Vite dev (`/`),
 * Nimi Desktop managed-web (`./`), and Hosted Web (`/`).
 */
export function resolveAssetUrl(assetPath: string): string {
  if (/^(?:https?:|data:|blob:|nimi-app-asset:)/i.test(assetPath)) {
    return assetPath;
  }
  const normalized = assetPath.replace(/^(?:\.\.\/|\.\/|\/)+/, "");
  const base = import.meta.env?.BASE_URL ?? "./";
  if (base === "./" || base === "." || base === "") {
    return `./${normalized}`;
  }
  return `${base.replace(/\/+$/, "")}/${normalized}`;
}
