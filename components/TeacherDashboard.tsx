
import React, { useState, useRef, useEffect } from 'react';
import { 
  Settings, Save, Plus, Trash2, Pencil, LogOut, Check, CheckCircle, AlertTriangle,
  Filter, ChevronRight, ChevronDown, ArrowUp, ArrowDown, Cloud, CloudUpload, RefreshCw, Loader2, Key,
  FileText, Clock, Image as ImageIcon, Upload, X, ExternalLink, Sun, Moon, Wand2
} from 'lucide-react';
import { ExamConfig, Question, Difficulty, ExamAssemblyMode, SkillRubric } from '../types';
import ReportManager from './ReportManager';
import { describeAdminError, isConfigConflict, saveExamConfig } from '../services/adminDataService';
import { AiProvider, AiProviderSettings, generateQuestion, inferRubricForQuestion, withUniqueSkillIds } from '../services/aiService';
import { DEFAULT_TEACHER_PASSWORD, hasCustomAdminPassword, hashAdminPassword, verifyAdminPassword } from '../services/adminAuthService';
import { Button, Input, Badge, ToolbarButton } from './ui';
import Modal from './Modal';
import ImageModal from './ImageModal';
import QuestionImage from './QuestionImage';
import { cloudService } from '../services/cloudService';
import { crossOriginFor, useQuestionImage } from '../hooks/useQuestionImage';
import { teacherSessionService } from '../services/teacherSessionService';
import { calculateManualPaperTotal, calculateRandomPaperTotal, describePaperProblem, getDefaultQuestionPoints } from '../services/examConfigService';

interface TeacherDashboardProps {
  /** What is saved in the cloud right now. */
  config: ExamConfig;
  onUpdateConfig: (cfg: ExamConfig) => void;
  onReloadConfig: () => Promise<ExamConfig | null>;
  onExit: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  aiProvider: AiProvider;
  apiSettings: AiProviderSettings;
  providerStatus: Record<AiProvider, 'idle' | 'checking' | 'ok' | 'fail'>;
  isCheckingProviders: boolean;
  onSaveApiSettings: (changes: Partial<AiProviderSettings>) => Promise<void>;
  onCheckProviders: () => void;
}

const providerDocs: Record<AiProvider, string> = {
  deepseek: 'https://platform.deepseek.com/',
  openai: 'https://platform.openai.com/api-keys',
  qwen: 'https://help.aliyun.com/zh/model-studio/get-api-key',
  moonshot: 'https://platform.moonshot.cn/console/api-keys',
  gemini: 'https://aistudio.google.com/app/apikey'
};

const MIN_PASSWORD_LENGTH = 12;

type QuestionForm = Partial<Question>;

const blankQuestion = (): QuestionForm => ({
  id: `q_${crypto.randomUUID()}`, title: "", difficulty: "简单", description: "", template: "def solution():\n    pass", imageUrl: "", rubric: []
});

/** Everything a teacher can edit, in a fixed order: the database returns the fields of a question in its own. */
const questionContent = ({ title, description, difficulty, template, imageUrl, rubric }: Question): string =>
  JSON.stringify([
    title, description, difficulty, template, imageUrl || "",
    (rubric ?? []).map((skill) => [skill.skillId, skill.description, skill.score])
  ]);

const TeacherDashboard: React.FC<TeacherDashboardProps> = ({
  config,
  onUpdateConfig,
  onReloadConfig,
  onExit,
  theme,
  onToggleTheme,
  aiProvider,
  apiSettings,
  providerStatus,
  isCheckingProviders,
  onSaveApiSettings,
  onCheckProviders
}) => {
  // State
  const [localConfig, setLocalConfig] = useState<ExamConfig>(config);
  const [activeTab, setActiveTab] = useState<'list' | 'add'>('list');
  const [mainTab, setMainTab] = useState<'questions' | 'reports'>('questions');
  const [filterDiff, setFilterDiff] = useState<Difficulty | 'all'>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncStatusText, setSyncStatusText] = useState("");
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiGenerating, setAiGenerating] = useState(false);
  const [apiSettingsOpen, setApiSettingsOpen] = useState(false);
  const [apiSettingsDraft, setApiSettingsDraft] = useState<AiProviderSettings>(apiSettings);
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  const [passwordForm, setPasswordForm] = useState({ currentPassword: "", nextPassword: "", confirmPassword: "" });
  const [isSavingPassword, setIsSavingPassword] = useState(false);
  const [isSavingApiSettings, setIsSavingApiSettings] = useState(false);
  const [mustChangePassword, setMustChangePassword] = useState(false);
  const [pendingGuideAfterApiSetup, setPendingGuideAfterApiSetup] = useState(false);
  const [usageGuideOpen, setUsageGuideOpen] = useState(false);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [isReloading, setIsReloading] = useState(false);

  // Edit/Add Question State
  // The question as it was when editing began, null for a new one.
  const [editedQuestion, setEditedQuestion] = useState<Question | null>(null);
  const editingId = editedQuestion?.id ?? null;
  const [questionConflictOpen, setQuestionConflictOpen] = useState(false);
  const [questionForm, setQuestionForm] = useState<QuestionForm>(blankQuestion);
  
  // New: Deferred Upload State
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const descriptionTextareaRef = useRef<HTMLTextAreaElement>(null);
  const templateTextareaRef = useRef<HTMLTextAreaElement>(null);
  const rubricBarRef = useRef<HTMLDivElement>(null);
  const [draggingRubricBoundary, setDraggingRubricBoundary] = useState<number | null>(null);
  const rubricMinSegmentPercent = 2;

  // Modals & Previews
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [previewImage, setPreviewImage] = useState<string | null>(null); // For ImageModal
  const [notif, setNotif] = useState<{ msg: string, type: 'success' | 'warning' } | null>(null);

  useEffect(() => {
    const { length } = teacherSessionService.getPassword();
    if (hasCustomAdminPassword(config) && length < MIN_PASSWORD_LENGTH) {
      setNotif({ msg: `管理密码只有 ${length} 位，容易被破解。建议点右上角“修改管理密码”，换成 16 位以上的`, type: "warning" });
    }
  }, []); // Once after the login

  // Cleanup blob URLs to avoid memory leaks
  useEffect(() => {
    return () => {
      if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl);
    };
  }, [localPreviewUrl]);

  useEffect(() => {
    if (notif) {
      const timer = setTimeout(() => setNotif(null), notif.type === 'success' ? 3000 : 8000);
      return () => clearTimeout(timer);
    }
  }, [notif]);

  const resizeTextareaToContent = (textarea: HTMLTextAreaElement | null) => {
    if (!textarea) return;
    textarea.style.height = 'auto';
    textarea.style.height = `${textarea.scrollHeight}px`;
  };

  useEffect(() => {
    resizeTextareaToContent(descriptionTextareaRef.current);
  }, [questionForm.description]);

  useEffect(() => {
    resizeTextareaToContent(templateTextareaRef.current);
  }, [questionForm.template]);

  useEffect(() => {
    setApiSettingsDraft(apiSettings);
  }, [apiSettings]);

  useEffect(() => {
    if (!hasCustomAdminPassword(config)) {
      setMustChangePassword(true);
      setPasswordModalOpen(true);
    }
  }, [config]);

  // Handlers

  /** Saves to the cloud first. Nothing on this page is shown as saved before the server has it. */
  const persist = async (next: ExamConfig, busyText: string): Promise<ExamConfig | null> => {
    setIsSyncing(true);
    setSyncStatusText(busyText);
    try {
      const saved = await saveExamConfig(next);
      onUpdateConfig(saved);
      return saved;
    } catch (error) {
      console.error("Saving failed:", error);
      if (isConfigConflict(error)) setConflictOpen(true);
      else setNotif({ msg: `没有保存成功：${describeAdminError(error)}`, type: "warning" });
      return null;
    } finally {
      setIsSyncing(false);
      setSyncStatusText("");
    }
  };

  const handleReloadConfig = async () => {
    setIsReloading(true);
    try {
      const latest = await onReloadConfig();
      if (latest) setLocalConfig(latest);
      setConflictOpen(false);
      setNotif({ msg: "已载入云端最新内容", type: "success" });
    } catch {
      setNotif({ msg: "读不到云端数据，请检查网络后再试", type: "warning" });
    } finally {
      setIsReloading(false);
    }
  };

  const handleSaveConfig = async () => {
    if (!localConfig.accessKey?.trim()) {
      setNotif({ msg: "没有保存：必须设置考试访问密钥", type: "warning" });
      return;
    }
    const problem = describePaperProblem(localConfig);
    if (problem) {
      setNotif({ msg: `没有保存：${problem}`, type: "warning" });
      return;
    }
    if (localConfig.assemblyMode === 'manual' && localConfig.manualPaperQuestions.some((item) => item.points <= 0)) {
      setNotif({ msg: "没有保存：每道题的分值都要大于 0", type: "warning" });
      return;
    }

    const saved = await persist(localConfig, "正在保存考试设置...");
    if (!saved) return;
    setLocalConfig(saved);
    setNotif({ msg: "考试设置已保存到云端", type: "success" });
  };

  // Only what was changed is sent. The server keeps every other key and model as it is.
  const apiChanges = (Object.keys(apiSettingsDraft) as AiProvider[]).filter((provider) => {
    const { apiKey, model, clearKey } = apiSettingsDraft[provider];
    return apiKey.trim() || clearKey || model.trim() !== apiSettings[provider].model;
  });

  const closeApiSettings = () => {
    setApiSettingsOpen(false);
    setApiSettingsDraft(apiSettings);
    if (pendingGuideAfterApiSetup) {
      setPendingGuideAfterApiSetup(false);
      setUsageGuideOpen(true);
    }
  };

  const handleSaveApiSettingsInTeacher = async () => {
    if (apiChanges.length === 0) {
      onCheckProviders();
      return;
    }
    setIsSavingApiSettings(true);
    try {
      await onSaveApiSettings(Object.fromEntries(apiChanges.map((provider) => [provider, apiSettingsDraft[provider]])));
      setNotif({ msg: "AI 设置已保存，正在检测能不能用", type: "success" });
    } catch (error) {
      setNotif({ msg: `AI 设置没有保存成功：${describeAdminError(error)}`, type: "warning" });
    } finally {
      setIsSavingApiSettings(false);
    }
  };

  const changeApiDraft = (provider: AiProvider, changes: Partial<AiProviderSettings[AiProvider]>) =>
    setApiSettingsDraft((prev) => ({ ...prev, [provider]: { ...prev[provider], ...changes } }));

  const handleChangePassword = async () => {
    const currentPassword = passwordForm.currentPassword.trim();
    const nextPassword = passwordForm.nextPassword.trim();
    const confirmPassword = passwordForm.confirmPassword.trim();

    if (!currentPassword || !nextPassword || !confirmPassword) {
      setNotif({ msg: "请完整填写密码信息", type: "warning" });
      return;
    }
    if (!(await verifyAdminPassword(currentPassword, config))) {
      setNotif({ msg: "当前管理密码错误", type: "warning" });
      return;
    }
    // It travels in a request header, which takes no other characters.
    if (!/^[\x20-\x7e]+$/.test(nextPassword)) {
      setNotif({ msg: "新密码只能用英文字母、数字、符号和空格", type: "warning" });
      return;
    }
    if (nextPassword.length < MIN_PASSWORD_LENGTH) {
      setNotif({ msg: `新密码至少要 ${MIN_PASSWORD_LENGTH} 位`, type: "warning" });
      return;
    }
    if (nextPassword !== confirmPassword) {
      setNotif({ msg: "两次输入的新密码不一致", type: "warning" });
      return;
    }

    setIsSavingPassword(true);
    try {
      const saved = await persist({
        ...config,
        adminPasswordHash: await hashAdminPassword(nextPassword),
        adminPasswordUpdatedAt: new Date().toISOString()
      }, "正在保存新密码...");
      if (!saved) return;

      const { version, adminPasswordHash, adminPasswordUpdatedAt } = saved;
      setLocalConfig((prev) => ({ ...prev, version, adminPasswordHash, adminPasswordUpdatedAt }));
      teacherSessionService.remember(nextPassword);
      setPasswordForm({ currentPassword: "", nextPassword: "", confirmPassword: "" });
      setPasswordModalOpen(false);
      if (mustChangePassword) {
        setMustChangePassword(false);
        setPendingGuideAfterApiSetup(true);
        setApiSettingsOpen(true);
      }
      setNotif({ msg: "管理密码已更新", type: "success" });
    } finally {
      setIsSavingPassword(false);
    }
  };

  const handleRuleChange = (diff: string, field: 'count' | 'points', val: string) => {
    const num = Math.max(0, parseInt(val) || 0);
    setLocalConfig(prev => ({
      ...prev,
      ruleSettings: {
        ...prev.ruleSettings,
        [diff]: { ...prev.ruleSettings[diff], [field]: num }
      }
    }));
  };

  const handleAssemblyModeChange = (mode: ExamAssemblyMode) => {
    setLocalConfig((prev) => ({
      ...prev,
      assemblyMode: mode
    }));
  };

  const handleAddQuestionToPaper = (question: Question) => {
    setLocalConfig((prev) => {
      if (prev.manualPaperQuestions.some((item) => item.questionId === question.id)) {
        return prev;
      }
      return {
        ...prev,
        assemblyMode: 'manual',
        manualPaperQuestions: [
          ...prev.manualPaperQuestions,
          {
            questionId: question.id,
            points: getDefaultQuestionPoints(question, prev.ruleSettings)
          }
        ]
      };
    });
    setNotif({ msg: `已将《${question.title}》添加到试卷`, type: "success" });
  };

  const handleRemoveQuestionFromPaper = (questionId: string) => {
    setLocalConfig((prev) => ({
      ...prev,
      manualPaperQuestions: prev.manualPaperQuestions.filter((item) => item.questionId !== questionId)
    }));
  };

  const handleManualQuestionPointsChange = (questionId: string, value: string) => {
    const points = parseInt(value) || 0;
    setLocalConfig((prev) => ({
      ...prev,
      manualPaperQuestions: prev.manualPaperQuestions.map((item) => (
        item.questionId === questionId
          ? { ...item, points }
          : item
      ))
    }));
  };

  const handleMoveManualQuestion = (index: number, direction: 'up' | 'down') => {
    setLocalConfig((prev) => {
      const next = [...prev.manualPaperQuestions];
      const targetIndex = direction === 'up' ? index - 1 : index + 1;
      if (targetIndex < 0 || targetIndex >= next.length) {
        return prev;
      }
      [next[index], next[targetIndex]] = [next[targetIndex], next[index]];
      return {
        ...prev,
        manualPaperQuestions: next
      };
    });
  };

  // 1. Select File (Local Preview Only)
  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Check size (512KB limit)
    const maxSize = 512 * 1024;
    if (file.size > maxSize) {
      setNotif({ msg: "图片大小不能超过 512KB", type: "warning" });
      return;
    }

    // Set pending file and create local preview
    setPendingFile(file);
    if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl);
    setLocalPreviewUrl(URL.createObjectURL(file));

    // Reset input
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleRemoveImage = (e: React.MouseEvent) => {
    e.stopPropagation();
    setPendingFile(null);
    if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl);
    setLocalPreviewUrl(null);
    setQuestionForm(prev => ({ ...prev, imageUrl: "" }));
  };

  const openBlankForm = () => {
    setQuestionForm(blankQuestion());
    setEditedQuestion(null);
    setPendingFile(null);
    setLocalPreviewUrl(null);
  };

  /** What would be wrong with the current paper after a change to the question bank. Null when it was already unusable. */
  const paperProblemAfter = (next: ExamConfig): string | null =>
    describePaperProblem(config) ? null : describePaperProblem(next);

  const savedQuestion = config.questionBank.find(({ id }) => id === editingId);

  const handleSaveQuestion = async (overwrite = false) => {
    if (!questionForm.title?.trim() || !questionForm.description?.trim()) {
      setNotif({ msg: "请填写题目名称和题目描述", type: "warning" });
      return;
    }
    const rubric = questionForm.rubric ?? [];
    const unnamed = rubric.findIndex((skill) => !skill.description.trim());
    if (unnamed >= 0) {
      setNotif({ msg: `第 ${unnamed + 1} 个能力点还没有写描述`, type: "warning" });
      return;
    }
    const isUnchanged = savedQuestion && editedQuestion && questionContent(savedQuestion) === questionContent(editedQuestion);
    if (editedQuestion && !isUnchanged && !overwrite) {
      setQuestionConflictOpen(true);
      return;
    }

    let imageUrl = questionForm.imageUrl;
    if (pendingFile) {
      setIsSyncing(true);
      setSyncStatusText("正在上传图片...");
      const upload = await cloudService.uploadImage(pendingFile);
      setIsSyncing(false);
      setSyncStatusText("");
      if (!upload.success || !upload.url) {
        setNotif({ msg: `图片上传失败: ${upload.error}`, type: "warning" });
        return;
      }
      // Kept in the form, so a second try does not upload the picture again.
      imageUrl = upload.url;
      setQuestionForm((prev) => ({ ...prev, imageUrl }));
      setPendingFile(null);
      setLocalPreviewUrl(null);
    }

    const question = { ...questionForm, imageUrl, rubric: withUniqueSkillIds(rubric) } as Question;
    const addTo = (bank: Question[]) =>
      bank.some(({ id }) => id === question.id)
        ? bank.map((entry) => (entry.id === question.id ? question : entry))
        : [...bank, question];

    // Exam settings that are still being edited on the left stay out of this save.
    const next = { ...config, questionBank: addTo(config.questionBank) };
    const problem = paperProblemAfter(next);
    if (problem) {
      setNotif({ msg: `没有保存：这样改以后当前试卷就不能用了。${problem}`, type: "warning" });
      return;
    }
    const saved = await persist(next, "正在保存题目...");
    if (!saved) return;
    setLocalConfig((prev) => ({ ...prev, version: saved.version, questionBank: saved.questionBank }));
    setNotif({ msg: editingId ? "题目已更新" : "题目已添加", type: "success" });
    openBlankForm();
    setActiveTab('list');
  };

  const handleAiGenerate = async () => {
    const trimmed = aiPrompt.trim();
    if (!trimmed) {
      setNotif({ msg: "请输入 AI 指令", type: "warning" });
      return;
    }
    setAiGenerating(true);
    const result = await generateQuestion(trimmed, questionForm, aiProvider);
    setAiGenerating(false);
    if (!result) {
      setNotif({ msg: "AI 生成失败，请稍后重试", type: "warning" });
      return;
    }
    setQuestionForm(prev => ({
      ...prev,
      title: result.title,
      description: result.description,
      difficulty: result.difficulty,
      template: result.template
    }));
    setAiPrompt("");
    setNotif({ msg: "AI 已生成题目草稿", type: "success" });
  };

  const handleAiInferRubric = async () => {
    if (!questionForm.title || !questionForm.description) {
      setNotif({ msg: "请先填写题目名称和描述", type: "warning" });
      return;
    }
    setAiGenerating(true);
    const rubric = await inferRubricForQuestion(
      questionForm.title,
      questionForm.description,
      aiProvider
    );
    setAiGenerating(false);
    if (rubric && rubric.length > 0) {
      // Normalize to 100% total
      const total = rubric.reduce((s, r) => s + r.score, 0);
      const normalized = total > 0
        ? rubric.map(r => ({ ...r, score: Math.round((r.score / total) * 100) }))
        : rubric.map((r, i) => ({ ...r, score: i === 0 ? 100 : 0 }));
      // Fix rounding
      const sum = normalized.reduce((s, r) => s + r.score, 0);
      if (sum !== 100 && normalized.length > 0) {
        normalized[0] = { ...normalized[0], score: normalized[0].score + (100 - sum) };
      }
      setQuestionForm(prev => ({ ...prev, rubric: normalized }));
      setNotif({ msg: `AI 已推断 ${rubric.length} 个能力点`, type: "success" });
    } else {
      setNotif({ msg: "AI 推断失败，请手动添加能力点", type: "warning" });
    }
  };

  const redistributePercents = (rubric: SkillRubric[], changedIndex: number, newValue: number): SkillRubric[] => {
    const old = [...rubric];
    const oldValue = old[changedIndex].score;
    const diff = newValue - oldValue;
    if (diff === 0) return old;

    old[changedIndex] = { ...old[changedIndex], score: newValue };

    const others = old.filter((_, i) => i !== changedIndex);
    const othersTotal = others.reduce((s, r) => s + r.score, 0);

    if (othersTotal <= 0) {
      // Only one skill, just set to 100 and return
      old[changedIndex] = { ...old[changedIndex], score: 100 };
      return old;
    }

    // Distribute the difference proportionally among others
    const updated = old.map((skill, i) => {
      if (i === changedIndex) return skill;
      const proportion = skill.score / othersTotal;
      const newScore = Math.max(1, Math.round(skill.score - diff * proportion));
      return { ...skill, score: newScore };
    });

    // Fix rounding errors: adjust the first other skill to make sum = 100
    const sum = updated.reduce((s, r) => s + r.score, 0);
    const firstOther = updated.findIndex((_, i) => i !== changedIndex);
    if (firstOther >= 0 && sum !== 100) {
      updated[firstOther] = { ...updated[firstOther], score: Math.max(1, updated[firstOther].score + (100 - sum)) };
    }

    return updated;
  };

  const handleAddRubricSkill = () => {
    setQuestionForm(prev => {
      const rubric = prev.rubric || [];
      if (rubric.length === 0) {
        return { ...prev, rubric: [{ skillId: `skill_${Date.now()}`, description: "", score: 100 }] };
      }
      // Give new skill 10%, reduce others proportionally
      const reduced = rubric.map(r => ({ ...r, score: Math.round(r.score * 0.9) }));
      // Fix rounding
      const sum = reduced.reduce((s, r) => s + r.score, 0) + 10;
      if (sum !== 100 && reduced.length > 0) {
        reduced[0] = { ...reduced[0], score: Math.max(1, reduced[0].score + (90 - reduced.reduce((s, r) => s + r.score, 0))) };
      }
      return {
        ...prev,
        rubric: [...reduced, { skillId: `skill_${Date.now()}`, description: "", score: 10 }]
      };
    });
  };

  const handleUpdateRubricSkill = (index: number, field: 'description' | 'score', value: string) => {
    setQuestionForm(prev => {
      const rubric = [...(prev.rubric || [])];
      if (!rubric[index]) return prev;
      if (field === 'score') {
        const newValue = Math.max(1, Math.min(99, parseInt(value) || 1));
        return { ...prev, rubric: redistributePercents(rubric, index, newValue) };
      } else {
        rubric[index] = { ...rubric[index], description: value };
        return { ...prev, rubric };
      }
    });
  };

  const getNearestRubricBoundaryIndex = (clientX: number) => {
    const rubric = questionForm.rubric || [];
    const bar = rubricBarRef.current;
    if (!bar || rubric.length < 2) return null;

    const rect = bar.getBoundingClientRect();
    if (rect.width <= 0) return null;

    const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
    let cumulative = 0;
    let nearestIndex = 0;
    let nearestDistance = Number.POSITIVE_INFINITY;

    for (let index = 0; index < rubric.length - 1; index += 1) {
      cumulative += rubric[index].score || 0;
      const boundaryX = rect.width * (cumulative / 100);
      const distance = Math.abs(x - boundaryX);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestIndex = index;
      }
    }

    return nearestIndex;
  };

  const updateRubricBoundaryFromClientX = (boundaryIndex: number, clientX: number) => {
    const bar = rubricBarRef.current;
    if (!bar) return;

    const rect = bar.getBoundingClientRect();
    if (rect.width <= 0) return;

    setQuestionForm(prev => {
      const rubric = [...(prev.rubric || [])];
      const leftSkill = rubric[boundaryIndex];
      const rightSkill = rubric[boundaryIndex + 1];
      if (!leftSkill || !rightSkill) return prev;

      const beforeBoundaryTotal = rubric
        .slice(0, boundaryIndex)
        .reduce((sum, skill) => sum + (skill.score || 0), 0);
      const pairTotal = (leftSkill.score || 0) + (rightSkill.score || 0);
      if (pairTotal <= 1) return prev;

      const pointerPercent = (Math.max(0, Math.min(rect.width, clientX - rect.left)) / rect.width) * 100;
      const rawLeftScore = Math.round(pointerPercent - beforeBoundaryTotal);
      const minSegmentPercent = pairTotal >= rubricMinSegmentPercent * 2 ? rubricMinSegmentPercent : 1;
      const maxLeftScore = pairTotal - minSegmentPercent;
      const leftScore = Math.max(minSegmentPercent, Math.min(maxLeftScore, rawLeftScore));
      const rightScore = pairTotal - leftScore;

      if (leftSkill.score === leftScore && rightSkill.score === rightScore) return prev;

      rubric[boundaryIndex] = { ...leftSkill, score: leftScore };
      rubric[boundaryIndex + 1] = { ...rightSkill, score: rightScore };
      return { ...prev, rubric };
    });
  };

  const handleRubricBarMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;

    const boundaryIndex = getNearestRubricBoundaryIndex(event.clientX);
    if (boundaryIndex === null) return;

    event.preventDefault();
    setDraggingRubricBoundary(boundaryIndex);
    updateRubricBoundaryFromClientX(boundaryIndex, event.clientX);
  };

  useEffect(() => {
    if (draggingRubricBoundary === null) return;

    const handleMouseMove = (event: MouseEvent) => {
      event.preventDefault();
      updateRubricBoundaryFromClientX(draggingRubricBoundary, event.clientX);
    };
    const handleMouseUp = () => setDraggingRubricBoundary(null);

    const previousCursor = document.body.style.cursor;
    document.body.style.cursor = 'col-resize';
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);

    return () => {
      document.body.style.cursor = previousCursor;
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [draggingRubricBoundary]);

  const handleRemoveRubricSkill = (index: number) => {
    setQuestionForm(prev => {
      const rubric = (prev.rubric || []).filter((_, i) => i !== index);
      if (rubric.length === 0) return { ...prev, rubric };
      // Redistribute the removed skill's % proportionally
      const total = rubric.reduce((s, r) => s + r.score, 0);
      if (total <= 0) {
        const even = Math.round(100 / rubric.length);
        return { ...prev, rubric: rubric.map((r, i) => ({ ...r, score: i === 0 ? 100 - even * (rubric.length - 1) : even })) };
      }
      const normalized = rubric.map(r => ({ ...r, score: Math.round((r.score / total) * 100) }));
      const sum = normalized.reduce((s, r) => s + r.score, 0);
      if (sum !== 100 && normalized.length > 0) {
        normalized[0] = { ...normalized[0], score: normalized[0].score + (100 - sum) };
      }
      return { ...prev, rubric: normalized };
    });
  };

  const startEdit = (q: Question) => {
    setQuestionForm({ ...q, rubric: q.rubric || [] });
    setEditedQuestion(q);
    setPendingFile(null);
    setLocalPreviewUrl(null);
    setActiveTab('add');
  };

  const handleDelete = async () => {
    if (!deleteId) return;
    const withoutQuestion = (from: ExamConfig): ExamConfig => ({
      ...from,
      questionBank: from.questionBank.filter((question) => question.id !== deleteId),
      manualPaperQuestions: from.manualPaperQuestions.filter((item) => item.questionId !== deleteId)
    });
    const problem = paperProblemAfter(withoutQuestion(config));
    if (problem) {
      setDeleteId(null);
      setNotif({ msg: `没有删除：少了这道题，当前试卷就不能用了。${problem}`, type: "warning" });
      return;
    }
    const saved = await persist(withoutQuestion(config), "正在删除题目...");
    setDeleteId(null);
    if (!saved) return;
    setLocalConfig((prev) => ({ ...withoutQuestion(prev), version: saved.version }));
    if (editingId === deleteId) openBlankForm();
    setNotif({ msg: "题目已删除", type: "success" });
  };

  const filteredQuestions = localConfig.questionBank.filter(q => filterDiff === 'all' || q.difficulty === filterDiff);
  const selectedQuestionIds = new Set(localConfig.manualPaperQuestions.map((item) => item.questionId));
  const manualPaperEntries = localConfig.manualPaperQuestions.map((item, index) => ({
    ...item,
    index,
    question: localConfig.questionBank.find((question) => question.id === item.questionId) || null
  }));
  const manualDifficultyCounts = manualPaperEntries.reduce<Record<Difficulty, number>>((acc, item) => {
    if (item.question) {
      acc[item.question.difficulty] += 1;
    }
    return acc;
  }, { 简单: 0, 中等: 0, 困难: 0 });

  const totalScore = localConfig.assemblyMode === 'manual'
    ? calculateManualPaperTotal(localConfig.manualPaperQuestions)
    : calculateRandomPaperTotal(localConfig.ruleSettings);
  const selectedQuestionCount = localConfig.assemblyMode === 'manual'
    ? manualPaperEntries.length
    : localConfig.ruleSettings["简单"].count + localConfig.ruleSettings["中等"].count + localConfig.ruleSettings["困难"].count;
  const paperCompositionText = localConfig.assemblyMode === 'manual'
    ? `简单 ${manualDifficultyCounts["简单"]} · 中等 ${manualDifficultyCounts["中等"]} · 困难 ${manualDifficultyCounts["困难"]}`
    : `简单 ${localConfig.ruleSettings["简单"].count} · 中等 ${localConfig.ruleSettings["中等"].count} · 困难 ${localConfig.ruleSettings["困难"].count}`;
  const manualPaperActionButtonClass = `rounded p-2 transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
    theme === 'light'
      ? 'text-slate-500 hover:bg-slate-100 hover:text-slate-900'
      : 'text-slate-400 hover:bg-slate-800 hover:text-white'
  }`;
  const manualPaperRemoveButtonClass = `rounded p-2 transition-colors ${
    theme === 'light'
      ? 'text-slate-500 hover:bg-red-50 hover:text-red-500'
      : 'text-slate-400 hover:bg-slate-800 hover:text-red-400'
  }`;
  const manualPaperPointsInputClass = `w-16 rounded-lg border px-2.5 py-1 text-sm font-semibold outline-none transition-colors ${
    theme === 'light'
      ? 'border-slate-300 bg-white text-slate-900 focus:border-blue-500'
      : 'border-slate-700 bg-slate-800 text-white focus:border-blue-500'
  }`;

  // Determine what image to show in the form
  const displayImageUrl = localPreviewUrl || questionForm.imageUrl;
  const formImage = useQuestionImage(displayImageUrl);
  return (
    <div className="h-screen bg-gradient-to-br from-slate-900 via-[#0f172a] to-[#1e1b4b] p-4 sm:p-6 font-sans text-slate-200 flex flex-col overflow-hidden">
{/* Modals */}
      <Modal 
        isOpen={!!deleteId} 
        onClose={() => setDeleteId(null)} 
        title="删除题目"
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeleteId(null)}>取消</Button>
            <Button variant="danger" onClick={handleDelete} isLoading={isSyncing}>确认删除</Button>
          </>
        }
      >
        <p>确定要从云端题库中永久删除这道题目吗？</p>
        {config.assemblyMode === 'manual' && config.manualPaperQuestions.some((item) => item.questionId === deleteId) && (
          <p className="mt-2 text-amber-400">这道题在当前试卷里，删除后试卷会少一道题。</p>
        )}
      </Modal>

      <Modal
        isOpen={conflictOpen}
        onClose={() => setConflictOpen(false)}
        title="这次没有保存"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConflictOpen(false)}>先不载入</Button>
            <Button onClick={handleReloadConfig} isLoading={isReloading} data-testid="reload-config">载入最新内容</Button>
          </>
        }
      >
        <p className="leading-relaxed" data-testid="config-conflict">
          别的电脑刚改过题库或考试设置。为了不覆盖那边的改动，这次没有保存。
          <br />
          载入最新内容后，左边没保存的考试设置要重新填，正在编辑的题目会保留。
        </p>
      </Modal>

      <Modal
        isOpen={questionConflictOpen}
        onClose={() => setQuestionConflictOpen(false)}
        title={savedQuestion ? '这道题刚被别人改过' : '这道题刚被别人删掉了'}
        footer={
          <>
            <Button
              variant="secondary"
              data-testid="take-cloud-question"
              onClick={() => {
                setQuestionConflictOpen(false);
                if (savedQuestion) {
                  startEdit(savedQuestion);
                } else {
                  openBlankForm();
                  setActiveTab('list');
                }
              }}
            >
              {savedQuestion ? '改用云端的版本' : '不要了'}
            </Button>
            <Button
              data-testid="keep-my-question"
              onClick={() => {
                setQuestionConflictOpen(false);
                void handleSaveQuestion(true);
              }}
            >
              {savedQuestion ? '用我的版本覆盖' : '重新加进题库'}
            </Button>
          </>
        }
      >
        <p className="leading-relaxed" data-testid="question-conflict">
          {savedQuestion
            ? '云端的内容和你打开这道题时不一样了。保存你的版本会盖掉那边的修改。'
            : '你编辑的时候，这道题从题库里删掉了。保存会把它重新加进题库。'}
        </p>
      </Modal>

      <Modal
        isOpen={apiSettingsOpen}
        onClose={closeApiSettings}
        title="AI API 设置"
        panelClassName="w-[92vw] max-w-[600px]"
        bodyClassName="h-[46vh] overflow-y-auto custom-scrollbar"
        footer={
          <>
            <Button variant="secondary" onClick={closeApiSettings}>关闭</Button>
            <Button onClick={handleSaveApiSettingsInTeacher} isLoading={isSavingApiSettings || isCheckingProviders} data-testid="save-api-settings">
              {apiChanges.length > 0 ? '保存并检测' : '检测能不能用'}
            </Button>
          </>
        }
      >
        <div className="space-y-3 pr-2">
          {(['deepseek', 'openai', 'qwen', 'moonshot', 'gemini'] as AiProvider[]).map((provider) => {
            const saved = apiSettings[provider];
            const draft = apiSettingsDraft[provider];
            const status = providerStatus[provider];
            const statusLabel = !saved.hasKey
              ? '没有保存 Key'
              : status === 'ok'
                ? '可用'
                : status === 'fail'
                  ? '不可用，请检查 Key、模型名称和余额'
                  : status === 'checking'
                    ? '检测中...'
                    : '未检测';
            const providerLabel = provider === 'qwen'
              ? '通义千问'
              : provider === 'deepseek'
                ? 'DeepSeek'
                : provider === 'moonshot'
                  ? 'Moonshot'
                  : provider === 'gemini'
                    ? 'Gemini'
                    : 'OpenAI';

            return (
              <div key={`teacher-api-${provider}`} data-testid={`api-${provider}`} className="rounded-xl border border-slate-700/70 bg-slate-900/40 p-4">
                <div className="space-y-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                      <span>{providerLabel}</span>
                      <a
                        href={providerDocs[provider]}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center text-slate-400 hover:text-slate-200 transition-colors"
                        title={`${providerLabel} API 文档`}
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    </div>
                    <div className="text-xs text-slate-400 mt-1" data-testid="api-status">{statusLabel}</div>
                  </div>
                  <div className="grid grid-cols-[2fr_1fr] gap-3">
                    <Input
                      label="API Key"
                      type="password"
                      autoComplete="off"
                      value={draft.apiKey}
                      onChange={(e) => changeApiDraft(provider, { apiKey: e.target.value, clearKey: false })}
                      placeholder={draft.clearKey
                        ? '保存后会删除原来的 Key'
                        : saved.hasKey
                          ? `已保存${saved.keyHint ? `（末四位 ${saved.keyHint}）` : ''}，不改就留空`
                          : `输入 ${providerLabel} API Key`}
                    />
                    <Input label="模型名称" value={draft.model} onChange={(e) => changeApiDraft(provider, { model: e.target.value })} />
                  </div>
                  {saved.hasKey && (
                    <button
                      type="button"
                      onClick={() => changeApiDraft(provider, { apiKey: '', clearKey: !draft.clearKey })}
                      className="text-xs text-slate-400 underline hover:text-red-400"
                    >
                      {draft.clearKey ? '不删除了' : '删除已保存的 Key'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </Modal>

      <Modal
        isOpen={passwordModalOpen}
        onClose={() => {
          if (!mustChangePassword) {
            setPasswordModalOpen(false);
          }
        }}
        title="修改管理密码"
        closeOnOutsideClick={!mustChangePassword}
        footer={
          <>
            {!mustChangePassword && (
              <Button variant="secondary" onClick={() => setPasswordModalOpen(false)}>取消</Button>
            )}
            <Button onClick={handleChangePassword} isLoading={isSavingPassword} disabled={isSavingPassword}>
              <Save className="w-4 h-4" />
              保存新密码
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {mustChangePassword && (
            <div
              className={`rounded-lg border px-4 py-3 text-sm leading-relaxed ${
                theme === 'light'
                  ? 'border-amber-300 bg-amber-50 text-amber-900'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-100'
              }`}
            >
              当前仍在使用默认教师密码。请先立即修改密码并妥善保存，随后系统会引导你完成 AI Key 配置。
            </div>
          )}
          <Input
            label="当前密码"
            type="password"
            value={passwordForm.currentPassword}
            onChange={(e) => setPasswordForm((prev) => ({ ...prev, currentPassword: e.target.value }))}
            placeholder={hasCustomAdminPassword(config) ? '请输入现在的管理密码' : `当前默认密码：${DEFAULT_TEACHER_PASSWORD}`}
          />
          <Input
            label="新密码"
            type="password"
            value={passwordForm.nextPassword}
            onChange={(e) => setPasswordForm((prev) => ({ ...prev, nextPassword: e.target.value }))}
            placeholder={`至少 ${MIN_PASSWORD_LENGTH} 位，建议 16 位以上`}
          />
          <Input
            label="确认新密码"
            type="password"
            value={passwordForm.confirmPassword}
            onChange={(e) => setPasswordForm((prev) => ({ ...prev, confirmPassword: e.target.value }))}
            placeholder="再次输入新管理密码"
          />
          <p className="text-xs text-slate-400 leading-relaxed">
            短密码很容易被破解。可以把几个不相关的词连在一起，好记又难猜。改完后，所有电脑的教师端都用新密码登录。
          </p>
        </div>
      </Modal>

      <Modal
        isOpen={usageGuideOpen}
        onClose={() => setUsageGuideOpen(false)}
        title="教师端使用说明"
        footer={<Button onClick={() => setUsageGuideOpen(false)}>开始使用</Button>}
      >
        <div className="space-y-3 text-sm leading-relaxed text-slate-300">
          <p>1. 先在左侧基础设置中填写考试名称、考试时长和考试访问密钥。</p>
          <p>2. 再进入 AI API 设置，填入可用的 AI Key，点“保存并检测”，看到“可用”就行了。</p>
          <p>3. 右侧题库列表用于维护题目，你也可以使用 AI 指令辅助生成题干和模板。</p>
          <p>4. 设置好组卷规则与分值后，点左下角的“保存考试设置”，学生那边才会生效。</p>
        </div>
      </Modal>

      {/* Image Zoom Modal */}
      <ImageModal 
        isOpen={!!previewImage} 
        src={previewImage ?? ''} 
        onClose={() => setPreviewImage(null)} 
      />

      {/* Notification Toast */}
      {notif && (
        // Sits in the gap between the tabs and the toolbar, so it never covers a button.
        <div className="pointer-events-none fixed top-3 left-4 right-4 lg:left-[13.75rem] lg:right-[28.5rem] z-50 flex justify-center">
          <div data-testid="notice" className={`px-4 py-3 rounded-lg shadow-xl flex items-center gap-3 animate-in fade-in slide-in-from-top-4 ${notif.type === 'success' ? 'bg-green-600/90' : 'bg-orange-600/90'}`}>
             <div className="shrink-0 bg-white/20 p-1 rounded-full">{notif.type === 'success' ? <CheckCircle className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}</div>
             <span className="font-bold text-sm text-white">{notif.msg}</span>
          </div>
        </div>
      )}

      {/* Header */}
      <div className="w-full max-w-none flex justify-between items-center mb-6 shrink-0 pt-2">
         <div className="flex items-center gap-4">
           <div className="flex items-center rounded-lg bg-slate-800/50 border border-slate-700/50 p-0.5">
             <button
               type="button"
               onClick={() => setMainTab('questions')}
               className={`px-4 py-1.5 rounded-md text-sm font-bold transition-all ${
                 mainTab === 'questions'
                   ? 'bg-blue-600 text-white shadow'
                   : 'text-slate-400 hover:text-white'
               }`}
             >
               题库管理
             </button>
             <button
               type="button"
               onClick={() => setMainTab('reports')}
               className={`px-4 py-1.5 rounded-md text-sm font-bold transition-all ${
                 mainTab === 'reports'
                   ? 'bg-blue-600 text-white shadow'
                   : 'text-slate-400 hover:text-white'
               }`}
             >
               成绩管理
             </button>
           </div>
           {mainTab === 'questions' && isSyncing && (
              <div className="flex items-center gap-2 text-xs text-blue-400 bg-blue-900/20 px-3 py-1 rounded-full border border-blue-800">
                <Loader2 className="w-3 h-3 animate-spin" />
                {syncStatusText || "正在同步..."}
              </div>
           )}
         </div>
         <div className="flex items-center gap-2 text-slate-400">
           <ToolbarButton
             theme={theme}
             onClick={onToggleTheme}
           >
             {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
             <span className="text-xs font-medium">{theme === 'light' ? '深色' : '浅色'}</span>
           </ToolbarButton>
           <ToolbarButton
             theme={theme}
             onClick={() => setApiSettingsOpen(true)}
           >
             <Settings className="w-4 h-4" />
             <span className="text-xs font-medium">AI API 设置</span>
           </ToolbarButton>
           <ToolbarButton
             theme={theme}
             onClick={() => setPasswordModalOpen(true)}
           >
             <Key className="w-4 h-4" />
             <span className="text-xs font-medium">修改管理密码</span>
           </ToolbarButton>
           <ToolbarButton
             theme={theme}
             onClick={onExit}
           >
             <LogOut className="w-4 h-4" />
             <span className="text-xs font-medium">返回首页</span>
           </ToolbarButton>
         </div>
      </div>

      {mainTab === 'reports' ? (
        <div className="w-full max-w-none flex-1 min-h-0 overflow-y-auto custom-scrollbar">
          <ReportManager theme={theme} aiProvider={aiProvider} />
        </div>
      ) : (
        <div className="w-full max-w-none grid grid-cols-12 gap-4 xl:gap-6 flex-1 min-h-0 overflow-y-auto lg:overflow-visible">
        {/* Left Panel: the settings scroll, the total and the save button stay in view */}
        <div className="col-span-12 lg:col-span-5 flex lg:min-h-0 flex-col gap-3">
         <div className="lg:flex-1 lg:min-h-0 lg:overflow-y-auto custom-scrollbar pr-2 space-y-3 xl:space-y-4" data-testid="settings-scroll">
           {/* Basic Settings */}
           <div className="bg-slate-900/80 backdrop-blur-md p-4 rounded-xl border border-slate-700/50">
              <h3 className="font-bold text-white border-b border-slate-800 pb-2 mb-3 flex items-center gap-2"><Settings className="w-4 h-4"/> 基础设置</h3>
              <div className="space-y-3">
                <div className="grid grid-cols-2 xl:grid-cols-[2fr_1fr_1fr] gap-3">
                  <div className="col-span-2 xl:col-span-1">
                      <label className="block text-slate-400 text-xs mb-1.5 font-medium">考试名称</label>
                      <div className="relative">
                          <input
                              className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 pl-9 text-white focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500 outline-none transition-all"
                              value={localConfig.examTitle}
                              onChange={e => setLocalConfig({...localConfig, examTitle: e.target.value})}
                          />
                          <FileText className="w-4 h-4 text-slate-500 absolute left-3 top-3" />
                      </div>
                  </div>
                  <div>
                      <label className="block text-slate-400 text-xs mb-1.5 font-medium">考试时长 (分钟)</label>
                      <div className="relative">
                          <input
                              type="number"
                              className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 pl-9 text-white focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500 outline-none transition-all"
                              min={1}
                              value={Number.isFinite(localConfig.duration) ? localConfig.duration : ''}
                              onChange={e => setLocalConfig({...localConfig, duration: parseInt(e.target.value)})}
                          />
                          <Clock className="w-4 h-4 text-slate-500 absolute left-3 top-3" />
                      </div>
                  </div>
                  <div>
                      <label className="block text-slate-400 text-xs mb-1.5 font-medium">考试访问密钥</label>
                      <div className="relative">
                          <input
                              className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 pl-9 text-white focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500 outline-none transition-all"
                              value={localConfig.accessKey || ''}
                              onChange={e => setLocalConfig({...localConfig, accessKey: e.target.value})}
                              placeholder="学生入场密码"
                          />
                          <Key className="w-4 h-4 text-slate-500 absolute left-3 top-3" />
                      </div>
                  </div>
                </div>

                <div>
                    <label className="block text-slate-400 text-xs mb-2 font-medium">组卷方式</label>
                    <div className="grid gap-2 sm:grid-cols-2">
                        {[
                          { id: 'random' as const, label: '随机抽题', desc: '按难度规则自动组卷' },
                          { id: 'manual' as const, label: '自由选题', desc: '从题库自由挑选试卷题目' }
                        ].map((option) => (
                          <button
                            key={option.id}
                            type="button"
                            onClick={() => handleAssemblyModeChange(option.id)}
                            className={`rounded-xl border px-4 py-3 text-left transition-all ${
                              localConfig.assemblyMode === option.id
                                ? 'border-blue-500 bg-blue-500/10 text-white'
                                : 'border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                            }`}
                          >
                            <div className="text-sm font-bold">{option.label}</div>
                            <div className="mt-1 text-xs opacity-80">{option.desc}</div>
                          </button>
                        ))}
                    </div>
                </div>

                <div className="space-y-2">
                  {([
                    { field: 'showReferenceAnswers', label: '交卷后给学生看参考答案', hint: '关掉后，学生的成绩单里没有参考答案' },
                    { field: 'allowRetake', label: '允许同一学号重考', hint: '关掉后，同一个考试名称下，一个学号只能交一次' }
                  ] as const).map(({ field, label, hint }) => (
                    <label key={field} className="flex items-center gap-3 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 cursor-pointer hover:border-slate-600">
                      <input
                        type="checkbox"
                        data-testid={`switch-${field}`}
                        className="h-4 w-4 shrink-0 accent-blue-600"
                        // Missing means on: that is how every version before 1.6 behaved.
                        checked={localConfig[field] !== false}
                        onChange={(e) => setLocalConfig((prev) => ({ ...prev, [field]: e.target.checked }))}
                      />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-slate-200">{label}</span>
                        <span className="block text-xs text-slate-400">{hint}</span>
                      </span>
                    </label>
                  ))}
                  <p className="text-xs text-slate-400">期末考试建议把两项都关掉。</p>
                </div>
              </div>
           </div>

           <div className="flex flex-col bg-slate-900/80 backdrop-blur-md p-4 rounded-xl border border-slate-700/50">
             <h3 className="font-bold text-white border-b border-slate-800 pb-3 mb-4 flex items-center gap-2">
               {localConfig.assemblyMode === 'random' ? '随机抽题设置' : '自由选题设置'}
             </h3>

             {localConfig.assemblyMode === 'random' ? (
               <div className="overflow-hidden rounded-lg border border-slate-800">
                 <div className="grid grid-cols-4 bg-slate-800/50 p-2 text-xs font-bold text-slate-500 text-center">
                   <div>难度</div>
                   <div>抽题数</div>
                   <div>单题分</div>
                   <div>小计</div>
                 </div>
                 {["简单", "中等", "困难"].map(diff => {
                   const rule = localConfig.ruleSettings[diff];
                   const color = diff === "简单" ? "text-green-400" : diff === "中等" ? "text-yellow-400" : "text-red-400";
                   const available = localConfig.questionBank.filter((question) => question.difficulty === diff).length;
                   const isShort = rule.count > available;
                   return (
                     <div key={diff} className="grid grid-cols-4 p-2 items-center border-t border-slate-800 bg-slate-900">
                       <div className="text-center">
                         <div className={`${color} font-bold text-sm`}>{diff}</div>
                         <div className={`text-[11px] ${isShort ? 'text-red-400 font-bold' : 'text-slate-400'}`} data-testid={`available-${diff}`}>
                           {isShort ? `只有 ${available} 道` : `共 ${available} 道`}
                         </div>
                       </div>
                       <div className="px-2">
                          <input type="number" min={0} className={`w-full bg-slate-800 border rounded p-1 text-sm text-center ${isShort ? 'border-red-500' : 'border-slate-700'}`} value={rule.count} onChange={e => handleRuleChange(diff, 'count', e.target.value)} />
                       </div>
                       <div className="px-2">
                          <input type="number" min={0} className="w-full bg-slate-800 border border-slate-700 rounded p-1 text-sm text-center" value={rule.points} onChange={e => handleRuleChange(diff, 'points', e.target.value)} />
                       </div>
                       <div className="text-center text-sm font-bold text-slate-400">
                          {rule.count * rule.points}
                       </div>
                     </div>
                   );
                 })}
               </div>
             ) : (
               <div className="space-y-2" data-testid="manual-paper">
                 {manualPaperEntries.length === 0 ? (
                   <div className="rounded-xl border border-dashed border-slate-700 bg-slate-900/60 px-4 py-6 text-sm leading-relaxed text-slate-400">
                     右侧题库中的题目在自由选题模式下会出现“添加到试卷”按钮。先选择题目，再回到这里调整顺序和分值。
                   </div>
                 ) : (
                   manualPaperEntries.map((item) => (
                     <div key={item.questionId} className="rounded-lg border border-slate-700 bg-slate-800/50 px-4 py-3 transition-all hover:border-slate-600">
                       <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                        <div className="min-w-[13rem] flex-1">
                           <div className="flex items-center gap-2">
                             <h4 className="truncate text-sm font-bold text-white">{item.index + 1}. {item.question?.title || '题目已不存在'}</h4>
                             <Badge color={item.question?.difficulty === '简单' ? 'green' : item.question?.difficulty === '中等' ? 'yellow' : 'red'}>
                               {item.question?.difficulty || '异常'}
                             </Badge>
                           </div>
                           {!item.question && (
                             <div className="mt-1.5">
                               <span className="text-xs text-red-400">该题已从题库移除，建议移出试卷。</span>
                             </div>
                           )}
                         </div>
                         <div className="ml-auto flex shrink-0 items-center gap-1.5">
                           <span className="text-xs font-medium text-slate-400">分值</span>
                           <input
                             type="number"
                             min={1}
                             className={manualPaperPointsInputClass}
                             value={item.points}
                             onChange={(e) => handleManualQuestionPointsChange(item.questionId, e.target.value)}
                           />
                           <button
                             type="button"
                             onClick={() => handleMoveManualQuestion(item.index, 'up')}
                             disabled={item.index === 0}
                             className={manualPaperActionButtonClass}
                             title="上移"
                           >
                             <ArrowUp className="w-4 h-4" />
                           </button>
                           <button
                             type="button"
                             onClick={() => handleMoveManualQuestion(item.index, 'down')}
                             disabled={item.index === manualPaperEntries.length - 1}
                             className={manualPaperActionButtonClass}
                             title="下移"
                           >
                             <ArrowDown className="w-4 h-4" />
                           </button>
                           <button
                             type="button"
                             onClick={() => handleRemoveQuestionFromPaper(item.questionId)}
                             className={`manual-paper-remove ${manualPaperRemoveButtonClass}`}
                             title="移出试卷"
                           >
                             <X className="w-4 h-4" />
                           </button>
                         </div>
                       </div>
                     </div>
                   ))
                 )}
               </div>
             )}
           </div>
         </div>

         <div className="shrink-0 bg-slate-900/80 px-4 py-3 rounded-xl border border-slate-700/50 flex items-center justify-between gap-4">
           <div className="min-w-0">
             <div className="flex items-end gap-1.5">
               <span className="text-sm text-slate-400">试卷总分</span>
               <span className="text-2xl leading-none font-bold text-blue-500">{totalScore}</span>
               <span className="text-sm text-slate-400">分</span>
             </div>
             <div className="mt-1 truncate text-xs text-slate-400">共 {selectedQuestionCount} 题（{paperCompositionText}）</div>
           </div>
           <Button className="shrink-0" onClick={handleSaveConfig} disabled={isSyncing} data-testid="save-config">
             {isSyncing ? <Loader2 className="w-4 h-4 animate-spin"/> : <Save className="w-4 h-4"/>}
             保存考试设置
           </Button>
         </div>
        </div>

        {/* Right Panel: Content - Fills Height */}
        <div className="col-span-12 lg:col-span-7 bg-slate-900/80 rounded-xl border border-slate-700/50 flex flex-col h-[80vh] lg:h-full min-h-0 overflow-hidden">
           <div className="flex border-b border-slate-700/50 bg-slate-800/30 shrink-0">
              {[{ id: 'list', label: '云端题库列表' }, { id: 'add', label: editingId ? '编辑题目' : '添加题目' }].map(tab => (
                <button 
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id as 'list' | 'add')}
                  className={`flex-1 py-4 text-sm font-bold transition-colors ${activeTab === tab.id ? 'bg-slate-800/50 text-white border-t-2 border-t-blue-500' : 'text-slate-500 hover:text-white hover:bg-slate-800/30'}`}
                >
                  {tab.label}
                </button>
              ))}
           </div>

           <div className="flex-1 min-h-0 overflow-hidden p-4 xl:p-6 relative">
              {/* Question List Tab */}
              {activeTab === 'list' && (
                <div className="flex flex-col h-full">
                  <div className="flex items-center gap-3 mb-4 justify-between">
                    <div className="flex items-center gap-3">
                      <span className="text-xs text-slate-500 flex items-center gap-1"><Filter className="w-3 h-3"/> 难度筛选:</span>
                      {['all', '简单', '中等', '困难'].map(f => (
                        <button 
                          key={f} 
                          onClick={() => setFilterDiff(f as any)} 
                          className={`px-3 py-1 rounded-full text-xs font-bold transition-all border ${filterDiff === f ? 'bg-blue-600 text-white border-blue-500' : 'bg-slate-800 text-slate-400 border-slate-700 hover:border-slate-600'}`}
                        >
                          {f === 'all' ? '全部' : f}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                       <Cloud className="w-3 h-3" />
                       云端共 {localConfig.questionBank.length} 道题目
                    </div>
                  </div>

                    <div className="flex-1 overflow-y-auto custom-scrollbar space-y-3 pr-2">
                      {filteredQuestions.map(q => (
                        <div key={q.id} className="bg-slate-800/50 p-4 rounded-lg border border-slate-700 hover:border-slate-600 transition-all">
                          <div className="flex justify-between items-center cursor-pointer" onClick={() => setExpandedId(expandedId === q.id ? null : q.id)}>
                            <div className="flex items-center gap-4">
                                {expandedId === q.id ? <ChevronDown className="w-4 h-4 text-blue-400"/> : <ChevronRight className="w-4 h-4 text-slate-500"/>}
                                <div>
                                  <div className="flex items-center gap-2">
                                     <h4 className="font-bold text-white text-sm">{q.title}</h4>
                                     {q.imageUrl && <span title="包含图片"><ImageIcon className="w-3 h-3 text-blue-400" /></span>}
                                  </div>
                                  <div className="mt-1">
                                    <Badge color={q.difficulty === '简单' ? 'green' : q.difficulty === '中等' ? 'yellow' : 'red'}>{q.difficulty}</Badge>
                                  </div>
                                </div>
                            </div>
                            <div className="flex items-center gap-2">
                              {localConfig.assemblyMode === 'manual' && (
                                <>
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (selectedQuestionIds.has(q.id)) {
                                        handleRemoveQuestionFromPaper(q.id);
                                      } else {
                                        handleAddQuestionToPaper(q);
                                      }
                                    }}
                                    className={`group p-2 rounded transition-colors ${
                                      selectedQuestionIds.has(q.id)
                                        ? (
                                            theme === 'light'
                                              ? 'text-emerald-600 hover:text-red-500 hover:bg-slate-100'
                                              : 'text-green-400 hover:text-red-400 hover:bg-slate-800'
                                          )
                                        : (
                                            theme === 'light'
                                              ? 'text-slate-500 hover:text-emerald-600 hover:bg-slate-100'
                                              : 'text-slate-500 hover:text-green-400 hover:bg-slate-800'
                                          )
                                    }`}
                                    title={selectedQuestionIds.has(q.id) ? '移出试卷' : '添加到试卷'}
                                  >
                                    {selectedQuestionIds.has(q.id) ? (
                                      <>
                                        <Check className="w-4 h-4 block group-hover:hidden" />
                                        <X className="w-4 h-4 hidden group-hover:block" />
                                      </>
                                    ) : (
                                      <Plus className="w-4 h-4" />
                                    )}
                                  </button>
                                </>
                              )}
                              <div className="flex gap-2">
                              <button onClick={(e) => { e.stopPropagation(); startEdit(q); }} className="teacher-action-edit p-2 text-slate-500 hover:text-blue-400 hover:bg-slate-800 rounded transition-colors"><Pencil className="w-4 h-4"/></button>
                              <button onClick={(e) => { e.stopPropagation(); setDeleteId(q.id); }} className="teacher-action-delete p-2 text-slate-500 hover:text-red-400 hover:bg-slate-800 rounded transition-colors"><Trash2 className="w-4 h-4"/></button>
                              </div>
                            </div>
                          </div>
                          {expandedId === q.id && (
                            <div className="mt-4 pt-4 border-t border-slate-700/50 text-sm space-y-3 pl-8 animate-in fade-in slide-in-from-top-2">
                              <div>
                                <span className="text-slate-500 font-bold text-xs">题目描述</span>
                                <p className="text-slate-300 mt-1 whitespace-pre-wrap">{q.description}</p>
                                {q.imageUrl && (
                                  <QuestionImage
                                    key={q.imageUrl}
                                    url={q.imageUrl}
                                    theme={theme}
                                    className="mt-2"
                                    imageClassName="w-64"
                                    onZoom={setPreviewImage}
                                  />
                                )}
                              </div>
                              {q.rubric && q.rubric.length > 0 && (
                                <div>
                                  <span className="text-slate-400 text-xs font-medium">
                                    能力点 ({q.rubric.length}项)
                                  </span>
                                  <div className="flex flex-wrap gap-1.5 mt-1">
                                    {q.rubric.map((skill) => (
                                      <span key={skill.skillId} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-slate-800 border border-slate-700 text-slate-300">
                                        {skill.description}
                                        <span className="text-slate-500">{skill.score}%</span>
                                      </span>
                                    ))}
                                  </div>
                                </div>
                              )}
                              <div>
                                <span className="text-slate-400 text-xs font-medium">代码模板</span>
                                <pre className="bg-slate-950 p-3 rounded border border-slate-700 mt-1 font-mono text-xs text-green-400 overflow-x-auto">{q.template}</pre>
                              </div>
                            </div>
                          )}
                        </div>
                      ))}
                      {filteredQuestions.length === 0 && <div className="text-center text-slate-500 mt-10">云端题库中没有找到符合条件的题目。</div>}
                    </div>
                </div>
              )}

              {/* Add/Edit Tab - UPDATED LAYOUT */}
              {activeTab === 'add' && (
                <div className="flex flex-col h-full gap-4">
                   <div className="shrink-0 space-y-3">
                        <div>
                            <label className="block text-slate-400 text-xs mb-2 font-medium">{'\u0041\u0049 \u6307\u4ee4'}</label>
                            <div className="ai-prompt-row">
                                <input type="text"
                                    className="ai-prompt-input"
                                    value={aiPrompt}
                                    onChange={e => setAiPrompt(e.target.value)}
                                    placeholder={'\u4f8b\u5982\uff1a\u751f\u6210\u4e00\u9053\u7b80\u5355\u6392\u5e8f\u9898 / \u96be\u4e86\u6362\u4e00\u9053 / \u6362\u6210\u8ba1\u7b97\u673a\u80cc\u666f'}
                                />
                                <button
                                    type="button"
                                    onClick={handleAiGenerate}
                                    disabled={aiGenerating}
                                    className={`ai-generate-button ${aiGenerating ? 'is-busy' : ''}`}
                                >
                                    <Wand2 className="w-4 h-4" />
                                    <span>{aiGenerating ? '\u751f\u6210\u4e2d' : '\u751f\u6210'}</span>
                                </button>
                            </div>
                        </div>
                        <div>
                            <Input label="题目名称" value={questionForm.title} onChange={e => setQuestionForm({...questionForm, title: e.target.value})} placeholder="例如: 两数之和" />
                        </div>
                        <div>
                            <label className="block text-slate-400 text-xs mb-2 font-medium">难度等级</label>
                            <div className="flex gap-2">
                                {['简单', '中等', '困难'].map(d => (
                                <button 
                                    key={d} 
                                    onClick={() => setQuestionForm({...questionForm, difficulty: d as Difficulty})}
                                    className={`flex-1 py-2.5 rounded-lg text-xs font-bold border transition-colors ${questionForm.difficulty === d ? 'bg-blue-600 border-blue-500 text-white' : 'bg-slate-800 border-slate-700 text-slate-400 hover:bg-slate-750'}`}
                                >
                                    {d}
                                </button>
                                ))}
                            </div>
                        </div>
                   </div>

                   <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar pr-1 space-y-4">
                   {/* Description: Flex grow 2 to take more space */}
                   <div className="flex flex-col">
                        <label className="block text-slate-400 text-xs mb-2 font-medium">题目描述</label>
                        <textarea
                          ref={descriptionTextareaRef}
                          rows={8}
                          className={`w-full border rounded-lg p-3 focus:border-blue-500 outline-none overflow-hidden resize-y ${theme === 'light' ? 'bg-white border-slate-300 text-slate-900' : 'bg-slate-900 border-slate-700 text-white'}`}
                          value={questionForm.description}
                          onChange={e => setQuestionForm({...questionForm, description: e.target.value})}
                          placeholder="请输入详细的题目描述..."
                        />
                   </div>

                   {/* Image Upload Section: EXPANDED SIZE */}
                   <div className="shrink-0">
                        <label className="block text-slate-400 text-xs mb-2 font-medium flex justify-between">
                            <span>辅助图片 (选填)</span>
                            {displayImageUrl && <span className="text-[10px] text-blue-400 flex items-center gap-1"><Check className="w-3 h-3"/> 已就绪 (点击保存时上传)</span>}
                        </label>
                        <div 
                             className={`bg-slate-900/50 border border-dashed rounded-lg min-h-[160px] text-center transition-all flex items-center justify-center gap-4 cursor-pointer relative group ${displayImageUrl ? 'border-blue-500/30' : 'border-slate-700 hover:bg-slate-800/50 hover:border-blue-500/50'}`}
                        >
                             <input 
                                type="file" 
                                ref={fileInputRef} 
                                className="hidden" 
                                accept="image/*" 
                                onChange={handleFileSelect} 
                             />
                             {displayImageUrl ? (
                                <div className="flex flex-col items-center gap-4 w-full h-full p-4 justify-center">
                                    <div 
                                        className="flex flex-col items-center gap-2 cursor-zoom-in relative"
                                        onClick={(e) => { e.stopPropagation(); setPreviewImage(formImage.src ?? displayImageUrl); }}
                                    >
                                        {formImage.src && (
                                          <img
                                            src={formImage.src}
                                            crossOrigin={crossOriginFor(formImage.src)}
                                            onError={formImage.onError}
                                            alt="题目配图"
                                            className="w-64 h-auto object-contain rounded border border-slate-700 bg-black/40"
                                          />
                                        )}
                                        <div className="absolute top-0 right-0">
                                            {pendingFile && <span className="flex h-3 w-3 relative">
                                              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75"></span>
                                              <span className="relative inline-flex rounded-full h-3 w-3 bg-blue-500"></span>
                                            </span>}
                                        </div>
                                        <div className="text-center">
                                            {pendingFile ? (
                                                <span className="text-blue-400 text-sm font-bold flex items-center justify-center gap-1 mb-1"><FileText className="w-4 h-4"/> 待上传: {pendingFile.name.slice(0, 15)}...</span>
                                            ) : (
                                                <span className="text-green-400 text-sm font-bold flex items-center justify-center gap-1 mb-1"><Check className="w-4 h-4"/> 当前云端图片</span>
                                            )}
                                            <p className="text-xs text-slate-500 flex items-center justify-center gap-2">
                                              点击图片放大 
                                              <a 
                                                 href={displayImageUrl} 
                                                 target="_blank" 
                                                 rel="noopener noreferrer" 
                                                 className="text-blue-500 hover:text-blue-400 p-1 hover:bg-blue-900/30 rounded"
                                                 title="在新窗口打开 (用于调试)"
                                                 onClick={e => e.stopPropagation()}
                                              >
                                                <ExternalLink className="w-3 h-3"/>
                                              </a>
                                            </p>
                                        </div>
                                    </div>
                                    <div className="flex gap-2">
                                        <button 
                                            onClick={(e) => { e.stopPropagation(); fileInputRef.current?.click(); }}
                                            className="text-slate-400 hover:text-white hover:bg-slate-800 px-3 py-1.5 rounded transition-colors text-xs flex items-center gap-2 border border-slate-700"
                                        >
                                            <RefreshCw className="w-3 h-3" /> 重新选择
                                        </button>
                                        <button 
                                            onClick={handleRemoveImage}
                                            className="text-red-400 hover:text-white hover:bg-red-500/20 px-3 py-1.5 rounded transition-colors text-xs flex items-center gap-2 border border-slate-700 hover:border-red-500/30"
                                        >
                                            <Trash2 className="w-3 h-3" /> 移除
                                        </button>
                                    </div>
                                </div>
                             ) : (
                                <div 
                                    className="flex flex-col items-center gap-3 text-slate-500 group-hover:text-blue-400 w-full h-full justify-center"
                                    onClick={() => fileInputRef.current?.click()}
                                >
                                    <CloudUpload className="w-10 h-10 mb-2" />
                                    <div className="text-center">
                                        <span className="text-sm font-bold block mb-1">点击选择图片</span>
                                        <span className="text-xs opacity-70 border border-slate-700 px-2 py-0.5 rounded bg-slate-800">最大限制 512KB</span>
                                    </div>
                                </div>
                             )}
                        </div>
                   </div>

                   {/* Rubric Editor — percentage-based */}
                   <div className="shrink-0">
                      <label className="block text-slate-400 text-xs mb-2 font-medium flex justify-between items-center">
                        <span>能力点评分标准 (占比 %)</span>
                        <span className={`text-[10px] font-bold ${
                          (questionForm.rubric || []).reduce((s, r) => s + (r.score || 0), 0) === 100
                            ? 'text-emerald-400'
                            : 'text-amber-400'
                        }`}>
                          总占比: {(questionForm.rubric || []).reduce((s, r) => s + (r.score || 0), 0)}%
                        </span>
                      </label>

                      {/* Stacked percentage bar */}
                      {(questionForm.rubric || []).length > 0 && (
                        <div className="mb-3">
                          <div
                            ref={rubricBarRef}
                            className={`relative h-3 rounded-full border cursor-col-resize select-none ${theme === 'light' ? 'bg-slate-200 border-slate-300' : 'bg-slate-800 border-slate-700'}`}
                            onMouseDown={handleRubricBarMouseDown}
                          >
                            <div className="h-full rounded-full overflow-hidden flex">
                              {(questionForm.rubric || []).map((skill, idx) => {
                                const colors = ['bg-red-500', 'bg-orange-500', 'bg-yellow-500', 'bg-emerald-500', 'bg-cyan-500', 'bg-blue-600', 'bg-violet-500', 'bg-pink-500', 'bg-amber-700', 'bg-gray-500'];
                                return (
                                  <div
                                    key={idx}
                                    className={`${colors[idx % colors.length]} h-full ${draggingRubricBoundary === null ? 'transition-all duration-300' : ''}`}
                                    style={{ width: `${Math.max(1, skill.score)}%` }}
                                    title={`${skill.description || '未命名'}: ${skill.score}%`}
                                  />
                                );
                              })}
                            </div>
                            {(questionForm.rubric || []).slice(0, -1).map((skill, idx, rubric) => {
                              const boundaryPercent = rubric
                                .slice(0, idx + 1)
                                .reduce((sum, item) => sum + (item.score || 0), 0);
                              return (
                                <div
                                  key={`${skill.skillId}-${idx}-boundary`}
                                  className={`absolute top-1/2 h-5 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border shadow-sm cursor-col-resize ${
                                    draggingRubricBoundary === idx
                                      ? theme === 'light'
                                        ? 'bg-white border-blue-400 shadow-blue-400/40'
                                        : 'bg-white border-blue-300 shadow-blue-500/50'
                                      : theme === 'light'
                                        ? 'bg-white/90 border-slate-400/80 hover:bg-white hover:border-blue-300'
                                        : 'bg-slate-950/90 border-white/70 hover:bg-slate-100 hover:border-blue-300'
                                  }`}
                                  style={{ left: `${boundaryPercent}%` }}
                                  title="拖动调整相邻能力点占比"
                                />
                              );
                            })}
                          </div>
                          <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-1.5">
                            {(questionForm.rubric || []).map((skill, idx) => {
                              const colors = ['text-red-400', 'text-orange-400', 'text-yellow-300', 'text-emerald-400', 'text-cyan-400', 'text-blue-400', 'text-violet-400', 'text-pink-400', 'text-amber-500', 'text-gray-400'];
                              const dots = ['bg-red-500', 'bg-orange-500', 'bg-yellow-500', 'bg-emerald-500', 'bg-cyan-500', 'bg-blue-600', 'bg-violet-500', 'bg-pink-500', 'bg-amber-700', 'bg-gray-500'];
                              return (
                                <span key={idx} className="flex items-center gap-1 text-[10px]">
                                  <span className={`w-2 h-2 rounded-full shrink-0 ${dots[idx % dots.length]}`} />
                                  <span className={`${colors[idx % colors.length]} truncate max-w-[120px]`}>
                                    {skill.description || `能力${idx + 1}`}
                                  </span>
                                  <span className="text-slate-500">{skill.score}%</span>
                                </span>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <div className="space-y-2">
                        {(questionForm.rubric || []).length === 0 ? (
                          <div className="text-xs text-slate-500 bg-slate-900/50 border border-dashed border-slate-700 rounded-lg px-4 py-3">
                            未定义评分标准。可点击下方按钮手动添加或让 AI 推断。
                          </div>
                        ) : (
                          <div className="space-y-1.5 max-h-48 overflow-y-auto custom-scrollbar pr-1">
                            {(questionForm.rubric || []).map((skill, index) => (
                              <div key={index} className="flex items-center gap-2 bg-slate-900/50 border border-slate-700/50 rounded-lg px-3 py-2 group">
                                <span className="text-[10px] text-slate-600 w-5 shrink-0">{index + 1}</span>
                                <input
                                  type="text"
                                  className={`flex-1 border rounded px-2 py-1 text-xs focus:border-blue-500 outline-none ${theme === 'light' ? 'bg-white border-slate-300 text-slate-900' : 'bg-slate-800 border-slate-700 text-white'}`}
                                  value={skill.description}
                                  onChange={(e) => handleUpdateRubricSkill(index, 'description', e.target.value)}
                                  placeholder="能力描述，如：遍历数组"
                                />
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <input
                                    type="number"
                                    className={`w-12 border rounded px-1.5 py-1 text-xs text-center focus:border-blue-500 outline-none ${theme === 'light' ? 'bg-white border-slate-300 text-slate-900' : 'bg-slate-800 border-slate-700 text-white'}`}
                                    value={skill.score || ''}
                                    onChange={(e) => handleUpdateRubricSkill(index, 'score', e.target.value)}
                                    min={1}
                                    max={99}
                                  />
                                  <span className="text-[10px] text-slate-500 w-4">%</span>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => handleRemoveRubricSkill(index)}
                                  className="p-1 text-slate-500 hover:text-red-400 hover:bg-slate-800 rounded transition-colors opacity-0 group-hover:opacity-100"
                                  title="删除此能力点"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={handleAddRubricSkill}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-700 bg-slate-800/50 text-slate-400 hover:text-white hover:border-slate-600 transition-colors"
                          >
                            <Plus className="w-3.5 h-3.5" /> 添加能力点
                          </button>
                          <button
                            type="button"
                            onClick={handleAiInferRubric}
                            disabled={aiGenerating}
                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                              aiGenerating
                                ? 'border-slate-700 bg-slate-800/30 text-slate-500 cursor-not-allowed'
                                : 'border-blue-500/30 bg-blue-500/10 text-blue-400 hover:text-blue-300 hover:border-blue-500/60'
                            }`}
                          >
                            <Wand2 className="w-3.5 h-3.5" />
                            {aiGenerating ? '推断中...' : 'AI 推断能力点'}
                          </button>
                        </div>
                      </div>
                   </div>

                   {/* Code Template: Flex 1 */}
                   <div className="flex flex-col">
                      <label className="block text-slate-400 text-xs mb-2 font-medium">代码模板</label>
                      <textarea
                        ref={templateTextareaRef}
                        rows={8}
                        className={`w-full border rounded-lg p-3 font-mono text-sm focus:border-blue-500 outline-none overflow-hidden resize-y ${theme === 'light' ? 'bg-white border-slate-300 text-green-700' : 'bg-slate-950 border-slate-700 text-green-400'}`}
                        value={questionForm.template}
                        onChange={e => setQuestionForm({...questionForm, template: e.target.value})}
                        spellCheck="false"
                      />
                   </div>
                   </div>

                   <div className="shrink-0 pt-2 flex gap-3">
                     {editingId && (
                       <Button variant="secondary" onClick={() => { openBlankForm(); setActiveTab('list'); }} disabled={isSyncing}>
                         放弃修改
                       </Button>
                     )}
                     <Button className="flex-1" onClick={() => handleSaveQuestion()} disabled={isSyncing} data-testid="save-question">
                       {isSyncing ? <Loader2 className="w-4 h-4 animate-spin" /> : (editingId ? <Save className="w-4 h-4"/> : <Plus className="w-4 h-4"/>)} 
                       {syncStatusText ? syncStatusText : (editingId ? '保存并同步' : '添加并同步')}
                     </Button>
                   </div>
                </div>
              )}
           </div>
        </div>
      </div>
      )}
    </div>
  );
};

export default TeacherDashboard;
