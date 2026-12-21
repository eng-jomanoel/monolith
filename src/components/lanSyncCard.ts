import {
  A36_REQUIRED_ALLOWLIST,
  type LanInboxItem,
  type LanSyncStatus,
} from "../types/contract";
import { formatTimestamp } from "../utils/date";
import { escapeHtml, formatFileSize } from "../utils/html";
import { copyTextToClipboard } from "./feynmanGatePanel";
import { openImageLightbox } from "./lightbox";

export interface LanSyncCardCallbacks {
  onLoadStatus: () => Promise<LanSyncStatus>;
  onStart: (port?: number) => Promise<LanSyncStatus>;
  onStop: () => Promise<LanSyncStatus>;
  onRotateToken: () => Promise<LanSyncStatus>;
  onLoadInbox: () => Promise<LanInboxItem[]>;
  onReadAttachmentDataUrl: (storedPath: string) => Promise<string>;
  onError: (message: string) => void;
}

const QR_SIZE = 21;

function fnv1aHash(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function isFinderCell(row: number, col: number, originR: number, originC: number): boolean | null {
  const dr = row - originR;
  const dc = col - originC;
  if (dr < 0 || dr > 6 || dc < 0 || dc > 6) return null;
  if (dr === 0 || dr === 6 || dc === 0 || dc === 6) return true;
  if (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4) return true;
  return false;
}

function isInFinderQuietZone(row: number, col: number): boolean {
  if (row <= 7 && col <= 7) return true;
  if (row <= 7 && col >= QR_SIZE - 8) return true;
  if (row >= QR_SIZE - 8 && col <= 7) return true;
  return false;
}

/**
 * Generates a deterministic monochrome QR-style SVG purely offline from the pairing payload.
 * Never contacts an external CDN or QR image API.
 */
function renderDeterministicQrSvg(payload: string): string {
  const source = payload.trim() || "offline-lan-sync-stopped";
  let state = fnv1aHash(source) ^ 0x9e3779b9;
  const nextBit = (): boolean => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state & 1) === 1;
  };

  const quietPad = 2;
  const viewSize = QR_SIZE + quietPad * 2;
  const rects: string[] = [];

  for (let r = 0; r < QR_SIZE; r++) {
    for (let c = 0; c < QR_SIZE; c++) {
      let dark = false;
      const topLeft = isFinderCell(r, c, 0, 0);
      const topRight = isFinderCell(r, c, 0, QR_SIZE - 7);
      const bottomLeft = isFinderCell(r, c, QR_SIZE - 7, 0);

      if (topLeft !== null) {
        dark = topLeft;
      } else if (topRight !== null) {
        dark = topRight;
      } else if (bottomLeft !== null) {
        dark = bottomLeft;
      } else if (isInFinderQuietZone(r, c)) {
        dark = false;
      } else if (r === 6 || c === 6) {
        dark = (r + c) % 2 === 0;
      } else {
        dark = nextBit();
      }

      if (dark) {
        rects.push(`<rect x="${c + quietPad}" y="${r + quietPad}" width="1" height="1" />`);
      }
    }
  }

  return `<svg class="lan-qr-svg" viewBox="0 0 ${viewSize} ${viewSize}" role="img" aria-label="Deterministic local pairing QR placeholder SVG" shape-rendering="crispEdges"><rect class="lan-qr-bg" x="0" y="0" width="${viewSize}" height="${viewSize}" /><g class="lan-qr-fg">${rects.join("")}</g></svg>`;
}

export class LanSyncCardComponent {
  private readonly el: HTMLElement;
  private readonly callbacks: LanSyncCardCallbacks;

  private status: LanSyncStatus | null = null;
  private inbox: LanInboxItem[] = [];
  private isLoading = false;
  private isBusy = false;
  private isRefreshingInbox = false;
  private copyFeedback = "";
  private copyTimer: number | null = null;
  private portDraft = "";
  private portDirty = false;

  constructor(callbacks: LanSyncCardCallbacks) {
    this.callbacks = callbacks;
    this.el = document.createElement("div");
    this.el.className = "panel";
    this.el.setAttribute("aria-label", "Samsung Galaxy A36 local LAN sync");
    this.el.addEventListener("input", (event) => {
      const target = event.target;
      if (target instanceof HTMLInputElement && target.dataset.lan === "bind_port") {
        this.portDraft = target.value;
        this.portDirty = true;
      }
    });
    this.el.addEventListener("click", (event) => {
      void this.handleClick(event);
    });
    this.render();
  }

  getElement(): HTMLElement {
    return this.el;
  }

  dispose(): void {
    if (this.copyTimer !== null) {
      window.clearTimeout(this.copyTimer);
      this.copyTimer = null;
    }
  }

  async refresh(): Promise<void> {
    this.isLoading = true;
    if (!this.status) {
      this.render();
    }
    try {
      const [status, inbox] = await Promise.all([
        this.callbacks.onLoadStatus(),
        this.callbacks.onLoadInbox(),
      ]);
      this.status = status;
      this.inbox = inbox;
      if (!this.portDirty) {
        this.portDraft = String(status.port || 47360);
      }
    } finally {
      this.isLoading = false;
      this.render();
    }
  }

  async refreshInbox(): Promise<void> {
    if (this.isRefreshingInbox) return;
    this.isRefreshingInbox = true;
    const slot = this.el.querySelector<HTMLElement>("[data-role='lan-inbox-slot']");
    try {
      this.inbox = await this.callbacks.onLoadInbox();
      if (slot) {
        slot.innerHTML = this.renderInboxList();
      } else {
        this.render();
      }
    } finally {
      this.isRefreshingInbox = false;
    }
  }

  syncStatus(status: LanSyncStatus): void {
    const prevCount = this.status?.inbox_count ?? -1;
    this.status = status;
    if (!this.portDirty) {
      this.portDraft = String(status.port || 47360);
    }

    const connSlot = this.el.querySelector<HTMLElement>("[data-role='lan-conn-slot']");
    const metaSlot = this.el.querySelector<HTMLElement>("[data-role='lan-meta-slot']");
    const inboxCountSlot = this.el.querySelector<HTMLElement>("[data-role='lan-inbox-count']");
    if (connSlot && metaSlot) {
      connSlot.innerHTML = this.renderConnectionPill(status);
      metaSlot.innerHTML = this.renderHeartbeatMeta(status);
      if (inboxCountSlot) {
        inboxCountSlot.textContent = `${status.inbox_count} item${status.inbox_count === 1 ? "" : "s"}`;
      }
      if (prevCount !== status.inbox_count) {
        void this.refreshInbox();
      }
      return;
    }
    this.render();
  }

  private renderConnectionPill(status: LanSyncStatus | null): string {
    if (!status || !status.running) {
      return `<span class="lan-conn-pill lan-conn-stopped">Stopped</span>`;
    }
    if (status.connected) {
      return `<span class="lan-conn-pill lan-conn-connected">Connected</span>`;
    }
    return `<span class="lan-conn-pill lan-conn-listening">Listening</span>`;
  }

  private renderHeartbeatMeta(status: LanSyncStatus | null): string {
    const heartbeat = status?.last_heartbeat_at
      ? formatTimestamp(status.last_heartbeat_at)
      : "Never";
    const clientIp = status?.last_client_ip || "—";
    const device = status?.device_name || "Samsung Galaxy A36";
    return `
      <span>device: ${escapeHtml(device)}</span>
      <span>last_heartbeat_at: ${escapeHtml(heartbeat)}</span>
      <span>last_client_ip: ${escapeHtml(clientIp)}</span>
    `;
  }

  private renderInboxList(): string {
    if (this.inbox.length === 0) {
      return `<div class="empty-state">No photos received from Samsung Galaxy A36 yet.</div>`;
    }

    return `
      <div class="lan-inbox-list">
        ${this.inbox
          .map(
            (item) => `
              <button
                type="button"
                class="lan-inbox-item"
                data-action="open-inbox-image"
                data-stored-path="${escapeHtml(item.stored_path)}"
                data-filename="${escapeHtml(item.filename)}"
              >
                <div class="lan-inbox-main">
                  <span class="lan-inbox-name mono">${escapeHtml(item.filename)}</span>
                  <span class="lan-inbox-meta mono">
                    ${escapeHtml(item.date)} · ${escapeHtml(formatFileSize(item.size_bytes))} · ${escapeHtml(item.source_device)}
                  </span>
                </div>
                <span class="lan-inbox-time mono">${escapeHtml(formatTimestamp(item.received_at))}</span>
              </button>
            `,
          )
          .join("")}
      </div>
    `;
  }

  private render(): void {
    const status = this.status;
    const running = Boolean(status?.running);
    const portValue = this.portDraft || String(status?.port ?? 47360);
    const baseUrl = status?.base_url || `http://${status?.local_ip || "127.0.0.1"}:${portValue}`;
    const token = status?.pairing_token || "";
    const payloadJson =
      status?.pairing_payload_json ||
      JSON.stringify(
        {
          base_url: baseUrl,
          pairing_token: token,
          device_name: "Samsung Galaxy A36",
        },
        null,
        2,
      );
    const allowlist = status?.allowlist?.length ? status.allowlist : [...A36_REQUIRED_ALLOWLIST];
    const disabledAttr = this.isBusy ? "disabled" : "";

    this.el.innerHTML = `
      <div class="panel-header">
        <div class="lan-header-left">
          <h2 class="panel-title">Samsung Galaxy A36 · Local LAN Sync</h2>
          <span data-role="lan-conn-slot">${this.renderConnectionPill(status)}</span>
        </div>
        <span class="mono">Offline Wi-Fi only · zero cloud relay</span>
      </div>
      ${
        this.isLoading && !status
          ? `<div class="empty-state">Loading LAN sync status…</div>`
          : `
            <div class="lan-sync-grid">
              <div class="lan-sync-controls">
                <div class="lan-top-actions">
                  <div class="provider-field lan-port-field">
                    <label class="field-label" for="lan-bind-port">Bind Port</label>
                    <input
                      id="lan-bind-port"
                      type="number"
                      min="1"
                      max="65535"
                      class="text-input"
                      data-lan="bind_port"
                      value="${escapeHtml(portValue)}"
                      ${running || this.isBusy ? "disabled" : ""}
                    />
                  </div>
                  <button
                    type="button"
                    class="btn ${running ? "btn-danger" : "btn-primary"} lan-toggle-btn"
                    data-action="${running ? "lan-stop" : "lan-start"}"
                    ${disabledAttr}
                  >${this.isBusy ? "Updating…" : running ? "Stop LAN Server" : "Start LAN Server"}</button>
                </div>

                <div class="provider-field">
                  <label class="field-label">Base URL</label>
                  <div class="lan-copy-row">
                    <code class="lan-mono-box">${escapeHtml(baseUrl)}</code>
                    <button
                      type="button"
                      class="btn btn-sm"
                      data-action="copy-url"
                    >Copy URL</button>
                  </div>
                </div>

                <div class="provider-field">
                  <div class="provider-key-row">
                    <label class="field-label">Pairing Token</label>
                    ${
                      this.copyFeedback
                        ? `<span class="ig-copy-feedback" role="status">${escapeHtml(this.copyFeedback)}</span>`
                        : ""
                    }
                  </div>
                  <div class="lan-copy-row">
                    <code class="lan-mono-box">${token ? escapeHtml(token) : "Start server or rotate token to generate"}</code>
                    <button
                      type="button"
                      class="btn btn-sm"
                      data-action="copy-token"
                      ${!token ? "disabled" : ""}
                    >Copy Token</button>
                    <button
                      type="button"
                      class="btn btn-sm"
                      data-action="rotate-token"
                      ${disabledAttr}
                    >Rotate Token</button>
                  </div>
                </div>

                <div class="lan-meta-box mono" data-role="lan-meta-slot">
                  ${this.renderHeartbeatMeta(status)}
                </div>

                <div class="lan-offline-note">
                  Enforces last-synced <span class="mono">deadline_time</span> if Wi-Fi drops.
                </div>

                <div class="lan-allowlist-box">
                  <div class="lan-allowlist-title">Mandatory Galaxy A36 Allowlist (Read-only)</div>
                  <div class="lan-allowlist-sub">
                    Always allowed for emergencies and <span class="mono">@eng.jomanoel</span> reels.
                  </div>
                  <div class="blocker-chips">
                    ${allowlist
                      .map(
                        (entry) =>
                          `<span class="lan-allowlist-pill mono">${escapeHtml(entry)}</span>`,
                      )
                      .join("")}
                  </div>
                </div>
              </div>

              <div class="lan-qr-panel">
                <div class="lan-qr-label">Local Pairing QR Placeholder (Offline SVG)</div>
                <div class="lan-qr-box">
                  ${renderDeterministicQrSvg(payloadJson)}
                </div>
                <div class="lan-qr-payload-header">
                  <span class="field-label">pairing_payload_json</span>
                  <button
                    type="button"
                    class="btn btn-sm"
                    data-action="copy-payload"
                  >Copy JSON</button>
                </div>
                <pre class="lan-payload-pre">${escapeHtml(payloadJson)}</pre>
              </div>
            </div>

            <div class="lan-inbox-section">
              <div class="panel-header blocker-sub-header">
                <div class="lan-header-left">
                  <h3 class="panel-title">Incoming Photo Inbox</h3>
                  <span class="mono" data-role="lan-inbox-count">${this.inbox.length} item${this.inbox.length === 1 ? "" : "s"}</span>
                </div>
                <button
                  type="button"
                  class="btn btn-sm"
                  data-action="refresh-inbox"
                >Refresh Inbox</button>
              </div>
              <div data-role="lan-inbox-slot">
                ${this.renderInboxList()}
              </div>
            </div>
          `
      }
    `;
  }

  private flashCopyFeedback(label: string): void {
    this.copyFeedback = label;
    const prev = this.copyTimer;
    if (prev !== null) {
      window.clearTimeout(prev);
    }
    this.render();
    this.copyTimer = window.setTimeout(() => {
      this.copyFeedback = "";
      this.copyTimer = null;
      const el = this.el.querySelector<HTMLElement>(".ig-copy-feedback");
      el?.remove();
    }, 1800);
  }

  private async handleClick(event: MouseEvent): Promise<void> {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const btn = target.closest<HTMLButtonElement>("button[data-action]");
    if (!btn || btn.disabled) return;

    const action = btn.dataset.action;

    if (action === "lan-start") {
      const parsedPort = Number(this.portDraft || this.status?.port || 47360);
      if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
        this.callbacks.onError("Bind port must be an integer between 1 and 65535.");
        return;
      }
      this.isBusy = true;
      this.render();
      try {
        this.status = await this.callbacks.onStart(parsedPort);
        this.portDraft = String(this.status.port);
        this.portDirty = false;
      } catch {
        /* Error surfaced via host banner */
      } finally {
        this.isBusy = false;
        this.render();
      }
      return;
    }

    if (action === "lan-stop") {
      this.isBusy = true;
      this.render();
      try {
        this.status = await this.callbacks.onStop();
      } catch {
        /* Error surfaced via host banner */
      } finally {
        this.isBusy = false;
        this.render();
      }
      return;
    }

    if (action === "rotate-token") {
      this.isBusy = true;
      this.render();
      try {
        this.status = await this.callbacks.onRotateToken();
        this.flashCopyFeedback("Token rotated");
      } catch {
        /* Error surfaced via host banner */
      } finally {
        this.isBusy = false;
        this.render();
      }
      return;
    }

    if (action === "copy-token") {
      const token = this.status?.pairing_token ?? "";
      if (!token) return;
      const ok = await copyTextToClipboard(token);
      if (!ok) {
        this.callbacks.onError("Could not copy pairing token to clipboard.");
        return;
      }
      this.flashCopyFeedback("Token copied");
      return;
    }

    if (action === "copy-url") {
      const url = this.status?.base_url ?? "";
      if (!url) return;
      const ok = await copyTextToClipboard(url);
      if (!ok) {
        this.callbacks.onError("Could not copy base URL to clipboard.");
        return;
      }
      this.flashCopyFeedback("URL copied");
      return;
    }

    if (action === "copy-payload") {
      const payload = this.status?.pairing_payload_json ?? "";
      if (!payload) return;
      const ok = await copyTextToClipboard(payload);
      if (!ok) {
        this.callbacks.onError("Could not copy pairing JSON payload to clipboard.");
        return;
      }
      this.flashCopyFeedback("JSON copied");
      return;
    }

    if (action === "refresh-inbox") {
      await this.refreshInbox();
      return;
    }

    if (action === "open-inbox-image") {
      const storedPath = btn.dataset.storedPath ?? "";
      const filename = btn.dataset.filename ?? "attachment";
      if (!storedPath) return;
      try {
        const dataUrl = await this.callbacks.onReadAttachmentDataUrl(storedPath);
        openImageLightbox(dataUrl, filename);
      } catch {
        /* Error surfaced via host banner */
      }
    }
  }
}
