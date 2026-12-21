import type {
  LanSyncStatePayload,
  LocalBypassAuditEntry,
  PairingConfig,
  TimelapseSessionRecord,
} from "../types";

const KEY_PAIRING = "monolith_a36_pairing_config";
const KEY_CACHED_STATE = "monolith_a36_cached_sync_state";
const KEY_BYPASS_AUDIT = "monolith_a36_bypass_audit";
const KEY_TIMELAPSE_SESSIONS = "monolith_a36_timelapse_sessions";

export class MobileLocalStore {
  private readonly storage: Storage;

  constructor(storage: Storage = window.localStorage) {
    this.storage = storage;
  }

  private readJson<T>(key: string): T | null {
    try {
      const raw = this.storage.getItem(key);
      if (!raw) return null;
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  private writeJson(key: string, value: unknown): void {
    this.storage.setItem(key, JSON.stringify(value));
  }

  getPairingConfig(): PairingConfig | null {
    const data = this.readJson<Partial<PairingConfig>>(KEY_PAIRING);
    if (
      !data ||
      typeof data.host !== "string" ||
      typeof data.port !== "number" ||
      typeof data.pairing_token !== "string"
    ) {
      return null;
    }
    return {
      host: data.host,
      port: data.port,
      pairing_token: data.pairing_token,
      device_name:
        typeof data.device_name === "string" && data.device_name.trim()
          ? data.device_name.trim()
          : "Samsung Galaxy A36",
    };
  }

  savePairingConfig(config: PairingConfig): void {
    this.writeJson(KEY_PAIRING, config);
  }

  clearPairingConfig(): void {
    this.storage.removeItem(KEY_PAIRING);
  }

  getCachedState(): LanSyncStatePayload | null {
    const data = this.readJson<LanSyncStatePayload>(KEY_CACHED_STATE);
    if (
      !data ||
      typeof data.date !== "string" ||
      typeof data.deadline_time !== "string"
    ) {
      return null;
    }
    return data;
  }

  saveCachedState(state: LanSyncStatePayload): void {
    this.writeJson(KEY_CACHED_STATE, state);
  }

  getBypassAudit(): LocalBypassAuditEntry[] {
    const data = this.readJson<LocalBypassAuditEntry[]>(KEY_BYPASS_AUDIT);
    return Array.isArray(data) ? data : [];
  }

  appendBypassAudit(entry: LocalBypassAuditEntry): void {
    const current = this.getBypassAudit();
    current.push(entry);
    this.writeJson(KEY_BYPASS_AUDIT, current);
  }

  getBypassDateForToday(today: string): string | null {
    const entries = this.getBypassAudit();
    return entries.some((entry) => entry.date === today) ? today : null;
  }

  getTimelapseSessions(): TimelapseSessionRecord[] {
    const data = this.readJson<TimelapseSessionRecord[]>(KEY_TIMELAPSE_SESSIONS);
    return Array.isArray(data) ? data : [];
  }

  appendTimelapseSession(record: TimelapseSessionRecord): void {
    const current = this.getTimelapseSessions();
    current.unshift(record);
    this.writeJson(KEY_TIMELAPSE_SESSIONS, current.slice(0, 50));
  }
}
