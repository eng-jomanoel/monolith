import { afterEach, expect, it, vi } from "vitest";
import { MonolithLanClient } from "../api/lanClient";
import { evaluateEffectiveLockState, isSyncState } from "../state/lockEngine";
import { MobileLocalStore } from "../storage/localStore";
import type { LanSyncStatePayload, MonolithAndroidBridge } from "../types";

const config = {
  host: "192.168.1.10", port: 47360, pairing_token: "test-pairing",
  device_name: "Samsung Galaxy A36",
};
const state: LanSyncStatePayload = {
  date: "2027-01-04", course: "MOCK", mode: "FULL", status: "PENDING",
  deadline_time: "18:00", soft_warning_time: "17:00", lock_active: false,
  allowlist: [], device_target: config.device_name,
  offline_fallback_policy: "enforce_last_synced_deadline_time",
  synced_at: "2027-01-04T12:00:00Z",
};

function nativeBridge() {
  const bridge = {
    httpRequest: vi.fn(), httpRequestAsync: vi.fn(),
    openDialer: vi.fn(), openSms: vi.fn(), openAlarms: vi.fn(),
    openVideoRecorder: vi.fn(), setKeepScreenOn: vi.fn(), setOrientationLock: vi.fn(),
  } satisfies MonolithAndroidBridge;
  window.MonolithAndroid = bridge;
  return bridge;
}

function respond(id: string, data: unknown) {
  window.monolithHttpResult!(id, JSON.stringify({ ok: true, status: 200, body: JSON.stringify(data) }));
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete window.MonolithAndroid;
  delete window.monolithHttpResult;
  document.body.replaceChildren();
});

it.each(["OFF_DAY", "BYPASSED", "DISABLED"] as const)("expires a cached %s exemption at midnight", reason => {
  const cached = { ...state, lock_exemption: reason };
  for (const online of [true, false]) {
    const today = evaluateEffectiveLockState(cached, state.date, "19:00", online, null);
    expect(today.reason).toBe("DESKTOP_EXEMPT");
    expect(today.locked).toBe(false);
    const tomorrow = evaluateEffectiveLockState(cached, "2027-01-05", "19:00", online, null);
    expect(tomorrow.locked).toBe(true);
  }
  expect(evaluateEffectiveLockState(state, state.date, "19:00", false, null).locked).toBe(true);
});

it("routes concurrent native replies by ID and ignores replies after timeout", async () => {
  vi.useFakeTimers();
  const bridge = nativeBridge();
  const client = new MonolithLanClient(config);
  const first = client.fetchState();
  const second = client.sendHeartbeat();
  const calls = bridge.httpRequestAsync.mock.calls;
  expect(bridge.httpRequest).not.toHaveBeenCalled();
  respond(calls[1][0], { ok: true });
  await expect(second).resolves.toMatchObject({ ok: true });
  const timeout = expect(first).rejects.toThrow(/timed out/);
  await vi.advanceTimersByTimeAsync(9001);
  await timeout;
  const retry = client.fetchState();
  respond(calls[0][0], { ...state, status: "DONE" });
  respond(calls[2][0], state);
  await expect(retry).resolves.toMatchObject({ status: "PENDING" });
});

it("rejects malformed state before using it for offline evaluation", async () => {
  const damaged = { ...state, deadline_time: "27:99", status: "DONE" };
  expect(isSyncState(damaged)).toBe(false);
  const client = new MonolithLanClient(config, async () => ({
    status: 200, ok: true, body: JSON.stringify(damaged),
  }));
  await expect(client.fetchState()).rejects.toThrow(/invalid desktop/i);
  const store = new MobileLocalStore({
    length: 1, getItem: () => JSON.stringify(damaged), key: () => null,
    clear: vi.fn(), removeItem: vi.fn(), setItem: vi.fn(),
  });
  expect(store.getCachedState()).toBeNull();
});

it("keeps the launcher and active inputs usable through polling, offline fallback and reconnect", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2027, 0, 4, 17, 59, 50));
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const map = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => map.set(key, value),
  });
  const store = new MobileLocalStore();
  store.savePairingConfig(config);
  store.saveCachedState(state);
  const bridge = nativeBridge();
  document.body.innerHTML = '<div id="app"></div>';
  await import("../main");
  const calls = bridge.httpRequestAsync.mock.calls;
  const element = (id: string) => document.getElementById(id)!;
  element("btn-sync-now").click();
  expect(calls.length).toBe(1);
  element("btn-allow-dialer").click();
  expect(bridge.openDialer).toHaveBeenCalledOnce();
  const photo = element("input-photo-upload");
  element("btn-open-bypass").click();
  const phrase = element("bypass-phrase-input") as HTMLTextAreaElement;
  phrase.value = "I confirm emergency";
  phrase.setSelectionRange(3, 7);
  const reason = element("bypass-reason-input") as HTMLInputElement;
  reason.value = "family";
  await vi.advanceTimersByTimeAsync(15000);
  expect(document.body.textContent).toContain("OFFLINE_DEADLINE_ENFORCED");
  expect(document.activeElement).toBe(phrase);
  expect(phrase.selectionStart).toBe(3);
  expect(phrase.selectionEnd).toBe(7);
  window.dispatchEvent(new Event("online"));
  respond(calls[1][0], { ...state, status: "DONE" });
  await vi.advanceTimersByTimeAsync(0);
  expect(calls[2][2]).toContain("/sync/heartbeat");
  respond(calls[2][0], { ok: true });
  expect(element("input-photo-upload")).toBe(photo);
  expect(phrase.value).toBe("I confirm emergency");
  expect(reason.value).toBe("family");
  expect(store.getCachedState()?.status).toBe("DONE");
  expect(document.body.textContent).toContain("SESSION_DONE");
  await vi.advanceTimersByTimeAsync(5000);
  window.dispatchEvent(new Event("offline"));
  respond(calls[3][0], state);
  await vi.advanceTimersByTimeAsync(0);
  expect(store.getCachedState()?.status).toBe("DONE");
  expect(element("bypass-modal").classList.contains("hidden")).toBe(false);
  element("btn-cancel-bypass").click();
  expect(phrase.value).toBe("");
  element("btn-open-pairing").click();
  const host = element("pair-host") as HTMLInputElement;
  host.value = "192.168.1.45";
  await vi.advanceTimersByTimeAsync(40000);
  expect(element("pair-host")).toBe(host);
  expect(host.value).toBe("192.168.1.45");
});

it("recomputes rest days offline without carrying a lock into the weekend", () => {
  const stale = { ...state, date: "2027-01-08", lock_active: true };
  for (const day of ["2027-01-03", "2027-01-09", "2027-01-10"]) {
    const result = evaluateEffectiveLockState(day === "2027-01-03" ? null : stale, day, "23:59", false, null);
    expect(result.reason).toBe("SCHEDULED_REST");
    expect(result.locked || result.soft_warning).toBe(false);
  }
  expect(evaluateEffectiveLockState(null, "2027-01-04", "23:59", false, null).locked).toBe(true);
  expect(evaluateEffectiveLockState(stale, "2027-01-11", "23:59", false, null).locked).toBe(true);
});
