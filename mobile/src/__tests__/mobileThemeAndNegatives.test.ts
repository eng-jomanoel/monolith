import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ALLOWED_HEX_TOKENS = new Set([
  "#000000",
  "#0c0d10",
  "#14161a",
  "#262a30",
  "#e6e8eb",
  "#9aa0a6",
  "#6b8afd",
  "#4f9d69",
  "#c99a2e",
  "#c94a4a",
]);

const SOLARIZED_HEXES = [
  "#002b36",
  "#073642",
  "#586e75",
  "#657b83",
  "#839496",
  "#93a1a1",
  "#eee8d5",
  "#fdf6e3",
  "#b58900",
  "#cb4b16",
  "#dc322f",
  "#d33682",
  "#6c71c4",
  "#268bd2",
  "#2aa198",
  "#859900",
];

const TEXT_EXTENSIONS = new Set([
  ".ts",
  ".js",
  ".css",
  ".html",
  ".json",
  ".java",
  ".xml",
  ".gradle",
]);

const currentDir = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(currentDir, "../..");
const themeCssPath = join(mobileRoot, "src/styles/theme.css");
const indexHtmlPath = join(mobileRoot, "index.html");
const mainActivityPath = join(
  mobileRoot,
  "android/app/src/main/java/br/ufpi/monolith/a36/MainActivity.java",
);

const hasMobileUi =
  existsSync(themeCssPath) &&
  existsSync(indexHtmlPath) &&
  existsSync(mainActivityPath);

function collectFiles(dir: string, skipDirs: Set<string> = new Set()): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (skipDirs.has(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...collectFiles(full, skipDirs));
    } else if (TEXT_EXTENSIONS.has(extname(entry).toLowerCase())) {
      results.push(full);
    }
  }
  return results;
}

describe.skipIf(!hasMobileUi)("mobile theme, hard negatives, and Android allowlist", () => {
  it("theme.css strictly uses only the 10 locked monochrome dark hex tokens", () => {
    const css = readFileSync(themeCssPath, "utf8");
    expect(css.toLowerCase()).not.toContain("solarized");

    const hexMatches = css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
    expect(hexMatches.length).toBeGreaterThan(0);

    const disallowed = Array.from(
      new Set(
        hexMatches
          .map((h) => h.toLowerCase())
          .filter((h) => !ALLOWED_HEX_TOKENS.has(h)),
      ),
    );
    expect(disallowed).toEqual([]);

    for (const sol of SOLARIZED_HEXES) {
      expect(css.toLowerCase()).not.toContain(sol);
    }
  });

  it("has zero forbidden frameworks, external CDNs, or banned terms", () => {
    const pkgPath = join(mobileRoot, "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const allDeps = Object.keys({
      ...(pkg.dependencies ?? {}),
      ...(pkg.devDependencies ?? {}),
    });
    for (const forbiddenPkg of ["react", "react-dom", "next", "vue", "svelte"]) {
      expect(allDeps).not.toContain(forbiddenPkg);
    }

    const scanFiles = [
      indexHtmlPath,
      pkgPath,
      ...collectFiles(join(mobileRoot, "src"), new Set(["__tests__"])),
      ...collectFiles(join(mobileRoot, "android/app/src")),
    ].filter((filePath) => existsSync(filePath));

    const forbiddenTerms: Array<{ label: string; pattern: RegExp }> = [
      { label: "a12", pattern: /\ba12\b/i },
      { label: "galaxy a12", pattern: /\bgalaxy\s+a12\b/i },
      { label: "cnc", pattern: /\bcnc\b/i },
      { label: "streak", pattern: /\bstreaks?\b/i },
      { label: "leaderboard", pattern: /\bleaderboards?\b/i },
      { label: "gamification", pattern: /\bgamification\b/i },
      { label: "xp points", pattern: /\bxp\s+points?\b/i },
      { label: "guilt", pattern: /\bguilt\b/i },
      { label: "shame", pattern: /\bshame\b/i },
      { label: "lazy", pattern: /\blazy\b/i },
      { label: "solarized", pattern: /\bsolarized\b/i },
    ];

    const cdnPattern =
      /https?:\/\/(?:cdn\.|cdnjs\.|unpkg\.com|cdn\.jsdelivr\.net|fonts\.googleapis\.com|fonts\.gstatic\.com|ajax\.googleapis\.com)/i;
    const externalTagPattern =
      /<(?:script|link)[^>]+(?:src|href)\s*=\s*["']https?:\/\//i;
    const frameworkImportPattern =
      /\bfrom\s+["'](?:react|react-dom|next|vue|svelte)(?:\/[^"']*)?["']/i;

    const violations: string[] = [];
    for (const filePath of scanFiles) {
      const content = readFileSync(filePath, "utf8");
      const rel = filePath.replace(mobileRoot, "mobile").replaceAll("\\", "/");

      for (const { label, pattern } of forbiddenTerms) {
        if (pattern.test(content)) {
          violations.push(`${rel}: forbidden term '${label}'`);
        }
      }
      if (cdnPattern.test(content) || externalTagPattern.test(content)) {
        violations.push(`${rel}: external CDN or remote asset URL`);
      }
      if (frameworkImportPattern.test(content)) {
        violations.push(`${rel}: forbidden UI framework import`);
      }
      for (const sol of SOLARIZED_HEXES) {
        if (content.toLowerCase().includes(sol)) {
          violations.push(`${rel}: solarized hex '${sol}'`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("MainActivity.java exposes unblocked dialer, SMS, alarms, and video recorder intents", () => {
    const java = readFileSync(mainActivityPath, "utf8");
    expect(java).toContain("ACTION_DIAL");
    expect(java).toMatch(/smsto:|ACTION_SENDTO/);
    expect(java).toContain("ACTION_SHOW_ALARMS");
    expect(java).toContain("ACTION_VIDEO_CAPTURE");
  });

  it("MainActivity.java serves bundled web assets via WebViewAssetLoader instead of file://", () => {
    const java = readFileSync(mainActivityPath, "utf8");
    expect(java).toContain("WebViewAssetLoader");
    expect(java).toContain("https://appassets.androidplatform.net/assets/www/index.html");
    expect(java).not.toContain("file:///android_asset/");
  });
});
