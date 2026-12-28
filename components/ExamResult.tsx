import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle, AlertTriangle, CheckCircle, ChevronDown, ChevronRight, CloudUpload, Download, FileCheck, Info, Loader2, LogOut, MessageSquare, Moon, Power, Sun
} from 'lucide-react';
import { ExamReport } from '../types';
import { useExam } from '../hooks/useExam';
import { AiProvider, isUngraded } from '../services/aiService';
import { cloudService } from '../services/cloudService';
import { getIpc } from '../services/electronBridge';
import { isBlankAnswer, pointsFor } from '../services/gradingService';
import { DesktopExport, exportReportToDesktop } from '../services/reportExport';
import { formatDateTime } from '../services/reportText';
import CodeDiffViewer from './CodeDiffViewer';
import ImageModal from './ImageModal';
import Modal from './Modal';
import QuestionImage from './QuestionImage';
import { Button, ToolbarButton } from './ui';

interface ExamResultProps {
  exam: ReturnType<typeof useExam>;
  report: ExamReport;
  provider: AiProvider;
  durationMinutes: number;
  showReferenceAnswers: boolean;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onExit: () => void;
}

/** What the student sees after the hand-in, also while questions still wait to be graded. */
const ExamResult: React.FC<ExamResultProps> = ({
  exam, report, provider, durationMinutes, showReferenceAnswers, theme, onToggleTheme, onExit
}) => {
  const finalScore = report.totalScore;
  const isGraded = report.gradingStatus === 'graded';
  const ungradedCount = report.questions.filter((question) => isUngraded(report.results[question.id])).length;

  const [animatedFinalScore, setAnimatedFinalScore] = useState(0);
  const scoreAnimationFrameRef = useRef<number | null>(null);
  const [expandedResultId, setExpandedResultId] = useState<string | null>(report.questions[0].id);
  const [desktopExportStatus, setDesktopExportStatus] = useState<DesktopExport | null>(null);
  const [isExportingReport, setIsExportingReport] = useState(false);
  const [satisfaction, setSatisfaction] = useState<number | null>(null);
  const [infoMessage, setInfoMessage] = useState('');
  const [infoModalOpen, setInfoModalOpen] = useState(false);
  const [scoringInfoOpen, setScoringInfoOpen] = useState(false);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [feedbackModalOpen, setFeedbackModalOpen] = useState(false);
  const [feedbackCategory, setFeedbackCategory] = useState<'technical' | 'grading' | 'other'>('technical');
  const [feedbackMessage, setFeedbackMessage] = useState('');
  const [isSubmittingFeedback, setIsSubmittingFeedback] = useState(false);
  const [feedbackStatus, setFeedbackStatus] = useState<{ success: boolean; error?: string } | null>(null);

  const handleSatisfaction = (level: number) => {
    setSatisfaction(level);
    // Fire-and-forget: a lost rating must not bother the student.
    cloudService.submitSatisfactionRating({
      studentId: report.studentId,
      studentName: report.studentName,
      examTitle: report.examTitle,
      score: finalScore,
      rating: level,
      aiProvider: provider,
    }).catch(() => { /* ignore */ });
  };

  const getThankYouText = (level: number) => {
    if (level <= 2) return '感谢反馈，我们会持续改进评卷质量。';
    if (level === 3) return '感谢反馈，我们会努力做得更好。';
    return '感谢您的肯定，很高兴能帮到你！';
  };

  const providerLabel = (value: AiProvider) => {
    switch (value) {
      case 'deepseek':
        return 'Deepseek';
      case 'openai':
        return 'OpenAI';
      case 'qwen':
        return '通义千问';
      case 'moonshot':
        return 'Moonshot';
      case 'gemini':
        return 'Gemini';
      default:
        return '默认';
    }
  };

  const showInfo = (message: string) => {
    setInfoMessage(message);
    setInfoModalOpen(true);
  };

  const exitSystem = () => {
    const ipc = getIpc();
    if (ipc) ipc.send('app-exit');
    else showInfo('这是网页预览模式，无法关闭窗口。\n在打包后的应用中将直接退出系统。');
  };

  const formatScoreDisplay = (value: number) => value.toFixed(1);

  useEffect(() => {
    if (scoreAnimationFrameRef.current !== null) {
      window.cancelAnimationFrame(scoreAnimationFrameRef.current);
      scoreAnimationFrameRef.current = null;
    }

    const duration = 900;
    const start = performance.now();

    const tick = (now: number) => {
      const progress = Math.min((now - start) / duration, 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      const nextValue = Number((finalScore * eased).toFixed(1));
      setAnimatedFinalScore(nextValue);

      if (progress < 1) {
        scoreAnimationFrameRef.current = window.requestAnimationFrame(tick);
      } else {
        setAnimatedFinalScore(finalScore);
        scoreAnimationFrameRef.current = null;
      }
    };

    setAnimatedFinalScore(0);
    scoreAnimationFrameRef.current = window.requestAnimationFrame(tick);

    return () => {
      if (scoreAnimationFrameRef.current !== null) {
        window.cancelAnimationFrame(scoreAnimationFrameRef.current);
        scoreAnimationFrameRef.current = null;
      }
    };
  }, [finalScore]);

  const getSummaryPanelTone = (
    tone: 'emerald' | 'rose' | 'blue',
    isLightTheme = false
  ) => {
    if (isLightTheme) {
      switch (tone) {
        case 'emerald':
          return {
            panel: 'bg-emerald-50 border-emerald-200',
            title: 'text-emerald-700'
          };
        case 'rose':
          return {
            panel: 'bg-rose-50 border-rose-200',
            title: 'text-rose-700'
          };
        case 'blue':
          return {
            panel: 'bg-blue-50 border-blue-200',
            title: 'text-blue-700'
          };
      }
    }

    switch (tone) {
      case 'emerald':
        return {
          panel: 'bg-emerald-500/10 border-emerald-500/20',
          title: 'text-emerald-300'
        };
      case 'rose':
        return {
          panel: 'bg-rose-500/10 border-rose-500/20',
          title: 'text-rose-300'
        };
      case 'blue':
        return {
          panel: 'bg-blue-500/10 border-blue-500/20',
          title: 'text-blue-300'
        };
    }
  };

  const exportToDesktop = async () => {
    setIsExportingReport(true);
    setDesktopExportStatus(await exportReportToDesktop(report, showReferenceAnswers));
    setIsExportingReport(false);
  };

  const submitFeedbackTicket = async () => {
    const message = feedbackMessage.trim();
    if (!message) {
      showInfo('请先填写你遇到的问题或对成绩的疑问。');
      return;
    }

    setIsSubmittingFeedback(true);
    try {
      const result = await cloudService.submitExamFeedback({
        category: feedbackCategory,
        message,
        studentName: report.studentName,
        studentId: report.studentId,
        examTitle: report.examTitle,
        startTime: report.startTime,
        endTime: report.endTime,
        score: finalScore,
        aiProvider: provider,
        examContext: {
          sessionId: report.sessionId,
          questionCount: report.questions.length,
          answeredCount: report.questions.filter((question) => !isBlankAnswer(question, report.answers[question.id])).length,
          durationMinutes,
          gradingStatus: report.gradingStatus,
          reviewSummary: report.reviewSummary,
          results: report.results,
          questions: report.questions,
          answers: report.answers
        },
        clientContext: { theme, isOnline: navigator.onLine, userAgent: navigator.userAgent }
      });

      setFeedbackStatus(result.success ? { success: true } : { success: false, error: result.error });
      if (result.success) {
        setFeedbackModalOpen(false);
        setFeedbackMessage('');
        setFeedbackCategory('technical');
        showInfo('反馈工单已提交，系统已附带本次考试信息，老师可以在后台查看。');
      } else {
        showInfo(`反馈提交失败：${result.error || '未知错误'}`);
      }
    } finally {
      setIsSubmittingFeedback(false);
    }
  };

  const isLightTheme = theme === 'light';
  const totalPossiblePoints = report.questions.reduce((sum, question) => sum + (question.points || 0), 0);
  const scoreRate = totalPossiblePoints > 0 ? (finalScore / totalPossiblePoints) * 100 : 0;
  const pageClass = isLightTheme
    ? 'h-screen w-full bg-gradient-to-br from-slate-100 via-white to-blue-100 font-sans text-slate-900 overflow-hidden relative'
    : 'h-screen w-full bg-gradient-to-br from-slate-900 via-[#0f172a] to-[#1e1b4b] font-sans text-slate-200 overflow-hidden relative';
  const asideCardClass = isLightTheme
    ? 'rounded-3xl border border-slate-200 bg-white/90 p-8'
    : 'rounded-3xl border border-slate-700/80 bg-slate-950/65 p-8';
  const rightCardClass = isLightTheme
    ? 'rounded-[28px] border border-slate-200 bg-white/90 overflow-hidden flex-1 flex flex-col min-h-0'
    : 'rounded-[28px] border border-slate-700/50 bg-slate-900/80 overflow-hidden flex-1 flex flex-col min-h-0';
  const rightPaneClass = isLightTheme
    ? 'p-8 overflow-y-auto custom-scrollbar bg-slate-50/70 flex-1'
    : 'p-8 overflow-y-auto custom-scrollbar bg-slate-900/30 flex-1';
  const softPanelClass = isLightTheme
    ? 'rounded-2xl border border-slate-200 bg-white'
    : 'rounded-2xl border border-slate-700/80 bg-slate-800/55';
  const textPrimaryClass = isLightTheme ? 'text-slate-900' : 'text-white';
  const textMutedClass = isLightTheme ? 'text-slate-600' : 'text-slate-400';
  const summaryListClass = isLightTheme ? 'text-slate-700' : 'text-slate-300';
  const codeBlockClass = isLightTheme
    ? 'mt-2 rounded-xl border border-slate-200 bg-slate-50 text-slate-800 p-4 text-xs leading-6 whitespace-pre-wrap break-all custom-scrollbar max-h-80 overflow-auto'
    : 'mt-2 rounded-xl border border-slate-800 bg-slate-950/75 text-slate-200 p-4 text-xs leading-6 whitespace-pre-wrap break-all custom-scrollbar max-h-80 overflow-auto';
  const countPillClass = isLightTheme
    ? 'text-xs px-3 py-1 rounded-full border border-slate-200 bg-white text-slate-600'
    : 'text-xs px-3 py-1 rounded-full border border-slate-700 bg-slate-900/60 text-slate-400';
  const uploadPillClass = isGraded && exam.resultStored !== false
    ? (isLightTheme
      ? 'flex items-center gap-2 text-xs bg-blue-50 text-blue-700 px-3 py-1.5 rounded-full border border-blue-200'
      : 'flex items-center gap-2 text-xs bg-blue-900/20 text-blue-400 px-3 py-1.5 rounded-full border border-blue-900/50')
    : (isLightTheme
      ? 'flex items-center gap-2 text-xs bg-amber-50 text-amber-700 px-3 py-1.5 rounded-full border border-amber-200'
      : 'flex items-center gap-2 text-xs bg-orange-900/20 text-orange-400 px-3 py-1.5 rounded-full border border-orange-900/50');
  const resultCardClass = isLightTheme
    ? 'rounded-2xl border border-slate-200 bg-white overflow-hidden transition-colors hover:border-slate-300'
    : 'rounded-2xl border border-slate-700/80 bg-slate-800/55 overflow-hidden transition-colors hover:border-slate-600';
  const resultDividerClass = isLightTheme
    ? 'border-t border-slate-200 pt-5'
    : 'border-t border-slate-800/80 pt-5';
  const metaChipClass = isLightTheme
    ? 'text-xs px-2 py-0.5 rounded bg-slate-100 text-slate-700'
    : 'text-xs px-2 py-0.5 rounded bg-slate-700 text-slate-300';
  const pathHitChipClass = isLightTheme
    ? 'text-xs bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded border border-emerald-200'
    : 'text-xs bg-emerald-500/10 text-emerald-300 px-2 py-0.5 rounded border border-emerald-500/20';
  const noDeductionChipClass = isLightTheme
    ? 'text-xs px-2.5 py-1 rounded-full border border-emerald-200 bg-emerald-50 text-emerald-700'
    : 'text-xs px-2.5 py-1 rounded-full border border-emerald-500/20 bg-emerald-500/10 text-emerald-300';
  const floorChipClass = isLightTheme
    ? 'text-xs px-2.5 py-1 rounded-full border border-blue-200 bg-blue-50 text-blue-700'
    : 'text-xs px-2.5 py-1 rounded-full border border-blue-500/20 bg-blue-500/10 text-blue-300';
  const scoreClass = (passed: boolean) =>
    isLightTheme
      ? (passed ? 'text-emerald-700' : 'text-red-700')
      : (passed ? 'text-green-400' : 'text-red-400');
  const chevronWrapClass = isLightTheme
    ? 'flex h-5 w-5 shrink-0 items-center justify-center text-slate-500'
    : 'flex h-5 w-5 shrink-0 items-center justify-center text-slate-400';
  const asideDividerClass = isLightTheme ? 'border-slate-300/80' : 'border-slate-700/80';
  const exportPillClass = desktopExportStatus?.success
    ? (isLightTheme
      ? 'flex items-center gap-2 text-xs bg-emerald-50 text-emerald-700 px-3 py-1.5 rounded-full border border-emerald-200'
      : 'flex items-center gap-2 text-xs bg-emerald-900/20 text-emerald-300 px-3 py-1.5 rounded-full border border-emerald-900/50')
    : (isLightTheme
      ? 'flex items-center gap-2 text-xs bg-rose-50 text-rose-700 px-3 py-1.5 rounded-full border border-rose-200'
      : 'flex items-center gap-2 text-xs bg-rose-900/20 text-rose-300 px-3 py-1.5 rounded-full border border-rose-900/50');
  const feedbackStatusClass = feedbackStatus?.success
    ? (isLightTheme
      ? 'flex items-center gap-2 text-xs bg-emerald-50 text-emerald-700 px-3 py-1.5 rounded-full border border-emerald-200'
      : 'flex items-center gap-2 text-xs bg-emerald-900/20 text-emerald-300 px-3 py-1.5 rounded-full border border-emerald-900/50')
    : (isLightTheme
      ? 'flex items-center gap-2 text-xs bg-rose-50 text-rose-700 px-3 py-1.5 rounded-full border border-rose-200'
      : 'flex items-center gap-2 text-xs bg-rose-900/20 text-rose-300 px-3 py-1.5 rounded-full border border-rose-900/50');
  const feedbackInputClass = isLightTheme
    ? 'w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-800 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-200'
    : 'w-full rounded-xl border border-slate-700 bg-slate-900 px-4 py-3 text-sm text-white outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/30';
  const feedbackHintClass = isLightTheme ? 'text-slate-500' : 'text-slate-400';

  return (
    <div className={pageClass}>
      {/* Background FX (Matching App.tsx) */}
      <div className="absolute inset-0 pointer-events-none overflow-hidden">
         <div className="absolute -top-[20%] -left-[10%] w-[70%] h-[70%] bg-indigo-500/10 rounded-full blur-[120px]" />
         <div className="absolute -bottom-[20%] -right-[10%] w-[70%] h-[70%] bg-purple-500/10 rounded-full blur-[120px]" />
      </div>

      {/* Info Modal for Exit Warning */}
      <Modal 
        isOpen={infoModalOpen} 
        onClose={() => setInfoModalOpen(false)} 
        title="系统提示"
        footer={<Button onClick={() => setInfoModalOpen(false)}>知道了</Button>}
      >
        <div className="flex items-start gap-4">
           <div className={`p-2 rounded-full shrink-0 ${isLightTheme ? 'bg-slate-100' : 'bg-slate-700'}`}>
             <AlertCircle className="w-6 h-6 text-blue-400" />
           </div>
           <p className={`${isLightTheme ? 'text-slate-700' : 'text-slate-300'} mt-1 whitespace-pre-wrap leading-relaxed`}>{infoMessage}</p>
        </div>
      </Modal>

      {/* Scoring system info modal */}
      <Modal
        isOpen={scoringInfoOpen}
        onClose={() => setScoringInfoOpen(false)}
        title="评分系统说明"
        panelClassName="max-w-[60vw]"
        footer={<Button onClick={() => setScoringInfoOpen(false)}>我知道了</Button>}
      >
        <div className={`grid grid-cols-2 gap-6 text-sm leading-relaxed ${isLightTheme ? 'text-slate-700' : 'text-slate-300'}`}>
          {/* Column 1: 能力完成度 */}
          <div className="space-y-3">
            <div className={`rounded-xl border p-3 ${isLightTheme ? 'bg-blue-50 border-blue-200' : 'bg-blue-500/10 border-blue-500/20'}`}>
              <p className={`font-bold text-sm ${isLightTheme ? 'text-blue-700' : 'text-blue-300'}`}>能力导向评分</p>
              <p className={`text-xs mt-1 ${isLightTheme ? 'text-blue-600' : 'text-blue-200'}`}>
                不再是传统的"找错扣分"，而是评估你<b>掌握了什么</b>。
              </p>
            </div>
            <p className={`font-bold ${textPrimaryClass}`}>一、能力完成度（主体）</p>
            <ul className={`space-y-2 text-xs ${isLightTheme ? 'text-slate-600' : 'text-slate-400'}`}>
              <li>• 每道题预先定义了若干<b>能力点</b>（如"遍历数组"），每项有权重。</li>
              <li>• AI 对每个能力点给出<b>完成度</b>（0%~100%）。</li>
              <li>• 进度条颜色：<span className="text-emerald-500 font-bold">绿≥80%</span> <span className="text-yellow-500 font-bold">黄≥50%</span> <span className="text-red-500 font-bold">红&lt;50%</span></li>
            </ul>
          </div>

          {/* Column 2: 最终计分 */}
          <div className="space-y-3">
            <p className={`font-bold ${textPrimaryClass}`}>二、最终计分</p>
            <div className={`rounded-lg border p-3 text-center text-xs ${isLightTheme ? 'bg-slate-50 border-slate-200' : 'bg-slate-900/50 border-slate-700'}`}>
              <p className={`font-mono font-bold ${textPrimaryClass}`}>能力得分 = 最终得分(0-100)</p>
              <p className={`mt-1.5 pt-1.5 border-t ${isLightTheme ? 'border-slate-200' : 'border-slate-700'} ${textMutedClass}`}>
                实际得分 = (最终得分/100) × 题目分值
              </p>
            </div>
            <div className={`rounded-xl border p-3 text-xs ${isLightTheme ? 'bg-slate-50 border-slate-200' : 'bg-slate-900/50 border-slate-700'}`}>
              <p className={`font-bold mb-1 ${textMutedClass}`}>举例</p>
              <p className={`leading-relaxed ${isLightTheme ? 'text-slate-600' : 'text-slate-400'}`}>
                一道 25 分的题，能力完成度计算为 80 分 → 实际得 80%×25=20 分。
              </p>
            </div>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={feedbackModalOpen}
        onClose={() => !isSubmittingFeedback && setFeedbackModalOpen(false)}
        title="提交反馈工单"
        footer={
          <>
            <Button variant="secondary" onClick={() => setFeedbackModalOpen(false)} disabled={isSubmittingFeedback}>
              取消
            </Button>
            <Button onClick={submitFeedbackTicket} isLoading={isSubmittingFeedback}>
              提交反馈
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <div className={`text-xs font-medium mb-2 ${feedbackHintClass}`}>反馈类型</div>
            <div className="grid grid-cols-3 gap-3">
              <button
                type="button"
                onClick={() => setFeedbackCategory('technical')}
                className={`rounded-xl border px-4 py-3 text-sm font-medium transition ${
                  feedbackCategory === 'technical'
                    ? (isLightTheme
                      ? 'border-blue-300 bg-blue-50 text-blue-700'
                      : 'border-blue-500/40 bg-blue-500/10 text-blue-300')
                    : (isLightTheme
                      ? 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                      : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-600')
                }`}
              >
                技术问题
              </button>
              <button
                type="button"
                onClick={() => setFeedbackCategory('grading')}
                className={`rounded-xl border px-4 py-3 text-sm font-medium transition ${
                  feedbackCategory === 'grading'
                    ? (isLightTheme
                      ? 'border-blue-300 bg-blue-50 text-blue-700'
                      : 'border-blue-500/40 bg-blue-500/10 text-blue-300')
                    : (isLightTheme
                      ? 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                      : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-600')
                }`}
              >
                成绩疑问
              </button>
              <button
                type="button"
                onClick={() => setFeedbackCategory('other')}
                className={`rounded-xl border px-4 py-3 text-sm font-medium transition ${
                  feedbackCategory === 'other'
                    ? (isLightTheme
                      ? 'border-blue-300 bg-blue-50 text-blue-700'
                      : 'border-blue-500/40 bg-blue-500/10 text-blue-300')
                    : (isLightTheme
                      ? 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                      : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-600')
                }`}
              >
                其他
              </button>
            </div>
          </div>

          <div>
            <div className={`text-xs font-medium mb-2 ${feedbackHintClass}`}>问题描述</div>
            <textarea
              value={feedbackMessage}
              onChange={(event) => setFeedbackMessage(event.target.value)}
              rows={6}
              maxLength={2000}
              placeholder={feedbackCategory === 'technical' ? '请描述你遇到的技术问题，例如无法运行、页面异常、导出失败等。' : feedbackCategory === 'grading' ? '请说明你对成绩或评语的疑问，老师查看时会自动带上本次考试信息。' : '请分享你的建议、体验或任何想告诉老师的内容。'}
              className={feedbackInputClass}
            />
            <div className={`mt-2 text-[11px] ${feedbackHintClass}`}>
              提交时会自动附带姓名、学号、考试名称、考试时间、得分、答题结果和当前成绩信息。
            </div>
          </div>
        </div>
      </Modal>

      <ImageModal
        isOpen={!!previewImage}
        src={previewImage ?? ''}
        onClose={() => setPreviewImage(null)}
      />

      {/* Top-right toolbar */}
      <div className="absolute top-2 right-4 sm:top-3 sm:right-6 md:top-4 md:right-8 z-20 flex items-center gap-2">
        <ToolbarButton
          theme={theme}
          onClick={onToggleTheme}
          title={theme === 'light' ? '切换到深色' : '切换到浅色'}
        >
          {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          <span>{theme === 'light' ? '深色' : '浅色'}</span>
        </ToolbarButton>
        <ToolbarButton
          theme={theme}
          onClick={() => setScoringInfoOpen(true)}
          title="评分系统说明"
        >
          <Info className="w-4 h-4" /> 评分说明
        </ToolbarButton>
      </div>

      {/* Content layout — fills viewport, leaves room for top-right toolbar */}
      <div className="absolute inset-0 flex gap-4 sm:gap-6 pt-12 sm:pt-14 md:pt-16 p-4 sm:p-6 md:p-8 animate-in fade-in zoom-in-95 duration-500">
        {/* Left column — no scroll */}
        <div className="w-[340px] sm:w-[380px] md:w-[430px] shrink-0 flex flex-col overflow-y-auto custom-scrollbar">
            <div className={asideCardClass}>
              <div className="text-center">
                <div className="report-logo inline-block bg-blue-900/30 p-4 rounded-full mb-4 ring-1 ring-blue-500/50">
                  <FileCheck className="w-12 h-12 text-blue-400" />
                </div>
                <h2 className={`text-2xl font-bold mb-2 ${textPrimaryClass}`}>考试成绩单</h2>
                {isGraded ? (
                  <>
                    <div className="text-5xl font-bold text-blue-400 mt-2 tabular-nums" data-testid="final-score">
                      {formatScoreDisplay(animatedFinalScore)}
                      <span className={`text-xl font-normal ml-1 ${textMutedClass}`}>
                        / {totalPossiblePoints}
                      </span>
                    </div>
                    <p className={`text-xs mt-1 ${textMutedClass}`}>
                      得分率 {formatScoreDisplay(scoreRate)}%
                    </p>
                  </>
                ) : (
                  <>
                    <div className="text-4xl font-bold text-amber-500 mt-2" data-testid="final-pending">待评分</div>
                    <p className={`text-xs mt-2 leading-relaxed ${textMutedClass}`}>
                      答卷已经交上去了，还有 {ungradedCount} 道题没有评分。
                      <br />
                      {exam.isRegrading ? '正在重新尝试评分…' : '系统会自动再试几次，最后以老师公布的成绩为准。'}
                    </p>
                  </>
                )}
              </div>

              <div className="report-info-grid">
                <div className="report-info-row">
                  <span className="report-info-label">考试名称</span>
                  <span className="report-info-value">{report.examTitle}</span>
                </div>
                <div className="report-info-row">
                  <span className="report-info-label">考生姓名</span>
                  <span className="report-info-value">{report.studentName}</span>
                </div>
                <div className="report-info-row">
                  <span className="report-info-label">考生学号</span>
                  <span className="report-info-value">{report.studentId}</span>
                </div>
                <div className="report-info-row">
                  <span className="report-info-label">开始考试时间</span>
                  <span className="report-info-value">{formatDateTime(report.startTime)}</span>
                </div>
                <div className="report-info-row">
                  <span className="report-info-label">交卷时间</span>
                  <span className="report-info-value">{formatDateTime(report.endTime)}</span>
                </div>
                <div className="report-info-row">
                  <span className="report-info-label">批改模型</span>
                  <span className="report-info-value">{providerLabel(provider)}</span>
                </div>
              </div>

              <div className="flex justify-center mt-6">
                <div className="flex flex-col items-center gap-3">
                  <div className={uploadPillClass} data-testid="upload-state">
                    {exam.resultStored === false ? (
                      <><AlertTriangle className="w-3 h-3" /> 答卷已上交，成绩没有传上去，以老师端为准</>
                    ) : !isGraded ? (
                      <><CheckCircle className="w-3 h-3" /> 答卷已上交，等待评分</>
                    ) : exam.resultStored ? (
                      <><CloudUpload className="w-3 h-3" /> 成绩已上传云端</>
                    ) : (
                      <><Loader2 className="w-3 h-3 animate-spin" /> 正在上传成绩</>
                    )}
                  </div>

                  {desktopExportStatus && (
                    <div className={exportPillClass} title={desktopExportStatus.error || desktopExportStatus.path}>
                      {desktopExportStatus.success ? <Download className="w-3 h-3" /> : <AlertTriangle className="w-3 h-3" />}
                      {desktopExportStatus.success
                        ? '成绩单已导出到桌面'
                        : '成绩单导出失败'}
                    </div>
                  )}

                  {feedbackStatus && (
                    <div className={feedbackStatusClass} title={feedbackStatus.error}>
                      {feedbackStatus.success ? <CheckCircle className="w-3 h-3" /> : <AlertTriangle className="w-3 h-3" />}
                      {feedbackStatus.success ? '反馈工单已提交' : '反馈提交失败'}
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className={`pt-6 mt-6 border-t ${asideDividerClass}`}>
              <div className="grid grid-cols-2 gap-3">
                <Button
                  onClick={exportToDesktop}
                  variant="secondary"
                  isLoading={isExportingReport}
                  className={isLightTheme ? 'h-11 rounded-xl bg-slate-200 hover:bg-slate-300 border-slate-300 text-slate-800 shadow-none' : 'h-11 rounded-xl shadow-none'}
                >
                  <Download className="w-4 h-4"/> 导出成绩单
                </Button>
                <Button
                  onClick={() => setFeedbackModalOpen(true)}
                  variant="info"
                  className={`h-11 rounded-xl shadow-none ${isLightTheme ? 'bg-blue-100 hover:bg-blue-200 border-blue-200 text-blue-700' : ''}`}
                >
                  <MessageSquare className="w-4 h-4"/> 反馈问题
                </Button>
                <Button onClick={onExit} variant="secondary" className={isLightTheme ? 'h-11 rounded-xl bg-slate-200 hover:bg-slate-300 border-slate-300 text-slate-800 shadow-none' : 'h-11 rounded-xl shadow-none'}>
                  <LogOut className="w-4 h-4"/> 返回首页
                </Button>
                <Button onClick={exitSystem} variant="danger" className="h-11 rounded-xl shadow-none">
                  <Power className="w-4 h-4"/> 退出系统
                </Button>
              </div>
            </div>

            {/* Satisfaction survey. It asks about the grading, so it waits until there is a score. */}
            {!isGraded ? null : satisfaction === null ? (
              <div className={`pt-5 mt-5 border-t ${asideDividerClass}`}>
                <p className={`text-xs font-medium mb-3 text-center ${textMutedClass}`}>此次考试与评分体验如何？请帮助我们做的更好！</p>
                <div className="flex justify-center gap-1">
                  {[
                    { level: 1, emoji: '😡', label: '很不满意' },
                    { level: 2, emoji: '😟', label: '不满意' },
                    { level: 3, emoji: '😐', label: '一般' },
                    { level: 4, emoji: '😊', label: '满意' },
                    { level: 5, emoji: '🤩', label: '非常满意' },
                  ].map(({ level, emoji, label }) => (
                    <button
                      key={level}
                      onClick={() => handleSatisfaction(level)}
                      className="flex flex-col items-center gap-0.5 px-2 py-1 rounded-xl transition-all hover:scale-110 hover:bg-white/10"
                      title={label}
                    >
                      <span className="text-2xl select-none">{emoji}</span>
                      <span className={`text-[10px] leading-tight select-none ${textMutedClass}`}>{label}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className={`pt-5 mt-5 border-t ${asideDividerClass}`}>
                <p className={`text-xs text-center leading-relaxed ${textMutedClass}`}>{getThankYouText(satisfaction)}</p>
              </div>
            )}
          </div>

          {/* Right column — review summary + per-question results */}
          <div className={rightCardClass}>
            <div className={rightPaneClass}>
              {report.reviewSummary && (
                <div className="space-y-4 mb-8">
                  <div>
                    <h3 className={`text-xl font-bold ${textPrimaryClass}`}>阅卷总结</h3>
                    <p className={`text-sm mt-1 leading-relaxed ${textMutedClass}`}>{report.reviewSummary.overview}</p>
                  </div>
                  <div className="space-y-4 text-sm">
                    <div className={`${getSummaryPanelTone('emerald', isLightTheme).panel} rounded-lg border p-4`}>
                      <span className={`${getSummaryPanelTone('emerald', isLightTheme).title} font-bold block mb-2`}>做得好的点</span>
                      <ul className={`space-y-2 ${summaryListClass}`}>
                        {report.reviewSummary.strengths.map((item, idx) => (
                          <li key={`strength-${idx}`} className="leading-relaxed">• {item}</li>
                        ))}
                      </ul>
                    </div>
                    <div className={`${getSummaryPanelTone('rose', isLightTheme).panel} rounded-lg border p-4`}>
                      <span className={`${getSummaryPanelTone('rose', isLightTheme).title} font-bold block mb-2`}>主要失分点</span>
                      <ul className={`space-y-2 ${summaryListClass}`}>
                        {report.reviewSummary.weaknesses.map((item, idx) => (
                          <li key={`weakness-${idx}`} className="leading-relaxed">• {item}</li>
                        ))}
                      </ul>
                    </div>
                    <div className={`${getSummaryPanelTone('blue', isLightTheme).panel} rounded-lg border p-4`}>
                      <span className={`${getSummaryPanelTone('blue', isLightTheme).title} font-bold block mb-2`}>下一步提高</span>
                      <ul className={`space-y-2 ${summaryListClass}`}>
                        {report.reviewSummary.nextSteps.map((item, idx) => (
                          <li key={`next-step-${idx}`} className="leading-relaxed">• {item}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between mb-4">
                <div>
                  <h3 className={`text-xl font-bold ${textPrimaryClass}`}>分题解析</h3>
                  <p className={`text-sm ${textMutedClass}`}>展开后可查看题目内容、评分依据和你的作答。</p>
                </div>
                <div className="flex items-center gap-3">
                  <div className={countPillClass}>
                    共 {report.questions.length} 题
                  </div>
                </div>
              </div>

              <div className="space-y-4">
              {report.questions.map((q, idx) => {
              const res = report.results[q.id];
              const ungraded = isUngraded(res);
              const pts = pointsFor(q, res);
              const isExpanded = expandedResultId === q.id;
              const studentAnswer = isBlankAnswer(q, report.answers[q.id]) ? '（未作答）' : report.answers[q.id];
              const strengthTone = getSummaryPanelTone('emerald', isLightTheme);
              const issueTone = getSummaryPanelTone('rose', isLightTheme);
              const nextTone = getSummaryPanelTone('blue', isLightTheme);

                return (
                  <div key={q.id} className={resultCardClass}>
                  <div className="relative">
                    <button
                      type="button"
                      className={`${chevronWrapClass} absolute left-4 top-1/2 z-10 -translate-y-1/2`}
                      onClick={() => setExpandedResultId((prev) => prev === q.id ? null : q.id)}
                      aria-expanded={isExpanded}
                      aria-label={isExpanded ? '收起题目解析' : '展开题目解析'}
                    >
                      {isExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                    </button>
                  <div
                    className="cursor-pointer select-none pl-[52px] pr-5 pt-4 pb-5"
                    onClick={() => setExpandedResultId((prev) => prev === q.id ? null : q.id)}
                    role="button"
                    aria-expanded={isExpanded}
                  >
                    <div className="flex items-start justify-between gap-4 min-w-0">
                      <div className="min-w-0">
                        <h3 className={`font-bold text-lg ${textPrimaryClass}`}>{idx + 1}. {q.title}</h3>
                        <div className="flex flex-wrap gap-2 mt-2">
                          <span className={metaChipClass}>{q.difficulty}</span>
                          <span className={metaChipClass}>满分: {q.points} 分</span>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        {ungraded ? (
                          <div className="text-xl font-bold text-amber-500">待评分</div>
                        ) : (
                          <>
                            <div className={`flex items-end justify-end gap-1 font-bold leading-none ${scoreClass(res.passed)}`}>
                              <span className="text-[2rem]">{formatScoreDisplay(pts)}</span>
                              <span className="text-[1.35rem] leading-none translate-y-[-1px]">分</span>
                            </div>
                            <div className={`text-xs mt-2 ${textMutedClass}`}>标准评分: {res.score}%</div>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                  </div>

                    {isExpanded && (
                      <>
                      {/* Skill completion bars (new format) */}
                      {res.skillCompletions && res.skillCompletions.length > 0 ? (
                        <div className="space-y-1.5 mt-2 mb-4 ml-[52px] mr-5">
                          <span className={`text-xs font-bold ${textMutedClass}`}>能力完成度</span>
                          {res.skillCompletions.map((skill) => {
                            const rubricDef = res.rubricUsed?.find(r => r.skillId === skill.skillId);
                            const earnedPct = Math.round(skill.completion * 100);
                            const barColor = earnedPct >= 80 ? 'bg-emerald-500' : earnedPct >= 50 ? 'bg-yellow-500' : 'bg-red-500';
                            return (
                              <div key={skill.skillId} className="flex items-center gap-2">
                                <span className={`text-xs truncate w-28 ${textMutedClass}`} title={rubricDef?.description}>{rubricDef?.description || skill.skillId}</span>
                                <div className={`flex-1 h-1.5 rounded-full overflow-hidden ${isLightTheme ? 'bg-slate-200' : 'bg-slate-700'}`}>
                                  <div className={`h-full ${barColor} rounded-full transition-all duration-500`} style={{ width: `${earnedPct}%` }} />
                                </div>
                                <span className={`text-xs w-8 text-right ${textMutedClass}`}>{earnedPct}%</span>
                                {rubricDef && (
                                  <span className={`text-xs w-14 text-right ${textMutedClass}`}>
                                    {Math.round(rubricDef.score * skill.completion)}/{rubricDef.score}
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div className={`text-xs px-2.5 py-1 rounded-full border inline-block mt-4 ml-[52px] ${
                          isLightTheme
                            ? 'border-slate-200 bg-slate-100 text-slate-600'
                            : 'border-slate-700 bg-slate-800/50 text-slate-400'
                        }`}>
                          {ungraded ? '本题等待评分' : '本题暂未作答'}
                        </div>
                      )}

                      <div className={`ml-[52px] mr-5 pb-5 space-y-4 mt-4 ${resultDividerClass}`}>
                        <div className={`${isLightTheme ? 'bg-slate-50 border-slate-200' : 'bg-slate-950/60 border-slate-800/80'} p-4 rounded-xl border`}>
                          <span className={`font-bold block mb-2 ${textPrimaryClass}`}>题目内容</span>
                          <p className={`text-sm whitespace-pre-wrap leading-7 ${summaryListClass}`}>{q.description}</p>
                          {q.imageUrl && (
                            <QuestionImage
                              key={q.imageUrl}
                              url={q.imageUrl}
                              theme={theme}
                              className="mt-4"
                              imageClassName="w-auto max-h-[360px]"
                              onZoom={setPreviewImage}
                            />
                          )}
                        </div>

                        {/* Skill completion evidence */}
                        {res.skillCompletions && res.skillCompletions.some(s => s.evidence) && (
                          <div className={`${isLightTheme ? 'bg-slate-50 border-slate-200' : 'bg-slate-950/60 border-slate-800/80'} p-4 rounded-xl border`}>
                            <span className={`font-bold block mb-2 ${textPrimaryClass}`}>能力评估依据</span>
                            <ul className={`space-y-2 text-sm ${textMutedClass}`}>
                              {res.skillCompletions.filter(s => s.evidence).map((skill) => (
                                <li key={`${q.id}-${skill.skillId}-evidence`} className="leading-relaxed">
                                  <span className={textPrimaryClass}>
                                    {res.rubricUsed?.find(r => r.skillId === skill.skillId)?.description || skill.skillId}：
                                  </span>
                                  {skill.evidence}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {ungraded ? (
                          <p className={`${isLightTheme ? 'bg-slate-50 border-slate-200' : 'bg-slate-950/60 border-slate-800/80'} p-4 rounded-xl border text-sm leading-relaxed ${summaryListClass}`}>
                            你的答案已经保存。这道题还没有评分，评完后这里会显示评语。
                          </p>
                        ) : (
                        <div className="grid grid-cols-3 gap-4 text-sm">
                          <div className={`${strengthTone.panel} p-4 rounded-xl border`}>
                            <span className={`${strengthTone.title} font-bold block mb-2`}>做得好的点</span>
                            <p className={`${summaryListClass} leading-relaxed`}>{res.summary.highlights}</p>
                          </div>
                          <div className={`${issueTone.panel} p-4 rounded-xl border`}>
                            <span className={`${issueTone.title} font-bold block mb-2`}>主要失分点</span>
                            <p className={`${summaryListClass} leading-relaxed`}>{res.summary.mainIssues}</p>
                          </div>
                          <div className={`${nextTone.panel} p-4 rounded-xl border`}>
                            <span className={`${nextTone.title} font-bold block mb-2`}>下一步提高</span>
                            <p className={`${summaryListClass} leading-relaxed`}>{res.summary.nextSteps}</p>
                          </div>
                        </div>
                        )}

                        <div className="space-y-4">
                          {showReferenceAnswers && res.correctedAnswer ? (
                            (() => {
                              const normalizedStudent = (studentAnswer ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trimEnd();
                              const normalizedCorrected = (res.correctedAnswer ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trimEnd();
                              const isIdentical = normalizedStudent === normalizedCorrected;
                              return isIdentical ? (
                                <div className={`p-4 rounded-xl border ${isLightTheme ? 'bg-emerald-50 border-emerald-200' : 'bg-emerald-500/10 border-emerald-500/20'}`}>
                                  <span className={`font-bold block mb-3 ${textPrimaryClass}`}>考生作答 vs AI 参考答案</span>
                                  <div className={`flex items-center gap-2 text-sm mb-3 ${isLightTheme ? 'text-emerald-700' : 'text-emerald-300'}`}>
                                    <CheckCircle className="w-4 h-4" /> 答案与参考答案完全一致
                                  </div>
                                  <pre className={codeBlockClass}>{studentAnswer}</pre>
                                </div>
                              ) : (
                                <div>
                                  <CodeDiffViewer
                                    original={studentAnswer}
                                    modified={res.correctedAnswer}
                                    theme={theme}
                                    title="答案对比"
                                  />
                                  <div className="flex mt-1.5">
                                    <span className={`flex-1 text-center text-[11px] ${isLightTheme ? 'text-slate-400' : 'text-slate-500'}`}>你的作答</span>
                                    <span className={`flex-1 text-center text-[11px] ${isLightTheme ? 'text-slate-400' : 'text-slate-500'}`}>AI 参考答案</span>
                                  </div>
                                </div>
                              );
                            })()
                          ) : (
                            <div className={`${isLightTheme ? 'bg-white/90 border-slate-200' : 'bg-slate-900/70 border-slate-800'} p-4 rounded-xl border`}>
                              <span className={`font-bold block ${textPrimaryClass}`}>考生作答</span>
                              <pre className={codeBlockClass}>{studentAnswer}</pre>
                            </div>
                          )}
                        </div>
                      </div>
                      </>
                    )}
                  </div>
                );
              })}
              </div>
            </div>
          </div>
      </div>
    </div>
  );
};

export default ExamResult;
