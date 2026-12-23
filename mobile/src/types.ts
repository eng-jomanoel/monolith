export const EMERGENCY_BYPASS_PHRASE =
  "I confirm emergency blocker bypass for today's study session" as const;

export const A36_REQUIRED_ALLOWLIST = [
  "emergency_calls",
  "phone_sms",
  "alarms",
  "camera_timelapse",
] as const;

export const LAN_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;

export const ALLOWED_IMAGE_MIMES = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

export const DEFAULT_DEVICE_NAME = "Samsung Galaxy A36";
export const DEFAULT_DEADLINE_TIME = "20:00";
export const DEFAULT_SOFT_WARNING_TIME = "19:00";
export const DEFAULT_LAN_PORT = 47360;

export type SessionStatus = "PENDING" | "IN_PROGRESS" | "DONE" | "SKIPPED";
export type SessionMode = "FULL" | "FLOOR" | "RE_ENTRY";
export type OrientationLockMode = "portrait" | "landscape" | "unlocked";

export interface PairingConfig {
  host: string;
  port: number;
  pairing_token: string;
  device_name: string;
}

export interface LanSyncStatePayload {
  date: string;
  course: string;
  mode: SessionMode;
  status: SessionStatus;
  deadline_time: string;
  soft_warning_time: string;
  lock_active: boolean;
  lock_exemption?: "OFF_DAY" | "BYPASSED" | "DISABLED";
  allowlist: string[];
  device_target: string;
  offline_fallback_policy: string;
  synced_at: string;
}

export type MobileLockReason =
  | "DESKTOP_LOCK_ACTIVE"
  | "OFFLINE_DEADLINE_ENFORCED"
  | "SOFT_WARNING"
  | "SESSION_DONE"
  | "SCHEDULED_REST"
  | "DESKTOP_EXEMPT"
  | "LOCAL_BYPASS"
  | "UNLOCKED";

export interface MobileLockEvaluation {
  locked: boolean;
  soft_warning: boolean;
  reason: MobileLockReason;
  effective_status: SessionStatus;
  effective_date: string;
  deadline_time: string;
  soft_warning_time: string;
  allowlist: string[];
  is_online: boolean;
  rollover_reset: boolean;
}

export interface LocalBypassAuditEntry {
  date: string;
  confirmation_phrase: string;
  reason: string;
  created_at: string;
}

export interface TimelapseSessionRecord {
  id: string;
  date: string;
  started_at: string;
  ended_at: string | null;
  duration_seconds: number;
  orientation: OrientationLockMode;
  keep_screen_on: boolean;
  notes: string;
}

export interface LanInboxItem {
  id: number;
  date: string;
  filename: string;
  stored_path: string;
  mime_type: string;
  size_bytes: number;
  source_device: string;
  received_at: string;
}

export interface UploadAttachmentResult {
  ok: boolean;
  inbox_item: LanInboxItem;
  session_date: string;
  total_attachments: number;
}

export interface HeartbeatResult {
  ok: boolean;
  last_heartbeat_at: string;
  device_name: string;
  server_time: string;
}

export interface HttpResponseLike {
  ok: boolean;
  status: number;
  body: string;
  error?: string;
}

export type HttpTransport = (
  method: "GET" | "POST",
  url: string,
  headers: Record<string, string>,
  body?: string
) => Promise<HttpResponseLike>;

export interface MonolithAndroidBridge {
  httpRequestAsync(id: string, method: string, url: string, headersJson: string, body: string): void;
  httpRequest(
    method: string,
    url: string,
    headersJson: string,
    body: string
  ): string;
  openDialer(): void;
  openSms(): void;
  openAlarms(): void;
  openVideoRecorder(): void;
  setKeepScreenOn(enabled: boolean): void;
  setOrientationLock(mode: string): void;
}

declare global {
  interface Window {
    MonolithAndroid?: MonolithAndroidBridge;
    monolithHttpResult?: (id: string, response: string) => void;
  }
}
