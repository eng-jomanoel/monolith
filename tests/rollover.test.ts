import { afterEach, expect, it, vi } from "vitest";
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

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("stops a running timer before showing the next date", async () => {
  vi.useFakeTimers();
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
  vi.useFakeTimers();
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
