import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CheckCircle, ChevronDown, ChevronRight, Download, Loader2, RefreshCw } from 'lucide-react';
import type { ExamReport, GradedSheet, GradingResult, IpRecord, Question, ReportListItem } from '../types';
import { describeAdminError, getReports, isReportConflict, saveReportGrading } from '../services/adminDataService';
import { isUngraded, type AiProvider } from '../services/aiService';
import { pointsFor, regradeReport } from '../services/gradingService';
import { EVENT_LABELS } from '../services/reportList';
import { buildReportText, formatDateTime, safeFileName } from '../services/reportText';
import { downloadBlob } from '../services/fileExport';
import QuestionImage from './QuestionImage';
import CodeDiffViewer from './CodeDiffViewer';
import Modal from './Modal';
import { Button } from './ui';

type Theme = 'light' | 'dark';
export type OnSaved = (id: number, saved: Awaited<ReturnType<typeof saveReportGrading>>) => void;

export function reportFile(row: ReportListItem, report: ExamReport) {
  const summary = report.reviewSummary;
  // Some old reports have partial skill entries with no corresponding rubric.
  const results: ExamReport['results'] = {};
  for (const [id, result] of Object.entries(report.results ?? {})) {
    if (!result) continue;
    results[id] = {
      ...result,
      skillCompletions: result.skillCompletions?.filter(skill => skill?.skillId && Number.isFinite(skill.completion)) ?? [],
      rubricUsed: result.rubricUsed?.filter(item => item?.skillId && Number.isFinite(item.score)) ?? [],
      detectedTags: result.detectedTags?.filter(tag => tag?.label && Number.isFinite(tag.weight)) ?? []
    };
  }
  const text = buildReportText({
    ...report,
    results,
    studentName: report.studentName || row.student_name,
    studentId: report.studentId || row.student_id,
    examTitle: report.examTitle || row.exam_title || '',
    totalScore: report.totalScore ?? row.score,
    startTime: report.startTime || row.exam_started_at || '',
    endTime: report.endTime || row.exam_finished_at || '',
    questions: report.questions?.filter(Boolean) ?? [],
    reviewSummary: summary ? {
      ...summary,
      strengths: summary.strengths ?? [],
      weaknesses: summary.weaknesses ?? [],
      nextSteps: summary.nextSteps ?? []
    } : undefined
  }, { withReferenceAnswers: true });
  return { name: safeFileName(`${row.student_id}_${row.student_name}_成绩单.txt`), text };
}

export function downloadText(file: { name: string; text: string }) {
  downloadBlob(file.name, new Blob([file.text], { type: 'text/plain;charset=utf-8' }));
}

interface DialogProps {
  testId: string;
  title: string;
  isLight: boolean;
  locked?: boolean;
  wide?: boolean;
  onClose: () => void;
  children: React.ReactNode;
  footer: React.ReactNode;
}

export function ReportDialog({ testId, title, isLight, locked, wide, onClose, children, footer }: DialogProps) {
  const dialog = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const previous = document.activeElement;
    dialog.current?.focus({ preventScroll: true });
    return () => { if (previous instanceof HTMLElement) previous.focus({ preventScroll: true }); };
  }, []);

  // A focused button can disappear when grading starts or ends.
  useLayoutEffect(() => {
    if (document.activeElement === document.body) dialog.current?.focus({ preventScroll: true });
  });

  const handleKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      if (!locked) onClose();
    }
    if (event.key !== 'Tab') return;
    const buttons = event.currentTarget.querySelectorAll<HTMLElement>('button:enabled, [tabindex="0"]');
    const first = buttons[0];
    const last = buttons[buttons.length - 1];
    if (!first || event.target === event.currentTarget || event.target === (event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  };

  return (
    <div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}
      data-testid={testId} onKeyDown={handleKey}
      className="fixed inset-0 z-50 !m-0 [&_button.bg-blue-600:hover]:!bg-blue-700 [&_button.bg-red-600:hover]:!bg-red-700 [&_button.bg-slate-700:hover]:!bg-slate-600">
      <Modal isOpen title={title} hideClose={locked} closeOnOutsideClick={!locked}
        onClose={() => { if (!locked) onClose(); }}
        panelClassName={`${wide ? 'max-w-[min(92vw,1280px)]' : 'max-w-md'} flex max-h-[calc(100vh-2rem)] flex-col [&_h3]:truncate
          [&>div:last-child>button]:shrink-0 ${isLight
            ? '!border-slate-200 !bg-white text-slate-900 [&>div]:!border-slate-200 [&>div:first-child]:!bg-slate-50 [&>div:first-child>*]:!text-slate-900 [&>div:last-child]:!bg-slate-50'
            : 'text-slate-100'}`}
        bodyClassName={`min-h-0 overflow-y-auto custom-scrollbar break-words text-sm leading-relaxed ${isLight ? '!text-slate-800' : ''}`}
        footer={footer}>
        {children}
      </Modal>
    </div>
  );
}

function InfoRow({ label, value, isLight }: { label: string; value?: string | null; isLight: boolean }) {
  return (
    <div className="flex min-w-0 gap-2">
      <dt className={`shrink-0 ${isLight ? 'text-slate-600' : 'text-slate-300'}`}>{label}：</dt>
      <dd className={`min-w-0 font-medium ${isLight ? 'text-slate-900' : 'text-slate-100'}`}>{value || '—'}</dd>
    </div>
  );
}

function NetworkLog({ records, isLight }: { records: IpRecord[]; isLight: boolean }) {
  return (
    <section data-testid="ip-log">
      <h4 className="mb-2 font-bold">网络记录</h4>
      {!records.length ? (
        <p className="text-xs">这场考试没有 IP 记录（1.6 版开始记录）。</p>
      ) : (
        <div className={`custom-scrollbar max-h-48 overflow-auto rounded-lg border ${isLight ? 'border-slate-200' : 'border-slate-700'}`}>
          <table className="w-full table-fixed text-left text-xs [&_td]:px-2 [&_td]:py-2 [&_th]:p-2">
            <thead className={`sticky top-0 ${isLight ? 'bg-slate-100' : 'bg-slate-900'}`}>
              <tr>
                <th className="w-[166px]">时间</th>
                <th className="w-36">事件</th>
                <th>公网 IP</th>
                <th>局域网 IP</th>
                <th>电脑名</th>
                <th className="w-20 text-center">切屏次数</th>
              </tr>
            </thead>
            <tbody>
              {records.map((record, index) => {
                const seconds = record.offline_seconds;
                return (
                  <tr key={index} data-testid="ip-log-row" className={`border-t ${isLight ? 'border-slate-200' : 'border-slate-700'}`}>
                    <td>{formatDateTime(record.created_at)}</td>
                    <td>
                      {EVENT_LABELS[record.event] || '—'}
                      {record.event === 'reconnect' && Number.isFinite(seconds) && (
                        <span className="block">中断 {seconds >= 60 && `${Math.floor(seconds / 60)} 分 `}{seconds % 60} 秒</span>
                      )}
                    </td>
                    <td className="break-all">{record.public_ip || '—'}</td>
                    <td className="break-all">{record.lan_ips?.join('、') || '—'}</td>
                    <td className="break-all">{record.device_name || '—'}</td>
                    <td className="text-center">{record.focus_loss_count ?? '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Feedback({ values, isLight }: { values: (string | string[] | undefined)[]; isLight: boolean }) {
  const tones = isLight
    ? ['border-emerald-200 bg-emerald-50', 'border-rose-200 bg-rose-50', 'border-blue-200 bg-blue-50']
    : ['border-emerald-500/20 bg-emerald-500/10', 'border-rose-500/20 bg-rose-500/10', 'border-blue-500/20 bg-blue-500/10'];
  return (
    <div className="grid grid-cols-3 gap-3 text-xs leading-relaxed">
      {['做得好的点', '主要失分点', '下一步提高'].map((title, index) => {
        const value = values[index];
        return (
          <div key={title} className={`rounded-lg border p-3 ${tones[index]}`}>
            <h5 className="mb-1 font-bold">{title}</h5>
            {Array.isArray(value) ? (
              <ul className="list-disc space-y-1 pl-4">
                {value.map((line, i) => <li key={i}>{line}</li>)}
              </ul>
            ) : <p>{value || '—'}</p>}
          </div>
        );
      })}
    </div>
  );
}

function GradingDetails({ result, isLight }: { result: GradingResult; isLight: boolean }) {
  const skills = (result.skillCompletions ?? []).filter(Boolean).map(skill => ({
    ...skill,
    rubric: result.rubricUsed?.find(item => item?.skillId === skill.skillId)
  }));
  const legacy = result.detectedTags?.filter(Boolean) ?? [];
  const deductions = result.lightDeductions?.filter(Boolean) ?? [];
  const tones = {
    syntax: isLight ? 'bg-amber-50 text-amber-800 border-amber-200' : 'bg-amber-500/10 text-amber-300 border-amber-500/20',
    logic: isLight ? 'bg-rose-50 text-rose-800 border-rose-200' : 'bg-rose-500/10 text-rose-300 border-rose-500/20',
    runtime: isLight ? 'bg-orange-50 text-orange-800 border-orange-200' : 'bg-orange-500/10 text-orange-300 border-orange-500/20',
    style: isLight ? 'bg-sky-50 text-sky-800 border-sky-200' : 'bg-sky-500/10 text-sky-300 border-sky-500/20'
  };
  const summary = result.summary;
  const evidence = [
    { title: '能力评估依据', entries: skills.map(skill => ({ label: skill.rubric?.description || skill.skillId, evidence: skill.evidence })) },
    { title: '轻量扣分证据', entries: deductions },
    { title: '扣分证据', entries: legacy }
  ];
  return (
    <>
      {skills.length > 0 && (
        <div className="space-y-1.5">
          <h5 className="font-bold">能力完成度</h5>
          {skills.map(({ skillId, rubric, completion }, index) => {
            const pct = Math.round(completion * 100);
            const color = pct >= 80 ? 'bg-emerald-500' : pct >= 50 ? 'bg-yellow-500' : 'bg-red-500';
            return (
              <div key={index} className="flex items-center gap-2">
                <span className="w-40 truncate" title={rubric?.description}>{rubric?.description || skillId || '—'}</span>
                <div className={`h-1.5 flex-1 overflow-hidden rounded-full ${isLight ? 'bg-slate-200' : 'bg-slate-700'}`}>
                  {Number.isFinite(pct) && <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />}
                </div>
                <span className="w-10 text-right">{Number.isFinite(pct) ? `${pct}%` : '—'}</span>
                <span className="w-14 text-right">
                  {rubric && Number.isFinite(rubric.score * completion) && `${Math.round(rubric.score * completion)}/${rubric.score}`}
                </span>
              </div>
            );
          })}
        </div>
      )}
      {result.blank && <p>本题暂未作答</p>}
      {!skills.length && !result.blank && !legacy.length && !deductions.length && !isUngraded(result) && (
        <p>未命中固定扣分标签</p>
      )}
      {[legacy, deductions].map((tags, index) => tags.length > 0 && (
        <div className="flex flex-wrap gap-2" key={index}>
          {tags.map((tag, i) => (
            <span key={i} title={tag.evidence} className={`rounded-full border px-2 py-1 ${tones[tag.category] ?? ''}`}>
              {tag.label || tag.code}{tag.weight != null && ` (-${tag.weight}${index === 0 ? '%' : ''})`}
            </span>
          ))}
        </div>
      ))}
      {(summary || result.logic_feedback || result.quality_feedback || result.suggestion) && (
        <Feedback isLight={isLight} values={[
          summary?.highlights || result.quality_feedback,
          summary?.mainIssues || result.logic_feedback,
          summary?.nextSteps || result.suggestion
        ]} />
      )}
      {evidence.map(({ title, entries }) => entries.some(item => item.evidence) && (
        <div key={title} className={`rounded-lg border p-3 ${isLight ? 'border-slate-200 bg-white' : 'border-slate-700 bg-slate-950/50'}`}>
          <h5 className="mb-1 font-bold">{title}</h5>
          <ul className="space-y-1 leading-relaxed">
            {entries.map((item, i) => item.evidence && <li key={i}>{item.label}：{item.evidence}</li>)}
          </ul>
        </div>
      ))}
    </>
  );
}

function Answer({ answer, reference, theme }: { answer: string; reference?: string; theme: Theme }) {
  const normalize = (code: string) => code.replace(/\r\n?/g, '\n').trimEnd();
  const isLight = theme === 'light';
  if (reference && normalize(reference) !== normalize(answer)) {
    return (
      <div>
        <CodeDiffViewer original={answer} modified={reference} theme={theme} title="答案对比" />
        <div className="mt-1.5 grid grid-cols-2 text-center"><span>学生作答</span><span>AI 参考答案</span></div>
      </div>
    );
  }
  if (!answer && !reference) return null;
  return (
    <div className="space-y-2">
      <h5 className="font-bold">{reference ? '考生作答 vs AI 参考答案' : '学生作答'}</h5>
      {reference && (
        <p className={`flex items-center gap-2 ${isLight ? 'text-emerald-800' : 'text-emerald-300'}`}>
          <CheckCircle size={16} />答案与参考答案完全一致
        </p>
      )}
      <pre className={`max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-lg p-3 font-mono leading-6
        ${isLight ? 'bg-slate-100 text-slate-900' : 'bg-slate-950 text-slate-200'}`}>{answer}</pre>
    </div>
  );
}

function QuestionResult({ question, index, result, answer, theme }: {
  question: Question;
  index: number;
  result?: GradingResult;
  answer?: string;
  theme: Theme;
}) {
  const [expanded, setExpanded] = useState(true);
  const isLight = theme === 'light';
  const pending = isUngraded(result);
  return (
    <section data-testid="detail-question" className={`space-y-3 rounded-lg border p-3 text-xs
      ${isLight ? 'border-slate-200 bg-slate-50' : 'border-slate-700 bg-slate-900/50'}`}>
      <button type="button" className="flex w-full items-start gap-2 rounded text-left hover:underline"
        aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        <span className="min-w-0">
          <strong className="text-sm">第{index + 1}题：{question.title || '—'}</strong>
          <span className={`mt-1 flex flex-wrap gap-3 ${isLight ? 'text-slate-600' : 'text-slate-300'}`}>
            {question.difficulty && <span>{question.difficulty}</span>}
            <span>满分 {question.points ?? '—'} 分</span>
            {pending ? <strong>待评分</strong> : result && Number.isFinite(result.score) ? (
              <>
                <span>得分 <strong>{pointsFor(question, result)}</strong> 分</span>
                <span>评分 {result.score}%</span>
              </>
            ) : <span>得分 —</span>}
          </span>
        </span>
      </button>
      {expanded && (
        <>
          {question.description && <p className="whitespace-pre-wrap leading-relaxed">{question.description}</p>}
          {question.imageUrl && (
            <QuestionImage url={question.imageUrl} theme={theme} imageClassName="w-auto max-h-[300px]" />
          )}
          {result && <GradingDetails result={result} isLight={isLight} />}
          <Answer answer={answer ?? ''} reference={pending ? undefined : result?.correctedAnswer} theme={theme} />
        </>
      )}
    </section>
  );
}

function Comparison({ report, sheet }: { report: ExamReport; sheet: GradedSheet }) {
  const changes = report.questions.map((question, index) => {
    const before = report.results?.[question.id];
    const after = sheet.results[question.id];
    const oldPoints = before && Number.isFinite(before.score) ? pointsFor(question, before) : null;
    const newPoints = after && Number.isFinite(after.score) ? pointsFor(question, after) : null;
    return { question, index, oldPoints, newPoints };
  }).filter(change => change.oldPoints !== change.newPoints);

  return (
    <div data-testid="regrade-compare" className="space-y-2 rounded-lg border border-blue-500/50 p-3">
      <p className="font-bold">原分数 {report.totalScore?.toFixed(1) ?? '—'} 分 → 新分数 {sheet.totalScore.toFixed(1)} 分</p>
      {changes.length ? (
        <ul className="space-y-1">
          {changes.map(({ question, index, oldPoints, newPoints }) => (
            <li key={index} className="flex justify-between gap-3">
              <span>第{index + 1}题：{question.title}</span>
              <span className="shrink-0">{oldPoints?.toFixed(1) ?? '—'} → {newPoints?.toFixed(1) ?? '—'} 分</span>
            </li>
          ))}
        </ul>
      ) : <p>各题得分没有变化。</p>}
    </div>
  );
}

interface ReportPreviewProps {
  row: ReportListItem;
  theme: Theme;
  aiProvider: AiProvider;
  onSaved: OnSaved;
  /** The sheet was graded somewhere else, so the list shows an old score. */
  onOutdated: () => void;
  onClose: () => void;
}

export default function ReportPreview({ row, theme, aiProvider, onSaved, onOutdated, onClose }: ReportPreviewProps) {
  const isLight = theme === 'light';
  const [report, setReport] = useState<ExamReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [message, setMessage] = useState('');
  const [progress, setProgress] = useState('');
  const [saving, setSaving] = useState(false);
  const [comparison, setComparison] = useState<GradedSheet | null>(null);
  const [asking, setAsking] = useState(false);
  const mounted = useRef(true);
  const closeChoice = useRef<((keepOpen: boolean) => void) | null>(null);
  const decision = useRef<Promise<boolean> | null>(null);
  const top = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      closeChoice.current?.(false);
    };
  }, []);

  useEffect(() => {
    let ignore = false;
    const load = async () => {
      try {
        const detail = (await getReports([row.id])).get(row.id);
        if (ignore || !mounted.current) return;
        if (!detail) throw new Error('找不到这份答卷，请刷新列表。');
        setReport({
          ...detail,
          questions: detail.questions?.filter(Boolean) ?? [],
          results: detail.results ?? {},
          totalScore: detail.totalScore ?? row.score
        });
      } catch (err) {
        if (!ignore && mounted.current) setError(describeAdminError(err));
      }
    };
    load();
    return () => { ignore = true; };
  }, [row.id, attempt]);

  const questions = report?.questions ?? [];
  const pending = report?.gradingStatus === 'pending' || (!report?.gradingStatus && row.grading_status === 'pending')
    || questions.some(question => isUngraded(report?.results[question.id]));
  const totalPossible = questions.reduce((sum, question) => sum + (question.points ?? 0), 0);
  const summary = report?.reviewSummary;

  const close = () => {
    if (saving || asking) return;
    if (progress) {
      decision.current = new Promise(resolve => { closeChoice.current = resolve; });
      setAsking(true);
      return;
    }
    mounted.current = false;
    onClose();
  };

  const answerClose = (keepOpen: boolean) => {
    if (!keepOpen) {
      mounted.current = false;
      onClose();
    } else {
      setAsking(false);
    }
    closeChoice.current?.(keepOpen);
    closeChoice.current = null;
    decision.current = null;
  };

  const save = async (sheet: GradedSheet) => {
    if (!report || !mounted.current || saving) return;
    setSaving(true);
    setMessage('');
    try {
      const saved = await saveReportGrading(row.id, report, sheet);
      if (!mounted.current) return;
      setReport({
        ...report,
        results: sheet.results,
        reviewSummary: sheet.reviewSummary ?? undefined,
        totalScore: saved.score,
        gradingStatus: saved.gradingStatus,
        gradedAt: saved.gradedAt
      });
      onSaved(row.id, saved);
      setComparison(null);
      setMessage(saved.gradingStatus === 'graded' ? '已保存新分数' : '已保存评完的题目，仍有题目待评分。');
    } catch (err) {
      if (!mounted.current) return;
      if (isReportConflict(err)) {
        setMessage(`${describeAdminError(err)}这里显示的是最新结果。`);
        setComparison(null);
        setReport(null);
        setAttempt(n => n + 1);
        onOutdated();
      } else {
        setMessage(`保存失败：${describeAdminError(err)}`);
      }
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  const regrade = async () => {
    if (!report || progress || saving || comparison) return;
    if (!questions.length || !report.answers) {
      setMessage('答卷缺少题目或作答记录，无法重新评分。');
      return;
    }
    setMessage('');
    const onProgress = (done: number, total: number) => {
      if (mounted.current) setProgress(`正在评分 ${done}/${total}`);
    };
    onProgress(0, questions.length);
    try {
      const sheet = await regradeReport(report, aiProvider, { onlyUngraded: pending, onProgress });
      if (!mounted.current) return;
      // A pending sheet must not auto-save while the teacher is deciding whether to close.
      if (decision.current && !(await decision.current)) return;
      if (!mounted.current) return;
      const missing = questions.filter(question => isUngraded(sheet.results[question.id])).length;
      if (pending) {
        await save(sheet);
      } else if (missing || sheet.gradingStatus === 'pending') {
        setMessage(`还有 ${missing} 题没评上，原分数没有改动`);
      } else {
        setComparison(sheet);
      }
    } catch (err) {
      if (mounted.current) {
        answerClose(true);
        setMessage(`重新评分失败：${describeAdminError(err)}`);
      }
    } finally {
      if (mounted.current) setProgress('');
    }
  };

  const download = () => {
    if (!report) return;
    try {
      downloadText(reportFile(row, report));
      setMessage('已导出 1 份成绩单');
    } catch (err) {
      setMessage(describeAdminError(err));
    }
  };

  const footer = asking ? (
    <>
      <p className="mr-auto self-center text-sm font-medium">评分还没结束，确定关闭吗？</p>
      <Button autoFocus variant="secondary" onClick={() => answerClose(true)}>继续评分</Button>
      <Button variant="danger" onClick={() => answerClose(false)}>确定关闭</Button>
    </>
  ) : (
    <>
      {saving ? (
        <span role="status" className="mr-auto self-center">正在保存…</span>
      ) : progress ? (
        <span data-testid="regrade-progress" role="status" className="mr-auto flex items-center gap-2">
          <Loader2 className="animate-spin" size={16} />{progress}
        </span>
      ) : message && <span role="status" className="mr-auto self-center break-all text-sm">{message}</span>}
      {comparison ? (
        <>
          <Button data-testid="keep-old-score" variant="secondary" disabled={saving}
            onClick={() => { setComparison(null); setMessage('已保留原分数'); }}>保留原分数</Button>
          <Button data-testid="save-new-score" disabled={saving} onClick={() => save(comparison)}>改成新分数</Button>
        </>
      ) : report && !progress && (
        <>
          <Button variant="secondary" data-testid="detail-download" onClick={download}>
            <Download size={16} />下载成绩单
          </Button>
          <Button data-testid="regrade" onClick={() => {
            if (top.current?.parentElement) top.current.parentElement.scrollTop = 0;
            regrade();
          }}>
            <RefreshCw size={16} />重新评分
          </Button>
        </>
      )}
      <Button variant="secondary" disabled={saving} onClick={close}>关闭</Button>
    </>
  );

  return (
    <ReportDialog testId="report-detail" isLight={isLight} title={`${row.student_name || row.student_id} - 成绩单`}
      wide locked={saving || asking} onClose={close} footer={footer}>
      {error !== null ? (
        <div data-testid="detail-error" className="flex flex-col items-center gap-3 py-10">
          <p>{error}</p>
          <Button onClick={() => { setError(null); setAttempt(n => n + 1); }}>重试</Button>
        </div>
      ) : !report ? (
        <div data-testid="detail-loading" role="status" className="flex items-center justify-center gap-2 py-10">
          <Loader2 className="animate-spin" size={18} />正在加载成绩单…
        </div>
      ) : (
        <div ref={top} className={`space-y-5 ${isLight ? 'text-slate-900' : 'text-slate-100'}`}>
          {comparison && <Comparison report={report} sheet={comparison} />}
          <div className="text-center">
            <h2 className="text-xl font-bold">考试成绩单</h2>
            <p data-testid="detail-total" className={`mt-2 text-3xl font-bold ${isLight ? 'text-blue-700' : 'text-blue-300'}`}>
              {pending ? '待评分' : (
                <>
                  {report.totalScore?.toFixed(1) ?? '—'}
                  <span className={`ml-1 text-lg font-normal ${isLight ? 'text-slate-600' : 'text-slate-300'}`}>/ {totalPossible}</span>
                </>
              )}
            </p>
          </div>
          <dl className={`grid grid-cols-2 gap-x-6 gap-y-2 rounded-lg border p-3 text-sm
            ${isLight ? 'border-slate-200 bg-slate-50' : 'border-slate-700 bg-slate-900/50'}`}>
            <InfoRow isLight={isLight} label="考生姓名" value={report.studentName || row.student_name} />
            <InfoRow isLight={isLight} label="考生学号" value={report.studentId || row.student_id} />
            <InfoRow isLight={isLight} label="考试名称" value={report.examTitle || row.exam_title} />
            <InfoRow isLight={isLight} label="开始时间" value={formatDateTime(report.startTime || row.exam_started_at)} />
            <InfoRow isLight={isLight} label="完成时间" value={formatDateTime(report.endTime || row.exam_finished_at)} />
            <InfoRow isLight={isLight} label="提交时间" value={formatDateTime(row.created_at)} />
          </dl>
          <NetworkLog records={row.ip_records ?? []} isLight={isLight} />
          {summary && (
            <div className="space-y-3">
              {summary.overview && <p>{summary.overview}</p>}
              <Feedback isLight={isLight} values={[summary.strengths, summary.weaknesses, summary.nextSteps]} />
            </div>
          )}
          {questions.map((question, index) => (
            <QuestionResult key={question.id ?? index} question={question} index={index} theme={theme}
              result={report.results[question.id]} answer={report.answers?.[question.id]} />
          ))}
        </div>
      )}
    </ReportDialog>
  );
}
