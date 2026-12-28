import { IpRecord, ReportListItem } from "../types";
import { Sheet } from "./fileExport";
import { formatDateTime } from "./reportText";

// Grouping, searching, sorting and exporting the teacher's report list.
// The IP data is only shown. Judging it is up to the teacher.

export interface ExamGroup {
  title: string;
  reports: ReportListItem[];
  studentCount: number;
  pendingCount: number;
  // Null while no sheet of the exam has been graded.
  averageScore: number | null;
  firstStart: string | null;
  lastSubmit: string | null;
}

const unique = (values: (string | null | undefined)[]): string[] => [...new Set(values.filter((value): value is string => !!value))];

export interface NetworkSummary {
  // In the order they were first seen. More than one means the address changed during the exam.
  publicIps: string[];
  lanIps: string[];
  deviceNames: string[];
  // Null for exams taken before version 1.6, which recorded nothing.
  focusLossCount: number | null;
  reconnects: number;
}

export const summarizeNetwork = (records: IpRecord[]): NetworkSummary => ({
  publicIps: unique(records.map((record) => record.public_ip)),
  lanIps: unique(records.flatMap((record) => record.lan_ips)),
  deviceNames: unique(records.map((record) => record.device_name)),
  focusLossCount: records.length ? Math.max(...records.map((record) => record.focus_loss_count)) : null,
  reconnects: records.filter((record) => record.event === "reconnect").length
});

/** Server time when there is a record, otherwise what the student's computer reported. */
export const startedAt = (report: ReportListItem): string | null =>
  report.ip_records.find((record) => record.event === "start")?.created_at ?? report.exam_started_at;

export const submittedAt = (report: ReportListItem): string | null =>
  report.ip_records.find((record) => record.event === "submit")?.created_at ?? report.exam_finished_at ?? report.created_at;

const time = (value: string | null): number => (value ? new Date(value).getTime() || 0 : 0);

export const groupReports = (reports: ReportListItem[]): ExamGroup[] => {
  const byTitle = new Map<string, ReportListItem[]>();
  for (const report of reports) {
    const title = report.exam_title || "未知考试";
    byTitle.set(title, [...(byTitle.get(title) ?? []), report]);
  }
  return [...byTitle].map(([title, group]) => {
    const graded = group.filter((report) => report.grading_status === "graded");
    const byStart = [...group].sort((a, b) => time(startedAt(a)) - time(startedAt(b)));
    const bySubmit = [...group].sort((a, b) => time(submittedAt(a)) - time(submittedAt(b)));
    return {
      title,
      reports: group,
      studentCount: new Set(group.map((report) => report.student_id)).size,
      pendingCount: group.length - graded.length,
      averageScore: graded.length ? graded.reduce((sum, report) => sum + report.score, 0) / graded.length : null,
      firstStart: startedAt(byStart[0]),
      lastSubmit: submittedAt(bySubmit[bySubmit.length - 1])
    };
  }).sort((a, b) => time(b.lastSubmit) - time(a.lastSubmit));
};

/** Every word has to occur somewhere in the name, the student id, an IP address or the computer name. */
export const matchesSearch = (report: ReportListItem, query: string): boolean => {
  const { publicIps, lanIps, deviceNames } = summarizeNetwork(report.ip_records);
  const text = [report.student_name, report.student_id, ...publicIps, ...lanIps, ...deviceNames].join(" ").toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => text.includes(word));
};

export type SortField = "name" | "studentId" | "score" | "start" | "submit" | "publicIp" | "lanIp" | "device" | "focusLoss";
export type SortDirection = "asc" | "desc";

const chinese = new Intl.Collator("zh-CN", { numeric: true });
const sortValue: Record<SortField, (report: ReportListItem) => string | number | null> = {
  name: (report) => report.student_name || null,
  studentId: (report) => report.student_id || null,
  score: (report) => (report.grading_status === "graded" ? report.score : null),
  start: (report) => time(startedAt(report)) || null,
  submit: (report) => time(submittedAt(report)) || null,
  publicIp: (report) => summarizeNetwork(report.ip_records).publicIps[0] ?? null,
  lanIp: (report) => summarizeNetwork(report.ip_records).lanIps[0] ?? null,
  device: (report) => summarizeNetwork(report.ip_records).deviceNames[0] ?? null,
  focusLoss: (report) => summarizeNetwork(report.ip_records).focusLossCount
};

/** Rows without a value stay at the end in both directions. Equal rows are ordered by student id. */
export const sortReports = (reports: ReportListItem[], field: SortField, direction: SortDirection): ReportListItem[] => {
  const sign = direction === "asc" ? 1 : -1;
  return reports
    .map((report) => ({ report, value: sortValue[field](report) }))
    .sort((a, b) => {
      if (a.value === null || b.value === null) {
        if (a.value !== b.value) return a.value === null ? 1 : -1;
      } else {
        // "numeric" puts 10.0.0.9 before 10.0.0.10.
        const order = typeof a.value === "number" && typeof b.value === "number"
          ? a.value - b.value
          : chinese.compare(String(a.value), String(b.value));
        if (order) return order * sign;
      }
      return chinese.compare(a.report.student_id, b.report.student_id) || a.report.id - b.report.id;
    })
    .map(({ report }) => report);
};

export const EVENT_LABELS: Record<IpRecord["event"], string> = { start: "开考", reconnect: "断线重连", submit: "交卷" };

/** Two sheets: one row per answer sheet, and one row per recorded address. */
export const buildReportSheets = (reports: ReportListItem[]): Sheet[] => [
  {
    name: "成绩",
    columns: [
      { title: "姓名", width: 12 },
      { title: "学号", width: 15 },
      { title: "分数", width: 8 },
      { title: "状态", width: 9 },
      { title: "开考时间", width: 20 },
      { title: "交卷时间", width: 20 },
      { title: "公网 IP", width: 18 },
      { title: "局域网 IP", width: 18 },
      { title: "电脑名", width: 18 },
      { title: "切屏次数", width: 10 },
      { title: "断线重连次数", width: 14 },
      { title: "考试名称", width: 40 }
    ],
    rows: reports.map((report) => {
      const network = summarizeNetwork(report.ip_records);
      return [
        report.student_name,
        report.student_id,
        report.grading_status === "graded" ? report.score : null,
        report.grading_status === "graded" ? "已评分" : "待评分",
        formatDateTime(startedAt(report)),
        formatDateTime(submittedAt(report)),
        network.publicIps.join("、"),
        network.lanIps.join("、"),
        network.deviceNames.join("、"),
        network.focusLossCount,
        report.ip_records.length ? network.reconnects : null,
        report.exam_title
      ];
    })
  },
  {
    name: "IP 记录",
    columns: [
      { title: "姓名", width: 12 },
      { title: "学号", width: 15 },
      { title: "时间", width: 20 },
      { title: "事件", width: 10 },
      { title: "公网 IP", width: 18 },
      { title: "局域网 IP", width: 24 },
      { title: "电脑名", width: 18 },
      { title: "切屏次数", width: 10 },
      { title: "中断秒数", width: 10 },
      { title: "软件版本", width: 10 }
    ],
    rows: reports.flatMap((report) =>
      report.ip_records.map((record) => [
        report.student_name,
        report.student_id,
        formatDateTime(record.created_at),
        EVENT_LABELS[record.event],
        record.public_ip,
        record.lan_ips.join("、"),
        record.device_name,
        record.focus_loss_count,
        record.offline_seconds,
        record.app_version
      ])
    )
  }
];
