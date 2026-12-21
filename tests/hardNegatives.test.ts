import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");
const PACKAGE_JSON_PATH = path.join(ROOT, "package.json");
const CARGO_TOML_PATH = path.join(ROOT, "src-tauri", "Cargo.toml");
const INDEX_HTML_PATH = path.join(ROOT, "index.html");
const TAURI_CONF_PATH = path.join(ROOT, "src-tauri", "tauri.conf.json");
const SRC_DIR = path.join(ROOT, "src");
const RUST_SRC_DIR = path.join(ROOT, "src-tauri", "src");

const FORBIDDEN_NPM_DEPS = ["react", "react-dom", "next", "vue", "svelte", "rusqlite"];

const FORBIDDEN_TERM_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "streak", regex: /\bstreaks?\b/i },
  { label: "leaderboard", regex: /\bleaderboards?\b/i },
  { label: "gamification", regex: /\bgamification\b|\bgamified\b/i },
  { label: "xp points", regex: /\bxp\s+points?\b/i },
  { label: "achievement/earned badge", regex: /\b(?:achievement|earned?|unlock(?:ed)?)\s+badges?\b/i },
  { label: "cnc", regex: /\bcnc\b/i },
  { label: "a12", regex: /\ba12\b/i },
  { label: "galaxy a12", regex: /\bgalaxy\s+a12\b/i },
  { label: "paper notebook", regex: /\bpaper\s+notebook\b/i },
  { label: "physical agenda", regex: /\bphysical\s+agenda\b/i },
  { label: "paper agenda", regex: /\bpaper\s+agenda\b/i },
  { label: "notebook metaphor", regex: /\bnotebook\s+metaphor\b/i },
  { label: "guilt", regex: /\bguilt\b/i },
  { label: "shame", regex: /\bshame\b/i },
  { label: "lazy", regex: /\blazy\b/i },
  { label: "windows 11", regex: /\bwindows\s*11\b/i },
  { label: "win11", regex: /\bwin11\b/i },
  { label: "DWMWA_SYSTEMBACKDROP_TYPE", regex: /\bDWMWA_SYSTEMBACKDROP_TYPE\b/i },
  { label: "backdrop mica", regex: /backdrop.*mica/i },
];

function collectFiles(dir: string, predicate: (filePath: string) => boolean): string[] {
  if (!fs.existsSync(dir)) {
    return [];
  }
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(fullPath, predicate));
    } else if (entry.isFile() && predicate(fullPath)) {
      results.push(fullPath);
    }
  }
  return results;
}

describe("Hard negative constraints", () => {
  it("package.json contains zero forbidden framework or database dependencies", () => {
    const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, "utf8")) as Record<
      string,
      Record<string, string> | undefined
    >;
    const allDeps = new Set([
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}),
      ...Object.keys(pkg.optionalDependencies ?? {}),
    ]);

    const found = FORBIDDEN_NPM_DEPS.filter((dep) => allDeps.has(dep));
    expect(found, `Forbidden dependencies found in package.json: ${found.join(", ")}`).toEqual([]);
  });

  it("src-tauri/Cargo.toml contains zero rusqlite dependency", () => {
    if (!fs.existsSync(CARGO_TOML_PATH)) {
      return;
    }
    const cargoToml = fs.readFileSync(CARGO_TOML_PATH, "utf8");
    expect(cargoToml).not.toMatch(/^\s*rusqlite\s*=/m);
  });

  it("index.html contains zero external CDN script or link URLs", () => {
    const html = fs.readFileSync(INDEX_HTML_PATH, "utf8");
    expect(html, "External <script src=http...> is forbidden").not.toMatch(
      /<script\b[^>]*\bsrc\s*=\s*["']https?:\/\//i,
    );
    expect(html, "External <link href=http...> is forbidden").not.toMatch(
      /<link\b[^>]*\bhref\s*=\s*["']https?:\/\//i,
    );
  });

  it("src-tauri/tauri.conf.json preserves strict offline CSP", () => {
    const conf = JSON.parse(fs.readFileSync(TAURI_CONF_PATH, "utf8")) as {
      app?: { security?: { csp?: string | null } };
    };
    const csp = conf.app?.security?.csp ?? "";
    expect(csp, "CSP must be configured").toBeTruthy();
    expect(csp).toContain("default-src 'self'");
    expect(csp).not.toMatch(/unsafe-eval/i);
    expect(csp).not.toMatch(/https?:\/\//i);
  });

  it("code and UI copy contain zero forbidden terms", () => {
    const filesToScan = [
      INDEX_HTML_PATH,
      ...collectFiles(
        SRC_DIR,
        (filePath) => !filePath.endsWith(".test.ts") && /\.(?:ts|js|css|html|json|svg)$/i.test(filePath),
      ),
      ...collectFiles(RUST_SRC_DIR, (filePath) => filePath.endsWith(".rs")),
    ];

    const violations: string[] = [];
    for (const filePath of filesToScan) {
      const content = fs.readFileSync(filePath, "utf8");
      const relPath = path.relative(ROOT, filePath);
      for (const { label, regex } of FORBIDDEN_TERM_PATTERNS) {
        const match = content.match(regex);
        if (match) {
          violations.push(`${relPath}: matched forbidden term "${label}" (${match[0]})`);
        }
      }
    }

    expect(violations, violations.join("\n")).toEqual([]);
  });
});
