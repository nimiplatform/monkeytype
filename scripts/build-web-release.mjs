import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { packHostedWeb } from "@nimiplatform/app-tools/web/release";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const frontendDir = path.join(repoRoot, "frontend");
const outDir = path.join(frontendDir, "dist-web");

const archiveEnv = process.env.NIMI_WEB_ARCHIVE?.trim() || "";
const archivePath = archiveEnv ? path.resolve(repoRoot, archiveEnv) : "";

const requireFromFrontend = createRequire(path.join(frontendDir, "package.json"));
const vitePkgPath = requireFromFrontend.resolve("vite/package.json");
const vitePkg = JSON.parse(readFileSync(vitePkgPath, "utf8"));
const viteBinRel =
  typeof vitePkg.bin === "string" ? vitePkg.bin : vitePkg.bin?.vite;
if (!viteBinRel) {
  throw new Error("Unable to resolve Vite CLI entry from vite/package.json.");
}
const viteEntry = path.resolve(path.dirname(vitePkgPath), viteBinRel);

// Defer archive packing until after Vite closeBundle hooks (wordlist budget
// trimming, version.json emission) and Hosted Web SPA hygiene cleanup finish.
const buildEnv = {
  ...process.env,
  NODE_ENV: "production",
  NIMI_APP_CARRIER: "web",
};
delete buildEnv.NIMI_WEB_ARCHIVE;

const buildResult = spawnSync(
  process.execPath,
  [viteEntry, "build", "--mode", "web-release"],
  {
    cwd: frontendDir,
    env: buildEnv,
    stdio: "inherit",
  },
);

if (buildResult.error) {
  throw buildResult.error;
}
if (buildResult.status !== 0) {
  process.exit(buildResult.status ?? 1);
}

// Ensure no upstream service-worker or multi-page HTML files remain in the SPA bundle.
const excludedEntries = [
  "404.html",
  "sw.js",
  "service-worker.js",
  "manifest.json",
  ".well-known",
  "email-handler.html",
  "privacy-policy.html",
  "security-policy.html",
  "terms-of-service.html",
];
for (const rel of excludedEntries) {
  const fullPath = path.join(outDir, rel);
  if (existsSync(fullPath)) {
    rmSync(fullPath, { recursive: true, force: true });
  }
}

for (const requiredRel of [
  "index.html",
  "nimi-web-bundle.json",
  "languages/english.json",
  "quotes/english.json",
  "themes",
]) {
  if (!existsSync(path.join(outDir, requiredRel))) {
    throw new Error(
      `Hosted Web release build missing required asset "${requiredRel}" in ${outDir}`,
    );
  }
}

if (archivePath) {
  await packHostedWeb(outDir, archivePath, { root: repoRoot });
}
