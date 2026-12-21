import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

interface PairingConfig {
  host: string;
  port: number;
  pairing_token: string;
}

interface HttpResponseLike {
  ok: boolean;
  status: number;
  body: string;
  error?: string;
}

interface MonolithLanClientLike {
  sendHeartbeat: (config?: PairingConfig) => Promise<unknown>;
  fetchState: (config?: PairingConfig) => Promise<unknown>;
  uploadAttachment: (payload: {
    date: string;
    filename: string;
    mime_type: string;
    data_base64: string;
  }) => Promise<unknown>;
}

interface LanClientModule {
  MonolithLanClient: new (
    config: PairingConfig,
    transport?: (
      method: string,
      url: string,
      headers: Record<string, string>,
      body?: string,
    ) => Promise<HttpResponseLike>,
  ) => MonolithLanClientLike;
}

const currentDir = dirname(fileURLToPath(import.meta.url));
const lanClientFile = resolve(currentDir, "../api/lanClient.ts");
const hasLanClient = existsSync(lanClientFile);

const lanClientSpecifier = "../api/lanClient";
const lanClientMod: LanClientModule | null = hasLanClient
  ? ((await import(/* @vite-ignore */ lanClientSpecifier)) as LanClientModule)
  : null;

const SAMPLE_CONFIG: PairingConfig = {
  host: "192.168.1.10",
  port: 47360,
  pairing_token: "test-token-a36-9f21",
};

const SAMPLE_STATE = {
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
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe.skipIf(!hasLanClient)("MonolithLanClient", () => {
  it("sends both Authorization Bearer and X-Pairing-Token on all endpoints", async () => {
    const calls: Array<{
      method: string;
      url: string;
      headers: Record<string, string>;
      body?: string;
    }> = [];

    const transport = vi.fn(
      async (
        method: string,
        url: string,
        headers: Record<string, string>,
        body?: string,
      ): Promise<HttpResponseLike> => {
        calls.push({ method, url, headers, body });
        if (url.endsWith("/sync/heartbeat")) {
          return {
            ok: true,
            status: 200,
            body: JSON.stringify({
              ok: true,
              last_heartbeat_at: "2026-12-21T12:00:00Z",
              device_name: "Samsung Galaxy A36",
              server_time: "2026-12-21T12:00:00Z",
            }),
          };
        }
        if (url.endsWith("/sync/state")) {
          return {
            ok: true,
            status: 200,
            body: JSON.stringify(SAMPLE_STATE),
          };
        }
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            ok: true,
            stored_path: "attachments/2026-12-21/fbd.png",
            filename: "fbd.png",
            mime_type: "image/png",
            size_bytes: 8,
          }),
        };
      },
    );

    const client = new lanClientMod!.MonolithLanClient(SAMPLE_CONFIG, transport);

    await client.sendHeartbeat();
    await client.fetchState();
    await client.uploadAttachment({
      date: "2026-12-21",
      filename: "fbd.png",
      mime_type: "image/png",
      data_base64: Buffer.from("pngdata1").toString("base64"),
    });

    expect(calls).toHaveLength(3);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe("http://192.168.1.10:47360/sync/heartbeat");
    expect(calls[1].method).toBe("GET");
    expect(calls[1].url).toBe("http://192.168.1.10:47360/sync/state");
    expect(calls[2].method).toBe("POST");
    expect(calls[2].url).toBe("http://192.168.1.10:47360/sync/attachment");

    for (const call of calls) {
      expect(call.headers.Authorization ?? call.headers.authorization).toBe(
        `Bearer ${SAMPLE_CONFIG.pairing_token}`,
      );
      expect(
        call.headers["X-Pairing-Token"] ?? call.headers["x-pairing-token"],
      ).toBe(SAMPLE_CONFIG.pairing_token);
    }
  });

  it("handles 401 unauthorized cleanly with a clear error message", async () => {
    const transport = vi.fn(async (): Promise<HttpResponseLike> => ({
      ok: false,
      status: 401,
      body: JSON.stringify({ error: "Invalid pairing token" }),
    }));

    const client = new lanClientMod!.MonolithLanClient(SAMPLE_CONFIG, transport);
    await expect(client.fetchState()).rejects.toThrow(/401|unauthor|token/i);
  });

  it("rejects invalid attachment candidates client-side before sending HTTP", async () => {
    const transport = vi.fn(async (): Promise<HttpResponseLike> => ({
      ok: true,
      status: 200,
      body: "{}",
    }));

    const client = new lanClientMod!.MonolithLanClient(SAMPLE_CONFIG, transport);
    await expect(
      client.uploadAttachment({
        date: "2026-12-21",
        filename: "../escape.gif",
        mime_type: "image/gif",
        data_base64: Buffer.from("gifdata").toString("base64"),
      }),
    ).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
  });

  it("throws a clear error when transport reports offline failure", async () => {
    const transport = vi.fn(async (): Promise<HttpResponseLike> => ({
      ok: false,
      status: 0,
      body: "",
      error: "Failed to connect: network unreachable",
    }));

    const client = new lanClientMod!.MonolithLanClient(SAMPLE_CONFIG, transport);
    await expect(client.sendHeartbeat()).rejects.toThrow(
      /connect|network|offline|unreachable/i,
    );
  });

  it("supports fetch fallback with both auth headers", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
      return new Response(JSON.stringify(SAMPLE_STATE), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const client = new lanClientMod!.MonolithLanClient(SAMPLE_CONFIG);
    await client.fetchState();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe(
      `Bearer ${SAMPLE_CONFIG.pairing_token}`,
    );
    expect(headers.get("X-Pairing-Token")).toBe(SAMPLE_CONFIG.pairing_token);
  });
});
