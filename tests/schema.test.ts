import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_WEEKLY_SCHEDULE,
  MODE_MINUTES,
  TERM_WINDOW,
  type ScheduleEntry,
} from "../src/types/contract";

const ROOT = path.resolve(import.meta.dirname, "..");
const SESSIONS_SQL_PATH = path.join(ROOT, "src-tauri", "migrations", "001_init_sessions.sql");
const SETTINGS_SQL_PATH = path.join(ROOT, "src-tauri", "migrations", "002_settings.sql");
const AI_CONFIG_SQL_PATH = path.join(
  ROOT,
  "src-tauri",
  "migrations",
  "003_ai_provider_config.sql",
);
const SYNC_SQL_PATH = path.join(ROOT, "src-tauri", "migrations", "004_sync_blocker.sql");
const CONTRACT_TS_PATH = path.join(ROOT, "src", "types", "contract.ts");
const PHASE1_CONTRACT_MD_PATH = path.join(ROOT, "docs", "PHASE1_CONTRACT.md");
const PHASE2_CONTRACT_MD_PATH = path.join(ROOT, "docs", "PHASE2_CONTRACT.md");
const PHASE3_CONTRACT_MD_PATH = path.join(ROOT, "docs", "PHASE3_CONTRACT.md");

interface ColumnDef {
  name: string;
  type: string;
  primaryKey: boolean;
  notNull: boolean;
  defaultValue: string | null;
}

function splitTopLevelSqlCommas(body: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inSingleQuote = false;
  let parenDepth = 0;

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === "'") {
      current += ch;
      if (inSingleQuote && body[i + 1] === "'") {
        current += body[i + 1];
        i += 1;
      } else {
        inSingleQuote = !inSingleQuote;
      }
      continue;
    }
    if (!inSingleQuote) {
      if (ch === "(") {
        parenDepth += 1;
      } else if (ch === ")" && parenDepth > 0) {
        parenDepth -= 1;
      } else if (ch === "," && parenDepth === 0) {
        parts.push(current);
        current = "";
        continue;
      }
    }
    current += ch;
  }
  if (current.trim().length > 0) {
    parts.push(current);
  }
  return parts;
}

function parseTableColumns(sql: string, tableName: string): ColumnDef[] {
  const re = new RegExp(
    `CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+${tableName}\\s*\\(([\\s\\S]*?)\\)\\s*;`,
    "i",
  );
  const match = sql.match(re);
  if (!match) {
    throw new Error(`Could not find CREATE TABLE IF NOT EXISTS ${tableName}`);
  }

  return splitTopLevelSqlCommas(match[1])
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("--"))
    .map((line) => {
      const tokens = line.match(/^(\w+)\s+(\w+)([\s\S]*)$/);
      if (!tokens) {
        throw new Error(`Could not parse column definition: ${line}`);
      }
      const [, name, type, rest] = tokens;
      const defaultMatch = rest.match(/DEFAULT\s+('(?:''|[^'])*'|\d+)/i);
      return {
        name,
        type: type.toUpperCase(),
        primaryKey: /\bPRIMARY\s+KEY\b/i.test(rest),
        notNull: /\bNOT\s+NULL\b/i.test(rest),
        defaultValue: defaultMatch ? defaultMatch[1] : null,
      };
    });
}

function parseWeeklyScheduleSeeds(sql: string): ScheduleEntry[] {
  const insertMatch = sql.match(
    /INSERT\s+OR\s+IGNORE\s+INTO\s+weekly_schedule\s*\([^)]*\)\s*VALUES\s*([\s\S]*?);/i,
  );
  if (!insertMatch) {
    throw new Error("Could not find INSERT OR IGNORE INTO weekly_schedule VALUES");
  }

  const rowRegex = /\(\s*(\d+)\s*,\s*'((?:''|[^'])*)'\s*,\s*'((?:''|[^'])*)'\s*\)/g;
  const rows: ScheduleEntry[] = [];
  for (const m of insertMatch[1].matchAll(rowRegex)) {
    rows.push({
      weekday: Number(m[1]),
      course_code: m[2].replaceAll("''", "'"),
      course_label: m[3].replaceAll("''", "'"),
    });
  }
  return rows;
}

function parseUnionLiterals(source: string, typeName: string): string[] {
  const re = new RegExp(`export\\s+type\\s+${typeName}\\s*=\\s*([^;]+);`);
  const match = source.match(re);
  if (!match) {
    throw new Error(`Could not find union type ${typeName}`);
  }
  return [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

function parseInterfaceFields(source: string, interfaceName: string): string[] {
  const re = new RegExp(`export\\s+interface\\s+${interfaceName}\\s*\\{([\\s\\S]*?)\\}`);
  const match = source.match(re);
  if (!match) {
    throw new Error(`Could not find interface ${interfaceName}`);
  }
  return [...match[1].matchAll(/^\s*(\w+)\s*:/gm)].map((m) => m[1]);
}

describe("001_init_sessions.sql schema", () => {
  const sql = fs.readFileSync(SESSIONS_SQL_PATH, "utf8");
  const columns = parseTableColumns(sql, "sessions");
  const columnMap = new Map(columns.map((c) => [c.name, c]));

  const expectedColumns: Array<{
    name: string;
    type: string;
    primaryKey?: boolean;
    notNull?: boolean;
    defaultValue?: string | null;
  }> = [
    { name: "date", type: "TEXT", primaryKey: true, defaultValue: null },
    { name: "course", type: "TEXT", notNull: true, defaultValue: null },
    { name: "mode", type: "TEXT", notNull: true, defaultValue: null },
    { name: "status", type: "TEXT", notNull: true, defaultValue: null },
    { name: "target_minutes", type: "INTEGER", notNull: true, defaultValue: null },
    { name: "actual_minutes", type: "INTEGER", defaultValue: "0" },
    { name: "report_syntax", type: "TEXT", defaultValue: "'typst'" },
    { name: "report_text", type: "TEXT", defaultValue: "''" },
    { name: "attached_images", type: "TEXT", defaultValue: "'[]'" },
    { name: "next_problem_pointer", type: "TEXT", defaultValue: "''" },
    { name: "ai_verdict", type: "TEXT", defaultValue: "'NOT_RUN'" },
    { name: "ai_feedback", type: "TEXT", defaultValue: "''" },
    { name: "deadline_triggered", type: "INTEGER", defaultValue: "0" },
    { name: "bypass_used", type: "INTEGER", defaultValue: "0" },
  ];

  it("defines the exact 14 required columns on sessions", () => {
    expect(columns.map((c) => c.name)).toEqual(expectedColumns.map((c) => c.name));
  });

  it("sets date TEXT PRIMARY KEY and exact types, NOT NULL constraints, and defaults", () => {
    for (const exp of expectedColumns) {
      const col = columnMap.get(exp.name);
      expect(col, `Missing column ${exp.name}`).toBeDefined();
      expect(col!.type, `Type mismatch for ${exp.name}`).toBe(exp.type);
      expect(col!.primaryKey, `PRIMARY KEY mismatch for ${exp.name}`).toBe(
        Boolean(exp.primaryKey),
      );
      expect(col!.notNull, `NOT NULL mismatch for ${exp.name}`).toBe(Boolean(exp.notNull));
      expect(col!.defaultValue, `DEFAULT mismatch for ${exp.name}`).toBe(
        exp.defaultValue ?? null,
      );
    }
  });
});

describe("002_settings.sql schema and seeds", () => {
  const sql = fs.readFileSync(SETTINGS_SQL_PATH, "utf8");

  it("defines weekly_schedule with weekday ISO check constraint (1..7)", () => {
    const columns = parseTableColumns(sql, "weekly_schedule");
    expect(columns.map((c) => c.name)).toEqual(["weekday", "course_code", "course_label"]);
    expect(columns[0].type).toBe("INTEGER");
    expect(columns[0].primaryKey).toBe(true);
    expect(columns[1].type).toBe("TEXT");
    expect(columns[1].notNull).toBe(true);
    expect(columns[2].type).toBe("TEXT");
    expect(columns[2].notNull).toBe(true);
    expect(sql).toMatch(/CHECK\s*\(\s*weekday\s*>=\s*1\s+AND\s+weekday\s*<=\s*7\s*\)/i);
  });

  it("seeds all 7 UFPI default weekdays", () => {
    const seeds = parseWeeklyScheduleSeeds(sql);
    expect(seeds).toHaveLength(7);
    expect(seeds.map((s) => [s.weekday, s.course_code])).toEqual([
      [1, "CEM/CT024"],
      [2, "CAD/CAREER"],
      [3, "CEM/CT031"],
      [4, "CEM/CT032"],
      [5, "MOCK"],
      [6, "BUFFER"],
      [7, "RESET"],
    ]);
  });
});

describe("003_ai_provider_config.sql schema and seed", () => {
  const sql = fs.readFileSync(AI_CONFIG_SQL_PATH, "utf8");
  const columns = parseTableColumns(sql, "ai_provider_config");
  const columnMap = new Map(columns.map((c) => [c.name, c]));

  const expectedColumns: Array<{
    name: string;
    type: string;
    primaryKey?: boolean;
    notNull?: boolean;
    defaultValue?: string | null;
  }> = [
    { name: "id", type: "INTEGER", primaryKey: true, defaultValue: null },
    { name: "provider_kind", type: "TEXT", notNull: true, defaultValue: "'ollama'" },
    {
      name: "endpoint_url",
      type: "TEXT",
      notNull: true,
      defaultValue: "'http://127.0.0.1:11434'",
    },
    {
      name: "model",
      type: "TEXT",
      notNull: true,
      defaultValue: "'qwen2.5:7b-instruct'",
    },
    { name: "timeout_ms", type: "INTEGER", notNull: true, defaultValue: "25000" },
    { name: "api_key", type: "TEXT", notNull: true, defaultValue: "''" },
    { name: "enabled", type: "INTEGER", notNull: true, defaultValue: "1" },
  ];

  it("defines exact ai_provider_config columns with CHECK (id = 1)", () => {
    expect(columns.map((c) => c.name)).toEqual(expectedColumns.map((c) => c.name));
    for (const exp of expectedColumns) {
      const col = columnMap.get(exp.name);
      expect(col, `Missing column ${exp.name}`).toBeDefined();
      expect(col!.type, `Type mismatch for ${exp.name}`).toBe(exp.type);
      expect(col!.primaryKey, `PRIMARY KEY mismatch for ${exp.name}`).toBe(
        Boolean(exp.primaryKey),
      );
      expect(col!.notNull, `NOT NULL mismatch for ${exp.name}`).toBe(Boolean(exp.notNull));
      expect(col!.defaultValue, `DEFAULT mismatch for ${exp.name}`).toBe(
        exp.defaultValue ?? null,
      );
    }
    expect(sql).toMatch(/CHECK\s*\(\s*id\s*=\s*1\s*\)/i);
  });

  it("seeds default row id = 1 idempotently with INSERT OR IGNORE", () => {
    expect(sql).toMatch(
      /INSERT\s+OR\s+IGNORE\s+INTO\s+ai_provider_config\s*\([\s\S]*?\)\s*VALUES\s*\(\s*1\s*,\s*'ollama'\s*,\s*'http:\/\/127\.0\.0\.1:11434'\s*,\s*'qwen2\.5:7b-instruct'\s*,\s*25000\s*,\s*''\s*,\s*1\s*\)\s*;/i,
    );
  });
});

describe.skipIf(!fs.existsSync(SYNC_SQL_PATH))("004_sync_blocker.sql schema and seeds", () => {
  it("defines blocker_config with CHECK (id = 1) and default row seed", () => {
    const sql = fs.readFileSync(SYNC_SQL_PATH, "utf8");
    const cols = parseTableColumns(sql, "blocker_config");
    expect(cols.map((c) => c.name)).toEqual([
      "id",
      "enabled",
      "dry_run",
      "soft_warning_time",
      "deadline_time",
      "blocked_processes",
      "allowed_processes",
      "hosts_block_enabled",
      "blocked_domains",
    ]);
    expect(cols[0].primaryKey).toBe(true);
    expect(sql).toMatch(/CHECK\s*\(\s*id\s*=\s*1\s*\)/i);
    expect(sql).toMatch(/INSERT\s+OR\s+IGNORE\s+INTO\s+blocker_config/i);
    expect(sql).toContain("'19:00'");
    expect(sql).toContain("'20:00'");
    expect(sql).toContain("Discord.exe");
    expect(sql).toContain("ufpi-study-tracker.exe");
  });

  it("defines blocker_bypass_audit columns", () => {
    const sql = fs.readFileSync(SYNC_SQL_PATH, "utf8");
    const cols = parseTableColumns(sql, "blocker_bypass_audit");
    expect(cols.map((c) => c.name)).toEqual([
      "id",
      "date",
      "confirmation_phrase",
      "reason",
      "created_at",
    ]);
  });

  it("defines lan_sync_config with CHECK (id = 1) and Galaxy A36 seed", () => {
    const sql = fs.readFileSync(SYNC_SQL_PATH, "utf8");
    const cols = parseTableColumns(sql, "lan_sync_config");
    expect(cols.map((c) => c.name)).toEqual([
      "id",
      "enabled",
      "bind_port",
      "pairing_token",
      "device_name",
      "last_heartbeat_at",
      "last_client_ip",
    ]);
    expect(cols[0].primaryKey).toBe(true);
    expect(sql).toMatch(/INSERT\s+OR\s+IGNORE\s+INTO\s+lan_sync_config/i);
    expect(sql).toContain("47360");
    expect(sql).toContain("'Samsung Galaxy A36'");
  });

  it("defines lan_sync_inbox columns", () => {
    const sql = fs.readFileSync(SYNC_SQL_PATH, "utf8");
    const cols = parseTableColumns(sql, "lan_sync_inbox");
    expect(cols.map((c) => c.name)).toEqual([
      "id",
      "date",
      "filename",
      "stored_path",
      "mime_type",
      "size_bytes",
      "source_device",
      "received_at",
    ]);
  });
});

describe("src/types/contract.ts parity with SQL migrations and contract doc", () => {
  const contractTs = fs.readFileSync(CONTRACT_TS_PATH, "utf8");
  const phase1ContractMd = fs.readFileSync(PHASE1_CONTRACT_MD_PATH, "utf8");
  const phase2ContractMd = fs.readFileSync(PHASE2_CONTRACT_MD_PATH, "utf8");
  const phase3ContractMd = fs.readFileSync(PHASE3_CONTRACT_MD_PATH, "utf8");
  const sessionsSql = fs.readFileSync(SESSIONS_SQL_PATH, "utf8");
  const settingsSql = fs.readFileSync(path.join(ROOT, "src-tauri/src/weekly_defaults.sql"), "utf8");

  it("matches exact canonical enum values", () => {
    expect(parseUnionLiterals(contractTs, "SessionStatus")).toEqual([
      "PENDING",
      "IN_PROGRESS",
      "DONE",
      "SKIPPED",
    ]);
    expect(parseUnionLiterals(contractTs, "SessionMode")).toEqual([
      "FULL",
      "FLOOR",
      "RE_ENTRY",
    ]);
    expect(parseUnionLiterals(contractTs, "ReportSyntax")).toEqual([
      "typst",
      "latex",
      "plain",
    ]);
    expect(parseUnionLiterals(contractTs, "AiVerdict")).toEqual([
      "NOT_RUN",
      "PASS",
      "RETRY",
      "UNAVAILABLE",
    ]);
    expect(parseUnionLiterals(contractTs, "AiProviderKind")).toEqual([
      "ollama",
      "openai_compatible",
      "deterministic_local",
    ]);
    expect(parseUnionLiterals(contractTs, "BlockerPhase")).toEqual([
      "IDLE",
      "SOFT_WARNING",
      "HARD_CUTOFF",
      "UNLOCKED_DONE",
      "BYPASSED",
      "OFF_DAY",
    ]);
    expect(phase2ContractMd).toContain('"NOT_RUN" | "PASS" | "RETRY" | "UNAVAILABLE"');
    expect(phase2ContractMd).toContain('"ollama" | "openai_compatible" | "deterministic_local"');
    expect(phase3ContractMd).toContain(
      '"IDLE" | "SOFT_WARNING" | "HARD_CUTOFF" | "UNLOCKED_DONE" | "BYPASSED" | "OFF_DAY"',
    );
  });

  it("matches MODE_MINUTES and TERM_WINDOW", () => {
    expect(MODE_MINUTES).toEqual({
      FULL: 90,
      FLOOR: 15,
      RE_ENTRY: 15,
    });
    expect(TERM_WINDOW).toEqual({
      start: "2027-01-04",
      end: "2027-03-08",
    });
    expect(phase1ContractMd).toContain(`\`${TERM_WINDOW.start}\``);
    expect(phase1ContractMd).toContain(`\`${TERM_WINDOW.end}\``);
  });

  it("matches DEFAULT_WEEKLY_SCHEDULE with current desktop seeds", () => {
    const seeds = parseWeeklyScheduleSeeds(settingsSql);
    expect([...DEFAULT_WEEKLY_SCHEDULE]).toEqual(seeds);
  });

  it("matches SessionRecord fields with sessions SQL columns", () => {
    const sqlColumns = parseTableColumns(sessionsSql, "sessions").map((c) => c.name);
    const tsFields = parseInterfaceFields(contractTs, "SessionRecord");
    expect(tsFields).toEqual(sqlColumns);
  });
});
