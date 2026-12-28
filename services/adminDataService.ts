import { ExamConfig, ExamReport, GradedSheet, GradingStatus, ReportListItem } from "../types";
import { normalizeExamConfig } from "./examConfigService";
import { callFunction, FunctionCallError } from "./functionClient";
import { teacherSessionService } from "./teacherSessionService";

// Everything the teacher reads or changes goes through one server function that checks the teacher password.

const MAX_IDS_PER_CALL = 50;
const CONFIG_CHANGED = "config_changed";

/** Turns a failed call into a sentence that can be shown to the teacher. */
export const describeAdminError = (error: unknown): string => {
  if (!(error instanceof FunctionCallError)) return error instanceof Error ? error.message : "未知错误";
  if (error.status === 401 || error.status === 403) return "教师登录已失效，请退出后重新登录。";
  if (error.code === "empty_question_bank" || error.code === "config_without_password") {
    return "服务器拒绝了这次保存：内容像是默认题库，会覆盖云端的题库。请重新登录后再试。";
  }
  if (error.code === "report_changed") return "这份答卷刚刚在别处评过分，这次没有保存。";
  if (error.code === CONFIG_CHANGED) return "别的电脑刚改过题库或考试设置，这次没有保存。请重新载入后再改。";
  if (error.status === 0) return "连不上服务器，请检查网络后重试。";
  if (error.status === 404) return "服务器上还没有部署 1.6 的函数，请联系管理员。";
  return `服务器出错（${error.status}：${error.code}），请稍后重试。`;
};

const callAdmin = <T>(body: Record<string, unknown>, timeoutMs = 30_000): Promise<T> =>
  callFunction<T>("admin-exam-data", body, { headers: teacherSessionService.getHeaders(), timeoutMs });

const inBatches = async <T>(ids: number[], run: (batch: number[]) => Promise<T>, onProgress?: (done: number) => void) => {
  const parts: T[] = [];
  for (let start = 0; start < ids.length; start += MAX_IDS_PER_CALL) {
    const batch = ids.slice(start, start + MAX_IDS_PER_CALL);
    parts.push(await run(batch));
    onProgress?.(start + batch.length);
  }
  return parts;
};

export const listReports = async (): Promise<ReportListItem[]> =>
  (await callAdmin<{ reports: ReportListItem[] }>({ action: "list-reports" }, 60_000)).reports;

/** Full reports with answers and grading details. Ids that no longer exist are missing from the map. */
export const getReports = async (ids: number[], onProgress?: (done: number) => void): Promise<Map<number, ExamReport>> => {
  const parts = await inBatches(
    ids,
    (batch) => callAdmin<{ reports: { id: number; report_json: ExamReport }[] }>({ action: "get-reports", ids: batch }),
    onProgress
  );
  return new Map(parts.flatMap((part) => part.reports).map((row) => [row.id, row.report_json]));
};

export const deleteReports = async (ids: number[]): Promise<number[]> => {
  const parts = await inBatches(ids, (batch) => callAdmin<{ deletedIds: number[] }>({ action: "delete-reports", ids: batch }));
  return parts.flatMap((part) => part.deletedIds);
};

/** Stores a new grading of `report`. Refused when somebody else has graded the sheet since it was read. */
export const saveReportGrading = (id: number, report: ExamReport, sheet: GradedSheet) =>
  callAdmin<{ score: number; gradingStatus: GradingStatus; gradedAt: string }>({
    action: "save-report",
    ids: [id],
    basedOn: report.gradedAt ?? null,
    ...sheet
  });

export const isReportConflict = (error: unknown): boolean =>
  error instanceof FunctionCallError && error.code === "report_changed";

/**
 * Saves the whole configuration as a new version and returns it. The server refuses when somebody else has saved
 * since `config` was read, otherwise two teachers working at the same time would undo each other's changes.
 */
export const saveExamConfig = async ({ version, ...data }: ExamConfig): Promise<ExamConfig> => {
  const config = normalizeExamConfig(data);
  const saved = await callAdmin<{ version: number }>({ action: "save-config", config, baseVersion: version ?? null });
  return { ...config, version: saved.version };
};

export const isConfigConflict = (error: unknown): boolean =>
  error instanceof FunctionCallError && error.code === CONFIG_CHANGED;
