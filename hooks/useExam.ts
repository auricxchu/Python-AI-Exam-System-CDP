import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GradedSheet } from '../types';
import { getIpc } from '../services/electronBridge';
import {
  buildReport,
  ExamDraft,
  recordReconnect,
  removeDraft,
  saveDraft,
  saveResult,
  serverNow,
  submitSheet
} from '../services/examSessionService';
import { FunctionCallError } from '../services/functionClient';
import { gradeSheet } from '../services/gradingService';

// The whole exam without any UI: answers, clock, interruptions, hand-in and grading.
//   answering   the student works, every change is saved on this computer
//   delivering  handed in, the sheet is on its way to the server
//   grading     the server has the sheet, the AI grades it
//   finished    there is a result, or the sheet waits to be graded later
export type ExamPhase = 'answering' | 'delivering' | 'grading' | 'finished';

const SAVE_DELAY_MS = 400;
const CLOCK_SAVE_INTERVAL_MS = 5_000;
// Short drops happen on school networks all the time. After this the paper is hidden and the clock stops.
const PAUSE_AFTER_OFFLINE_MS = 30_000;
// Switching to the exam window mode can itself move the focus for a moment.
const FOCUS_GRACE_MS = 2_000;
const GRADING_RETRY_DELAYS_MS = [20_000, 40_000, 80_000, 160_000];
// Far more than anybody types in an exam, but a sheet with a huge pasted text would be refused by the server.
const MAX_ANSWER_CHARS = 100_000;

const describeDeliveryProblem = (error: unknown): string => {
  if (!navigator.onLine) return '网络断开了，答卷还没有传到服务器。';
  if (error instanceof FunctionCallError && error.status > 0) return `服务器没有收下答卷（${error.status}：${error.code}）。`;
  return '连不上服务器，答卷还没有传上去。';
};

export function useExam(initial: ExamDraft, options: { onHandIn?: () => void } = {}) {
  // The draft changes many times per second and is read by timers, so it lives in a ref.
  const draftRef = useRef(initial);
  const [answers, setAnswers] = useState(initial.answers);
  const [marked, setMarked] = useState(initial.marked);
  const [secondsLeft, setSecondsLeft] = useState(Math.ceil(initial.secondsLeft));
  const [focusLossCount, setFocusLossCount] = useState(initial.focusLossCount);
  const [saveState, setSaveState] = useState<{ at: number | null; failed: boolean }>({ at: null, failed: false });
  const [phase, setPhase] = useState<ExamPhase>(initial.submittedAt ? 'delivering' : 'answering');
  const [isPaused, setIsPaused] = useState(false);
  const [deliveryProblem, setDeliveryProblem] = useState<string | null>(null);
  const [progress, setProgress] = useState({ done: 0, total: initial.questions.length });
  const [graded, setGraded] = useState<GradedSheet | null>(null);
  const [isRegrading, setIsRegrading] = useState(false);
  const [resultStored, setResultStored] = useState<boolean | null>(null);

  const onHandInRef = useRef(options.onHandIn);
  onHandInRef.current = options.onHandIn;

  // ─── Saving ───

  const saveTimer = useRef<number | null>(null);

  const saveNow = useCallback(async () => {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    // Never goes back, not even with the computer's clock: the copy with the latest time counts.
    draftRef.current = { ...draftRef.current, savedAt: Math.max(Date.now(), draftRef.current.savedAt + 1) };
    const saved = await saveDraft(draftRef.current);
    setSaveState((previous) => ({ at: saved ? Date.now() : previous.at, failed: !saved }));
  }, []);

  const change = useCallback((changes: Partial<ExamDraft>) => {
    draftRef.current = { ...draftRef.current, ...changes };
    if (saveTimer.current === null) saveTimer.current = window.setTimeout(saveNow, SAVE_DELAY_MS);
  }, [saveNow]);

  const setAnswer = useCallback((questionId: string, code: string) => {
    if (draftRef.current.submittedAt) return;
    const next = { ...draftRef.current.answers, [questionId]: code };
    setAnswers(next);
    change({ answers: next });
  }, [change]);

  const toggleMarked = useCallback((questionId: string) => {
    const next = { ...draftRef.current.marked, [questionId]: !draftRef.current.marked[questionId] };
    setMarked(next);
    change({ marked: next });
  }, [change]);

  // ─── Hand-in ───

  /** The first call counts. The answers and the time are fixed here, before anything is sent or graded. */
  const handIn = useCallback(() => {
    const draft = draftRef.current;
    if (draft.submittedAt) return;
    draftRef.current = {
      ...draft,
      answers: Object.fromEntries(Object.entries(draft.answers).map(([id, code]) => [id, code.slice(0, MAX_ANSWER_CHARS)])),
      submittedAt: serverNow(draft)
    };
    void saveNow();
    onHandInRef.current?.();
    setPhase('delivering');
  }, [saveNow]);

  // ─── Clock and interruptions ───

  useEffect(() => {
    if (phase !== 'answering') return;
    void saveNow();

    let offlineSince: number | null = navigator.onLine ? null : performance.now();
    let lastTick = performance.now();
    let lastSave = lastTick;

    // Counts elapsed time instead of ticks: a busy or minimized window delays timers.
    // While offline only the time up to the pause counts, however late this runs.
    const tick = () => {
      const now = performance.now();
      const pausesAt = offlineSince === null ? Infinity : offlineSince + PAUSE_AFTER_OFFLINE_MS;
      const passed = Math.max(0, Math.min(now, pausesAt) - lastTick);
      lastTick = now;
      setIsPaused(now > pausesAt);
      if (passed === 0) return;

      const left = Math.max(0, draftRef.current.secondsLeft - passed / 1000);
      draftRef.current = { ...draftRef.current, secondsLeft: left };
      setSecondsLeft(Math.ceil(left));
      if (left === 0) {
        handIn();
      } else if (now - lastSave > CLOCK_SAVE_INTERVAL_MS) {
        lastSave = now;
        void saveNow();
      }
    };

    const handleOffline = () => {
      offlineSince ??= performance.now();
    };
    const handleOnline = () => {
      if (offlineSince === null) return;
      tick();
      recordReconnect(draftRef.current, Math.round((performance.now() - offlineSince) / 1000));
      offlineSince = null;
      setIsPaused(false);
    };

    const timer = window.setInterval(tick, 250);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      setIsPaused(false);
    };
  }, [phase, handIn, saveNow]);

  useEffect(() => {
    const ipc = getIpc();
    if (phase !== 'answering' || !ipc) return;
    const since = performance.now();
    const handleWarning = (_event: unknown, payload: { leftWindow?: boolean }) => {
      if (!payload?.leftWindow || performance.now() - since < FOCUS_GRACE_MS) return;
      const count = draftRef.current.focusLossCount + 1;
      setFocusLossCount(count);
      change({ focusLossCount: count });
    };
    ipc.on('exam-security-warning', handleWarning);
    return () => ipc.removeListener('exam-security-warning', handleWarning);
  }, [phase, change]);

  // ─── Delivery ───

  const retryNowRef = useRef<() => void>(() => {});
  const retryDelivery = useCallback(() => retryNowRef.current(), []);

  useEffect(() => {
    if (phase !== 'delivering') return;
    let cancelled = false;
    const waitBeforeRetry = (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, ms);
        retryNowRef.current = () => {
          window.clearTimeout(timer);
          resolve();
        };
      });

    const deliver = async () => {
      for (let attempt = 0; !cancelled; attempt++) {
        try {
          const draft = draftRef.current;
          const { showReferenceAnswers } = await submitSheet(draft);
          if (cancelled) return;
          draftRef.current = { ...draft, showReferenceAnswers: draft.showReferenceAnswers && showReferenceAnswers !== false };
          void removeDraft(draft.sessionId);
          setDeliveryProblem(null);
          setPhase('grading');
          return;
        } catch (error) {
          if (cancelled) return;
          console.warn('Hand-in failed, attempt', attempt + 1, error);
          if (attempt >= 1) setDeliveryProblem(describeDeliveryProblem(error));
          await waitBeforeRetry(Math.min(20_000, 1_500 * 2 ** attempt));
        }
      }
    };
    void deliver();
    window.addEventListener('online', retryDelivery);
    return () => {
      cancelled = true;
      window.removeEventListener('online', retryDelivery);
    };
  }, [phase, retryDelivery]);

  // ─── Grading ───

  const runGrading = useCallback(async (earlier?: GradedSheet) => {
    const draft = draftRef.current;
    const sheet = await gradeSheet(draft.questions, draft.answers, {
      provider: draft.provider,
      withReferenceAnswers: draft.showReferenceAnswers,
      earlier: earlier?.results,
      onProgress: (done, total) => setProgress({ done, total })
    });
    setGraded(sheet);
    setPhase('finished');
    // Without this the teacher sees "waiting to be graded" and grades the stored sheet again.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const stored = await saveResult(draft, sheet);
        if (stored) setGraded(stored);
        setResultStored(true);
        return;
      } catch (error) {
        console.warn('The result could not be stored:', error);
        await new Promise((resolve) => window.setTimeout(resolve, 2_000 * (attempt + 1)));
      }
    }
    setResultStored(false);
  }, []);

  useEffect(() => {
    if (phase === 'grading') void runGrading();
  }, [phase, runGrading]);

  // Questions the AI did not answer are tried again a few times while the result page is open.
  const gradingRetries = useRef(0);
  useEffect(() => {
    if (phase !== 'finished' || graded?.gradingStatus !== 'pending') return;
    const delay = GRADING_RETRY_DELAYS_MS[gradingRetries.current];
    if (delay === undefined) return;
    const timer = window.setTimeout(async () => {
      gradingRetries.current += 1;
      setIsRegrading(true);
      await runGrading(graded);
      setIsRegrading(false);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [phase, graded, runGrading]);

  const report = useMemo(
    () => (graded ? buildReport(draftRef.current, graded) : null),
    [graded]
  );

  return {
    answers,
    setAnswer,
    marked,
    toggleMarked,
    secondsLeft,
    isPaused,
    focusLossCount,
    savedAt: saveState.at,
    saveFailed: saveState.failed,
    phase,
    handIn,
    deliveryProblem,
    retryDelivery,
    progress,
    graded,
    isRegrading,
    resultStored,
    report,
    getDraft: useCallback(() => draftRef.current, [])
  };
}
