export type UpdateStatus = 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'error' | 'up-to-date';

export type Difficulty = "简单" | "中等" | "困难";
export type ExamAssemblyMode = "random" | "manual";

// ─── Skill-based scoring (new) ───

export interface SkillRubric {
  skillId: string;
  description: string;
  score: number;
}

export interface SkillCompletion {
  skillId: string;
  completion: number;     // 0.0 ~ 1.0
  evidence?: string;
}

export type LightDeductionCode = "SYN_PARSE" | "SYN_MINOR" | "RUN_VAR" | "RUN_TYPE" | "STY_NAME";

export interface LightDeductionHit {
  code: LightDeductionCode;
  label: string;
  category: "syntax" | "runtime" | "style";
  weight: number;
  evidence: string;
}

// ─── Question ───

export interface Question {
  id: string;
  title: string;
  difficulty: Difficulty;
  description: string;
  template: string;
  points?: number;
  imageUrl?: string;
  rubric?: SkillRubric[];
}

// ─── Exam config ───

export interface RuleSettings {
  [key: string]: {
    count: number;
    points: number;
  };
}

export interface ManualPaperQuestion {
  questionId: string;
  points: number;
}

export interface ExamConfig {
  // Which saved version this is. Not part of the stored data, see saveExamConfig.
  version?: number;
  examTitle: string;
  accessKey?: string;
  adminPasswordHash?: string;
  adminPasswordUpdatedAt?: string;
  duration: number;
  questionBank: Question[];
  ruleSettings: RuleSettings;
  assemblyMode: ExamAssemblyMode;
  manualPaperQuestions: ManualPaperQuestion[];
  // Both default to true when missing: that is how every version before 1.6 behaved.
  showReferenceAnswers?: boolean;
  allowRetake?: boolean;
}

// ─── Legacy deduction types (kept for backward compat with old reports) ───

export type DeductionCategory = "syntax" | "logic" | "runtime" | "style";

export type DeductionCode =
  | "SYN_MINOR"
  | "SYN_BLOCK"
  | "LOG_MISS"
  | "LOG_WRONG"
  | "RUN_VAR"
  | "RUN_TYPE"
  | "STY_NAME";

export interface DeductionRule {
  code: DeductionCode;
  label: string;
  category: DeductionCategory;
  weight: number;
  description: string;
}

export interface DeductionHit {
  code: DeductionCode;
  label: string;
  category: DeductionCategory;
  weight: number;
  evidence: string;
}

export interface GradingSummary {
  highlights: string;
  mainIssues: string;
  nextSteps: string;
}

export interface ScoreBreakdown {
  rawScore: number;
  finalScore: number;
  deductionTotal: number;
  floorApplied: boolean;
  categoryTotals: Record<DeductionCategory, number>;
}

// ─── Grading result (expanded with skill-based fields) ───

export interface GradingResult {
  passed: boolean;
  score: number;
  fullScore: number;
  earnedScore: number;
  blank: boolean;
  // The AI gave no usable answer. The question still has to be graded, its score of 0 means nothing.
  failed?: boolean;
  correctedAnswer?: string;

  // Skill-based scoring. The deduction fields are retained as optional data so
  // reports created by earlier versions can still be displayed.
  skillCompletions: SkillCompletion[];
  rubricUsed: SkillRubric[];
  skillScore: number;
  lightDeductions?: LightDeductionHit[];
  deductionTotal?: number;

  // Legacy fields (derived from new fields for backward compat)
  pathHit: boolean;
  detectedTags: DeductionHit[];
  scoreBreakdown: ScoreBreakdown;
  summary: GradingSummary;
  logic_feedback: string;
  quality_feedback: string;
  suggestion: string;
}

// ─── Exam report ───

export interface ExamReviewSummary {
  overview: string;
  strengths: string[];
  weaknesses: string[];
  nextSteps: string[];
}

// "pending": the sheet is stored, but at least one question still has to be graded.
export type GradingStatus = "pending" | "graded";

export interface ExamReport {
  sessionId?: string;
  gradingStatus?: GradingStatus;
  timestamp: string;
  totalScore: number;
  examTitle: string;
  startTime: string;
  endTime: string;
  studentName: string;
  studentId: string;
  results: Record<string, GradingResult>;
  reviewSummary?: ExamReviewSummary;
  questions: Question[];
  answers: Record<string, string>;
  // Set by the server whenever a grading is stored.
  gradedAt?: string;
}

export interface GradedSheet {
  results: Record<string, GradingResult>;
  reviewSummary: ExamReviewSummary | null;
  totalScore: number;
  gradingStatus: GradingStatus;
}

// ─── Teacher's report list ───

export interface IpRecord {
  created_at: string;
  event: "start" | "reconnect" | "submit";
  public_ip: string | null;
  lan_ips: string[];
  device_name: string;
  app_version: string;
  focus_loss_count: number;
  offline_seconds: number;
}

export interface ReportListItem {
  id: number;
  created_at: string;
  student_id: string;
  student_name: string;
  score: number;
  exam_title: string | null;
  exam_started_at: string | null;
  exam_finished_at: string | null;
  session_id: string | null;
  grading_status: GradingStatus;
  // Oldest first. Empty for exams taken before version 1.6.
  ip_records: IpRecord[];
}

export interface ExamFeedbackPayload {
  category: "technical" | "grading" | "other";
  message: string;
  studentName: string;
  studentId: string;
  examTitle: string;
  startTime: string;
  endTime: string;
  score: number;
  aiProvider?: string;
  reportUrl?: string;
  examContext?: Record<string, unknown>;
  clientContext?: Record<string, unknown>;
}

export interface Notification {
  message: string;
  type: "success" | "warning" | "error";
}
