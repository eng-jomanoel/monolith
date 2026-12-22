import { invoke } from "@tauri-apps/api/core";
import {
  IPC_COMMANDS,
  type AiProviderConfigInput,
  type AiProviderConfigView,
  type BlockerArmPayload,
  type BlockerBypassAuditEntry,
  type BlockerBypassPayload,
  type BlockerBypassResult,
  type BlockerConfig,
  type BlockerConfigInput,
  type BlockerStatus,
  type ExportResult,
  type FeynmanGateResult,
  type FeynmanGateRunPayload,
  type LanInboxItem,
  type LanSyncStartPayload,
  type LanSyncStatus,
  type MarkDonePayload,
  type RemoveImagePayload,
  type SaveDraftPayload,
  type SaveImagePayload,
  type ScheduleEntry,
  type SessionMode,
  type SessionRecord,
  type TodayContext,
} from "../types/contract";

export function formatIpcError(err: unknown): string {
  if (err instanceof Error && err.message) {
    return err.message;
  }
  if (typeof err === "string" && err.trim().length > 0) {
    return err;
  }
  if (err && typeof err === "object" && "message" in err && typeof err.message === "string") {
    return err.message;
  }
  return "An unexpected IPC error occurred.";
}

export function getTodayContext(overrideDate?: string): Promise<TodayContext> {
  return invoke<TodayContext>(IPC_COMMANDS.getTodayContext, { overrideDate });
}

export function setSessionMode(mode: SessionMode, expectedDate?: string): Promise<SessionRecord> {
  return invoke<SessionRecord>(IPC_COMMANDS.setSessionMode, { mode, expectedDate });
}

export function startSession(expectedDate?: string): Promise<SessionRecord> {
  return invoke<SessionRecord>(IPC_COMMANDS.startSession, { expectedDate });
}

export function updateSessionTimer(actualMinutes: number, expectedDate?: string): Promise<SessionRecord> {
  return invoke<SessionRecord>(IPC_COMMANDS.updateSessionTimer, { actualMinutes, expectedDate });
}

export function saveSessionDraft(payload: SaveDraftPayload): Promise<SessionRecord> {
  return invoke<SessionRecord>(IPC_COMMANDS.saveSessionDraft, { payload });
}

export function markSessionDone(payload: MarkDonePayload): Promise<SessionRecord> {
  return invoke<SessionRecord>(IPC_COMMANDS.markSessionDone, { payload });
}

export function saveSessionImage(payload: SaveImagePayload): Promise<SessionRecord> {
  return invoke<SessionRecord>(IPC_COMMANDS.saveSessionImage, { payload });
}

export function removeSessionImage(payload: RemoveImagePayload): Promise<SessionRecord> {
  return invoke<SessionRecord>(IPC_COMMANDS.removeSessionImage, { payload });
}

export function readAttachmentDataUrl(storedPath: string): Promise<string> {
  return invoke<string>(IPC_COMMANDS.readAttachmentDataUrl, { storedPath });
}

export function getArchiveSessions(): Promise<SessionRecord[]> {
  return invoke<SessionRecord[]>(IPC_COMMANDS.getArchiveSessions, {});
}

export function getWeeklySchedule(): Promise<ScheduleEntry[]> {
  return invoke<ScheduleEntry[]>(IPC_COMMANDS.getWeeklySchedule, {});
}

export function updateWeeklySchedule(entries: ScheduleEntry[]): Promise<ScheduleEntry[]> {
  return invoke<ScheduleEntry[]>(IPC_COMMANDS.updateWeeklySchedule, { entries });
}

export function exportSessionsJson(): Promise<ExportResult> {
  return invoke<ExportResult>(IPC_COMMANDS.exportSessionsJson, {});
}

export function exportSessionsMarkdown(): Promise<ExportResult> {
  return invoke<ExportResult>(IPC_COMMANDS.exportSessionsMarkdown, {});
}

export function aiFeynmanGateRun(payload: FeynmanGateRunPayload): Promise<FeynmanGateResult> {
  return invoke<FeynmanGateResult>(IPC_COMMANDS.aiFeynmanGateRun, { payload });
}

export function getAiProviderConfig(): Promise<AiProviderConfigView> {
  return invoke<AiProviderConfigView>(IPC_COMMANDS.getAiProviderConfig, {});
}

export function updateAiProviderConfig(
  config: AiProviderConfigInput,
): Promise<AiProviderConfigView> {
  return invoke<AiProviderConfigView>(IPC_COMMANDS.updateAiProviderConfig, { config });
}

export function deadlineBlockerArm(payload?: BlockerArmPayload): Promise<BlockerStatus> {
  return invoke<BlockerStatus>(
    IPC_COMMANDS.deadlineBlockerArm,
    payload === undefined ? {} : { payload },
  );
}

export function deadlineBlockerStatus(): Promise<BlockerStatus> {
  return invoke<BlockerStatus>(IPC_COMMANDS.deadlineBlockerStatus, {});
}

export function deadlineBlockerUpdateConfig(config: BlockerConfigInput): Promise<BlockerConfig> {
  return invoke<BlockerConfig>(IPC_COMMANDS.deadlineBlockerUpdateConfig, { config });
}

export function deadlineBlockerBypass(
  payload: BlockerBypassPayload,
): Promise<BlockerBypassResult> {
  return invoke<BlockerBypassResult>(IPC_COMMANDS.deadlineBlockerBypass, { payload });
}

export function deadlineBlockerAuditLog(): Promise<BlockerBypassAuditEntry[]> {
  return invoke<BlockerBypassAuditEntry[]>(IPC_COMMANDS.deadlineBlockerAuditLog, {});
}

export function lanSyncStart(payload?: LanSyncStartPayload): Promise<LanSyncStatus> {
  return invoke<LanSyncStatus>(
    IPC_COMMANDS.lanSyncStart,
    payload === undefined ? {} : { payload },
  );
}

export function lanSyncStop(): Promise<LanSyncStatus> {
  return invoke<LanSyncStatus>(IPC_COMMANDS.lanSyncStop, {});
}

export function lanSyncStatus(): Promise<LanSyncStatus> {
  return invoke<LanSyncStatus>(IPC_COMMANDS.lanSyncStatus, {});
}

export function lanSyncRotateToken(): Promise<LanSyncStatus> {
  return invoke<LanSyncStatus>(IPC_COMMANDS.lanSyncRotateToken, {});
}

export function lanSyncInboxList(): Promise<LanInboxItem[]> {
  return invoke<LanInboxItem[]>(IPC_COMMANDS.lanSyncInboxList, {});
}
