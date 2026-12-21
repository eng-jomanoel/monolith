import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { IPC_COMMANDS } from "../src/types/contract";

const ROOT = path.resolve(import.meta.dirname, "..");
const CONTRACT_MD_PATH = path.join(ROOT, "docs", "PHASE1_CONTRACT.md");
const COMMANDS_RS_PATH = path.join(ROOT, "src-tauri", "src", "commands.rs");
const LIB_RS_PATH = path.join(ROOT, "src-tauri", "src", "lib.rs");
const IPC_TS_PATH = path.join(ROOT, "src", "api", "ipc.ts");

function parseContractIpcCommands(markdown: string): string[] {
  const sectionMatch = markdown.match(
    /##\s+7\.\s+Exact IPC Contract[\s\S]*?(?=\n###\s+|\n##\s+|$)/,
  );
  if (!sectionMatch) {
    throw new Error("Could not locate '## 7. Exact IPC Contract' in docs/PHASE1_CONTRACT.md");
  }
  const commands: string[] = [];
  const rowRegex = /^\|\s*\d+\s*\|\s*`([a-z0-9_]+)`\s*\|/gm;
  for (const match of sectionMatch[0].matchAll(rowRegex)) {
    commands.push(match[1]);
  }
  return commands;
}

function parseRustTauriCommands(rustSource: string): string[] {
  const commandRegex =
    /#\[tauri::command(?:\([^)]*\))?\](?:\s*(?:#\[[^\]]*\]|\/\/[^\n]*|\/\*[\s\S]*?\*\/))*\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([a-zA-Z0-9_]+)/g;
  const commands: string[] = [];
  for (const match of rustSource.matchAll(commandRegex)) {
    commands.push(match[1]);
  }
  return commands;
}

function parseGenerateHandlerCommands(libSource: string): string[] {
  const handlerMatch = libSource.match(/tauri::generate_handler!\s*\[([\s\S]*?)\]/);
  if (!handlerMatch) {
    return [];
  }
  const withoutComments = handlerMatch[1]
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  return withoutComments
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => {
      const parts = entry.split("::");
      return parts[parts.length - 1];
    });
}

const contractCommands = parseContractIpcCommands(fs.readFileSync(CONTRACT_MD_PATH, "utf8"));
const hasCommandsRs = fs.existsSync(COMMANDS_RS_PATH);
const hasIpcTs = fs.existsSync(IPC_TS_PATH);

describe("IPC contract definition parity", () => {
  it("defines exactly 17 unique IPC commands matching docs/PHASE1_CONTRACT.md", () => {
    const tsValues = Object.values(IPC_COMMANDS);
    expect(contractCommands).toHaveLength(17);
    expect(tsValues).toHaveLength(17);
    expect(new Set(contractCommands).size).toBe(17);
    expect(new Set(tsValues).size).toBe(17);
    expect(tsValues).toEqual(contractCommands);
  });
});

describe.skipIf(!hasCommandsRs)("Rust backend IPC parity (src-tauri/src/commands.rs)", () => {
  it("implements all 17 contract commands with #[tauri::command]", () => {
    const commandsRs = fs.readFileSync(COMMANDS_RS_PATH, "utf8");
    const implemented = parseRustTauriCommands(commandsRs);
    const implementedSet = new Set(implemented);

    const missing = contractCommands.filter((cmd) => !implementedSet.has(cmd));
    expect(missing, `Missing #[tauri::command] implementations: ${missing.join(", ")}`).toEqual(
      [],
    );
  });

  it("registers all 17 contract commands in tauri::generate_handler![] in lib.rs", () => {
    expect(fs.existsSync(LIB_RS_PATH), "src-tauri/src/lib.rs must exist").toBe(true);
    const libRs = fs.readFileSync(LIB_RS_PATH, "utf8");
    const registered = parseGenerateHandlerCommands(libRs);
    const registeredSet = new Set(registered);

    const missing = contractCommands.filter((cmd) => !registeredSet.has(cmd));
    expect(
      missing,
      `Missing commands in tauri::generate_handler![]: ${missing.join(", ")}`,
    ).toEqual([]);

    const extra = registered.filter((cmd) => !contractCommands.includes(cmd));
    expect(
      extra,
      `Unexpected commands in tauri::generate_handler![]: ${extra.join(", ")}`,
    ).toEqual([]);

    expect(registered).toHaveLength(17);
  });
});

describe.skipIf(!hasIpcTs)("Frontend IPC wrapper parity (src/api/ipc.ts)", () => {
  it("references every IPC_COMMANDS.<key> entry in src/api/ipc.ts", () => {
    const ipcTs = fs.readFileSync(IPC_TS_PATH, "utf8");
    const keys = Object.keys(IPC_COMMANDS) as Array<keyof typeof IPC_COMMANDS>;
    expect(keys).toHaveLength(17);

    const missing = keys.filter((key) => !new RegExp(`\\bIPC_COMMANDS\\.${key}\\b`).test(ipcTs));
    expect(
      missing,
      `Missing IPC_COMMANDS references in src/api/ipc.ts: ${missing.join(", ")}`,
    ).toEqual([]);
  });
});
