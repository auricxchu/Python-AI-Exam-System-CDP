import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle, Circle, Download, Home, Loader2, RefreshCw } from 'lucide-react';
import { useExam } from '../hooks/useExam';
import { buildReport } from '../services/examSessionService';
import { DesktopExport, exportReportToDesktop } from '../services/reportExport';
import { Button } from './ui';

// The sheet is safe on the server by then. Nobody has to sit and wait for a slow AI.
const LEAVE_AFTER_MS = 45_000;

interface HandInScreenProps {
  exam: ReturnType<typeof useExam>;
  theme: 'light' | 'dark';
  onExit: () => void;
}

/** Between the hand-in and the result: the sheet goes to the server first, then the AI grades it. */
const HandInScreen: React.FC<HandInScreenProps> = ({ exam, theme, onExit }) => {
  const isDelivered = exam.phase !== 'delivering';
  const [canLeave, setCanLeave] = useState(false);
  const [exported, setExported] = useState<DesktopExport | null>(null);
  // Without a copy on this computer, the answers exist only on this page.
  const isOnlyCopy = exam.saveFailed && !exported?.success;
  const isLight = theme === 'light';
  const mutedClass = isLight ? 'text-slate-600' : 'text-slate-400';

  useEffect(() => {
    if (!isDelivered) return;
    const timer = window.setTimeout(() => setCanLeave(true), LEAVE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [isDelivered]);

  const steps = [
    { label: isDelivered ? '答卷已经交上去了' : '正在上交答卷', done: isDelivered, active: !isDelivered },
    { label: `AI 阅卷${isDelivered ? ` ${exam.progress.done} / ${exam.progress.total}` : ''}`, done: false, active: isDelivered }
  ];

  return (
    <div className={`h-screen w-full flex flex-col items-center justify-center gap-6 p-6 ${
      isLight ? 'bg-gradient-to-br from-slate-100 via-white to-blue-100 text-slate-900' : 'bg-gradient-to-br from-slate-900 via-[#0f172a] to-[#1e1b4b] text-white'
    }`}>
      {exam.deliveryProblem ? (
        <div className="max-w-lg text-center space-y-4" data-testid="delivery-problem">
          <AlertTriangle className="w-14 h-14 mx-auto text-amber-500" />
          <h2 className="text-2xl font-bold">答卷还没有交上去</h2>
          <p className={`text-sm leading-relaxed ${mutedClass}`}>
            {exam.deliveryProblem}
            <br />
            {exam.saveFailed
              ? '这台电脑也没能存下答卷，可能是磁盘满了。请先点“把答卷存到桌面”。'
              : '答卷已经保存在这台电脑上，系统会一直自动重试。'}
            <br />
            <b>请不要关机，先举手告诉监考老师。</b>
          </p>
          <div className="flex flex-wrap justify-center gap-3 pt-2">
            <Button onClick={exam.retryDelivery}>
              <RefreshCw className="w-4 h-4" /> 马上再试一次
            </Button>
            <Button variant="secondary" onClick={async () => setExported(await exportReportToDesktop(buildReport(exam.getDraft()), false))}>
              <Download className="w-4 h-4" /> 把答卷存到桌面
            </Button>
            <Button variant="secondary" onClick={onExit} disabled={isOnlyCopy} title="联网以后，这台电脑会自动把答卷交上去" data-testid="leave-undelivered">
              <Home className="w-4 h-4" /> 返回首页
            </Button>
          </div>
          {exported && (
            <p className={`text-xs ${exported.success ? 'text-emerald-600' : 'text-red-500'}`} data-testid="export-state">
              {exported.success ? '答卷已经存到桌面' : `没有存成功：${exported.error}`}
            </p>
          )}
        </div>
      ) : (
        <>
          <div className="w-16 h-16 relative">
            <div className={`absolute inset-0 rounded-full border-4 ${isLight ? 'border-slate-200' : 'border-slate-700'}`} />
            <div className="absolute inset-0 rounded-full border-4 border-blue-500 border-t-transparent animate-spin" />
          </div>
          <h2 className="text-2xl font-bold">{isDelivered ? '正在阅卷…' : '正在交卷…'}</h2>
          <div className="flex flex-col gap-2 text-sm" data-testid="hand-in-steps">
            {steps.map(({ label, done, active }) => (
              <div key={label} className={`flex items-center gap-2 ${done ? 'text-emerald-500' : active ? 'text-blue-500' : mutedClass}`}>
                {done ? <CheckCircle className="w-4 h-4" /> : active ? <Loader2 className="w-4 h-4 animate-spin" /> : <Circle className="w-4 h-4" />}
                {label}
              </div>
            ))}
          </div>
          {canLeave && (
            <div className="text-center space-y-3" data-testid="leave-early">
              <p className={`text-sm ${mutedClass}`}>AI 阅卷比平时慢。不等也没关系，成绩以老师公布的为准。</p>
              <Button variant="secondary" onClick={onExit} className="mx-auto">
                <Home className="w-4 h-4" /> 不等了，返回首页
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default HandInScreen;
