import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");
const SRC_DIR = path.join(ROOT, "src");
const THEME_CSS_PATH = path.join(SRC_DIR, "styles", "theme.css");

const REQUIRED_MONOCHROME_TOKENS = [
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
] as const;

const BANNED_SOLARIZED_HEXES = [
  "#002b36",
  "#073642",
  "#586e75",
  "#657b83",
  "#839496",
  "#93a1a1",
  "#268bd2",
  "#2aa198",
  "#859900",
  "#b58900",
  "#cb4b16",
  "#dc322f",
  "#0a222b",
  "#0d3d4a",
  "#14505e",
  "#002129",
  "#001f27",
  "#001a21",
  "#04323e",
  "#061419",
  "#041d20",
  "#08394f",
  "#0d4b67",
] as const;

function collectSrcFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) {
    return [];
  }
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSrcFiles(fullPath));
    } else if (
      entry.isFile() &&
      !entry.name.endsWith(".test.ts") &&
      /\.(?:ts|js|css|html|json|svg)$/i.test(entry.name)
    ) {
      files.push(fullPath);
    }
  }
  return files;
}

describe("Monochrome dark theme contract (Phase 2)", () => {
  it("defines all 10 locked monochrome tokens in src/styles/theme.css", () => {
    expect(fs.existsSync(THEME_CSS_PATH), "src/styles/theme.css must exist").toBe(true);
    const themeCss = fs.readFileSync(THEME_CSS_PATH, "utf8").toLowerCase();
    const missing = REQUIRED_MONOCHROME_TOKENS.filter((hex) => !themeCss.includes(hex));
    expect(
      missing,
      `Missing required monochrome tokens in src/styles/theme.css: ${missing.join(", ")}`,
    ).toEqual([]);
  });

  it("removes all 23 banned Solarized hex codes and the word 'solarized' from src/**", () => {
    const files = collectSrcFiles(SRC_DIR);
    const violations: string[] = [];

    for (const filePath of files) {
      const content = fs.readFileSync(filePath, "utf8");
      const lower = content.toLowerCase();
      const relPath = path.relative(ROOT, filePath);

      for (const hex of BANNED_SOLARIZED_HEXES) {
        if (lower.includes(hex)) {
          violations.push(`${relPath}: banned Solarized hex ${hex}`);
        }
      }

      if (/\bsolarized\b/i.test(content)) {
        violations.push(`${relPath}: banned word "solarized"`);
      }
    }

    expect(violations, violations.join("\n")).toEqual([]);
  });
});
