import {
  defineConfig,
  loadEnv,
  UserConfig,
  BuildEnvironmentOptions,
  PluginOption,
  CSSOptions,
} from "vite";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nimiAppVitePlugin } from "@nimiplatform/app-tools/vite";
import injectHTML from "vite-plugin-html-inject";
import childProcess from "child_process";
import autoprefixer from "autoprefixer";
import { Fonts } from "./src/ts/constants/fonts";
import { fontawesomeSubset } from "./vite-plugins/fontawesome-subset";
import { fontPreview } from "./vite-plugins/font-preview";
import { envConfig } from "./vite-plugins/env-config";
import { languageHashes } from "./vite-plugins/language-hashes";
import { minifyJson } from "./vite-plugins/minify-json";
import { nimiLanguageBudgetPlugin } from "./vite-plugins/nimi-language-budget";
import { versionFile } from "./vite-plugins/version-file";
import { oxlintChecker } from "./vite-plugins/oxlint-checker";
import { injectPreload } from "./vite-plugins/inject-preload";
import Inspect from "vite-plugin-inspect";
import { ViteMinifyPlugin } from "vite-plugin-minify";
import { KnownFontName } from "@monkeytype/schemas/fonts";
import solidPlugin from "vite-plugin-solid";
import devtools from "solid-devtools/vite";
import tailwindcss from "@tailwindcss/vite";
import { workspacePackagesAlias } from "./vite-plugins/workspace-packages";

const frontendDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(frontendDir, "..");

function readRootPackageVersion(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(path.join(repoRoot, "package.json"), "utf8"),
    ) as { version?: unknown };
    return typeof pkg.version === "string" && pkg.version.trim().length > 0
      ? pkg.version.trim()
      : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function getFontsConfig(): string {
  return `\n${Object.keys(Fonts)
    .sort()
    .map((name: string) => {
      const config = Fonts[name as KnownFontName];
      if (config.systemFont === true) return "";
      return `"${name.replaceAll("_", " ")}": (
        "src": "${config.fileName}",
        "weight": ${config.weight ?? 400},
        ),`;
    })
    .join("\n")}\n`;
}

function pad(
  numbers: number[],
  maxLength: number,
  fillString: string,
): string[] {
  return numbers.map((number) =>
    number.toString().padStart(maxLength, fillString),
  );
}

function getClientVersion(isDevelopment: boolean): string {
  if (isDevelopment) {
    return "DEVELOPMENT_CLIENT";
  }
  const date = new Date();
  const versionPrefix = pad(
    [date.getFullYear(), date.getMonth() + 1, date.getDate()],
    2,
    "0",
  ).join(".");
  const versionSuffix = pad([date.getHours(), date.getMinutes()], 2, "0").join(
    ".",
  );
  const version = [versionPrefix, versionSuffix].join("_");

  try {
    const commitHash = childProcess
      .execSync("git rev-parse --short HEAD")
      .toString();

    return `${version}_${commitHash}`.replace(/\n/g, "");
  } catch (e) {
    return `${version}_unknown-hash`;
  }
}

/** Enable for font awesome v6 */
/*
function sassList(values) {
  return values.map((it) => `"${it}"`).join(",");
}
*/

function getPlugins({
  isDevelopment,
  isWebCarrier,
  env,
}: {
  isDevelopment: boolean;
  isWebCarrier: boolean;
  env: Record<string, string>;
}): PluginOption[] {
  const clientVersion = getClientVersion(isDevelopment);

  const plugins: PluginOption[] = [
    nimiAppVitePlugin({
      root: repoRoot,
      ...(isWebCarrier ? { env: { NIMI_APP_CARRIER: "web" } } : {}),
    }),
    envConfig({ isDevelopment, clientVersion, env }),
    languageHashes({ skip: isDevelopment }),
    injectHTML() as PluginOption,
    tailwindcss(),

    solidPlugin(),
    devtools({
      autoname: true,
    }),
  ];

  const devPlugins: PluginOption[] = [
    oxlintChecker({
      debounceDelay: 125,
      typeAware: true,
      overlay: false,
    }),
    Inspect(),
  ];

  const prodPlugins: PluginOption[] = [
    fontPreview(),
    fontawesomeSubset(),
    versionFile({ clientVersion }),
    ViteMinifyPlugin(),
    injectPreload(),
    minifyJson(),
    nimiLanguageBudgetPlugin(),
  ];

  return [...plugins, ...(isDevelopment ? devPlugins : prodPlugins)].filter(
    (it) => it !== null,
  );
}

function getBuildOptions({
  enableSourceMaps,
  outDir,
  isWebRelease,
  releaseVersion,
}: {
  enableSourceMaps: boolean;
  outDir: string;
  isWebRelease: boolean;
  releaseVersion: string;
}): BuildEnvironmentOptions {
  const releasePrefix = isWebRelease ? `_releases/${releaseVersion}/` : "";
  return {
    sourcemap: enableSourceMaps,
    emptyOutDir: true,
    outDir,
    assetsInlineLimit: 0, //dont inline small files as data
    rolldownOptions: {
      input: isWebRelease
        ? {
            monkeytype: path.resolve(frontendDir, "src/index.html"),
          }
        : {
            monkeytype: path.resolve(frontendDir, "src/index.html"),
            privacy: path.resolve(frontendDir, "src/privacy-policy.html"),
            security: path.resolve(frontendDir, "src/security-policy.html"),
            terms: path.resolve(frontendDir, "src/terms-of-service.html"),
          },
      output: {
        assetFileNames: (assetInfo) => {
          let extType = (assetInfo.names[0] as string).split(".").at(1);

          if (extType === undefined) {
            throw new Error(
              `Could not determine asset type for asset: ${assetInfo.names[0]}`,
            );
          }

          if (/png|jpe?g|svg|gif|tiff|bmp|ico/i.test(extType)) {
            extType = "images";
          }
          if (
            /\.(woff|woff2|eot|ttf|otf)$/.test(assetInfo.names[0] as string)
          ) {
            return `${releasePrefix}webfonts/[name]-[hash].${extType}`;
          }
          // oxlint-disable-next-line no-deprecated
          if (assetInfo.name === "misc.css") {
            return `${releasePrefix}${extType}/vendor.[hash][extname]`;
          }

          return `${releasePrefix}${extType}/[name].[hash][extname]`;
        },
        chunkFileNames: `${releasePrefix}js/[name].[hash].js`,
        entryFileNames: `${releasePrefix}js/[name].[hash].js`,
        codeSplitting: {
          groups: [
            {
              name: "vendor-sentry",
              test: /node_modules\/@sentry\//,
            },
            {
              name: "vendor-firebase",
              test: /node_modules\/@firebase\//,
            },
            {
              name: "vendor-tanstack",
              test: /node_modules\/@tanstack\//,
            },
            {
              name: "monkeytype-packages",
              test: /monkeytype\/packages\//,
            },
            {
              name: "vendor-chart",
              test: /node_modules\/chart/,
            },
            {
              name: "monkeytype-utils",
              test: /src\/ts\/utils\//,
            },
            {
              name: "vendor",
              test: /node_modules\//,
            },
          ],
        },
      },
    },
  };
}

function getCssOptions({
  isDevelopment,
}: {
  isDevelopment: boolean;
}): CSSOptions {
  return {
    devSourcemap: true,
    postcss: {
      plugins: [autoprefixer({})],
    },
    preprocessorOptions: {
      scss: {
        additionalData(source: string, fp: string) {
          if (isDevelopment || fp.endsWith("index.scss")) {
            /** Enable for font awesome v6 */
            /*
                const fontawesomeClasses = getFontawesomeConfig();

                //inject variables into sass context
                $fontawesomeBrands: ${sassList(
                  fontawesomeClasses.brands
                )};             
                $fontawesomeSolid: ${sassList(fontawesomeClasses.solid)};
              */

            const bypassFonts = isDevelopment
              ? `
                $fontAwesomeOverride:"@fortawesome/fontawesome-free/webfonts";
                $previewFontsPath:"webfonts";`
              : "";
            const fonts = `
              ${bypassFonts}
              $fonts: (${getFontsConfig()});
              `;
            return `
              //inject variables into sass context
              ${fonts}
            
              ${source}`;
          } else {
            return source;
          }
        },
      },
    },
  };
}

export default defineConfig(({ mode }): UserConfig => {
  const env = loadEnv(mode, frontendDir, "");
  const isWebRelease = mode === "web-release";
  const isWebCarrier =
    mode === "web" ||
    isWebRelease ||
    process.env["NIMI_APP_CARRIER"] === "web";
  const isDevelopment = mode === "development" || mode === "test";
  const outDir = path.resolve(frontendDir, isWebCarrier ? "dist-web" : "dist");
  const envWebVersion = process.env["NIMI_WEB_VERSION"]?.trim() ?? "";
  const releaseVersion =
    envWebVersion.length > 0 ? envWebVersion : readRootPackageVersion();

  return {
    base: isDevelopment || isWebCarrier ? "/" : "./",
    plugins: getPlugins({ isDevelopment, isWebCarrier, env }),
    build: getBuildOptions({
      enableSourceMaps: false,
      outDir,
      isWebRelease,
      releaseVersion,
    }),
    css: getCssOptions({ isDevelopment }),
    define: {
      "import.meta.env.VITE_NIMI_MODE": JSON.stringify("1"),
    },
    server: {
      open: false,
      port: 4416,
      host: "127.0.0.1",
    },
    resolve: {
      alias: [
        ...workspacePackagesAlias,
        {
          find: /\/constants\/firebase-config$/,
          replacement: path.resolve(
            frontendDir,
            "src/ts/constants/firebase-config-example.ts",
          ),
        },
      ],
    },
    clearScreen: false,
    root: path.resolve(frontendDir, "src"),
    publicDir: path.resolve(frontendDir, "static"),
    optimizeDeps: {
      exclude: ["@fortawesome/fontawesome-free"],
    },
  };
});
