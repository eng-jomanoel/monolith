import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { TimerPanelComponent } from "../src/components/timerPanel";
import { ReportPanelComponent } from "../src/components/reportPanel";
import type { SessionRecord } from "../src/types/contract";

const day: SessionRecord = {
  date: "2026-12-21", course: "MOCK", mode: "FULL", status: "IN_PROGRESS",
  target_minutes: 90, actual_minutes: 0, report_syntax: "plain", report_text: "",
  attached_images: [], next_problem_pointer: "Next", ai_verdict: "NOT_RUN",
  ai_feedback: "", deadline_triggered: 0, bypass_used: 0,
};
const tomorrow = { ...day, date: "2026-12-22" };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 21, 12));
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("stops a running timer before showing the next date", async () => {
  const update = vi.fn();
  const timer = new TimerPanelComponent({ onStartSession: async () => {}, onUpdateTimer: update });
  timer.sync(day);
  timer.getElement().querySelector<HTMLButtonElement>('[data-action="start"]')!.click();
  await vi.advanceTimersByTimeAsync(1000);
  expect(timer.getElement().textContent).toContain("Running");
  timer.sync(tomorrow);
  await vi.advanceTimersByTimeAsync(61000);
  expect(timer.getElapsedMinutes()).toBe(0);
  expect(update).not.toHaveBeenCalled();
});

it("keeps unsaved text available without copying it into tomorrow", async () => {
  const save = vi.fn();
  const panel = new ReportPanelComponent({
    getElapsedMinutes: () => 0, onSaveDraft: save, onRunFeynmanGate: vi.fn(),
    onMarkDone: vi.fn(), onSaveImage: vi.fn(), onRemoveImage: vi.fn(),
    onReadAttachmentDataUrl: vi.fn(), onError: vi.fn(),
  });
  panel.sync(day);
  const editor = panel.getElement().querySelector<HTMLTextAreaElement>(".report-textarea")!;
  editor.value = "unsaved equation";
  editor.dispatchEvent(new Event("input"));
  const modal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = vi.fn();
  try {
    panel.sync(tomorrow);
    await vi.advanceTimersByTimeAsync(3000);
    expect(editor.value).toBe("");
    expect(document.querySelector<HTMLTextAreaElement>("dialog textarea")?.value).toContain("unsaved equation");
    expect(save).not.toHaveBeenCalled();
  } finally {
    HTMLDialogElement.prototype.showModal = modal;
  }
});

async function runningTimer(session = day) {
  const update = vi.fn().mockResolvedValue(undefined);
  const timer = new TimerPanelComponent({ onStartSession: async () => {}, onUpdateTimer: update });
  timer.sync(session);
  timer.getElement().querySelector<HTMLButtonElement>('[data-action="start"]')!.click();
  await vi.advanceTimersByTimeAsync(0);
  return { timer, update };
}

it("reconciles delayed ticks and caps a suspended timer exactly once", async () => {
  const { timer, update } = await runningTimer({ ...day, mode: "FLOOR", target_minutes: 15 });
  vi.setSystemTime(Date.now() + 124_500);
  timer.reconcile();
  expect(timer.getElement().textContent).toContain("12:56");
  expect(update).toHaveBeenLastCalledWith(2);
  vi.setSystemTime(Date.now() + 3_600_000);
  timer.reconcile();
  timer.reconcile();
  await vi.advanceTimersByTimeAsync(5000);
  expect(timer.getElement().textContent).toContain("HARD STOP");
  expect(update.mock.calls).toEqual([[2], [15]]);
  expect(timer.getElapsedMinutes()).toBe(15);
});

it("restores partial minutes paused and excludes closed and paused time", async () => {
  const { timer } = await runningTimer();
  vi.setSystemTime(Date.now() + 79_800);
  timer.dispose();
  vi.setSystemTime(Date.now() + 600_000);
  const restored = new TimerPanelComponent({ onStartSession: vi.fn(), onUpdateTimer: vi.fn() });
  restored.sync(day);
  expect(restored.getElement().textContent).toContain("Paused");
  expect(restored.getElement().textContent).toContain("88:41");
  const click = (action: string) => restored.getElement()
    .querySelector<HTMLButtonElement>('[data-action="' + action + '"]')!.click();
  click("start");
  await vi.advanceTimersByTimeAsync(0);
  vi.setSystemTime(Date.now() + 200);
  click("pause");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(restored.getElement().textContent).toContain("88:40");
  restored.sync(tomorrow);
  expect(restored.getElapsedMinutes()).toBe(0);
});

it("keeps elapsed time across mode changes, backwards clock jumps and stale updates", async () => {
  const { timer } = await runningTimer();
  vi.setSystemTime(Date.now() + 75_000);
  timer.sync({ ...day, mode: "FLOOR", target_minutes: 15 });
  expect(timer.getElement().textContent).toContain("13:45");
  vi.setSystemTime(Date.now() - 5000);
  timer.reconcile();
  timer.sync(day);
  expect(timer.getElement().textContent).toContain("88:45");
  timer.dispose();
});

it("ignores damaged checkpoints and clears the cache on completion", async () => {
  localStorage.setItem("monolith.timer.v1", "{");
  const { timer } = await runningTimer({ ...day, actual_minutes: 4 });
  expect(timer.getElapsedMinutes()).toBe(4);
  timer.sync({ ...day, status: "DONE", actual_minutes: 4 });
  expect(localStorage.getItem("monolith.timer.v1")).toBeNull();
  expect(timer.getElement().textContent).toContain("Locked");
});

it("wakes on the next date without firing yesterday's hard stop or sending stale minutes", async () => {
  vi.setSystemTime(new Date(2026, 11, 21, 23, 55));
  const update = vi.fn();
  const changed = vi.fn();
  const timer = new TimerPanelComponent({
    onStartSession: async () => {}, onUpdateTimer: update, onDayChanged: changed,
  });
  timer.sync(day);
  timer.getElement().querySelector<HTMLButtonElement>('[data-action="start"]')!.click();
  await vi.advanceTimersByTimeAsync(0);
  vi.setSystemTime(new Date(2026, 11, 22, 8));
  timer.reconcile();
  expect(changed).toHaveBeenCalledOnce();
  expect(update).not.toHaveBeenCalled();
  expect(timer.getElement().textContent).not.toContain("HARD STOP");
  timer.sync(tomorrow);
  expect(timer.getElapsedMinutes()).toBe(0);
});

it("refreshes a phone attachment without replacing the active desktop draft", async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  const panel = new ReportPanelComponent({
    getElapsedMinutes: () => 0, onSaveDraft: save, onRunFeynmanGate: vi.fn(),
    onMarkDone: vi.fn(), onSaveImage: vi.fn(), onRemoveImage: vi.fn(),
    onReadAttachmentDataUrl: async () => "data:image/png;base64,AA==", onError: vi.fn(),
  });
  document.body.append(panel.getElement());
  panel.sync(day);
  const editor = panel.getElement().querySelector<HTMLTextAreaElement>(".report-textarea")!;
  editor.focus();
  editor.value = "Sum of forces";
  editor.dispatchEvent(new Event("input"));
  editor.setSelectionRange(2, 5);
  panel.sync({ ...day, attached_images: [{
    filename: "phone.png", stored_path: "phone.png", mime_type: "image/png",
    size_bytes: 1, created_at: "2026-12-21T12:00:00Z",
  }] });
  expect(document.activeElement).toBe(editor);
  expect(editor.selectionStart).toBe(2);
  expect(editor.selectionEnd).toBe(5);
  expect(editor.value).toBe("Sum of forces");
  await vi.advanceTimersByTimeAsync(3000);
  expect(panel.getElement().querySelector(".thumb-name")?.textContent).toBe("phone.png");
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ report_text: "Sum of forces" }));
  panel.dispose();
});
