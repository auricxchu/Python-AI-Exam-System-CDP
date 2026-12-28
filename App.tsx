
import React, { useCallback, useState, useEffect, useRef } from 'react';
import { Code, GraduationCap, ChevronRight, ChevronLeft, Monitor, Key, Power, AlertCircle, Sun, Moon, Eye, EyeOff, WifiOff, RefreshCw, CheckCircle } from 'lucide-react';
import TeacherDashboard from './components/TeacherDashboard';
import StudentExam from './components/StudentExam';
import { AiProvider, AiProviderSettings, normalizeAiSettings } from './services/aiService';
import { fetchCloudAiSettings, pingCloudProvider, saveCloudAiSettings } from './services/aiCloudService';
import { AI_PROVIDERS } from './services/aiTypes';
import { verifyAdminPassword } from './services/adminAuthService';
import { UpdateStatus } from './types';
import { Button, Input, ToolbarButton } from './components/ui';
import Modal from './components/Modal';
import OpeningScreen, { OPENING_TIMING } from './components/OpeningScreen';
import UpdateModal from './components/UpdateModal';

import { teacherSessionService } from './services/teacherSessionService';
import { describePaperProblem, normalizeExamConfig } from './services/examConfigService';
import { beginExam, canResume, ExamDraft, loadDrafts, recordReconnect } from './services/examSessionService';
import { FunctionCallError } from './services/functionClient';
import { getIpc } from './services/electronBridge';
import { useCloudExamConfig } from './hooks/useCloudExamConfig';
import { useNetworkStatus } from './hooks/useNetworkStatus';
import { useStoredExams } from './hooks/useStoredExams';
import pkg from './package.json';

type AppMode = 'landing' | 'teacher_login' | 'teacher_dash' | 'student_login' | 'student_exam';
const OPENING_SEEN_KEY = 'app_opening_seen_v2';
type TeacherLoginForm = HTMLFormElement & {
  password: HTMLInputElement;
};

const PROVIDER_CHECK_LIFETIME_MS = 10 * 60 * 1000;

const describeStartRefusal = (error: unknown, examTitle: string): string => {
  if (!(error instanceof FunctionCallError)) return `没能进入考试：${error instanceof Error ? error.message : error}`;
  switch (error.code) {
    case 'bad_access_key': return '考试密钥错误，请向监考老师获取。';
    case 'already_submitted': return `这个学号已经交过《${examTitle}》的答卷，不能再考一次。\n需要重考的话，请找老师。`;
    case 'no_exam': return '老师还没有准备好试卷。';
    default: return `服务器没有同意开考（${error.status}：${error.code}）。\n请告诉监考老师。`;
  }
};

const APP_VERSION = `v${pkg.version}`;

function isForcedUpdate(current: string, latest: string): boolean {
  const parse = (v: string) => v.replace(/^v/, '').split('.').map(Number);
  const [curMajor, curMinor] = parse(current);
  const [latMajor, latMinor] = parse(latest);
  if (latMajor > curMajor) return true;
  if (latMajor === curMajor && latMinor > curMinor) return true;
  return false;
}

function getDeviceInfo(): string {
  const parts: string[] = [APP_VERSION];

  // Prefer Electron's precise process API
  try {
    const p = (window as any).process;
    if (p?.platform) {
      const plat: string = p.platform;
      let os = '';

      if (plat === 'darwin') {
        const raw = p.getSystemVersion?.() || '';
        const ver = raw.split('.').slice(0, 2).join('.');
        os = ver ? `macOS ${ver}` : 'macOS';
      } else if (plat === 'win32') {
        const raw = p.getSystemVersion?.() || '';
        const build = parseInt(raw.split('.')[2]) || 0;
        os = build >= 22000 ? 'Windows 11' : 'Windows 10';
      } else if (plat === 'linux') {
        os = 'Linux';
      }

      if (os) {
        const arch = p.arch;
        parts.push(arch ? `${os} (${arch})` : os);
      }
    }
  } catch {}

  // Fallback: parse navigator
  if (parts.length <= 1) {
    const ua = navigator.userAgent;
    const platform = navigator.platform || '';
    let os = '';

    if (platform.startsWith('Mac')) {
      os = 'macOS';
    } else if (ua.includes('Windows')) {
      os = 'Windows';
    } else if (ua.includes('Linux')) {
      os = 'Linux';
    } else {
      os = platform || 'Unknown';
    }

    let arch = '';
    if (platform.includes('ARM') || ua.includes('arm64') || ua.includes('aarch64')) {
      arch = 'arm64';
    } else if (platform.includes('x86_64') || ua.includes('x64') || ua.includes('Win64') || ua.includes('WOW64')) {
      arch = 'x64';
    }

    parts.push(arch ? `${os} (${arch})` : os);
  }

  // Screen
  parts.push(`${screen.width}×${screen.height}`);

  // CPU
  const cores = navigator.hardwareConcurrency;
  if (cores) parts.push(`${cores}核`);

  // Memory (Chrome/Electron only)
  const mem = (navigator as any).deviceMemory;
  if (mem) parts.push(`${mem}GB`);

  return parts.join(' · ');
}

export default function App() {
  const [mode, setMode] = useState<AppMode>('landing');
  const { config, status: configStatus, setConfig, reload: reloadConfig } = useCloudExamConfig();
  const [examDraft, setExamDraft] = useState<ExamDraft | null>(null);
  const [openingDone, setOpeningDone] = useState(false);
  const [openingVariant, setOpeningVariant] = useState<'full' | 'lite'>(() => (
    localStorage.getItem(OPENING_SEEN_KEY) === '1' ? 'lite' : 'full'
  ));
  const [landingAnimKey, setLandingAnimKey] = useState(0);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const stored = localStorage.getItem('app_theme');
    return stored === 'dark' ? 'dark' : 'light';
  });
  
  // UI State for Modals
  const [errorModalOpen, setErrorModalOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [isStarting, setIsStarting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [aiProvider, setAiProvider] = useState<AiProvider>(() => {
    const stored = localStorage.getItem('app_ai_provider') as AiProvider | null;
    const defaults: AiProvider[] = ['deepseek', 'openai', 'qwen', 'moonshot', 'gemini'];
    return stored && defaults.includes(stored) ? stored : 'deepseek';
  });
  const [providerStatus, setProviderStatus] = useState<Record<AiProvider, 'idle' | 'checking' | 'ok' | 'fail'>>({
    deepseek: 'idle',
    gemini: 'idle',
    openai: 'idle',
    qwen: 'idle',
    moonshot: 'idle'
  });
  const [isCheckingProviders, setIsCheckingProviders] = useState(false);
  const modelWheelRef = useRef<HTMLDivElement | null>(null);
  const aiProviderRef = useRef<AiProvider>(aiProvider);
  const [apiSettings, setApiSettings] = useState<AiProviderSettings>(() => normalizeAiSettings());
  const [isCheckingTeacherLogin, setIsCheckingTeacherLogin] = useState(false);


  // Update State
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>('idle');
  const [updateVersion, setUpdateVersion] = useState('');
  const [updateForced, setUpdateForced] = useState(false);
  const [updateProgress, setUpdateProgress] = useState(0);
  const [updateError, setUpdateError] = useState('');
  const [updateReleaseNotes, setUpdateReleaseNotes] = useState('');
  const [updateReleaseDate, setUpdateReleaseDate] = useState('');
  const modeRef = useRef<AppMode>(mode);
  const pendingUpdateRef = useRef<{ version: string; forced: boolean; releaseNotes?: string; releaseDate?: string } | null>(null);
  const updateCheckSourceRef = useRef<'auto' | 'manual' | null>(null);
  const autoDismissTimerRef = useRef<number | null>(null);

  useEffect(() => { modeRef.current = mode; }, [mode]);

  // Check pending update when leaving exam mode
  useEffect(() => {
    if (mode !== 'student_exam' && pendingUpdateRef.current) {
      const pending = pendingUpdateRef.current;
      pendingUpdateRef.current = null;
      setUpdateVersion(pending.version);
      setUpdateForced(pending.forced);
      setUpdateReleaseNotes(pending.releaseNotes || '');
      setUpdateReleaseDate(pending.releaseDate || '');
      setUpdateStatus('available');
    }
  }, [mode]);

  // IPC update event listeners
  useEffect(() => {
    const ipc = getIpc();
    if (!ipc) return;

    const onChecking = () => {
      if (updateCheckSourceRef.current === 'manual') {
        setUpdateStatus('checking');
      }
    };

    const clearCheckTimeout = () => {
      if (checkTimeoutRef.current) {
        window.clearTimeout(checkTimeoutRef.current);
        checkTimeoutRef.current = null;
      }
      if (autoDismissTimerRef.current) {
        window.clearTimeout(autoDismissTimerRef.current);
        autoDismissTimerRef.current = null;
      }
    };

    const onAvailable = (_event: any, info: { version: string; releaseNotes?: string; releaseDate?: string; releaseName?: string }) => {
      clearCheckTimeout();
      const forced = isForcedUpdate(APP_VERSION, info.version);
      if (modeRef.current === 'student_exam') {
        pendingUpdateRef.current = { version: info.version, forced, releaseNotes: info.releaseNotes, releaseDate: info.releaseDate };
        return;
      }
      setUpdateVersion(info.version);
      setUpdateForced(forced);
      setUpdateReleaseNotes(info.releaseNotes || '');
      setUpdateReleaseDate(info.releaseDate || '');
      setUpdateStatus('available');
    };

    const onNotAvailable = () => {
      clearCheckTimeout();
      if (updateCheckSourceRef.current === 'manual') {
        setUpdateStatus('up-to-date');
        autoDismissTimerRef.current = window.setTimeout(() => {
          autoDismissTimerRef.current = null;
          setUpdateStatus((prev) => (prev === 'up-to-date' ? 'idle' : prev));
        }, 3000);
      } else {
        setUpdateStatus((prev) => (prev === 'checking' ? 'idle' : prev));
      }
      updateCheckSourceRef.current = null;
    };

    const onProgress = (_event: any, info: { percent: number }) => {
      setUpdateProgress(info.percent);
      setUpdateStatus('downloading');
    };

    const onDownloaded = (_event: any, info: { version: string }) => {
      clearCheckTimeout();
      setUpdateVersion(info.version);
      setUpdateProgress(100);
      setUpdateStatus('downloaded');
      updateCheckSourceRef.current = null;
    };

    const onError = (_event: any, info: { message: string }) => {
      clearCheckTimeout();
      if (updateCheckSourceRef.current !== 'manual') {
        setUpdateError('');
        setUpdateStatus((prev) => (prev === 'checking' || prev === 'downloading' ? 'idle' : prev));
        updateCheckSourceRef.current = null;
        return;
      }
      setUpdateError(info.message);
      setUpdateStatus('error');
      updateCheckSourceRef.current = null;
    };

    ipc.on('checking-for-update', onChecking);
    ipc.on('update-available', onAvailable);
    ipc.on('update-not-available', onNotAvailable);
    ipc.on('download-progress', onProgress);
    ipc.on('update-downloaded', onDownloaded);
    ipc.on('update-error', onError);

    return () => {
      ipc.removeListener('checking-for-update', onChecking);
      ipc.removeListener('update-available', onAvailable);
      ipc.removeListener('update-not-available', onNotAvailable);
      ipc.removeListener('download-progress', onProgress);
      ipc.removeListener('update-downloaded', onDownloaded);
      ipc.removeListener('update-error', onError);
      if (checkTimeoutRef.current) {
        window.clearTimeout(checkTimeoutRef.current);
        checkTimeoutRef.current = null;
      }
      if (autoDismissTimerRef.current) {
        window.clearTimeout(autoDismissTimerRef.current);
        autoDismissTimerRef.current = null;
      }
    };
  }, []);

  // Update action handlers
  const checkTimeoutRef = useRef<number | null>(null);

  const handleCheckUpdate = () => {
    const ipc = getIpc();
    if (!ipc) {
      updateCheckSourceRef.current = 'manual';
      setUpdateStatus('error');
      setUpdateError('当前环境不支持更新检查。');
      return;
    }
    updateCheckSourceRef.current = 'manual';
    setUpdateStatus('checking');
    setUpdateError('');
    ipc.send('check-for-update');
    if (checkTimeoutRef.current) window.clearTimeout(checkTimeoutRef.current);
    if (autoDismissTimerRef.current) { window.clearTimeout(autoDismissTimerRef.current); autoDismissTimerRef.current = null; }
    checkTimeoutRef.current = window.setTimeout(() => {
      setUpdateStatus((prev) => (prev === 'checking' ? 'error' : prev));
      setUpdateError('检查超时，请稍后重试。');
    }, 10000);
  };

  const handleDownloadUpdate = () => {
    const ipc = getIpc();
    if (!ipc) return;
    updateCheckSourceRef.current = 'manual';
    setUpdateStatus('downloading');
    ipc.send('download-update');
  };

  const handleSkipUpdate = () => {
    const ipc = getIpc();
    if (ipc) ipc.send('skip-update');
    updateCheckSourceRef.current = null;
    setUpdateStatus('idle');
  };

  const handleRestartUpdate = () => {
    const ipc = getIpc();
    console.log('[update] Restart update clicked; ipc available:', !!ipc);
    if (!ipc) {
      setUpdateStatus('error');
      setUpdateError('当前环境不支持重启安装更新。');
      return;
    }

    if (typeof ipc.invoke === 'function') {
      ipc.invoke('quit-and-install')
        .then((result: unknown) => {
          console.log('[update] quit-and-install acknowledged by main process:', result);
        })
        .catch((error: unknown) => {
          console.error('[update] quit-and-install IPC failed:', error);
          setUpdateStatus('error');
          setUpdateError('重启安装失败，请退出应用后重新打开。');
        });
      return;
    }

    ipc.send('quit-and-install');
    console.log('[update] quit-and-install sent without invoke support.');
  };

  const handleDismissUpdate = () => {
    updateCheckSourceRef.current = null;
    setUpdateStatus('idle');
  };

  const { isOnline } = useNetworkStatus();
  const { waitingSheets, hasUnfinishedExam } = useStoredExams(mode !== 'student_exam');

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('app_theme', theme);
  }, [theme]);
  useEffect(() => {
    localStorage.setItem('app_ai_provider', aiProvider);
  }, [aiProvider]);

  useEffect(() => {
    if (mode === 'landing') {
      setLandingAnimKey((prev) => prev + 1);
    }
  }, [mode]);

  const handleOpeningComplete = useCallback(() => {
    setOpeningDone(true);
    if (openingVariant === 'full') {
      localStorage.setItem(OPENING_SEEN_KEY, '1');
      setOpeningVariant('lite');
    }
  }, [openingVariant]);

  useEffect(() => {
    if (openingDone) return;
    const fallbackMs = openingVariant === 'lite'
      ? OPENING_TIMING.lite.fallbackMs
      : OPENING_TIMING.full.fallbackMs;
    const timer = window.setTimeout(handleOpeningComplete, fallbackMs);
    return () => window.clearTimeout(timer);
  }, [handleOpeningComplete, openingDone, openingVariant]);

  useEffect(() => {
    if (openingDone && mode === 'landing') {
      setLandingAnimKey((prev) => prev + 1);
    }
  }, [openingDone, mode]);

  useEffect(() => {
    aiProviderRef.current = aiProvider;
  }, [aiProvider]);

  const providerOptions: { id: AiProvider; label: string }[] = [
    { id: 'deepseek', label: 'Deepseek' },
    { id: 'openai', label: 'OpenAI' },
    { id: 'qwen', label: '通义千问' },
    { id: 'moonshot', label: 'Moonshot' },
    { id: 'gemini', label: 'Gemini' }
  ];

  const modelSelectorCopy = {
    title: '模型选择',
    availability: '可用性',
    recheck: '检测',
    checking: '检测中...',
    configuredSuffix: ' 个已配置',
    statusOk: '可用',
    statusFail: '不可用',
    statusChecking: '检测中...',
    statusUnknown: '未检测'
  };


  // Every check is a real request to the AI services, so the result is kept for a while.
  const providerCheckRef = useRef({ running: false, finishedAt: 0 });
  const checkProviders = useCallback(async () => {
    if (providerCheckRef.current.running) return;
    providerCheckRef.current.running = true;
    setIsCheckingProviders(true);
    setProviderStatus({ deepseek: 'checking', openai: 'checking', qwen: 'checking', moonshot: 'checking', gemini: 'checking' });
    await Promise.all(
      AI_PROVIDERS.map(async (provider) => {
        const ok = await pingCloudProvider(provider);
        setProviderStatus((previous) => ({ ...previous, [provider]: ok ? 'ok' : 'fail' }));
      })
    );
    providerCheckRef.current = { running: false, finishedAt: Date.now() };
    setIsCheckingProviders(false);
  }, []);

  useEffect(() => {
    if (mode === 'landing' && Date.now() - providerCheckRef.current.finishedAt > PROVIDER_CHECK_LIFETIME_MS) {
      void checkProviders();
    }
  }, [mode, checkProviders]);

  // The model this computer has selected, or another one that answers when it does not.
  const getWorkingProvider = (): AiProvider =>
    providerStatus[aiProvider] === 'fail'
      ? AI_PROVIDERS.find((provider) => providerStatus[provider] === 'ok') ?? aiProvider
      : aiProvider;

  const handleSaveApiSettings = async (changes: Parameters<typeof saveCloudAiSettings>[0]) => {
    await saveCloudAiSettings(changes);
    setApiSettings(normalizeAiSettings(await fetchCloudAiSettings()));
    void checkProviders();
  };

  // Look for an update once at the start. It only shows up when there is one.
  useEffect(() => {
    // Versions before 1.6 kept a copy of the whole paper on every computer.
    localStorage.removeItem('pyexam_config');
    localStorage.removeItem('cloud_exam_config_backup');
    const ipc = getIpc();
    if (!ipc) return;
    updateCheckSourceRef.current = 'auto';
    ipc.send('check-for-update');
  }, []);

  // The login page always shows the current exam, also when the app has been open for hours.
  useEffect(() => {
    if (mode !== 'student_login') return;
    let timer: number | undefined;
    let cancelled = false;
    const refresh = () => {
      reloadConfig().catch(() => {
        if (!cancelled) timer = window.setTimeout(refresh, 5_000);
      });
    };
    refresh();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mode, reloadConfig]);

  const scrollModelWheel = (direction: 'left' | 'right') => {
    const el = modelWheelRef.current;
    if (!el) return;
    const items = Array.from(el.querySelectorAll<HTMLButtonElement>('[data-provider]'));
    if (!items.length) return;
    const rect = el.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    let closestIndex = 0;
    let closestDistance = Number.POSITIVE_INFINITY;
    items.forEach((item, index) => {
      const itemRect = item.getBoundingClientRect();
      const itemCenter = itemRect.left + itemRect.width / 2;
      const distance = Math.abs(itemCenter - centerX);
      if (distance < closestDistance) {
        closestDistance = distance;
        closestIndex = index;
      }
    });
    const nextIndex = direction === 'left'
      ? Math.max(0, closestIndex - 1)
      : Math.min(items.length - 1, closestIndex + 1);
    items[nextIndex].scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    window.setTimeout(() => {
      updateCenterSelection();
    }, 350);
  };

  const scrollModelWheelToProvider = (provider: AiProvider, behavior: ScrollBehavior = 'smooth') => {
    const el = modelWheelRef.current;
    if (!el) return;
    const item = el.querySelector<HTMLButtonElement>(`[data-provider="${provider}"]`);
    if (!item) return;
    item.scrollIntoView({ behavior, inline: 'center', block: 'nearest' });
    window.setTimeout(() => {
      updateCenterSelection();
    }, behavior === 'smooth' ? 350 : 0);
  };

  const updateCenterSelection = () => {
    const el = modelWheelRef.current;
    if (!el) return;
    const items = Array.from(el.querySelectorAll<HTMLButtonElement>('[data-provider]'));
    if (!items.length) return;
    const rect = el.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    let closest: { id: AiProvider; distance: number } | undefined;
    items.forEach((item) => {
      const itemRect = item.getBoundingClientRect();
      const itemCenter = itemRect.left + itemRect.width / 2;
      const distance = Math.abs(itemCenter - centerX);
      const id = item.dataset.provider as AiProvider;
      if (!closest || distance < closest.distance) {
        closest = { id, distance };
      }
    });
    if (closest?.id && closest.id !== aiProviderRef.current) {
      setAiProvider(closest.id);
    }
  };

  useEffect(() => {
    if (mode !== 'landing') return;
    const el = modelWheelRef.current;
    if (!el) return;
    let idleTimer: number | undefined;
    const onScroll = () => {
      if (idleTimer) window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => {
        updateCenterSelection();
      }, 120);
    };
    const onResize = () => updateCenterSelection();
    el.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize);
    updateCenterSelection();
    return () => {
      el.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
      if (idleTimer) window.clearTimeout(idleTimer);
    };
  }, [mode]);

  useEffect(() => {
    if (mode !== 'landing') return;
    scrollModelWheelToProvider(aiProviderRef.current, 'auto');
  }, [mode]);

  const toggleTheme = () => {
    setTheme(prev => (prev === 'light' ? 'dark' : 'light'));
  };

  // Helper to show custom alerts
  const showAppAlert = (msg: string) => {
    setErrorMessage(msg);
    setErrorModalOpen(true);
  };

  // Goes up when somebody leaves a login page. A login that is still waiting for the server then no longer counts.
  const loginVisit = useRef(0);
  const leaveLogin = () => {
    loginVisit.current += 1;
    setMode('landing');
  };
  const trackVisit = () => {
    const visit = loginVisit.current;
    return () => loginVisit.current !== visit;
  };

  const handleTeacherLogin = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const hasLeft = trackVisit();
    const form = e.currentTarget as TeacherLoginForm;
    const pwd = form.password.value.trim();
    if (!pwd) {
      showAppAlert('请输入管理密码。');
      return;
    }

    setIsCheckingTeacherLogin(true);
    try {
      // The back office only opens with the current data. Working on an old copy would overwrite newer questions.
      const cloudConfig = await reloadConfig();
      const isCorrect = await verifyAdminPassword(pwd, cloudConfig);
      if (hasLeft()) return;
      if (!isCorrect) {
        showAppAlert('管理密码错误，请重试。');
        return;
      }
      teacherSessionService.remember(pwd);
      if (!cloudConfig) setConfig(normalizeExamConfig());
      try {
        setApiSettings(normalizeAiSettings(await fetchCloudAiSettings()));
      } catch (error) {
        console.error('AI settings could not be read:', error);
        if (!hasLeft()) showAppAlert('AI 接口设置没有读出来，其他功能不受影响。\n需要改 AI 设置的话，请退出后重新登录。');
      }
      if (hasLeft()) teacherSessionService.clear();
      else setMode('teacher_dash');
    } catch {
      if (!hasLeft()) showAppAlert('读不到云端数据，暂时不能进入后台。\n请检查网络，稍后再试。');
    } finally {
      setIsCheckingTeacherLogin(false);
    }
  };

  const enterExam = async (studentName: string, studentId: string, accessKey: string) => {
    const hasLeft = trackVisit();
    const unfinished = (await loadDrafts()).find((draft) => draft.studentId === studentId && canResume(draft));
    // undefined: the cloud did not answer. null: there is no exam.
    const current = await reloadConfig().catch(() => undefined);
    if (hasLeft()) return;

    const requiredKey = current?.accessKey?.trim();
    if (requiredKey && accessKey !== requiredKey) {
      showAppAlert('考试密钥错误，请向监考老师获取。');
      return;
    }

    if (unfinished && (current === undefined || current?.examTitle.trim() === unfinished.examTitle)) {
      if (unfinished.studentName !== studentName) {
        showAppAlert(`学号 ${studentId} 在这台电脑上有一场没做完的考试，登记的姓名是“${unfinished.studentName}”。\n是同一个人的话，请照这个姓名再填一次；不是的话，请检查学号。`);
        return;
      }
      recordReconnect(unfinished, Math.round((Date.now() - unfinished.savedAt) / 1000));
      setExamDraft(unfinished);
      setMode('student_exam');
      return;
    }

    if (!current) {
      showAppAlert(current === null
        ? '老师还没有准备好试卷。'
        : '读不到最新的试卷，暂时不能开考。\n请检查网络，稍后再试；一直不行就告诉监考老师。');
      return;
    }
    const problem = describePaperProblem(current);
    if (problem) {
      showAppAlert(`试卷有问题，暂时不能开考。\n${problem}\n请告诉老师。`);
      return;
    }

    try {
      const draft = await beginExam(current, { studentId, studentName }, accessKey, getWorkingProvider());
      if (hasLeft()) return;
      setExamDraft(draft);
      setMode('student_exam');
    } catch (error) {
      console.error('The exam could not start:', error);
      if (!hasLeft()) showAppAlert(describeStartRefusal(error, current.examTitle));
    }
  };

  const handleStudentStart = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // Not form.accessKey: without that field it is a built-in property of the form itself.
    const fields = new FormData(e.currentTarget);
    const read = (field: string) => String(fields.get(field) ?? '').trim();
    const name = read('name');
    const sid = read('sid');
    if (!name) {
      showAppAlert('请填写姓名。');
      return;
    }
    if (!/^\d{11}$/.test(sid)) {
      showAppAlert('学号格式错误：必须为11位数字。');
      return;
    }

    setIsStarting(true);
    try {
      await enterExam(name, sid, read('accessKey'));
    } finally {
      setIsStarting(false);
    }
  };

  const handleSystemExit = () => {
    const ipc = getIpc();
    if (ipc) ipc.send('app-exit');
    else showAppAlert('这是网页预览模式，无法关闭窗口。\n在打包后的应用中将直接退出系统。');
  };

  if (mode === 'teacher_dash' && config) {
    return (
      <TeacherDashboard
        config={config}
        onUpdateConfig={setConfig}
        onReloadConfig={reloadConfig}
        onExit={() => {
          teacherSessionService.clear();
          setApiSettings(normalizeAiSettings());
          setMode('landing');
        }}
        theme={theme}
        onToggleTheme={toggleTheme}
        aiProvider={getWorkingProvider()}
        apiSettings={apiSettings}
        providerStatus={providerStatus}
        isCheckingProviders={isCheckingProviders}
        onSaveApiSettings={handleSaveApiSettings}
        onCheckProviders={checkProviders}
      />
    );
  }

  if (mode === 'student_exam' && examDraft) {
    return (
      <StudentExam
        key={examDraft.sessionId}
        draft={examDraft}
        onExit={() => {
          setExamDraft(null);
          setMode('landing');
        }}
        theme={theme}
        onToggleTheme={toggleTheme}
      />
    );
  }

  return (
    <>
      {!openingDone && (
        <OpeningScreen
          theme={theme}
          variant={openingVariant}
          onComplete={handleOpeningComplete}
        />
      )}
      <div className="landing-shell h-screen bg-gradient-to-br from-slate-900 via-[#0f172a] to-[#1e1b4b] flex flex-col relative overflow-hidden font-sans text-slate-200">
      {/* Background FX */}
      <div className="absolute inset-0 pointer-events-none overflow-hidden">
         <div className="landing-orb landing-orb--a" />
         <div className="landing-orb landing-orb--b" />
         <div className="landing-orb landing-orb--c" />
      </div>

      {/* Update: toast when no update available */}
      {updateStatus === 'up-to-date' && (
        <div className={`fixed top-4 left-1/2 -translate-x-1/2 z-[60] px-4 py-3 rounded-lg shadow-xl flex items-center gap-3 animate-in fade-in slide-in-from-top-4 ${
          theme === 'light' ? 'bg-green-500 text-white' : 'bg-green-600/90 text-white'
        }`}>
          <div className="bg-white/20 p-1 rounded-full"><CheckCircle className="w-4 h-4" /></div>
          <span className="font-bold text-sm">已是最新版本</span>
        </div>
      )}

      {/* Update: modal for available / downloading / downloaded / error */}
      {(updateStatus === 'available' || updateStatus === 'downloading' || updateStatus === 'downloaded' || updateStatus === 'error') && (
        <UpdateModal
          status={updateStatus}
          version={updateVersion}
          forced={updateForced}
          progress={updateProgress}
          releaseNotes={updateReleaseNotes}
          releaseDate={updateReleaseDate}
          onDownload={handleDownloadUpdate}
          onSkip={handleSkipUpdate}
          onRestart={handleRestartUpdate}
          onDismiss={handleDismissUpdate}
        />
      )}

      {/* Offline full-screen overlay */}
      {!isOnline && openingDone && (
        <div className={`absolute inset-0 z-[100] flex flex-col items-center justify-center gap-6 backdrop-blur-sm ${
          theme === 'light'
            ? 'bg-white/95 text-slate-800'
            : 'bg-slate-950/95 text-white'
        }`}>
          <WifiOff className={`w-16 h-16 ${theme === 'light' ? 'text-red-600' : 'text-red-400'}`} />
          <h2 className="text-2xl font-bold">网络连接已断开</h2>
          <p className={`text-sm max-w-md text-center leading-relaxed ${
            theme === 'light' ? 'text-slate-600' : 'text-slate-400'
          }`}>
            系统检测到网络连接已中断。<br />
            考试需要联网才能进入，AI 评分和云端同步功能需要网络连接。<br />
            请检查网络连接后重试。
            {waitingSheets > 0 && (
              <>
                <br />
                <b>这台电脑上还有 {waitingSheets} 份答卷没有交上去，联网后会自动上交，请不要关机。</b>
              </>
            )}
          </p>
          <button
            onClick={handleSystemExit}
            className={`mt-4 flex items-center gap-2 px-6 py-2.5 rounded-full border transition-colors text-sm font-medium ${
              theme === 'light'
                ? 'border-slate-300 text-slate-500 hover:text-red-600 hover:border-red-300'
                : 'border-slate-700 text-slate-400 hover:text-red-400 hover:border-red-500/50'
            }`}
          >
            <Power className="w-4 h-4" />
            退出系统
          </button>
        </div>
      )}

      {(mode === 'landing' || mode === 'teacher_login' || mode === 'student_login') && openingDone && !['available', 'downloading', 'downloaded'].includes(updateStatus) && (
        <div className="absolute top-4 right-4 z-50 flex items-center gap-2">
          <ToolbarButton
            theme={theme}
            onClick={handleCheckUpdate}
            title="检查更新"
          >
            <RefreshCw className={`w-4 h-4 ${updateStatus === 'checking' || updateStatus === 'downloading' ? 'animate-spin' : ''}`} />
            <span className="text-xs font-medium">{updateStatus === 'checking' ? '检查更新中...' : '检查更新'}</span>
          </ToolbarButton>
          <ToolbarButton
            theme={theme}
            onClick={toggleTheme}
            title={theme === 'light' ? '切换到深色' : '切换到浅色'}
          >
            {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
            <span className="text-xs font-medium">{theme === 'light' ? '深色' : '浅色'}</span>
          </ToolbarButton>
        </div>
      )}

      {/* Global Alert Modal for Landing/Login Screens */}
      <Modal 
        isOpen={errorModalOpen} 
        onClose={() => setErrorModalOpen(false)} 
        title="系统提示"
        footer={<Button onClick={() => setErrorModalOpen(false)}>知道了</Button>}
      >
        <div className="flex items-start gap-4">
           <div className="p-2 bg-slate-700 rounded-full shrink-0">
             <AlertCircle className="w-6 h-6 text-blue-400" />
           </div>
           <p className="text-slate-300 mt-1 whitespace-pre-wrap leading-relaxed">{errorMessage}</p>
        </div>
      </Modal>

      {waitingSheets > 0 && openingDone && (
        <div data-testid="waiting-sheets" className="fixed top-4 left-4 z-40 px-4 py-2 rounded-lg text-xs font-medium bg-amber-500 text-white shadow-lg">
          这台电脑上还有 {waitingSheets} 份答卷没有交上去，正在自动重试，请不要关机。
        </div>
      )}

      <div
        key={`landing-${landingAnimKey}`}
        className={`landing-content flex-1 min-h-0 w-full flex flex-col items-center justify-center px-4 sm:px-6 py-4 ${!openingDone ? 'landing-content--hidden' : ''}`}
      >
        <div className="relative z-10 w-full max-w-5xl flex flex-col items-center" style={{ gap: 'var(--landing-gap)' }}>
          {mode === 'landing' && (
            <>
              <div className="landing-reveal landing-delay-1 bg-slate-800/50 p-4 sm:p-6 rounded-2xl border border-slate-700 ring-1 ring-white/5 backdrop-blur-sm" style={{ marginBottom: 'var(--landing-hero-mb)' }}>
                 <Code className="text-blue-400" style={{ width: 'var(--landing-icon-size)', height: 'var(--landing-icon-size)' }} />
              </div>
              <h1 className="landing-reveal landing-delay-2 font-bold text-white text-center tracking-tight" style={{ fontSize: 'var(--landing-title-size)' }}>
                Python 智能考试系统
              </h1>
              <p className="landing-reveal landing-delay-3 text-slate-400 text-center max-w-2xl" style={{ fontSize: 'var(--landing-subtitle-size)' }}>
                基于 AI 的自动化测评与管理平台
              </p>
              <div className="landing-reveal landing-delay-4 w-full max-w-4xl" style={{ marginBottom: 'var(--landing-model-picker-mb)' }}>
                <div className="model-picker">
                  <div className="model-picker__header">
                    <div className="model-picker__title">{modelSelectorCopy.title}</div>
                    <div className="model-picker__actions">
                      <button
                        type="button"
                        onClick={checkProviders}
                        className="model-picker__check"
                      >
                        {isCheckingProviders ? modelSelectorCopy.checking : modelSelectorCopy.recheck}
                      </button>
                    </div>
                  </div>

                  <div className="model-picker__row">
                    <button
                      type="button"
                      className="model-picker__arrow"
                      onClick={() => scrollModelWheel('left')}
                      aria-label="Scroll left"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>

                    <div className="model-wheel" ref={modelWheelRef} role="listbox" aria-label="AI models">
                      {providerOptions.map(option => {
                        const status = providerStatus[option.id];
                        const dotClass = status === 'ok'
                          ? 'model-dot--ok'
                          : status === 'fail'
                            ? 'model-dot--fail'
                            : status === 'checking'
                              ? 'model-dot--checking'
                              : 'model-dot--idle';
                        return (
                          <button
                            key={option.id}
                            type="button"
                            role="option"
                            aria-selected={aiProvider === option.id}
                            data-provider={option.id}
                            onClick={() => {
                              if (option.id === aiProviderRef.current) return;
                              scrollModelWheelToProvider(option.id, 'smooth');
                            }}
                            className={`model-wheel__item ${aiProvider === option.id ? 'is-active' : ''}`}
                          >
                            <span className={`model-dot ${dotClass}`} />
                            <span className="model-wheel__label">{option.label}</span>
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      className="model-picker__arrow"
                      onClick={() => scrollModelWheel('right')}
                      aria-label="Scroll right"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="model-picker__meta">
                    <span className="model-picker__meta-name">
                      {providerOptions.find(option => option.id === aiProvider)?.label}
                    </span>
                    <span className="model-picker__meta-status">
                      {modelSelectorCopy.availability} / {providerStatus[aiProvider] === 'ok'
                        ? modelSelectorCopy.statusOk
                        : providerStatus[aiProvider] === 'fail'
                          ? modelSelectorCopy.statusFail
                          : providerStatus[aiProvider] === 'checking'
                            ? modelSelectorCopy.statusChecking
                            : modelSelectorCopy.statusUnknown}
                    </span>
                  </div>
                </div>
              </div>
              <div className="landing-reveal landing-delay-5 grid md:grid-cols-2 gap-4 sm:gap-6 md:gap-8 w-full max-w-4xl" style={{ marginBottom: 'var(--landing-card-grid-mb)' }}>
                <button
                  onClick={() => setMode('student_login')}
                  className="group relative bg-slate-900/40 hover:bg-slate-800/60 border border-slate-700/50 hover:border-blue-500/50 rounded-2xl transition-all duration-300 hover:shadow-2xl hover:shadow-blue-900/20 text-left overflow-hidden backdrop-blur-sm" style={{ padding: 'var(--landing-card-padding)' }}
                >
                  <div className="flex justify-between items-start mb-4 sm:mb-8">
                     <div className="bg-blue-900/20 p-3 sm:p-4 rounded-xl group-hover:scale-110 transition-transform ring-1 ring-blue-500/20">
                       <GraduationCap className="w-6 h-6 sm:w-8 sm:h-8 text-blue-400" />
                     </div>
                     <GraduationCap className="w-24 h-24 sm:w-32 sm:h-32 text-slate-700 absolute -right-6 -bottom-6 transition-all transform rotate-12 opacity-20 group-hover:opacity-30 landing-card-watermark" />
                  </div>
                  <h2 className="text-lg sm:text-xl md:text-2xl font-bold text-white mb-1 sm:mb-2">我是学生</h2>
                  <p className="text-slate-400 text-xs sm:text-sm mb-4 sm:mb-8 leading-relaxed">参加在线考试，实时代码运行与 AI 智能批改。</p>
                  <div className="flex items-center text-blue-400 font-bold text-sm">
                     进入考试 <ChevronRight className="w-4 h-4 ml-1 group-hover:translate-x-1 transition-transform" />
                  </div>
                </button>

                <button
                  onClick={() => setMode('teacher_login')}
                  className="group relative bg-slate-900/40 hover:bg-slate-800/60 border border-slate-700/50 hover:border-purple-500/50 rounded-2xl transition-all duration-300 hover:shadow-2xl hover:shadow-purple-900/20 text-left overflow-hidden backdrop-blur-sm" style={{ padding: 'var(--landing-card-padding)' }}
                >
                  <div className="flex justify-between items-start mb-4 sm:mb-8">
                     <div className="bg-purple-900/20 p-3 sm:p-4 rounded-xl group-hover:scale-110 transition-transform ring-1 ring-purple-500/20">
                       <Monitor className="w-6 h-6 sm:w-8 sm:h-8 text-purple-400" />
                     </div>
                     <Monitor className="w-24 h-24 sm:w-32 sm:h-32 text-slate-700 absolute -right-6 -bottom-6 transition-all transform -rotate-6 opacity-20 group-hover:opacity-30 landing-card-watermark" />
                  </div>
                  <h2 className="text-lg sm:text-xl md:text-2xl font-bold text-white mb-1 sm:mb-2">我是老师</h2>
                  <p className="text-slate-400 text-xs sm:text-sm mb-4 sm:mb-8 leading-relaxed">管理题库，配置试卷规则，查看考试数据。</p>
                  <div className="flex items-center text-purple-400 font-bold text-sm">
                     进入后台 <ChevronRight className="w-4 h-4 ml-1 group-hover:translate-x-1 transition-transform" />
                  </div>
                </button>
              </div>
              
              {/* System Exit Button (Flow Layout, No Overlap) */}
              <div className="landing-reveal landing-delay-6 z-20 mt-2 sm:mt-4">
                 <button
                   onClick={handleSystemExit}
                   className="landing-exit flex items-center gap-2 text-slate-500 hover:text-red-400 transition-colors px-6 py-2 rounded-full hover:bg-white/5 group border border-transparent hover:border-slate-700/40"
                 >
                   <Power className="w-4 h-4 group-hover:scale-110 transition-transform" />
                    <span className="text-sm font-medium">退出系统</span>
                 </button>
              </div>
              <div className="landing-reveal landing-delay-6 text-slate-500 text-[9px] sm:text-[10px] tracking-wide text-center mt-2">
                &copy; 2026 朱文皓 &amp; 文静. All Rights Reserved.
              </div>
            </>
          )}

          {mode === 'teacher_login' && (
           <div className="w-full flex justify-center items-center min-h-0">
            <div className="w-full max-w-3xl mx-auto bg-slate-900/80 rounded-2xl border border-slate-700/50 backdrop-blur-md overflow-hidden grid md:grid-cols-2 animate-in fade-in zoom-in-95 duration-300">
              <div className="bg-gradient-to-br from-slate-950/70 via-slate-900/60 to-blue-950/40 border-b md:border-b-0 md:border-r border-slate-800" style={{ padding: 'var(--login-card-padding)' }}>
                <div className="flex items-center gap-3 mb-6">
                  <div className="bg-blue-600/20 p-3 rounded-xl border border-blue-500/30">
                    <Monitor className="w-6 h-6 text-blue-400" />
                  </div>
                  <div>
                    <div className="text-xs text-slate-400 tracking-[0.3em] uppercase">Teacher Portal</div>
                    <h2 className="text-2xl font-bold text-white">教师管理端</h2>
                  </div>
                </div>
                <p className="text-slate-400 text-sm leading-relaxed mb-6">
                  管理题库、配置试卷规则、查看考试数据与成绩报告。
                </p>
                <div className="space-y-3 text-xs text-slate-400">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-blue-500"></span>
                    管理员登录后可修改考试配置
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-blue-500"></span>
                    题库和成绩都保存在云端
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-blue-500"></span>
                    请妥善保管管理密码
                  </div>
                </div>
              </div>
              <div style={{ padding: 'var(--login-card-padding)' }}>
                <div className="mb-8">
                  <h3 className="text-lg font-bold text-white flex items-center gap-2"><Key className="w-4 h-4 text-blue-400" /> 登录验证</h3>
                </div>
                <form onSubmit={handleTeacherLogin} className="space-y-6">
                  <div>
                    <label className="block text-slate-400 text-xs mb-2">管理员密码</label>
                    <div className="relative">
                      <input
                        name="password"
                        type={showPassword ? "text" : "password"}
                        className="w-full bg-slate-950/50 border border-slate-700 rounded-lg p-3 pr-10 text-white focus:border-blue-500 outline-none transition-colors"
                        placeholder="请输入管理密码"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 transition-colors"
                        tabIndex={-1}
                      >
                        {showPassword ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                  <div className="flex gap-3 pt-2">
                    <Button type="button" variant="secondary" onClick={leaveLogin} className="flex-1 min-w-[140px]">返回</Button>
                    <Button type="submit" isLoading={isCheckingTeacherLogin} disabled={isCheckingTeacherLogin} className="flex-1 min-w-[140px]">进入后台</Button>
                  </div>
                </form>
                <div className="mt-6 text-xs text-slate-500">忘记密码请联系系统管理员。</div>
              </div>
            </div>
          </div>
        )}

        {mode === 'student_login' && (
           <div className="w-full flex justify-center items-center min-h-0">
            <div className="w-full max-w-3xl mx-auto bg-slate-900/80 rounded-2xl border border-slate-700/50 backdrop-blur-md overflow-hidden grid md:grid-cols-2 animate-in fade-in zoom-in-95 duration-300">
              <div className="bg-gradient-to-br from-slate-950/70 via-slate-900/60 to-indigo-950/40 border-b md:border-b-0 md:border-r border-slate-800" style={{ padding: 'var(--login-card-padding)' }}>
                <div className="flex items-center gap-3 mb-6">
                  <div className="bg-blue-600/20 p-3 rounded-xl border border-blue-500/30">
                    <GraduationCap className="w-6 h-6 text-blue-400" />
                  </div>
                  <div>
                    <div className="text-xs text-slate-400 tracking-[0.3em] uppercase">Student Portal</div>
                    <h2 className="text-2xl font-bold text-white">考生登录</h2>
                  </div>
                </div>
                {config ? (
                  <>
                    <div className="text-slate-300 text-lg font-semibold" data-testid="exam-title">{config.examTitle}</div>
                    <p className="text-xs text-slate-500 mt-1">考试时长: {config.duration} 分钟</p>
                  </>
                ) : (
                  <div className="text-slate-400 text-sm" data-testid="exam-missing">
                    {configStatus === 'loading'
                      ? '正在读取考试信息…'
                      : configStatus === 'empty'
                        ? '老师还没有准备好试卷。'
                        : '读不到考试信息，正在重试。请检查网络。'}
                  </div>
                )}
                <div className="mt-6 space-y-3 text-xs text-slate-400">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-blue-500"></span>
                    请确认姓名与学号准确无误
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-blue-500"></span>
                    考试过程中保持网络连接稳定
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-blue-500"></span>
                    进入后请勿退出应用
                  </div>
                  <div className="flex items-center gap-2" data-testid="ip-notice">
                    <span className="w-2 h-2 rounded-full bg-blue-500"></span>
                    本场考试会记录 IP 和设备信息
                  </div>
                </div>
              </div>
              <div style={{ padding: 'var(--login-card-padding)' }}>
                <div className="text-sm font-semibold text-slate-300 mb-6 flex items-center gap-2">
                  <Key className="w-4 h-4 text-blue-400" /> 资料填写
                </div>
                {hasUnfinishedExam && (
                  <p className="mb-4 rounded-lg border border-blue-500/40 bg-blue-500/10 px-3 py-2 text-xs leading-relaxed text-blue-300" data-testid="resume-hint">
                    这台电脑上有一份没交的答卷，用原来的姓名和学号登录就能接着考。
                  </p>
                )}
                <form onSubmit={handleStudentStart} className="space-y-4">
                  <Input name="name" label="姓名" placeholder="请输入姓名" required />
                  <Input name="sid" label="学号" placeholder="请输入11位学号" required maxLength={11} />
                  {config?.accessKey?.trim() && (
                    <div className="w-full">
                      <label className="block text-slate-400 text-xs mb-1.5 font-medium">考试密钥</label>
                      <div className="relative">
                        <input
                          name="accessKey"
                          type={showPassword ? "text" : "password"}
                          className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 pr-10 text-white focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500 outline-none transition-all"
                          placeholder="请输入考试访问密钥"
                          required
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword(!showPassword)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 transition-colors"
                          tabIndex={-1}
                        >
                          {showPassword ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="flex gap-3 pt-4">
                    <Button type="button" variant="secondary" onClick={leaveLogin} className="flex-1 min-w-[140px]">返回</Button>
                    <Button type="submit" className="flex-1 whitespace-nowrap min-w-[140px]" isLoading={isStarting}>
                      {isStarting ? '正在进入考试…' : '开始考试'}
                    </Button>
                  </div>
                </form>
              </div>
            </div>
          </div>
        )}
        </div>
      </div>
      <div className="absolute bottom-3 left-4 text-slate-500/50 text-[8px] sm:text-[9px] select-none pointer-events-none z-20">
        {getDeviceInfo()}
      </div>
    </div>
    </>
  );
}
