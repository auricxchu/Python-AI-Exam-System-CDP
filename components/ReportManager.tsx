import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown, ArrowUp, Calendar, ChevronDown, ChevronRight, Download, Eye,
  FileSpreadsheet, FileText, Loader2, RefreshCw, Search, Trash2, Users
} from 'lucide-react';
import type { ReportListItem } from '../types';
import type { AiProvider } from '../services/aiService';
import { deleteReports, describeAdminError, getReports, listReports, saveReportGrading } from '../services/adminDataService';
import {
  buildReportSheets, groupReports, matchesSearch, sortReports, startedAt, submittedAt, summarizeNetwork,
  type ExamGroup, type SortDirection, type SortField
} from '../services/reportList';
import { regradeReport } from '../services/gradingService';
import { formatDateTime, safeFileName } from '../services/reportText';
import { buildWorkbook, downloadBlob, zipTextFiles } from '../services/fileExport';
import { Button, ToolbarButton } from './ui';
import ReportPreview, { ReportDialog, reportFile, downloadText, type OnSaved } from './ReportPreview';

interface ReportManagerProps {
  theme: 'light' | 'dark';
  aiProvider: AiProvider;
}

const columns: [SortField, string, string][] = [
  ['name', '姓名', '8%'],
  ['studentId', '学号', '10%'],
  ['score', '得分', '10.5%'],
  ['start', '开考', '9.5%'],
  ['submit', '交卷', '9.5%'],
  ['publicIp', '公网 IP', '12%'],
  ['lanIp', '局域网 IP', '12%'],
  ['device', '电脑名', 'auto'],
  ['focusLoss', '切屏次数', '76px']
];

function TimeCell({ value }: { value: string | null }) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return <td>—</td>;
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    <td title={formatDateTime(value)}>
      {pad(date.getMonth() + 1)}-{pad(date.getDate())} {pad(date.getHours())}:{pad(date.getMinutes())}
    </td>
  );
}

function NetworkCell({ values, testId }: { values: string[]; testId: string }) {
  return (
    <td data-testid={testId}>
      <div className="flex items-center gap-1">
        <span className="truncate" title={values[0]}>{values[0] || '—'}</span>
        {values.length > 1 && (
          <span className="shrink-0 text-[11px]" title={values.join('、')}>+{values.length - 1}</span>
        )}
      </div>
    </td>
  );
}

interface RowProps {
  row: ReportListItem;
  isLight: boolean;
  selected: boolean;
  busy: boolean;
  onToggle: (id: number) => void;
  onOpen: (row: ReportListItem) => void;
  onDownload: (rows: ReportListItem[]) => void;
  onDelete: (rows: ReportListItem[]) => void;
}

const ReportRow = memo(function ReportRow({
  row, isLight, selected, busy, onToggle, onOpen, onDownload, onDelete
}: RowProps) {
  const network = summarizeNetwork(row.ip_records);
  const muted = isLight ? 'text-slate-600' : 'text-slate-300';
  const action = isLight ? 'hover:bg-blue-100 hover:text-blue-800' : 'hover:bg-slate-700 hover:text-blue-200';
  const name = row.student_name || '—';
  return (
    <tr
      data-testid="report-row" data-report-id={row.id}
      className={`h-10 border-t ${isLight
        ? 'border-slate-200 hover:bg-slate-100 focus-within:bg-slate-100'
        : 'border-slate-700 hover:bg-slate-800 focus-within:bg-slate-800'}
        ${selected ? (isLight ? 'bg-blue-50' : 'bg-blue-950/50') : ''}`}
    >
      <td className="text-center">
        <input type="checkbox" data-testid="report-select" aria-label={`选择${name} ${row.student_id}`}
          className="h-4 w-4 cursor-pointer align-middle accent-blue-600"
          checked={selected} onChange={() => onToggle(row.id)} />
      </td>
      <td>
        <button type="button" data-testid="report-name" title={name} onClick={() => onOpen(row)}
          className={`block w-full truncate rounded text-left font-medium hover:underline ${isLight ? 'text-blue-700' : 'text-blue-300'}`}>
          {name}
        </button>
      </td>
      <td className="truncate" title={row.student_id}>{row.student_id || '—'}</td>
      <td data-testid="report-score" className="text-right !pr-5">
        {row.grading_status === 'graded' ? (
          <strong>{row.score.toFixed(1)}</strong>
        ) : (
          <>待评分{row.score > 0 && <span className={muted}>（{row.score.toFixed(1)}）</span>}</>
        )}
      </td>
      <TimeCell value={startedAt(row)} />
      <TimeCell value={submittedAt(row)} />
      <NetworkCell testId="report-public-ip" values={network.publicIps} />
      <NetworkCell testId="report-lan-ip" values={network.lanIps} />
      <NetworkCell testId="report-device" values={network.deviceNames} />
      <td data-testid="report-focus-loss" className="text-center">{network.focusLossCount ?? '—'}</td>
      <td>
        <div className={`flex justify-center ${muted} [&>button]:rounded-md [&>button]:p-1.5 [&>button]:transition-colors`}>
          <button type="button" data-testid="report-open" title="查看" aria-label="查看"
            className={action} onClick={() => onOpen(row)}><Eye size={16} /></button>
          <button type="button" data-testid="report-download" title="下载" aria-label="下载"
            disabled={busy} className={action} onClick={() => onDownload([row])}><Download size={16} /></button>
          <button type="button" data-testid="report-delete" title="删除" aria-label="删除"
            disabled={busy} className={isLight ? 'hover:bg-red-100 hover:text-red-800' : 'hover:bg-red-950 hover:text-red-200'}
            onClick={() => onDelete([row])}><Trash2 size={16} /></button>
        </div>
      </td>
    </tr>
  );
});

function ExamHeader({ group, open, onToggle, isLight, busy }: {
  group: ExamGroup;
  open: boolean;
  onToggle: () => void;
  isLight: boolean;
  busy: boolean;
}) {
  const { title, reports, studentCount, averageScore, pendingCount, firstStart, lastSubmit } = group;
  const accent = isLight ? 'text-blue-700' : 'text-blue-300';
  return (
    <button type="button" data-testid="exam-group-toggle" aria-expanded={open} disabled={busy} onClick={onToggle}
      className={`flex w-full items-center gap-3 p-4 text-left transition-colors ${isLight ? 'hover:bg-slate-50' : 'hover:bg-slate-800'}`}>
      <span className={`shrink-0 rounded-lg p-2.5 ${accent} ${isLight ? 'bg-blue-50' : 'bg-blue-500/10'}`}>
        <FileText size={20} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-lg font-bold" title={title}>{title}</span>
        <span className={`mt-1 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs ${isLight ? 'text-slate-600' : 'text-slate-300'}`}>
          <span>{reports.length} 份</span>
          <span className="flex items-center gap-1"><Users size={14} />{studentCount} 名学生</span>
          <span className={`font-semibold ${accent}`}>平均 {averageScore?.toFixed(1) ?? '—'}</span>
          {pendingCount > 0 && <span>待评分 {pendingCount}</span>}
          <span className="flex items-center gap-1">
            <Calendar size={14} />
            {formatDateTime(firstStart)} 至 {formatDateTime(lastSubmit)}
          </span>
        </span>
      </span>
      {open ? <ChevronDown size={20} /> : <ChevronRight size={20} />}
    </button>
  );
}

function GradeDialog({ rows, aiProvider, isLight, onSaved, onClose }: {
  rows: ReportListItem[];
  aiProvider: AiProvider;
  isLight: boolean;
  onSaved: OnSaved;
  onClose: (summary: string) => void;
}) {
  const [done, setDone] = useState(0);
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [summary, setSummary] = useState('');
  const stop = useRef(false);
  const mounted = useRef(true);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const start = async () => {
    setRunning(true);
    let next = 0;
    let graded = 0;
    let pending = 0;
    let failed = 0;
    let firstError = '';

    const worker = async () => {
      while (mounted.current && !stop.current && next < rows.length) {
        const { id, student_name } = rows[next++];
        try {
          const report = (await getReports([id])).get(id);
          if (!mounted.current) return;
          if (!report) throw new Error('找不到这份答卷，请刷新列表。');
          if (!report.questions?.length || !report.answers) throw new Error('答卷缺少题目或作答记录。');
          const sheet = await regradeReport(report, aiProvider, { onlyUngraded: true });
          if (!mounted.current) return;
          const saved = await saveReportGrading(id, report, sheet);
          if (!mounted.current) return;
          onSaved(id, saved);
          if (saved.gradingStatus === 'graded') graded++;
          else pending++;
        } catch (error) {
          if (!mounted.current) return;
          failed++;
          if (!firstError) firstError = `${student_name}：${describeAdminError(error)}`;
        }
        setDone(count => count + 1);
      }
    };

    await Promise.all([worker(), worker()]);
    if (!mounted.current) return;
    let result = `${graded} 份评完，${pending} 份还有题目没评上`;
    if (failed) result += `，${failed} 份失败`;
    if (next < rows.length) result += `，${rows.length - next} 份未开始`;
    if (firstError) result += `。${firstError}`;
    setSummary(result);
    setRunning(false);
  };

  return (
    <ReportDialog testId="grade-dialog" title="给待评分的答卷评分" isLight={isLight} locked={running} onClose={() => onClose(summary)}
      footer={running ? (
        <Button data-testid="grade-stop" variant="secondary" disabled={stopping}
          onClick={() => { stop.current = true; setStopping(true); }}>
          {stopping ? '正在停止' : '停止'}
        </Button>
      ) : summary ? (
        <Button onClick={() => onClose(summary)}>关闭</Button>
      ) : (
        <>
          <Button variant="secondary" onClick={() => onClose('')}>取消</Button>
          <Button data-testid="grade-start" onClick={start}>开始评分</Button>
        </>
      )}>
      {summary ? (
        <p role="status" data-testid="grade-summary">{summary}</p>
      ) : running ? (
        <div className="space-y-2">
          <p role="status">已完成 {done}/{rows.length}</p>
          <progress className="w-full accent-blue-600" value={done} max={rows.length} />
          {stopping && <p>正在等待已开始的答卷评完。</p>}
        </div>
      ) : (
        <p>本场考试有 {rows.length} 份待评分答卷。学生的答案将发送给 AI 评分，已评完的题目保留原分数。</p>
      )}
    </ReportDialog>
  );
}

export default function ReportManager({ theme, aiProvider }: ReportManagerProps) {
  const isLight = theme === 'light';
  const [reports, setReports] = useState<ReportListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [pendingOnly, setPendingOnly] = useState(false);
  const [sort, setSort] = useState<{ field: SortField; direction: SortDirection }>({ field: 'studentId', direction: 'asc' });
  const [selected, setSelected] = useState(new Set<number>());
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ReportListItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ReportListItem[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [gradeTarget, setGradeTarget] = useState<ReportListItem[] | null>(null);
  const mounted = useRef(true);
  const request = useRef(0);

  const reload = useCallback(async (notice = '') => {
    const current = ++request.current;
    setLoading(true);
    setError(null);
    setMessage(notice);
    setSelected(new Set());
    try {
      const rows = await listReports();
      if (current === request.current) setReports(rows);
    } catch (err) {
      if (current === request.current) setError(describeAdminError(err));
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, []);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current++;
    };
  }, []);
  useEffect(() => { reload(); }, [reload]);

  const groups = useMemo(() => groupReports(reports), [reports]);
  const active = groups.find(group => group.title === open);
  const visible = useMemo(() => {
    if (!active) return [];
    const filtered = active.reports.filter(row =>
      (!pendingOnly || row.grading_status === 'pending') && (!query || matchesSearch(row, query))
    );
    return sortReports(filtered, sort.field, sort.direction);
  }, [active, query, pendingOnly, sort]);

  // Grading can also move a selected sheet out of the pending filter.
  const chosen = visible.filter(row => selected.has(row.id));
  const exportRows = chosen.length ? chosen : visible;
  const allSelected = visible.length > 0 && chosen.length === visible.length;

  const toggleRow = useCallback((id: number) => {
    setSelected(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const onSaved: OnSaved = (id, saved) => {
    setReports(previous => previous.map(row => row.id === id
      ? { ...row, score: saved.score, grading_status: saved.gradingStatus }
      : row));
  };

  const exportTable = async () => {
    if (!open || !exportRows.length || busy) return;
    setBusy(true);
    setMessage('正在导出表格…');
    try {
      const blob = await buildWorkbook(buildReportSheets(exportRows));
      if (!mounted.current) return;
      downloadBlob(`${safeFileName(open)}_成绩表.xlsx`, blob);
      setMessage(`已导出 ${exportRows.length} 份成绩`);
    } catch (err) {
      if (mounted.current) setMessage(describeAdminError(err));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const download = useCallback(async (rows: ReportListItem[]) => {
    if (!open || !rows.length) return;
    setBusy(true);
    const progress = (done: number) => {
      if (mounted.current) setMessage(`正在准备 ${done}/${rows.length}`);
    };
    progress(0);
    try {
      const details = await getReports(rows.map(row => row.id), progress);
      if (!mounted.current) return;
      const files = rows.map(row => {
        const report = details.get(row.id);
        if (!report) throw new Error(`找不到${row.student_name}的答卷，请刷新列表后重试。`);
        return reportFile(row, report);
      });
      if (files.length === 1) {
        downloadText(files[0]);
      } else {
        const zip = await zipTextFiles(files);
        if (!mounted.current) return;
        downloadBlob(`${safeFileName(open)}_成绩单.zip`, zip);
      }
      setMessage(`已下载 ${files.length} 份成绩单`);
    } catch (err) {
      if (mounted.current) setMessage(describeAdminError(err));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [open]);

  const remove = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      const ids = new Set(await deleteReports(deleteTarget.map(row => row.id)));
      if (!mounted.current) return;
      setReports(previous => previous.filter(row => !ids.has(row.id)));
      setSelected(previous => new Set([...previous].filter(id => !ids.has(id))));
      setMessage(`已删除 ${ids.size} 份成绩单`);
    } catch (err) {
      if (mounted.current) reload(`删除失败：${describeAdminError(err)}`);
    } finally {
      if (mounted.current) {
        setDeleting(false);
        setDeleteTarget(null);
      }
    }
  };

  const border = isLight ? 'border-slate-200' : 'border-slate-700';
  const card = isLight ? 'bg-white text-slate-900' : 'bg-slate-900 text-slate-100';
  const muted = isLight ? 'text-slate-600' : 'text-slate-300';
  const status = message && (
    <p role="status" data-testid="report-message" className={`break-words px-4 py-2 text-sm ${muted}`}>{message}</p>
  );

  return (
    <div data-testid="report-manager"
      className={`w-full min-w-0 space-y-3 tabular-nums ${muted} [&_:focus-visible]:outline [&_:focus-visible]:outline-2 [&_:focus-visible]:-outline-offset-2
        ${isLight ? '[&_:focus-visible]:outline-blue-700' : '[&_:focus-visible]:outline-blue-300'}
        [&_button.bg-blue-600:focus-visible]:!outline-white [&_button.bg-red-600:focus-visible]:!outline-white
        [&_button:disabled]:cursor-not-allowed [&_button:disabled]:!opacity-100`}>
      <div className="flex justify-end">
        <ToolbarButton theme={theme} data-testid="reports-reload" disabled={loading || busy} onClick={() => reload()}>
          <RefreshCw size={14} />刷新
        </ToolbarButton>
      </div>
      {(!active || error !== null) && status}
      {loading ? (
        <div data-testid="reports-loading" role="status" className="flex items-center justify-center gap-2 py-20">
          <Loader2 size={20} className="animate-spin" />正在加载成绩数据…
        </div>
      ) : error !== null ? (
        <div data-testid="reports-error" className="flex flex-col items-center gap-4 py-20">
          <p className="break-all">{error}</p>
          <Button className="hover:!bg-blue-700" onClick={() => reload()}>重新加载</Button>
        </div>
      ) : !groups.length ? (
        <div data-testid="reports-empty" className="flex flex-col items-center gap-3 py-20">
          <FileText size={32} />暂无考试成绩记录
        </div>
      ) : groups.map(group => (
        <section key={group.title} data-testid="exam-group" data-title={group.title}
          className={`overflow-hidden rounded-xl border ${card} ${border}`}>
          <ExamHeader group={group} isLight={isLight} busy={busy} open={active === group} onToggle={() => {
            setOpen(active === group ? null : group.title);
            setQuery('');
            setPendingOnly(false);
            setSelected(new Set());
            setSort({ field: 'studentId', direction: 'asc' });
            setMessage('');
          }} />
          {active === group && (
            <div className={`border-t ${border}`}>
              {status}
              <div className={`flex flex-wrap items-center gap-2 px-3 py-3 text-xs [&>button.border:disabled]:border-dashed
                ${isLight ? '[&>button.border:disabled]:!bg-slate-100 [&>button.border:disabled]:!text-slate-600' : '[&>button.border:disabled]:!bg-slate-800 [&>button.border:disabled]:!text-slate-400'}`}>
                <label className={`flex h-8 min-w-[218px] flex-1 items-center gap-2 rounded-lg border px-2 focus-within:border-blue-500 ${border}`}>
                  <Search className={muted} size={15} />
                  <input type="search" data-testid="report-search" aria-label="搜索姓名、学号、IP 或电脑名"
                    placeholder="搜索姓名、学号、IP 或电脑名" value={query}
                    className={`h-full min-w-0 flex-1 bg-transparent ${isLight ? 'placeholder:text-slate-600' : 'placeholder:text-slate-400'}`}
                    onChange={event => { setQuery(event.target.value); setSelected(new Set()); }} />
                </label>
                <div className="flex gap-1">
                  {[false, true].map(pending => (
                    <ToolbarButton key={String(pending)} theme={theme} active={pendingOnly === pending}
                      data-testid={pending ? 'filter-pending' : 'filter-all'} aria-pressed={pendingOnly === pending}
                      onClick={() => {
                        if (pendingOnly !== pending) setSelected(new Set());
                        setPendingOnly(pending);
                      }}>
                      {pending ? '待评分' : '全部'}
                    </ToolbarButton>
                  ))}
                </div>
                <ToolbarButton theme={theme} data-testid="export-table" disabled={!exportRows.length || busy} onClick={exportTable}>
                  <FileSpreadsheet size={14} />导出表格（{exportRows.length}）
                </ToolbarButton>
                <ToolbarButton theme={theme} data-testid="download-selected" disabled={!chosen.length || busy} onClick={() => download(chosen)}>
                  <Download size={14} />下载成绩单
                </ToolbarButton>
                <ToolbarButton theme={theme} data-testid="delete-selected" disabled={!chosen.length || busy}
                  className={isLight ? 'enabled:!text-red-700 enabled:hover:!border-red-400' : 'enabled:!text-red-300 enabled:hover:border-red-400'}
                  onClick={() => setDeleteTarget(chosen)}>
                  <Trash2 size={14} />删除
                </ToolbarButton>
                {group.pendingCount > 0 && (
                  <Button type="button" data-testid="grade-pending" disabled={busy}
                    className="h-8 !px-3 !text-xs hover:!bg-blue-700"
                    onClick={() => setGradeTarget(group.reports.filter(row => row.grading_status === 'pending'))}>
                    给待评分的答卷评分
                  </Button>
                )}
              </div>
              <div className={`custom-scrollbar max-h-[clamp(14rem,calc(100vh-22rem),44rem)] scroll-pt-10 overflow-auto border-t ${border}`}>
                <table aria-label={`${group.title}成绩`}
                  className="w-full min-w-[960px] table-fixed whitespace-nowrap text-left text-xs xl:text-[13px] [&_td]:px-1 [&_th]:px-1">
                  <thead className={`sticky top-0 z-10 shadow-sm ${isLight ? 'bg-slate-100' : 'bg-slate-800'} ${muted}`}>
                    <tr>
                      <th scope="col" className="w-9 text-center">
                        <input type="checkbox" data-testid="select-all" aria-label="全选当前显示的答卷"
                          className="h-4 w-4 cursor-pointer align-middle accent-blue-600"
                          ref={node => { if (node) node.indeterminate = chosen.length > 0 && !allSelected; }}
                          checked={allSelected} disabled={!visible.length}
                          onChange={() => setSelected(new Set(allSelected ? [] : visible.map(row => row.id)))} />
                      </th>
                      {columns.map(([field, label, width]) => {
                        const sorted = sort.field === field;
                        return (
                          <th key={field} scope="col" style={{ width }} className={field === 'score' ? '!pr-5' : undefined}
                            aria-sort={sorted ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'}>
                            <button type="button" data-testid={`sort-${field}`}
                              className={`flex h-10 w-full items-center gap-0.5 hover:underline ${field === 'score' ? 'justify-end' : ''}`}
                              onClick={() => setSort({ field, direction: sorted && sort.direction === 'asc' ? 'desc' : 'asc' })}>
                              {label}
                              {sorted && (sort.direction === 'asc' ? <ArrowUp size={13} /> : <ArrowDown size={13} />)}
                            </button>
                          </th>
                        );
                      })}
                      <th scope="col" className="w-[92px] text-center">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map(row => (
                      <ReportRow key={row.id} row={row} selected={selected.has(row.id)} isLight={isLight}
                        onToggle={toggleRow} onOpen={setPreview} onDelete={setDeleteTarget} onDownload={download} busy={busy} />
                    ))}
                    {!visible.length && <tr><td colSpan={11} className="py-10 text-center">没有符合条件的答卷</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      ))}
      {deleteTarget && (
        <ReportDialog testId="delete-dialog" title="确认删除" isLight={isLight} locked={deleting} onClose={() => setDeleteTarget(null)}
          footer={
            <>
              <Button variant="secondary" disabled={deleting} onClick={() => setDeleteTarget(null)}>取消</Button>
              <Button data-testid="delete-confirm" variant="danger" isLoading={deleting} onClick={remove}>确认删除</Button>
            </>
          }>
          <p>确定删除“{open}”中{deleteTarget.slice(0, 3).map(row => row.student_name || row.student_id).join('、')}
            {deleteTarget.length > 3 ? ' 等 ' : ' 共 '}{deleteTarget.length} 份成绩单吗？</p>
          <p className="mt-2">删除后不能恢复，答案和 IP 记录会一起删除。</p>
        </ReportDialog>
      )}
      {gradeTarget && (
        <GradeDialog rows={gradeTarget} aiProvider={aiProvider} isLight={isLight} onSaved={onSaved}
          onClose={summary => { setGradeTarget(null); if (summary) void reload(summary); }} />
      )}
      {preview && (
        <ReportPreview row={preview} theme={theme} aiProvider={aiProvider} onSaved={onSaved}
          onOutdated={() => void reload()} onClose={() => setPreview(null)} />
      )}
    </div>
  );
}
