import { isSyncState, sanitizeAllowlist, validateAttachmentCandidate } from "../state/lockEngine";
import {
  DEFAULT_DEVICE_NAME,
  type HeartbeatResult,
  type HttpResponseLike,
  type HttpTransport,
  type LanSyncStatePayload,
  type PairingConfig,
  type UploadAttachmentResult,
} from "../types";

export class LanSyncError extends Error {
  readonly status: number;
  readonly code: "UNAUTHORIZED" | "HTTP_ERROR" | "NETWORK_ERROR";

  constructor(
    message: string,
    status: number,
    code: "UNAUTHORIZED" | "HTTP_ERROR" | "NETWORK_ERROR"
  ) {
    super(message);
    this.name = "LanSyncError";
    this.status = status;
    this.code = code;
  }
}

export interface UploadAttachmentInput {
  date?: string;
  filename: string;
  mime_type: string;
  data_base64: string;
  source_device?: string;
}

const pending = new Map<string, (raw: string) => void>();
let sequence = 0;

function nativeRequest(
  bridge: NonNullable<Window["MonolithAndroid"]>,
  method: string, url: string, headers: Record<string, string>, body: string, timeout: number
): Promise<string> {
  return new Promise((resolve, reject) => {
    const id = Date.now() + "-" + ++sequence;
    window.monolithHttpResult = (key, raw) => pending.get(key)?.(raw);
    const timer = window.setTimeout(() => {
      pending.delete(id);
      reject(new Error("Desktop request timed out."));
    }, timeout);
    pending.set(id, (raw) => {
      window.clearTimeout(timer);
      pending.delete(id);
      resolve(raw);
    });
    try {
      bridge.httpRequestAsync(id, method, url, JSON.stringify(headers), body);
    } catch (error) {
      window.clearTimeout(timer);
      pending.delete(id);
      reject(error);
    }
  });
}

function createDefaultTransport(): HttpTransport {
  return async (
    method: "GET" | "POST",
    url: string,
    headers: Record<string, string>,
    body?: string
  ): Promise<HttpResponseLike> => {
    const bridge =
      typeof window !== "undefined" ? window.MonolithAndroid : undefined;

    const timeout = url.endsWith("/sync/attachment") ? 35_000 : 9_000;
    if (bridge) {
      const raw = await nativeRequest(bridge, method, url, headers, body ?? "", timeout);
      try {
        const parsed = JSON.parse(raw) as Partial<HttpResponseLike>;
        return {
          ok: Boolean(parsed.ok),
          status: typeof parsed.status === "number" ? parsed.status : 0,
          body: typeof parsed.body === "string" ? parsed.body : "",
          error: typeof parsed.error === "string" ? parsed.error : undefined,
        };
      } catch {
        return {
          ok: false,
          status: 0,
          body: "",
          error: "Invalid response from native HTTP bridge.",
        };
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, {
        method, headers, signal: controller.signal,
        body: method === "POST" ? body : undefined,
      });
      return { ok: response.ok, status: response.status, body: await response.text() };
    } finally {
      clearTimeout(timer);
    }
  };
}

export class MonolithLanClient {
  private readonly config: PairingConfig;
  private readonly transport: HttpTransport;

  constructor(config: PairingConfig, transport?: HttpTransport) {
    this.config = config;
    this.transport = transport ?? createDefaultTransport();
  }

  private get baseUrl(): string {
    return `http://${this.config.host.trim()}:${this.config.port}`;
  }

  private buildHeaders(hasBody: boolean): Record<string, string> {
    const token = this.config.pairing_token.trim();
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      "X-Pairing-Token": token,
    };
    if (hasBody) {
      headers["Content-Type"] = "application/json";
    }
    return headers;
  }

  private async requestJson<T>(
    method: "GET" | "POST",
    path: string,
    payload?: unknown
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const body = payload !== undefined ? JSON.stringify(payload) : undefined;

    let res: HttpResponseLike;
    try {
      res = await this.transport(method, url, this.buildHeaders(body !== undefined), body);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Network request failed.";
      throw new LanSyncError(message, 0, "NETWORK_ERROR");
    }

    if (res.status === 401) {
      throw new LanSyncError(
        "Unauthorized: pairing token rejected by desktop.",
        401,
        "UNAUTHORIZED"
      );
    }

    if (!res.ok || res.status < 200 || res.status >= 300) {
      const detail = res.error || extractErrorMessage(res.body) || `HTTP ${res.status}`;
      throw new LanSyncError(
        detail,
        res.status,
        res.status === 0 ? "NETWORK_ERROR" : "HTTP_ERROR"
      );
    }

    try {
      return JSON.parse(res.body) as T;
    } catch {
      throw new LanSyncError(
        "Desktop returned invalid JSON response.",
        res.status,
        "HTTP_ERROR"
      );
    }
  }

  async sendHeartbeat(deviceName?: string): Promise<HeartbeatResult> {
    const name = deviceName?.trim() || this.config.device_name || DEFAULT_DEVICE_NAME;
    return this.requestJson<HeartbeatResult>("POST", "/sync/heartbeat", {
      device_name: name,
    });
  }

  async fetchState(): Promise<LanSyncStatePayload> {
    const state = await this.requestJson<LanSyncStatePayload>("GET", "/sync/state");
    if (!isSyncState(state)) {
      throw new LanSyncError("Invalid desktop study state.", 200, "HTTP_ERROR");
    }
    return {
      ...state,
      allowlist: sanitizeAllowlist(state.allowlist),
    };
  }

  async uploadAttachment(
    input: UploadAttachmentInput
  ): Promise<UploadAttachmentResult> {
    const cleanBase64 = input.data_base64.replace(/\s+/g, "");
    const padding = cleanBase64.endsWith("==")
      ? 2
      : cleanBase64.endsWith("=")
        ? 1
        : 0;
    const decodedBytes = Math.max(
      0,
      Math.floor((cleanBase64.length * 3) / 4) - padding
    );
    const validation = validateAttachmentCandidate(
      input.filename,
      input.mime_type,
      decodedBytes
    );
    if (!validation.valid) {
      throw new LanSyncError(
        validation.error ?? "Invalid attachment candidate.",
        400,
        "HTTP_ERROR"
      );
    }

    const body: Record<string, string> = {
      filename: input.filename,
      mime_type: input.mime_type,
      data_base64: input.data_base64,
      source_device:
        input.source_device?.trim() ||
        this.config.device_name ||
        DEFAULT_DEVICE_NAME,
    };
    if (input.date) {
      body.date = input.date;
    }
    return this.requestJson<UploadAttachmentResult>(
      "POST",
      "/sync/attachment",
      body
    );
  }
}

function extractErrorMessage(rawBody: string): string | null {
  if (!rawBody) return null;
  try {
    const parsed = JSON.parse(rawBody) as { error?: unknown };
    if (typeof parsed.error === "string" && parsed.error.trim()) {
      return parsed.error.trim();
    }
  } catch {
    // Plain text error body
  }
  const trimmed = rawBody.trim();
  return trimmed ? trimmed.slice(0, 160) : null;
}
