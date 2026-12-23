import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const frontendDir = path.resolve(import.meta.dirname, "../..");

describe("Nimi build privacy-policy hygiene", () => {
  it("excludes stale upstream legal HTML entrypoints from frontend/vite.config.ts", () => {
    const viteConfig = readFileSync(
      path.join(frontendDir, "vite.config.ts"),
      "utf8",
    );
    expect(viteConfig).not.toContain("src/privacy-policy.html");
    expect(viteConfig).not.toContain("src/security-policy.html");
    expect(viteConfig).not.toContain("src/terms-of-service.html");
  });

  it("routes Footer legal links away from local static legal HTML files in Nimi builds", () => {
    const footerSource = readFileSync(
      path.join(
        frontendDir,
        "src/ts/components/layout/footer/Footer.tsx",
      ),
      "utf8",
    );
    expect(footerSource).toContain("isNimiRuntimeBuild()");
    expect(footerSource).toContain(
      'import.meta.env.MODE === "web-release" || isNimiRuntimeBuild()',
    );
  });

  it("never leaves stale upstream privacy-policy.html in built frontend/dist or frontend/dist-web", () => {
    for (const outDir of ["dist", "dist-web"]) {
      const dir = path.join(frontendDir, outDir);
      if (!existsSync(dir)) continue;
      for (const staleFile of [
        "privacy-policy.html",
        "security-policy.html",
        "terms-of-service.html",
      ]) {
        expect(
          existsSync(path.join(dir, staleFile)),
          `Stale upstream legal page ${outDir}/${staleFile} must not be shipped`,
        ).toBe(false);
      }
    }
  });
});
