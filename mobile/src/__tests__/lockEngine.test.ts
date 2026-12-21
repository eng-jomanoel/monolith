import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

interface LanSyncStatePayload {
  date: string;
  course: string;
  mode: "FULL" | "FLOOR" | "RE_ENTRY";
  status: "PENDING" | "IN_PROGRESS" | "DONE" | "SKIPPED";
  deadline_time: string;
  soft_warning_time: string;
  lock_active: boolean;
  allowlist: string[];
  device_target: string;
  offline_fallback_policy: string;
  synced_at: string;
}

type MobileLockReason =
  | "SESSION_DONE"
  | "LOCAL_BYPASS"
  | "DESKTOP_LOCK_ACTIVE"
  | "OFFLINE_DEADLINE_ENFORCED"
  | "SOFT_WARNING"
  | "UNLOCKED";

interface MobileLockEvaluation {
  locked: boolean;
  soft_warning: boolean;
  reason: MobileLockReason;
  effective_status: string;
  effective_date: string;
  deadline_time: string;
  soft_warning_time: string;
  allowlist: string[];
  [key: string]: unknown;
}

interface LockEngineModule {
  sanitizeAllowlist: (raw?: readonly string[]) => string[];
  evaluateEffectiveLockState: (
    cachedState: LanSyncStatePayload | null,
    nowDate: string,
    nowHHMM: string,
    isOnline: boolean,
    localBypassDate: string | null,
  ) => MobileLockEvaluation;
  validateBypassPhrase: (input: string) => {
    valid: boolean;
    charCount: number;
    error?: string;
  };
  validateAttachmentCandidate: (
    filename: string,
    mimeType: string,
    sizeBytes: number,
  ) => { valid: boolean; error?: string };
  isValidHostPort: (host: string, port: number) => boolean;
}

interface TypesModule {
  EMERGENCY_BYPASS_PHRASE: string;
  A36_REQUIRED_ALLOWLIST: readonly string[];
  LAN_ATTACHMENT_MAX_BYTES: number;
  ALLOWED_IMAGE_MIMES: readonly string[];
}

const currentDir = dirname(fileURLToPath(import.meta.url));
const lockEngineFile = resolve(currentDir, "../state/lockEngine.ts");
const typesFile = resolve(currentDir, "../types.ts");
const hasLockEngine = existsSync(lockEngineFile) && existsSync(typesFile);

const lockEngineSpecifier = "../state/lockEngine";
const typesSpecifier = "../types";

const lockEngineMod: LockEngineModule | null = hasLockEngine
  ? ((await import(/* @vite-ignore */ lockEngineSpecifier)) as LockEngineModule)
  : null;
const typesMod: TypesModule | null = hasLockEngine
  ? ((await import(/* @vite-ignore */ typesSpecifier)) as TypesModule)
  : null;

function makeState(
  overrides: Partial<LanSyncStatePayload> = {},
): LanSyncStatePayload {
  return {
    date: "2026-12-21",
    course: "MEC_SOL_II",
    mode: "FULL",
    status: "PENDING",
    deadline_time: "20:00",
    soft_warning_time: "19:00",
    lock_active: false,
    allowlist: ["emergency_calls", "phone_sms", "alarms", "camera_timelapse"],
    device_target: "Samsung Galaxy A36",
    offline_fallback_policy: "ENFORCE_LAST_SYNCED_DEADLINE",
    synced_at: "2026-12-21T12:00:00Z",
    ...overrides,
  };
}

describe.skipIf(!hasLockEngine)("lockEngine", () => {
  it("enforces DESKTOP_LOCK_ACTIVE when lock_active is true on same day", () => {
    const result = lockEngineMod!.evaluateEffectiveLockState(
      makeState({ lock_active: true, status: "IN_PROGRESS" }),
      "2026-12-21",
      "14:30",
      true,
      null,
    );
    expect(result.locked).toBe(true);
    expect(result.reason).toBe("DESKTOP_LOCK_ACTIVE");
  });

  it("unlocks with SESSION_DONE for same-day DONE status", () => {
    const result = lockEngineMod!.evaluateEffectiveLockState(
      makeState({ status: "DONE", lock_active: true }),
      "2026-12-21",
      "21:00",
      false,
      null,
    );
    expect(result.locked).toBe(false);
    expect(result.reason).toBe("SESSION_DONE");
  });

  it("unlocks with LOCAL_BYPASS when localBypassDate matches today", () => {
    const result = lockEngineMod!.evaluateEffectiveLockState(
      makeState({ status: "PENDING", lock_active: true }),
      "2026-12-21",
      "20:30",
      false,
      "2026-12-21",
    );
    expect(result.locked).toBe(false);
    expect(result.reason).toBe("LOCAL_BYPASS");
  });

  it("enforces OFFLINE_DEADLINE_ENFORCED when offline past deadline", () => {
    const result = lockEngineMod!.evaluateEffectiveLockState(
      makeState({ status: "PENDING", lock_active: false, deadline_time: "20:00" }),
      "2026-12-21",
      "20:05",
      false,
      null,
    );
    expect(result.locked).toBe(true);
    expect(result.reason).toBe("OFFLINE_DEADLINE_ENFORCED");
  });

  it("enforces zero-debt rollover across midnight and ignores prior-day DONE and bypass", () => {
    const priorDayDone = makeState({
      date: "2026-12-21",
      status: "DONE",
      deadline_time: "20:00",
      soft_warning_time: "19:00",
      lock_active: false,
    });

    const morningNextDay = lockEngineMod!.evaluateEffectiveLockState(
      priorDayDone,
      "2026-12-22",
      "10:00",
      false,
      "2026-12-21",
    );
    expect(morningNextDay.locked).toBe(false);
    expect(morningNextDay.reason).toBe("UNLOCKED");
    expect(morningNextDay.effective_status ?? morningNextDay.status).toBe("PENDING");

    const nightNextDay = lockEngineMod!.evaluateEffectiveLockState(
      priorDayDone,
      "2026-12-22",
      "20:01",
      false,
      "2026-12-21",
    );
    expect(nightNextDay.locked).toBe(true);
    expect(nightNextDay.reason).toBe("OFFLINE_DEADLINE_ENFORCED");
    expect(nightNextDay.effective_status ?? nightNextDay.status).toBe("PENDING");
  });

  it("reports SOFT_WARNING at 19:00 when PENDING", () => {
    const result = lockEngineMod!.evaluateEffectiveLockState(
      makeState({ status: "PENDING", soft_warning_time: "19:00", deadline_time: "20:00" }),
      "2026-12-21",
      "19:00",
      true,
      null,
    );
    expect(result.locked).toBe(false);
    expect(result.soft_warning).toBe(true);
    expect(result.reason).toBe("SOFT_WARNING");
  });

  it("enforces fallback 20:00 deadline and 19:00 soft warning when cachedState is null", () => {
    const warning = lockEngineMod!.evaluateEffectiveLockState(
      null,
      "2026-12-21",
      "19:00",
      false,
      null,
    );
    expect(warning.locked).toBe(false);
    expect(warning.soft_warning).toBe(true);
    expect(warning.reason).toBe("SOFT_WARNING");

    const locked = lockEngineMod!.evaluateEffectiveLockState(
      null,
      "2026-12-21",
      "20:00",
      false,
      null,
    );
    expect(locked.locked).toBe(true);
    expect(locked.reason).toBe("OFFLINE_DEADLINE_ENFORCED");
  });

  it("sanitizeAllowlist always preserves the 4 mandatory Galaxy A36 entries", () => {
    const sanitized = lockEngineMod!.sanitizeAllowlist(["camera_timelapse"]);
    for (const required of [
      "emergency_calls",
      "phone_sms",
      "alarms",
      "camera_timelapse",
    ]) {
      expect(sanitized).toContain(required);
    }
    expect(new Set(sanitized).size).toBe(sanitized.length);

    const fromEmpty = lockEngineMod!.sanitizeAllowlist(undefined);
    for (const required of [
      "emergency_calls",
      "phone_sms",
      "alarms",
      "camera_timelapse",
    ]) {
      expect(fromEmpty).toContain(required);
    }
  });

  it("validateBypassPhrase enforces exact EMERGENCY_BYPASS_PHRASE and min 30 chars", () => {
    const shortInput = lockEngineMod!.validateBypassPhrase("too short");
    expect(shortInput.valid).toBe(false);
    expect(shortInput.charCount).toBe("too short".length);

    const wrongLong = "this is definitely more than thirty characters long but wrong";
    const wrongResult = lockEngineMod!.validateBypassPhrase(wrongLong);
    expect(wrongResult.valid).toBe(false);
    expect(wrongResult.charCount).toBe(wrongLong.length);

    const exact = typesMod!.EMERGENCY_BYPASS_PHRASE;
    const validResult = lockEngineMod!.validateBypassPhrase(exact);
    expect(validResult.valid).toBe(true);
    expect(validResult.charCount).toBe(exact.length);
  });

  it("validateAttachmentCandidate validates mime, size <= 10 MiB, and path traversal", () => {
    const maxBytes = 10 * 1024 * 1024;
    expect(typesMod!.LAN_ATTACHMENT_MAX_BYTES).toBe(maxBytes);

    expect(
      lockEngineMod!.validateAttachmentCandidate("fbd.png", "image/png", 1024).valid,
    ).toBe(true);
    expect(
      lockEngineMod!.validateAttachmentCandidate("notes.jpg", "image/jpeg", maxBytes)
        .valid,
    ).toBe(true);
    expect(
      lockEngineMod!.validateAttachmentCandidate("sketch.webp", "image/webp", 4096)
        .valid,
    ).toBe(true);

    expect(
      lockEngineMod!.validateAttachmentCandidate("anim.gif", "image/gif", 1024).valid,
    ).toBe(false);
    expect(
      lockEngineMod!.validateAttachmentCandidate("vec.svg", "image/svg+xml", 1024)
        .valid,
    ).toBe(false);
    expect(
      lockEngineMod!.validateAttachmentCandidate(
        "huge.png",
        "image/png",
        maxBytes + 1,
      ).valid,
    ).toBe(false);
    expect(
      lockEngineMod!.validateAttachmentCandidate(
        "../escape.png",
        "image/png",
        1024,
      ).valid,
    ).toBe(false);
  });

  it("isValidHostPort validates host and TCP port bounds", () => {
    expect(lockEngineMod!.isValidHostPort("192.168.1.10", 47360)).toBe(true);
    expect(lockEngineMod!.isValidHostPort("", 47360)).toBe(false);
    expect(lockEngineMod!.isValidHostPort("   ", 47360)).toBe(false);
    expect(lockEngineMod!.isValidHostPort("192.168.1.10", 0)).toBe(false);
    expect(lockEngineMod!.isValidHostPort("192.168.1.10", 70000)).toBe(false);
  });
});
