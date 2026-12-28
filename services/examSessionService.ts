import { ExamConfig, ExamReport, GradedSheet, Question } from "../types";
import { AiProvider } from "./aiTypes";
import { getIpc } from "./electronBridge";
import { buildExamQuestions } from "./examConfigService";
import { callFunction, FunctionCallError } from "./functionClient";
import pkg from "../package.json";

// ─── The exam on this computer ───

/** Everything needed to go on with an exam after a crash or a power cut, and to hand it in later. */
export interface ExamDraft {
  sessionId: string;
  examTitle: string;
  studentId: string;
  studentName: string;
  questions: Question[];
  durationMinutes: number;
  showReferenceAnswers: boolean;
  provider: AiProvider;
  // Server time. `clockOffsetMs` is what has to be added to this computer's clock to get it.
  startTime: string;
  clockOffsetMs: number;
  answers: Record<string, string>;
  marked: Record<string, boolean>;
  secondsLeft: number;
  focusLossCount: number;
  savedAt: number;
  // Set once the student has handed in. The draft then waits until the server has the sheet.
  submittedAt?: string;
}

const STORAGE_PREFIX = "pyexam_draft_";
const RESUME_LIMIT_MS = 12 * 60 * 60 * 1000;

const isDraft = (value: any): value is ExamDraft =>
  typeof value?.sessionId === "string" &&
  typeof value.studentId === "string" &&
  typeof value.savedAt === "number" &&
  typeof value.secondsLeft === "number" &&
  Array.isArray(value.questions) &&
  value.questions.length > 0 &&
  typeof value.answers === "object" &&
  value.answers !== null;

/**
 * Saves to localStorage and, through Electron, to a file. Chromium writes localStorage to disk only seconds
 * later, the file is on disk when the promise resolves. Returns false when neither copy could be written.
 */
export const saveDraft = async (draft: ExamDraft): Promise<boolean> => {
  const json = JSON.stringify(draft);
  let saved = false;
  try {
    localStorage.setItem(STORAGE_PREFIX + draft.sessionId, json);
    saved = true;
  } catch (error) {
    console.warn("Draft: localStorage is full", error);
  }
  const ipc = getIpc();
  if (!ipc) return saved;
  try {
    await ipc.invoke("exam-draft-save", draft.sessionId, json);
    return true;
  } catch (error) {
    console.error("Draft: file could not be written", error);
    return saved;
  }
};

export const removeDraft = async (sessionId: string): Promise<void> => {
  localStorage.removeItem(STORAGE_PREFIX + sessionId);
  await getIpc()?.invoke("exam-draft-remove", sessionId).catch((error) => console.error("Draft: not removed", error));
};

/** All drafts on this computer, newest first. When a draft exists in both places the newer copy counts. */
export const loadDrafts = async (): Promise<ExamDraft[]> => {
  const texts: string[] = await (getIpc()?.invoke("exam-draft-list").catch(() => []) ?? []);
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (key?.startsWith(STORAGE_PREFIX)) texts.push(localStorage.getItem(key) ?? "");
  }

  const newest = new Map<string, ExamDraft>();
  for (const text of texts) {
    try {
      const draft = JSON.parse(text);
      if (isDraft(draft) && draft.savedAt > (newest.get(draft.sessionId)?.savedAt ?? 0)) newest.set(draft.sessionId, draft);
    } catch {
      // Cut off while writing. The other copy is still complete.
    }
  }
  return [...newest.values()].sort((a, b) => b.savedAt - a.savedAt);
};

/** Started on this computer today and never handed in. */
export const canResume = (draft: ExamDraft): boolean =>
  !draft.submittedAt && Date.now() - draft.savedAt < RESUME_LIMIT_MS;

export const serverNow = (draft: Pick<ExamDraft, "clockOffsetMs">): string =>
  new Date(Date.now() + draft.clockOffsetMs).toISOString();

export const buildReport = (draft: ExamDraft, graded?: GradedSheet): ExamReport => {
  const endTime = draft.submittedAt ?? serverNow(draft);
  return {
    sessionId: draft.sessionId,
    gradingStatus: graded?.gradingStatus ?? "pending",
    timestamp: endTime,
    totalScore: graded?.totalScore ?? 0,
    examTitle: draft.examTitle,
    startTime: draft.startTime,
    endTime,
    studentName: draft.studentName,
    studentId: draft.studentId,
    results: graded?.results ?? {},
    reviewSummary: graded?.reviewSummary ?? undefined,
    questions: draft.questions,
    answers: draft.answers
  };
};

// ─── Calls to the server ───

interface DeviceInfo {
  lanIps: string[];
  deviceName: string;
}

const getDevice = async () => {
  const info: DeviceInfo = (await getIpc()?.invoke("device-info").catch(() => null)) ?? { lanIps: [], deviceName: "" };
  return { ...info, appVersion: pkg.version };
};

type Identity = Pick<ExamDraft, "sessionId" | "examTitle" | "studentId" | "studentName">;

const callSession = async <T>(
  action: "start" | "reconnect" | "submit" | "result",
  { sessionId, examTitle, studentId, studentName }: Identity,
  extra: Record<string, unknown>,
  timeoutMs?: number
): Promise<T> =>
  callFunction<T>(
    "exam-session",
    { action, sessionId, examTitle, studentId, studentName, device: await getDevice(), ...extra },
    { timeoutMs }
  );

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const isTemporary = (error: unknown) => error instanceof FunctionCallError && error.isTemporary;

const START_ATTEMPTS = 3;

/** Checks the access key and the retake rule on the server and records the IP address. Null when the server never answered. */
const askToStart = async (identity: Identity, accessKey: string): Promise<string | null> => {
  for (let attempt = 1; ; attempt++) {
    try {
      return (await callSession<{ serverTime: string }>("start", identity, { accessKey }, 10_000)).serverTime;
    } catch (error) {
      if (!isTemporary(error)) throw error;
      if (attempt === START_ATTEMPTS) return null;
      await wait(1_500);
    }
  }
};

const recordStartLater = async (identity: Identity, accessKey: string) => {
  for (let attempt = 0; attempt < 10; attempt++) {
    await wait(30_000);
    try {
      if (await askToStart(identity, accessKey)) return;
    } catch (error) {
      console.warn("The start was not recorded:", error);
      return;
    }
  }
};

/**
 * Puts the paper together after the server has agreed. A refusal is thrown as FunctionCallError.
 * A server that does not answer does not stop the exam: the record of the start follows when it is back.
 */
export const beginExam = async (
  config: ExamConfig,
  student: Pick<ExamDraft, "studentId" | "studentName">,
  accessKey: string,
  provider: AiProvider
): Promise<ExamDraft> => {
  const identity = { ...student, sessionId: crypto.randomUUID(), examTitle: config.examTitle.trim() };
  const serverTime = await askToStart(identity, accessKey);
  if (!serverTime) void recordStartLater(identity, accessKey);

  const questions = buildExamQuestions(config);
  const startTime = serverTime ?? new Date().toISOString();
  return {
    ...identity,
    questions,
    durationMinutes: config.duration,
    showReferenceAnswers: config.showReferenceAnswers !== false,
    provider,
    startTime,
    clockOffsetMs: Date.parse(startTime) - Date.now(),
    answers: Object.fromEntries(questions.map((question) => [question.id, question.template])),
    marked: {},
    secondsLeft: config.duration * 60,
    focusLossCount: 0,
    savedAt: Date.now()
  };
};

/** Records the IP address again after an interruption. It is only a record, so a failure is not reported. */
export const recordReconnect = (draft: ExamDraft, offlineSeconds: number): void => {
  callSession("reconnect", draft, { offlineSeconds, focusLossCount: draft.focusLossCount }).catch((error) =>
    console.warn("Reconnect was not recorded:", error)
  );
};

/** Stores the sheet. Safe to repeat: the server keeps the first copy of a session. */
export const submitSheet = async (draft: ExamDraft): Promise<{ showReferenceAnswers: boolean }> => {
  const receipt = await callSession<{ reportId?: number; showReferenceAnswers: boolean }>(
    "submit",
    draft,
    { report: buildReport(draft), focusLossCount: draft.focusLossCount },
    30_000
  );
  // The copy on this computer is deleted after this. A login page of the network, for example, is no receipt.
  if (typeof receipt?.reportId !== "number") throw new FunctionCallError("no_receipt", 0);
  return receipt;
};

/** Stores the result. Returns the grading on the server when the teacher has graded the sheet first. */
export const saveResult = async (draft: ExamDraft, graded: GradedSheet): Promise<GradedSheet | null> =>
  (await callSession<{ grading?: GradedSheet }>("result", draft, { report: graded }, 30_000)).grading ?? null;

/** Sends handed-in sheets that could not be delivered before. Returns how many are still left. */
export const deliverWaitingSheets = async (drafts: ExamDraft[]): Promise<number> => {
  let left = 0;
  for (const draft of drafts.filter(({ submittedAt }) => submittedAt)) {
    try {
      await submitSheet(draft);
      await removeDraft(draft.sessionId);
    } catch (error) {
      console.warn("A stored answer sheet is still waiting:", error);
      left++;
    }
  }
  return left;
};
