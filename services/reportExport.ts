import { ExamReport } from "../types";
import { getIpc } from "./electronBridge";
import { downloadBlob } from "./fileExport";
import { buildReportText, safeFileName } from "./reportText";

export interface DesktopExport {
  success: boolean;
  path?: string;
  error?: string;
}

/** Puts the report on the desktop as a text file. A normal browser downloads it instead. */
export const exportReportToDesktop = async (report: ExamReport, withReferenceAnswers: boolean): Promise<DesktopExport> => {
  const filename = safeFileName(`${report.studentId}_${report.studentName}_ExamReport.txt`);
  const content = buildReportText(report, { withReferenceAnswers });
  const ipc = getIpc();
  if (!ipc) {
    downloadBlob(filename, new Blob([content], { type: "text/plain;charset=utf-8" }));
    return { success: true, path: "浏览器下载目录" };
  }
  return ipc.invoke("export-report-to-desktop", { filename, content });
};
