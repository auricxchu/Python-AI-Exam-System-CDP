import { ExamReport, GradingResult } from "../types";
import { isUngraded } from "./aiService";

const LINE = "================================================================";
const THIN_LINE = "----------------------------------------------------------------";

export const formatDateTime = (value: string | null | undefined): string => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString("zh-CN", { hour12: false }) : "-";
};

const gradingLines = (result: GradingResult, withReferenceAnswer: boolean): string[] => {
  const lines = [`[得分率]: ${result.score} / 100`];
  if (result.skillCompletions?.length) {
    lines.push("[能力完成度]");
    result.skillCompletions.forEach((skill, index) => {
      const item = result.rubricUsed?.[index]?.skillId === skill.skillId
        ? result.rubricUsed[index]
        : result.rubricUsed?.find((entry) => entry.skillId === skill.skillId);
      const points = item ? `（${Math.round(item.score * skill.completion)}/${item.score}）` : "";
      lines.push(`- ${item?.description || skill.skillId}: ${Math.round(skill.completion * 100)}%${points}`);
    });
  } else if (result.detectedTags?.length) {
    lines.push("[扣分明细]");
    result.detectedTags.forEach((tag) => lines.push(`- ${tag.label} (-${tag.weight}%): ${tag.evidence}`));
  }
  lines.push(
    `[做得好的点]: ${result.summary?.highlights || "-"}`,
    `[主要失分点]: ${result.summary?.mainIssues || "-"}`,
    `[下一步提高]: ${result.summary?.nextSteps || "-"}`
  );
  if (withReferenceAnswer && result.correctedAnswer) lines.push("[AI 参考答案]", result.correctedAnswer);
  return lines;
};

/** The report as plain text. Also works for sheets that are not graded yet. */
export const buildReportText = (report: ExamReport, options: { withReferenceAnswers: boolean }): string => {
  const pending = report.questions.filter((question) => isUngraded(report.results?.[question.id])).length;
  const summary = report.reviewSummary;

  const lines = [
    LINE,
    "               PYTHON 智能考试系统 - 考试报告",
    LINE,
    `考生姓名: ${report.studentName || "-"}`,
    `考生学号: ${report.studentId || "-"}`,
    `考试科目: ${report.examTitle || "-"}`,
    `开始时间: ${formatDateTime(report.startTime)}`,
    `交卷时间: ${formatDateTime(report.endTime)}`,
    pending ? `最终得分: 待评分（还有 ${pending} 题没有评分）` : `最终得分: ${(report.totalScore ?? 0).toFixed(1)} 分`,
    LINE
  ];
  if (summary) {
    lines.push(
      "[阅卷总结]",
      `总体评价: ${summary.overview}`,
      `做得好的点: ${summary.strengths.join("；")}`,
      `主要失分点: ${summary.weaknesses.join("；")}`,
      `下一步提高: ${summary.nextSteps.join("；")}`,
      LINE
    );
  }
  lines.push("");

  report.questions.forEach((question, index) => {
    const result = report.results?.[question.id];
    lines.push(
      `题目 ${index + 1}: ${question.title} (${question.difficulty}) - [${question.points ?? 0}分]`,
      THIN_LINE,
      "[题目内容]",
      question.description,
      "",
      "[学生代码]",
      report.answers?.[question.id] || "(未作答)",
      "",
      ...(isUngraded(result) ? ["[得分率]: 待评分"] : gradingLines(result!, options.withReferenceAnswers)),
      ""
    );
  });

  lines.push(LINE, "End of Report");
  return lines.join("\n");
};

export const safeFileName = (name: string): string => name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim() || "未命名";
