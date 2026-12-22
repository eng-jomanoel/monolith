import { MonolithLanClient } from "../api/lanClient";
import { isValidHostPort } from "../state/lockEngine";
import {
  DEFAULT_DEVICE_NAME,
  DEFAULT_LAN_PORT,
  type LanSyncStatePayload,
  type PairingConfig,
} from "../types";
import { escapeHtml } from "../utils/html";

export interface PairingScreenCallbacks {
  initialConfig: PairingConfig | null;
  isOnline: boolean;
  lastError: string | null;
  onSavedAndSynced: (config: PairingConfig, state: LanSyncStatePayload) => void;
  onCancel?: () => void;
}

interface ParsedPairingPayload {
  host?: string;
  port?: number;
  pairing_token?: string;
  device_name?: string;
}

function parsePairingPayloadJson(raw: string): ParsedPairingPayload | null {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  let host: string | undefined;
  let port: number | undefined;

  if (typeof parsed.local_ip === "string" && parsed.local_ip.trim()) {
    host = parsed.local_ip.trim();
  } else if (typeof parsed.host === "string" && parsed.host.trim()) {
    host = parsed.host.trim();
  }

  if (typeof parsed.port === "number" && Number.isFinite(parsed.port)) {
    port = parsed.port;
  } else if (typeof parsed.port === "string" && /^\d+$/.test(parsed.port.trim())) {
    port = Number(parsed.port.trim());
  }

  if ((!host || !port) && typeof parsed.base_url === "string") {
    try {
      const url = new URL(parsed.base_url.trim());
      if (!host && url.hostname) host = url.hostname;
      if (!port && url.port) port = Number(url.port);
    } catch {
      // Ignore invalid base_url
    }
  }

  const token =
    typeof parsed.pairing_token === "string"
      ? parsed.pairing_token.trim()
      : undefined;
  const deviceName =
    typeof parsed.device_name === "string" && parsed.device_name.trim()
      ? parsed.device_name.trim()
      : undefined;

  if (!host && !port && !token) return null;
  return { host, port, pairing_token: token, device_name: deviceName };
}

export function renderPairingScreen(
  container: HTMLElement,
  callbacks: PairingScreenCallbacks
): void {
  const initialHost = callbacks.initialConfig?.host ?? "";
  const initialPort = String(callbacks.initialConfig?.port ?? DEFAULT_LAN_PORT);
  const initialToken = callbacks.initialConfig?.pairing_token ?? "";
  const initialDevice =
    callbacks.initialConfig?.device_name ?? DEFAULT_DEVICE_NAME;

  container.innerHTML = `
    <header class="topbar">
      <div class="brand">
        <h1 class="brand-title">Monolith</h1>
        <span class="brand-sub">Samsung Galaxy A36 · LAN Pairing</span>
      </div>
      <span class="badge ${callbacks.isOnline ? "badge-done" : "badge-warn"}">
        ${callbacks.isOnline ? "ONLINE" : "OFFLINE"}
      </span>
    </header>

    <section class="card">
      <h2 class="card-title">Desktop LAN Endpoint</h2>
      <p class="muted">Connect over local Wi-Fi to your Windows 10 Pro Monolith desktop app.</p>

      <div class="field">
        <label for="pair-host">Desktop LAN IP / Host</label>
        <input id="pair-host" class="input" type="text" inputmode="url" autocomplete="off"
          placeholder="192.168.1.42" value="${escapeHtml(initialHost)}" />
      </div>

      <div class="field">
        <label for="pair-port">Port</label>
        <input id="pair-port" class="input" type="number" inputmode="numeric" min="1" max="65535"
          placeholder="${DEFAULT_LAN_PORT}" value="${escapeHtml(initialPort)}" />
      </div>

      <div class="field">
        <label for="pair-token">Pairing Token</label>
        <input id="pair-token" class="input" type="text" autocomplete="off" spellcheck="false"
          placeholder="Paste 32-char pairing token" value="${escapeHtml(initialToken)}" />
      </div>

      <div class="field">
        <label for="pair-device">Device Name</label>
        <input id="pair-device" class="input" type="text" autocomplete="off"
          value="${escapeHtml(initialDevice)}" />
      </div>

      <div class="btn-row">
        <button id="btn-test-heartbeat" type="button" class="btn">Test Heartbeat</button>
        <button id="btn-save-sync" type="button" class="btn btn-primary">Save &amp; Sync</button>
      </div>

      <div id="pair-feedback" class="feedback ${callbacks.lastError ? "error" : ""}">
        ${escapeHtml(callbacks.lastError ?? "Enter your desktop LAN host, port, and pairing token.")}
      </div>
    </section>

    <section class="card">
      <h2 class="card-title">Paste Pairing JSON (Optional)</h2>
      <p class="muted">Paste the desktop QR <code>pairing_payload_json</code> to auto-fill fields.</p>
      <div class="field">
        <label for="pair-json">Pairing Payload JSON</label>
        <textarea id="pair-json" class="textarea" spellcheck="false"
          placeholder='{"local_ip":"192.168.1.42","port":47360,"pairing_token":"..."}'></textarea>
      </div>
      <button id="btn-apply-json" type="button" class="btn">Auto-fill from JSON</button>
    </section>

    ${
      callbacks.onCancel
        ? `<button id="btn-back-lockdown" type="button" class="btn">Back to Study Status</button>`
        : ""
    }

    <footer class="footer-note">
      Local-only LAN sync · Zero cloud · Samsung Galaxy A36
    </footer>
  `;

  const hostInput = container.querySelector<HTMLInputElement>("#pair-host")!;
  const portInput = container.querySelector<HTMLInputElement>("#pair-port")!;
  const tokenInput = container.querySelector<HTMLInputElement>("#pair-token")!;
  const deviceInput = container.querySelector<HTMLInputElement>("#pair-device")!;
  const jsonInput = container.querySelector<HTMLTextAreaElement>("#pair-json")!;
  const feedbackEl = container.querySelector<HTMLDivElement>("#pair-feedback")!;
  const heartbeatBtn = container.querySelector<HTMLButtonElement>("#btn-test-heartbeat")!;
  const saveBtn = container.querySelector<HTMLButtonElement>("#btn-save-sync")!;
  const applyJsonBtn = container.querySelector<HTMLButtonElement>("#btn-apply-json")!;
  const backBtn = container.querySelector<HTMLButtonElement>("#btn-back-lockdown");

  const setFeedback = (msg: string, tone: "" | "ok" | "warn" | "error") => {
    feedbackEl.className = tone ? `feedback ${tone}` : "feedback";
    feedbackEl.textContent = msg;
  };

  const readConfig = (): PairingConfig | null => {
    const host = hostInput.value.trim();
    const port = Number(portInput.value.trim());
    const pairing_token = tokenInput.value.trim();
    const device_name = deviceInput.value.trim() || DEFAULT_DEVICE_NAME;

    if (!isValidHostPort(host, port)) {
      setFeedback("Enter a valid LAN IP/host and port (1-65535).", "error");
      return null;
    }
    if (!pairing_token) {
      setFeedback("Pairing token is required.", "error");
      return null;
    }
    return { host, port, pairing_token, device_name };
  };

  applyJsonBtn.addEventListener("click", () => {
    const raw = jsonInput.value.trim();
    if (!raw) {
      setFeedback("Paste a pairing JSON object first.", "warn");
      return;
    }
    try {
      const parsed = parsePairingPayloadJson(raw);
      if (!parsed) {
        setFeedback("JSON did not contain host, port, or pairing_token.", "error");
        return;
      }
      if (parsed.host) hostInput.value = parsed.host;
      if (parsed.port) portInput.value = String(parsed.port);
      if (parsed.pairing_token) tokenInput.value = parsed.pairing_token;
      if (parsed.device_name) deviceInput.value = parsed.device_name;
      setFeedback("Pairing fields auto-filled from JSON.", "ok");
    } catch {
      setFeedback("Could not parse JSON payload.", "error");
    }
  });

  heartbeatBtn.addEventListener("click", async () => {
    const config = readConfig();
    if (!config) return;
    heartbeatBtn.disabled = true;
    saveBtn.disabled = true;
    setFeedback("Sending heartbeat to desktop...", "");
    try {
      const client = new MonolithLanClient(config);
      const res = await client.sendHeartbeat(config.device_name);
      setFeedback(
        `Heartbeat OK · ${res.device_name} · ${res.server_time}`,
        "ok"
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Heartbeat failed.";
      setFeedback(msg, "error");
    } finally {
      heartbeatBtn.disabled = false;
      saveBtn.disabled = false;
    }
  });

  saveBtn.addEventListener("click", async () => {
    const config = readConfig();
    if (!config) return;
    heartbeatBtn.disabled = true;
    saveBtn.disabled = true;
    setFeedback("Connecting and fetching study state...", "");
    try {
      const client = new MonolithLanClient(config);
      const state = await client.fetchState();
      if (saveBtn.isConnected) callbacks.onSavedAndSynced(config, state);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Sync failed.";
      setFeedback(msg, "error");
      heartbeatBtn.disabled = false;
      saveBtn.disabled = false;
    }
  });

  if (backBtn && callbacks.onCancel) {
    backBtn.addEventListener("click", () => callbacks.onCancel?.());
  }
}
