import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle, AlertTriangle, Clock, FileText, Flag, Moon, Send, ShieldAlert, Sun, User, Wifi, WifiOff
} from 'lucide-react';
import { useExam } from '../hooks/useExam';
import { useNetworkStatus } from '../hooks/useNetworkStatus';
import { usePythonRunner } from '../hooks/usePythonRunner';
import { getIpc } from '../services/electronBridge';
import { ExamDraft } from '../services/examSessionService';
import { isBlankAnswer } from '../services/gradingService';
import CodeEditor from './CodeEditor';
import ExamResult from './ExamResult';
import HandInScreen from './HandInScreen';
import ImageModal from './ImageModal';
import Modal from './Modal';
import QuestionImage from './QuestionImage';
import { resolveImageUrl } from '../services/imageCacheService';
import TerminalOutput from './TerminalOutput';
import { Button, ToolbarButton } from './ui';

interface StudentExamProps {
  /** A new exam, or one that was interrupted on this computer. */
  draft: ExamDraft;
  onExit: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

// The classroom screens are often only about 1100 × 610 CSS pixels.
const defaultDescWidth = Math.max(320, Math.min(420, Math.round(window.innerWidth * 0.32)));
const defaultTerminalHeight = Math.max(160, Math.min(260, Math.round(window.innerHeight * 0.3)));

const formatTime = (seconds: number) =>
  [seconds / 3600, (seconds / 60) % 60, seconds % 60].map((part) => String(Math.floor(part)).padStart(2, '0')).join(':');

const formatClock = (time: number) => new Date(time).toLocaleTimeString('zh-CN', { hour12: false });

const StudentExam: React.FC<StudentExamProps> = ({ draft, onExit, theme, onToggleTheme }) => {
  const exam = useExam(draft);
  const runner = usePythonRunner();
  const { isOnline } = useNetworkStatus();

  const [currentIdx, setCurrentIdx] = useState(0);
  const [submitModalOpen, setSubmitModalOpen] = useState(false);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const mainSplitRef = useRef<HTMLDivElement | null>(null);
  const editorSplitRef = useRef<HTMLDivElement | null>(null);
  const [descWidth, setDescWidth] = useState(defaultDescWidth);
  const [terminalHeight, setTerminalHeight] = useState(defaultTerminalHeight);
  const [dragging, setDragging] = useState<null | 'desc' | 'terminal'>(null);

  const isAnswering = exam.phase === 'answering';
  const currentQ = draft.questions[currentIdx];
  const isRunningHere = runner.runningKey === currentQ.id;
  const unansweredCount = draft.questions.filter((question) => isBlankAnswer(question, exam.answers[question.id])).length;

  const runCurrent = () => {
    // While the program waits for input, running again starts it from the top.
    if (isRunningHere && !runner.waitingForInput) return;
    // Not exam.answers: right after a key press the page may not have been drawn again yet.
    runner.run(currentQ.id, exam.getDraft().answers[currentQ.id] ?? '');
  };

  // All pictures are fetched at the start, so that a weak network later on does not matter.
  useEffect(() => {
    for (const { imageUrl } of draft.questions) if (imageUrl) void resolveImageUrl(imageUrl);
  }, [draft.questions]);

  useEffect(() => {
    if (!dragging) return;

    const handleMouseMove = (event: MouseEvent) => {
      if (dragging === 'desc') {
        const container = mainSplitRef.current;
        if (!container) return;
        const rect = container.getBoundingClientRect();
        const minDesc = 320;
        const minEditor = 460;
        const maxDesc = Math.max(minDesc, rect.width - minEditor);
        const next = Math.min(maxDesc, Math.max(minDesc, event.clientX - rect.left));
        setDescWidth(next);
      }

      if (dragging === 'terminal') {
        const container = editorSplitRef.current;
        if (!container) return;
        const rect = container.getBoundingClientRect();
        const minTerminal = 160;
        const minEditor = 260;
        const y = event.clientY - rect.top;
        const next = Math.min(rect.height - minEditor, Math.max(minTerminal, rect.height - y));
        setTerminalHeight(next);
      }
    };

    const handleMouseUp = () => {
      setDragging(null);
      document.body.classList.remove('splitter-dragging');
    };

    document.body.classList.add('splitter-dragging');
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      document.body.classList.remove('splitter-dragging');
    };
  }, [dragging]);

  // Monaco has its own action for Ctrl+Enter, so the key is caught before it gets there.
  const runCurrentRef = useRef(runCurrent);
  runCurrentRef.current = runCurrent;
  const canUseKeys = isAnswering && !exam.isPaused && !submitModalOpen;
  useEffect(() => {
    if (!canUseKeys) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'F5' && !(event.ctrlKey && event.key === 'Enter')) return;
      event.preventDefault();
      event.stopPropagation();
      runCurrentRef.current();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [canUseKeys]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // The window stays locked until there is nothing left to protect. With a network problem after the
  // hand-in the supervisor has to be able to use the computer. Once opened, it is never locked again.
  const mayLeave = exam.phase === 'finished' || exam.deliveryProblem !== null;
  const [isLocked, setIsLocked] = useState(true);
  useEffect(() => {
    if (mayLeave) setIsLocked(false);
  }, [mayLeave]);
  useEffect(() => {
    if (!isLocked) return;
    const setLock = (locked: boolean) => getIpc()?.invoke('exam-security-set', locked).catch(() => {});
    setLock(true);
    return () => {
      setLock(false);
    };
  }, [isLocked]);

  const { stop } = runner;
  useEffect(() => {
    if (!isAnswering) stop();
  }, [isAnswering, stop]);

  if (exam.phase === 'finished' && exam.report) {
    return (
      <ExamResult
        exam={exam}
        report={exam.report}
        provider={draft.provider}
        durationMinutes={draft.durationMinutes}
        showReferenceAnswers={exam.getDraft().showReferenceAnswers}
        theme={theme}
        onToggleTheme={onToggleTheme}
        onExit={onExit}
      />
    );
  }

  if (!isAnswering) {
    return <HandInScreen exam={exam} theme={theme} onExit={onExit} />;
  }

  return (
    <div className="h-screen w-full bg-slate-950 text-slate-200 flex overflow-hidden font-sans">
      <Modal 
        isOpen={submitModalOpen} 
        onClose={() => setSubmitModalOpen(false)}
        title="提交试卷"
        footer={
           <>
             <Button variant="secondary" onClick={() => setSubmitModalOpen(false)}>取消</Button>
             <Button onClick={exam.handIn}>{unansweredCount > 0 ? '仍然交卷' : '确认交卷'}</Button>
           </>
        }
      >
        <p>确定要提交试卷吗？提交后将无法修改答案。</p>
        {unansweredCount > 0 && (
          <div className={`mt-3 rounded-lg border px-4 py-3 text-sm flex items-start gap-3 ${
            theme === 'light'
              ? 'border-amber-300 bg-amber-50 text-amber-800'
              : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
          }`}>
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">还有 {unansweredCount} 道题目未作答</p>
              <p className="text-xs mt-1 opacity-80">未作答的题目将被判为空白，得分为 0。建议返回检查后再交卷。</p>
            </div>
          </div>
        )}
        <p className="text-xs text-slate-500 mt-3">答卷会先上交保存，再由 AI 阅卷。</p>
      </Modal>

      {/* Image Zoom Modal */}
      <ImageModal 
        isOpen={!!previewImage} 
        src={previewImage ?? ''} 
        onClose={() => setPreviewImage(null)} 
      />

      {/* Sidebar */}
      <div className="w-64 bg-slate-900 border-r border-slate-800 flex flex-col">
        {/* Exam Title Section */}
        <div className="p-4 border-b border-slate-800 bg-slate-950/30 exam-title-bar">
            <h3 className="font-bold text-white text-sm leading-tight text-center">{draft.examTitle}</h3>
        </div>

        {/* User Profile */}
        <div className="p-5 border-b border-slate-800">
           <div className="flex items-center gap-3 mb-2">
              <div className="w-10 h-10 bg-blue-600 rounded-lg flex items-center justify-center text-white">
                <User className="w-5 h-5"/>
              </div>
              <div>
                <h2 className="font-bold text-white text-sm truncate w-32">{draft.studentName}</h2>
                <p className="text-xs text-slate-500">{draft.studentId}</p>
              </div>
           </div>
        </div>

        {/* Timer */}
        <div className="p-5 border-b border-slate-800 flex flex-col items-center gap-2">
           <div className={`text-2xl font-mono font-bold tracking-wider ${exam.secondsLeft < 300 ? 'text-red-400 animate-pulse' : 'text-blue-400'}`}>
              <div className="flex items-center gap-2" data-testid="time-left">
                 <Clock className="w-5 h-5"/> {formatTime(exam.secondsLeft)}
              </div>
           </div>
           <div className={`text-[11px] ${exam.saveFailed ? 'text-red-400 font-bold' : 'text-slate-500'}`} data-testid="save-state">
              {exam.saveFailed
                ? '答案没有保存成功，请告诉监考老师'
                : exam.savedAt
                  ? `答案已保存在本机 ${formatClock(exam.savedAt)}`
                  : '正在保存…'}
           </div>
        </div>

        {/* Question List */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2 custom-scrollbar">
           {draft.questions.map((q, idx) => {
             const isActive = idx === currentIdx;
             const isMarked = exam.marked[q.id];
             const isAnswered = !isBlankAnswer(q, exam.answers[q.id]);

             return (
               <button 
                 key={q.id}
                 onClick={() => setCurrentIdx(idx)}
                 className={`w-full text-left p-3 rounded-xl border transition-all relative flex justify-between items-center group ${
                   isActive 
                   ? 'bg-blue-900/20 border-blue-500/50 shadow-md ring-1 ring-blue-500/20' 
                   : 'bg-slate-800/50 border-slate-700 hover:border-slate-600 hover:bg-slate-800'
                 }`}
               >
                 <div className="flex-1 min-w-0 mr-3">
                   <div className={`font-bold text-sm truncate mb-1.5 ${isActive ? 'text-white' : 'text-slate-300'}`}>
                     {idx + 1}. {q.title}
                   </div>
                   <div className="flex gap-2">
                      <span className={`text-[10px] px-1.5 py-0.5 rounded border ${
                        q.difficulty === '简单' ? 'border-green-900/50 text-green-500 bg-green-900/10' : 
                        q.difficulty === '中等' ? 'border-yellow-900/50 text-yellow-500 bg-yellow-900/10' : 
                        'border-red-900/50 text-red-500 bg-red-900/10'
                      }`}>
                        {q.difficulty}
                      </span>
                      <span className="text-[10px] text-slate-500 px-1.5 py-0.5 rounded border border-slate-700 bg-slate-900/50">
                        {q.points}分
                      </span>
                   </div>
                 </div>

                 {/* Status Icons Container */}
                 <div className="flex items-center gap-2 flex-shrink-0">
                    {isMarked && (
                      <Flag className="w-3.5 h-3.5 text-orange-500 fill-orange-500" />
                    )}
                    {isAnswered && (
                      <div className="w-2 h-2 bg-blue-500 rounded-full shadow-[0_0_4px_rgba(59,130,246,0.8)]" />
                    )}
                 </div>
               </button>
             );
           })}
        </div>

        <div className="p-4 border-t border-slate-800">
          <Button className="w-full py-3" onClick={() => setSubmitModalOpen(true)}>
            <Send className="w-4 h-4"/> 交 卷
          </Button>
        </div>
      </div>

      {/* Main Area */}
      <div className="flex-1 flex flex-col min-w-0">
         <header className="h-16 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-4 px-6 shrink-0 shadow-sm z-30">
            <div className="flex items-center gap-4 min-w-0">
               <h1 className="font-bold text-white text-lg truncate" title={currentQ.title}>
                 {currentIdx + 1}. {currentQ.title}
               </h1>
               
               <button 
                  onClick={() => exam.toggleMarked(currentQ.id)}
                  className={`shrink-0 flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium border transition-all ${
                    exam.marked[currentQ.id] 
                    ? 'bg-orange-900/20 border-orange-500/50 text-orange-400 hover:bg-orange-900/30' 
                    : 'bg-slate-800 border-slate-700 text-slate-400 hover:bg-slate-750 hover:text-slate-200'
                  }`}
               >
                  <Flag className={`w-3.5 h-3.5 ${exam.marked[currentQ.id] ? 'fill-current' : ''}`}/>
                  {exam.marked[currentQ.id] ? '已标记' : '标记此题'}
               </button>
            </div>
            
            <div className="flex items-center gap-3 xl:gap-6 shrink-0">
                <ToolbarButton
                  theme="dark"
                  onClick={onToggleTheme}
                  title={theme === 'light' ? '切换到深色' : '切换到浅色'}
                >
                  {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
                  <span className="text-xs font-medium">{theme === 'light' ? '深色' : '浅色'}</span>
                </ToolbarButton>

                {/* Network Status */}
                <div className="flex items-center gap-2 px-3 py-1.5 bg-slate-900 border border-slate-700 rounded-lg select-none">
                    {isOnline ? (
                         <div className="flex items-center gap-2 text-green-400" title="网络连接正常">
                             <Wifi className="w-4 h-4" />
                         </div>
                    ) : (
                         <div className="flex items-center gap-2 text-red-400 animate-pulse" title="网络已断开">
                             <WifiOff className="w-4 h-4" />
                         </div>
                    )}
                </div>

                <div
                  className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border select-none shadow-sm ${
                    theme === 'light'
                      ? 'bg-amber-50 border-amber-200 text-amber-700'
                      : 'bg-amber-500/10 border-amber-400/30 text-amber-300'
                  }`}
                  title="离开考试窗口的次数会记在答卷上"
                  data-testid="focus-losses"
                >
                    <ShieldAlert className="w-4 h-4" />
                    <span className="text-xs font-semibold tracking-[0.04em]">
                      {exam.focusLossCount > 0 ? `已记录切屏 ${exam.focusLossCount} 次` : '防作弊启用中'}
                    </span>
                </div>

                {/* System Clock */}
                <div className="flex items-center gap-2 text-slate-400 select-none">
                    <Clock className="w-4 h-4" />
                    <span className="text-sm font-mono tracking-wide">{formatClock(now)}</span>
                </div>
            </div>
         </header>

         <div className="flex-1 flex min-h-0" ref={mainSplitRef}>
            {/* Description Panel */}
            <div className="bg-slate-900/50 border-r border-slate-800 flex flex-col min-h-0" style={{ width: descWidth }}>
               <div className="flex-1 overflow-y-auto p-6 custom-scrollbar">
                  <h3 className="text-sm font-bold text-blue-400 mb-4 flex items-center gap-2">
                    <FileText className="w-4 h-4"/> 题目描述
                  </h3>
                  
                  <div className="text-slate-300 leading-relaxed whitespace-pre-wrap font-sans text-sm mb-6">
                    {currentQ.description}
                  </div>

                  {currentQ.imageUrl && (
                    <QuestionImage
                      key={currentQ.imageUrl}
                      url={currentQ.imageUrl}
                      theme={theme}
                      className="mb-6"
                      imageClassName="w-80"
                      onZoom={setPreviewImage}
                    />
                  )}

                  <div className="flex gap-2">
                     <span className="text-xs px-2 py-1 rounded bg-slate-800 border border-slate-700 text-slate-400">难度: {currentQ.difficulty}</span>
                     <span className="text-xs px-2 py-1 rounded bg-slate-800 border border-slate-700 text-slate-400">满分: {currentQ.points} 分</span>
                  </div>
               </div>
            </div>

            <div
              className="splitter splitter-vertical"
              role="separator"
              aria-orientation="vertical"
              onMouseDown={() => setDragging('desc')}
              onDoubleClick={() => setDescWidth(defaultDescWidth)}
            />

            {/* Editor & Terminal */}
            <div className="flex-1 flex flex-col min-w-0 bg-[#1e1e1e]" ref={editorSplitRef}>
               {runner.status === 'failed' && (
                 <div className="bg-red-900/30 border-b border-red-500/30 px-4 py-2 text-red-300 text-xs flex items-center gap-2" data-testid="runner-failed">
                   <AlertCircle className="w-4 h-4 shrink-0" />
                   <span>Python 运行环境没有加载成功，暂时不能运行代码，可以先写答案。</span>
                   <button type="button" onClick={runner.retry} className="ml-auto shrink-0 underline font-bold hover:text-white">重新加载</button>
                 </div>
               )}
               <div className="flex-1 min-h-0">
                  <CodeEditor
                    path={`${draft.sessionId}/${currentQ.id}.py`}
                    code={exam.answers[currentQ.id] ?? ''}
                    onChange={(code) => exam.setAnswer(currentQ.id, code)}
                    readOnly={exam.isPaused}
                    onRun={runCurrent}
                    onStop={runner.stop}
                    isRunning={isRunningHere}
                    isPreparing={runner.status === 'loading'}
                    theme={theme}
                  />
               </div>

               <div
                 className="splitter splitter-horizontal"
                 role="separator"
                 aria-orientation="horizontal"
                 onMouseDown={() => setDragging('terminal')}
                 onDoubleClick={() => setTerminalHeight(defaultTerminalHeight)}
               />

               <div className="shrink-0 relative terminal-pane" style={{ height: terminalHeight }}>
                  <TerminalOutput
                    key={currentQ.id}
                    output={runner.outputs[currentQ.id] ?? null}
                    running={isRunningHere}
                    loading={runner.status === 'loading' && !(currentQ.id in runner.outputs)}
                    waitingForInput={isRunningHere && runner.waitingForInput}
                    onSendInput={runner.sendInput}
                    theme={theme}
                  />
               </div>
            </div>
         </div>
      </div>

      {/* Offline Lock Overlay */}
      {exam.isPaused && (
        <div data-testid="offline-pause" className={`absolute inset-0 z-[100] flex flex-col items-center justify-center gap-6 backdrop-blur-sm ${
          theme === 'light'
            ? 'bg-white/95 text-slate-800'
            : 'bg-slate-950/95 text-white'
        }`}>
          <WifiOff className={`w-16 h-16 ${theme === 'light' ? 'text-red-600' : 'text-red-400'}`} />
          <h2 className="text-2xl font-bold">网络连接已断开</h2>
          <p className={`text-sm max-w-md text-center leading-relaxed ${
            theme === 'light' ? 'text-slate-600' : 'text-slate-400'
          }`}>
            断网超过 30 秒，考试已经暂停，倒计时也停了。<br />
            写好的答案都保存在这台电脑上。<br />
            请举手告诉监考老师，网络恢复后会自动继续。
          </p>
        </div>
      )}
    </div>
  );
};

export default StudentExam;
