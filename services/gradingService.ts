import { ExamReport, GradedSheet, GradingResult, Question } from "../types";
import {
  AiProvider,
  buildExamReviewSummary,
  createBlankGradingResult,
  createFailedGradingResult,
  generateReferenceAnswer,
  gradeQuestion,
  isUngraded
} from "./aiService";

// Used by the exam app right after the hand-in and by the teacher when a sheet is graded again.

const RETRY_DELAYS_MS = [2_000, 6_000];

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface GradingOptions {
  provider: AiProvider;
  // Also write reference answers for questions the student left empty.
  withReferenceAnswers: boolean;
  // Results of an earlier attempt. Questions that already have a score are not graded again.
  earlier?: Record<string, GradingResult>;
  onProgress?: (done: number, total: number) => void;
}

export const isBlankAnswer = (question: Question, code: string | undefined): boolean =>
  !code?.trim() || code === question.template;

const gradeOne = async (question: Question, code: string | undefined, options: GradingOptions): Promise<GradingResult> => {
  const { title, description, template, rubric } = question;
  if (isBlankAnswer(question, code)) {
    const referenceAnswer = options.withReferenceAnswers
      ? await generateReferenceAnswer(title, description, template, options.provider)
      : null;
    return createBlankGradingResult(referenceAnswer ?? undefined);
  }

  for (let attempt = 0; ; attempt++) {
    try {
      return await gradeQuestion(title, description, code!, options.provider, rubric);
    } catch (error) {
      console.warn(`Grading "${title}" failed, attempt ${attempt + 1}:`, error);
      if (attempt >= RETRY_DELAYS_MS.length) {
        return createFailedGradingResult(navigator.onLine ? "AI 阅卷服务暂时没有响应。" : "网络断开了，没有连上 AI 阅卷服务。");
      }
      await wait(RETRY_DELAYS_MS[attempt] + Math.random() * 1_000);
    }
  }
};

/** Points earned for one question, rounded the way they are shown on the report. */
export const pointsFor = (question: Question, result: GradingResult): number =>
  Number(((result.score / 100) * (question.points ?? 0)).toFixed(1));

export const gradeSheet = async (
  questions: Question[],
  answers: Record<string, string>,
  options: GradingOptions
): Promise<GradedSheet> => {
  let done = 0;
  options.onProgress?.(done, questions.length);

  const results = Object.fromEntries(
    await Promise.all(
      questions.map(async (question) => {
        const earlier = options.earlier?.[question.id];
        const result = isUngraded(earlier) ? await gradeOne(question, answers[question.id], options) : earlier!;
        options.onProgress?.(++done, questions.length);
        return [question.id, result] as const;
      })
    )
  );

  const complete = questions.every((question) => !isUngraded(results[question.id]));
  const total = questions.reduce((sum, question) => sum + (results[question.id].score / 100) * (question.points ?? 0), 0);
  return {
    results,
    reviewSummary: complete ? buildExamReviewSummary(results, questions) : null,
    totalScore: Number(total.toFixed(1)),
    gradingStatus: complete ? "graded" : "pending"
  };
};

/**
 * Grades a stored sheet again. `onlyUngraded` keeps every score that is already there;
 * otherwise all answered questions get a new score.
 */
export const regradeReport = (
  report: ExamReport,
  provider: AiProvider,
  options: { onlyUngraded: boolean; onProgress?: (done: number, total: number) => void }
): Promise<GradedSheet> =>
  gradeSheet(report.questions, report.answers, {
    provider,
    withReferenceAnswers: false,
    earlier: options.onlyUngraded
      ? report.results
      : Object.fromEntries(Object.entries(report.results).filter(([, result]) => result.blank)),
    onProgress: options.onProgress
  });
