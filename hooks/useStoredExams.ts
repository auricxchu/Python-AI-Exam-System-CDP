import { useEffect, useState } from 'react';
import { canResume, deliverWaitingSheets, loadDrafts } from '../services/examSessionService';

const RETRY_MS = 30_000;

/**
 * Looks after the exams that were left on this computer. Sheets that were handed in without a connection are
 * sent as soon as possible. `active` is false during an exam, which looks after its own sheet.
 */
export function useStoredExams(active: boolean) {
  const [waitingSheets, setWaitingSheets] = useState(0);
  const [hasUnfinishedExam, setHasUnfinishedExam] = useState(false);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let timer: number | undefined;

    const check = async () => {
      window.clearTimeout(timer);
      const drafts = await loadDrafts();
      if (cancelled) return;
      setHasUnfinishedExam(drafts.some(canResume));
      setWaitingSheets(drafts.filter((draft) => draft.submittedAt).length);
      const left = await deliverWaitingSheets(drafts);
      if (cancelled) return;
      setWaitingSheets(left);
      if (left > 0) timer = window.setTimeout(check, RETRY_MS);
    };

    void check();
    window.addEventListener('online', check);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.removeEventListener('online', check);
    };
  }, [active]);

  return { waitingSheets, hasUnfinishedExam };
}
