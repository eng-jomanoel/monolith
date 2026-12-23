import {
  A36_REQUIRED_ALLOWLIST,
  ALLOWED_IMAGE_MIMES,
  DEFAULT_DEADLINE_TIME,
  DEFAULT_SOFT_WARNING_TIME,
  EMERGENCY_BYPASS_PHRASE,
  LAN_ATTACHMENT_MAX_BYTES,
  type LanSyncStatePayload,
  type MobileLockEvaluation,
  type SessionStatus,
} from "../types";

const HHMM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;
const HOST_REGEX = /^[a-zA-Z0-9.-]+$/;

function normalizeHHMM(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  const trimmed = value.trim();
  return HHMM_REGEX.test(trimmed) ? trimmed : fallback;
}

// Validate both network replies and persisted snapshots before replacing
// the last usable deadline or using an exemption.
export function isSyncState(value: unknown): value is LanSyncStatePayload {
  if (!value || typeof value !== "object") return false;
  const s = value as Partial<LanSyncStatePayload>;
  return typeof s.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s.date)
    && typeof s.course === "string"
    && ["FULL", "FLOOR", "RE_ENTRY"].includes(s.mode ?? "")
    && ["PENDING", "IN_PROGRESS", "DONE", "SKIPPED"].includes(s.status ?? "")
    && typeof s.deadline_time === "string" && HHMM_REGEX.test(s.deadline_time)
    && typeof s.soft_warning_time === "string" && HHMM_REGEX.test(s.soft_warning_time)
    && typeof s.lock_active === "boolean"
    && (s.lock_exemption === undefined || ["OFF_DAY", "BYPASSED", "DISABLED"].includes(s.lock_exemption))
    && Array.isArray(s.allowlist) && s.allowlist.every(item => typeof item === "string")
    && typeof s.device_target === "string" && typeof s.offline_fallback_policy === "string"
    && typeof s.synced_at === "string" && Number.isFinite(Date.parse(s.synced_at));
}

export function sanitizeAllowlist(raw?: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  for (const required of A36_REQUIRED_ALLOWLIST) {
    if (!seen.has(required)) {
      seen.add(required);
      result.push(required);
    }
  }

  if (raw) {
    for (const entry of raw) {
      if (typeof entry !== "string") continue;
      const trimmed = entry.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      result.push(trimmed);
    }
  }

  return result;
}

export function evaluateEffectiveLockState(
  cachedState: LanSyncStatePayload | null,
  nowDate: string,
  nowHHMM: string,
  isOnline: boolean,
  localBypassDate: string | null
): MobileLockEvaluation {
  const deadlineTime = normalizeHHMM(
    cachedState?.deadline_time,
    DEFAULT_DEADLINE_TIME
  );
  const softWarningTime = normalizeHHMM(
    cachedState?.soft_warning_time,
    DEFAULT_SOFT_WARNING_TIME
  );
  const allowlist = sanitizeAllowlist(cachedState?.allowlist);
  const safeNowHHMM = normalizeHHMM(nowHHMM, "00:00");
  const bypassActiveToday = localBypassDate === nowDate;

  const rolloverReset = cachedState !== null && cachedState.date !== nowDate;
  const isSameDay = cachedState !== null && cachedState.date === nowDate;

  const effectiveStatus: SessionStatus = isSameDay
    ? cachedState.status
    : "PENDING";

  if (isSameDay && effectiveStatus === "DONE") {
    return {
      locked: false,
      soft_warning: false,
      reason: "SESSION_DONE",
      effective_status: effectiveStatus,
      effective_date: nowDate,
      deadline_time: deadlineTime,
      soft_warning_time: softWarningTime,
      allowlist,
      is_online: isOnline,
      rollover_reset: false,
    };
  }

  if (bypassActiveToday) {
    return {
      locked: false,
      soft_warning: false,
      reason: "LOCAL_BYPASS",
      effective_status: effectiveStatus,
      effective_date: nowDate,
      deadline_time: deadlineTime,
      soft_warning_time: softWarningTime,
      allowlist,
      is_online: isOnline,
      rollover_reset: rolloverReset,
    };
  }

  if (isSameDay && cachedState.lock_active === true) {
    return {
      locked: true,
      soft_warning: false,
      reason: "DESKTOP_LOCK_ACTIVE",
      effective_status: effectiveStatus,
      effective_date: nowDate,
      deadline_time: deadlineTime,
      soft_warning_time: softWarningTime,
      allowlist,
      is_online: isOnline,
      rollover_reset: false,
    };
  }

  if (isSameDay && (cachedState.lock_exemption || effectiveStatus === "SKIPPED")) {
    return {
      locked: false, soft_warning: false, reason: "DESKTOP_EXEMPT",
      effective_status: effectiveStatus, effective_date: nowDate,
      deadline_time: deadlineTime, soft_warning_time: softWarningTime,
      allowlist, is_online: isOnline, rollover_reset: false,
    };
  }

  // A dated desktop exemption expires at midnight. Re-evaluate the local
  // calendar even when Wi-Fi is unavailable, after honoring same-day sync.
  const weekday = new Date(nowDate + "T00:00:00Z").getUTCDay();
  if (nowDate < "2027-01-04" || (nowDate <= "2027-03-08" && (weekday === 0 || weekday === 6))) {
    return {
      locked: false, soft_warning: false, reason: "SCHEDULED_REST",
      effective_status: effectiveStatus, effective_date: nowDate,
      deadline_time: deadlineTime, soft_warning_time: softWarningTime,
      allowlist, is_online: isOnline, rollover_reset: rolloverReset,
    };
  }

  if (safeNowHHMM >= deadlineTime) {
    return {
      locked: true,
      soft_warning: false,
      reason: "OFFLINE_DEADLINE_ENFORCED",
      effective_status: effectiveStatus,
      effective_date: nowDate,
      deadline_time: deadlineTime,
      soft_warning_time: softWarningTime,
      allowlist,
      is_online: isOnline,
      rollover_reset: rolloverReset,
    };
  }

  if (safeNowHHMM >= softWarningTime && effectiveStatus === "PENDING") {
    return {
      locked: false,
      soft_warning: true,
      reason: "SOFT_WARNING",
      effective_status: effectiveStatus,
      effective_date: nowDate,
      deadline_time: deadlineTime,
      soft_warning_time: softWarningTime,
      allowlist,
      is_online: isOnline,
      rollover_reset: rolloverReset,
    };
  }

  return {
    locked: false,
    soft_warning: false,
    reason: "UNLOCKED",
    effective_status: effectiveStatus,
    effective_date: nowDate,
    deadline_time: deadlineTime,
    soft_warning_time: softWarningTime,
    allowlist,
    is_online: isOnline,
    rollover_reset: rolloverReset,
  };
}

export function validateBypassPhrase(input: string): {
  valid: boolean;
  charCount: number;
  error?: string;
} {
  const trimmed = input.trim();
  const charCount = trimmed.length;

  if (charCount < 30) {
    return {
      valid: false,
      charCount,
      error: "Confirmation phrase must be at least 30 characters.",
    };
  }

  if (trimmed !== EMERGENCY_BYPASS_PHRASE) {
    return {
      valid: false,
      charCount,
      error: "Phrase does not match the required confirmation text.",
    };
  }

  return { valid: true, charCount };
}

export function validateAttachmentCandidate(
  filename: string,
  mimeType: string,
  sizeBytes: number
): { valid: boolean; error?: string } {
  const cleanName = filename.trim();
  if (!cleanName) {
    return { valid: false, error: "Filename is required." };
  }
  if (
    cleanName.includes("..") ||
    cleanName.includes("/") ||
    cleanName.includes("\\") ||
    cleanName.includes("\0")
  ) {
    return { valid: false, error: "Invalid filename path characters." };
  }

  const normalizedMime = mimeType.trim().toLowerCase();
  const isAllowedMime = (ALLOWED_IMAGE_MIMES as readonly string[]).includes(
    normalizedMime
  );
  if (!isAllowedMime) {
    return {
      valid: false,
      error: "Only image/png, image/jpeg, and image/webp are supported.",
    };
  }

  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return { valid: false, error: "Image file appears to be empty." };
  }

  if (sizeBytes > LAN_ATTACHMENT_MAX_BYTES) {
    return {
      valid: false,
      error: "Image exceeds the 10 MB LAN attachment limit.",
    };
  }

  return { valid: true };
}

export function isValidHostPort(host: string, port: number): boolean {
  const trimmed = host.trim();
  if (!trimmed) return false;
  if (
    trimmed.includes("://") ||
    trimmed.includes("/") ||
    trimmed.includes("?") ||
    trimmed.includes("#") ||
    /\s/.test(trimmed)
  ) {
    return false;
  }

  const isBracketedIpv6 =
    trimmed.startsWith("[") &&
    trimmed.endsWith("]") &&
    trimmed.length > 2 &&
    /^[0-9a-fA-F:]+$/.test(trimmed.slice(1, -1));

  if (!isBracketedIpv6 && !HOST_REGEX.test(trimmed)) {
    return false;
  }

  if (trimmed.startsWith(".") || trimmed.endsWith(".") || trimmed.includes("..")) {
    return false;
  }

  return Number.isInteger(port) && port >= 1 && port <= 65535;
}
