import {
  DeductionCategory,
  Difficulty,
  ExamReviewSummary,
  GradingResult,
  Question,
  SkillCompletion,
  SkillRubric
} from "../types";
import { requestCloudJsonText } from "./aiCloudService";
import { AI_PROVIDERS, AiProvider, AiProviderConfig, AiProviderSettings } from "./aiTypes";

export type { AiProvider, AiProviderConfig, AiProviderSettings } from "./aiTypes";

// The keys stay on the server, so every AI call goes through the "ai-proxy" function.

// ─── AI provider config ───

const defaultProviderModels: Record<AiProvider, string> = {
  deepseek: "deepseek-flash",
  gemini: process.env.GEMINI_MODEL || "gemini-1.5-flash",
  openai: process.env.OPENAI_MODEL || "gpt-4o-mini",
  qwen: process.env.QWEN_MODEL || "qwen-plus",
  moonshot: process.env.MOONSHOT_MODEL || "moonshot-v1-8k"
};

/** Fills the gaps in settings that came from the server. `apiKey` only ever holds a key the teacher is typing. */
export const normalizeAiSettings = (
  raw?: Partial<Record<AiProvider, Partial<AiProviderConfig>>> | null
): AiProviderSettings =>
  Object.fromEntries(
    AI_PROVIDERS.map((provider) => [
      provider,
      {
        apiKey: raw?.[provider]?.apiKey?.trim() ?? "",
        model: raw?.[provider]?.model?.trim() || defaultProviderModels[provider],
        hasKey: raw?.[provider]?.hasKey ?? false,
        keyHint: raw?.[provider]?.keyHint ?? ""
      }
    ])
  ) as AiProviderSettings;

const normalizeDifficulty = (input: string | undefined): Difficulty => {
  if (!input) return "简单";
  const value = input.toLowerCase();
  if (value.includes("难") || value.includes("hard")) return "困难";
  if (value.includes("中") || value.includes("medium")) return "中等";
  return "简单";
};

type GeneratedQuestion = Pick<Question, "title" | "description" | "difficulty" | "template">;

// ─── Reading AI answers ───
// Models sometimes return lists, numbers or nothing where text was asked for, so every field is checked.

type RawObject = Record<string, unknown>;

const isRawObject = (value: unknown): value is RawObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const readText = (value: unknown): string => {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return value.map(readText).filter(Boolean).join("；");
  return typeof value === "number" ? String(value) : "";
};

const normalizeJsonText = (text: string): string => {
  const trimmed = text.trim();
  if (trimmed.startsWith("```")) {
    return trimmed.replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
  }
  return trimmed;
};

const parseJsonObject = <T>(text: string): T => {
  const normalized = normalizeJsonText(text);
  try {
    return JSON.parse(normalized) as T;
  } catch {
    const start = normalized.indexOf("{");
    const end = normalized.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(normalized.slice(start, end + 1)) as T;
    }
    throw new Error("AI 返回的 JSON 无法解析");
  }
};

const requestJson = async (
  provider: AiProvider,
  schemaKind: "question_generation" | "reference_answer" | "grading" | "rubric_inference",
  systemPrompt: string,
  userPrompt: string,
  temperature: number
): Promise<RawObject> => {
  const parsed = parseJsonObject<unknown>(
    await requestCloudJsonText(provider, schemaKind, systemPrompt, userPrompt, temperature)
  );
  if (!isRawObject(parsed)) throw new Error("AI 返回的内容不是 JSON 对象");
  return parsed;
};

// ─── Question generation ───

const questionGenerationPrompt = () => `你是一名 Python 编程考试出题助手。
请仅返回合法 JSON，不要输出 Markdown。

输出结构：
{
  "title": "题目标题",
  "description": "完整题目描述，需包含输入/输出要求",
  "difficulty": "简单|中等|困难",
  "template": "给学生的初始代码模板"
}`;

export const generateQuestion = async (
  instruction: string,
  current: Partial<Question>,
  provider: AiProvider = "deepseek"
): Promise<GeneratedQuestion | null> => {
  const userPrompt = `用户希望生成或修改一道 Python 考试题。

用户指令：
${instruction}

当前草稿：
- 标题：${current.title || "无"}
- 描述：${current.description || "无"}
- 难度：${current.difficulty || "未指定"}
- 模板：${current.template || "无"}

要求：
1. 题目必须适合单文件 Python 作答。
2. 描述清晰，适合考试场景。
3. 模板尽量保留函数入口或输入输出骨架。
4. 难度只能是：简单 / 中等 / 困难。`;

  try {
    const raw = await requestJson(provider, "question_generation", questionGenerationPrompt(), userPrompt, 0.6);
    return {
      title: readText(raw.title) || current.title || "新题目",
      description: readText(raw.description) || current.description || "",
      difficulty: normalizeDifficulty(readText(raw.difficulty)),
      template: readText(raw.template) || current.template || "def solution():\n    pass"
    };
  } catch (error) {
    console.error("AI Generate Error:", error);
    return null;
  }
};

// ─── Reference answer generation ───

const referenceAnswerPrompt = () => `你是一名 Python 编程考试讲评老师。
请根据题目生成一份适合学生对照学习的参考答案。
请仅返回合法 JSON，不要输出 Markdown。

输出结构：
{
  "reference_answer": "完整可运行的 Python 参考代码"
}`;

const referenceAnswerUserPrompt = (
  title: string,
  description: string,
  template?: string
) => `题目名称：
${title}

题目描述：
${description}

现有模板：
${template?.trim() || "无"}

要求：
1. 给出完整、可运行、适合初学者理解的 Python 参考答案。
2. 尽量沿用题目模板中的函数名、参数名或输入输出骨架。
3. 代码保持简洁，不要附带解释文字。
4. 只返回 JSON。`;

export const generateReferenceAnswer = async (
  title: string,
  description: string,
  template: string | undefined,
  provider: AiProvider = "deepseek"
): Promise<string | null> => {
  try {
    const raw = await requestJson(
      provider,
      "reference_answer",
      referenceAnswerPrompt(),
      referenceAnswerUserPrompt(title, description, template),
      0.3
    );
    return readText(raw.reference_answer) || null;
  } catch (error) {
    console.error("Reference Answer Error:", error);
    return null;
  }
};

// ═══════════════════════════════════════════════════════════════
// Skill-based grading
// ═══════════════════════════════════════════════════════════════

// ─── Prompts ───

const skillGradingPrompt = (rubric: SkillRubric[]) => {
  const rubricLines = rubric
    .map((r) => `- skillId: "${r.skillId}", 描述: "${r.description}", 占比: ${r.score}%`)
    .join("\n");

  return `你是一名编程教学评分助手。
你的任务不是给代码打总分，而是根据给定的评分标准（rubric），判断学生代码对每个能力点的完成程度。

请严格遵循：
1. 只输出合法 JSON，不要输出 Markdown。
2. 不要计算总分。
3. 对每个能力点给出 0.0~1.0 的完成度：
   - 1.0 = 完全正确实现
   - 0.7~0.9 = 基本正确，有小瑕疵
   - 0.4~0.6 = 有思路但实现不完整
   - 0.1~0.3 = 仅有初步尝试
   - 0.0 = 完全缺失
4. 评语必须先肯定，再指出问题，最后给出下一步建议。
5. 【关键】corrected_answer 必须是修正了所有未完成能力点的完整代码。如果所有能力点完成度都是 1.0，corrected_answer 可与学生原代码相同；否则 corrected_answer 必须与原代码不同，切实修复完成度不足所对应的问题。
6. 【关键】feedback.main_issues 必须与能力完成度严格对应：若存在完成度 < 1.0 的能力点，必须具体说明哪个能力点不足、不足在哪里。禁止在完成度 < 1.0 时说"完全正确"或"无问题"。

评分标准（Rubric）：
${rubricLines}

输出 JSON 结构：
{
  "skill_completions": [
    { "skillId": "array_iteration", "completion": 1.0, "evidence": "正确使用for循环遍历了列表" }
  ],
  "corrected_answer": "修正后的完整Python代码",
  "feedback": {
    "highlights": "做得好的地方",
    "main_issues": "主要问题",
    "suggestions": "下一步建议"
  }
}`;
};

const rubricInferencePrompt = () => `你是一名 Python 编程教学专家。
请根据题目信息，推断这道题考察了哪些编程能力点，并为每个能力点分配合理的百分比权重。

要求：
1. 只输出合法 JSON，不要输出 Markdown。
2. skillId 使用英文驼峰命名，如 "array_iteration", "even_check", "max_update"。
3. 能力点数量建议 3~6 个。
4. 各能力点的 score 是百分比，所有 score 之和必须等于 100。
5. 能力点应该具体、可判断，避免过于笼统（如"编程能力"）。
6. description 用中文描述。

常见能力点参考：
- 输入处理（读取用户输入、解析数据）
- 遍历/迭代（for/while循环）
- 条件判断（if/else分支）
- 数学计算（算术运算、公式实现）
- 数据结构操作（列表/字典/集合的增删改查）
- 函数定义与调用
- 字符串处理
- 排序/查找算法
- 递归
- 边界处理
- 输出格式化

输出 JSON 结构：
{
  "rubric": [
    { "skillId": "input_reading", "description": "读取输入数据", "score": 15 },
    { "skillId": "array_iteration", "description": "遍历数组", "score": 25 }
  ]
}`;

const rubricInferenceUserPrompt = (title: string, description: string) => `题目名称：
${title}

题目描述：
${description}

请推断这道题目考察的能力点并分配分值。`;

const skillGradingUserPrompt = (title: string, description: string, code: string) => `题目名称：
${title}

题目描述：
${description}

学生代码：
${code}

请根据评分标准判断每个能力点的完成度，并识别轻量语法/运行时/风格错误。不要自行打总分。`;

// ─── Score calculation ───

const skillKey = (value: unknown): string => readText(value).toLowerCase();

/** The AI's answer is matched to the ability points by their ids. AI suggestions and old questions sometimes repeat one. */
export const withUniqueSkillIds = (rubric: SkillRubric[]): SkillRubric[] => {
  const taken = new Set<string>();
  return rubric.map((skill, index) => {
    let { skillId } = skill;
    for (let n = index + 1; !skillKey(skillId) || taken.has(skillKey(skillId)); n++) skillId = `skill_${n}`;
    taken.add(skillKey(skillId));
    return { ...skill, skillId };
  });
};

/**
 * Reads 0.8, "80%" and 80 as 80 percent. Anything else is no usable answer: 1.1 or 5 could mean
 * different things, and a guess would end up in a student's score.
 */
const readCompletion = (value: unknown): number | null => {
  const [, digits, percent] = /^(\d+(?:\.\d+)?)\s*(%?)$/.exec(String(value).trim()) ?? [];
  if (!digits) return null;
  const completion = percent || Number(digits) > 10 ? Number(digits) / 100 : Number(digits);
  return completion <= 1 ? completion : null;
};

/**
 * One completion per rubric item, in rubric order. Throws when the answer leaves an item out or
 * uses unknown ids: counting that as zero points would punish the student for the AI's mistake.
 */
const readSkillCompletions = (raw: unknown, rubric: SkillRubric[]): SkillCompletion[] => {
  const items = Array.isArray(raw) ? raw.filter(isRawObject) : [];
  return rubric.map((skill) => {
    const item = items.find((entry) => skillKey(entry.skillId) === skillKey(skill.skillId));
    const completion = item ? readCompletion(item.completion) : null;
    if (!item || completion === null) throw new Error(`AI 没有给出能力点“${skill.description}”的完成度`);
    return { skillId: skill.skillId, completion, evidence: readText(item.evidence) || undefined };
  });
};

const createSkillResultFromSummary = (
  rubricUsed: SkillRubric[],
  skillCompletions: SkillCompletion[],
  summary: { highlights: string; mainIssues: string; nextSteps: string },
  options?: {
    blank?: boolean;
    correctedAnswer?: string;
  }
): GradingResult => {
  const blank = options?.blank ?? false;

  // The completions are in rubric order, one per item, so the score can never pass 100.
  const totalRubricScore = rubricUsed.reduce((sum, skill) => sum + skill.score, 0);
  const earned = rubricUsed.reduce((sum, skill, index) => sum + skill.score * skillCompletions[index].completion, 0);
  const skillScore = totalRubricScore > 0 ? Math.round((earned / totalRubricScore) * 100) : 0;

  const finalScore = skillScore;

  // Build legacy-compatible fields
  const pathHit = !blank && skillCompletions.some((c) => c.completion > 0);
  const legacyCategoryTotals: Record<DeductionCategory, number> = {
    syntax: 0,
    logic: 0,
    runtime: 0,
    style: 0
  };

  return {
    passed: finalScore >= 60,
    score: finalScore,
    fullScore: 100,
    earnedScore: finalScore,
    blank,
    correctedAnswer: options?.correctedAnswer?.trim() || undefined,

    // New fields
    skillCompletions,
    rubricUsed,
    skillScore,
    // Legacy derived fields
    pathHit,
    detectedTags: [],
    scoreBreakdown: {
      rawScore: skillScore,
      finalScore,
      deductionTotal: 0,
      floorApplied: false,
      categoryTotals: legacyCategoryTotals
    },
    summary,
    logic_feedback: summary.mainIssues,
    quality_feedback: "评分仅依据能力完成度。",
    suggestion: summary.nextSteps
  };
};

// ─── Post-processing: detect AI inconsistency ───

/**
 * Normalize code for comparison: collapse whitespace and trim.
 */
const normalizeCodeForComparison = (code: string): string => {
  return code.replace(/\s+/g, " ").trim();
};

/**
 * Check if AI's corrected_answer is inconsistent with its deductions.
 * If any skill has completion < 1.0 or there are light deductions,
 * but corrected_answer is identical to the student's code, clear it.
 * Also supplement feedback.mainIssues if it says "no issues" despite deductions.
 */
const sanitizeGradingResponse = (
  studentCode: string,
  correctedAnswer: string | undefined,
  skillCompletions: SkillCompletion[],
  mainIssues: string
): { correctedAnswer: string | undefined; mainIssues: string } => {
  let result = { correctedAnswer, mainIssues };

  const hasDeductions = skillCompletions.some((c) => c.completion < 1.0);

  if (!hasDeductions) return result;

  // Check if corrected_answer is essentially the same as student code
  if (correctedAnswer && correctedAnswer.trim()) {
    const normalizedStudent = normalizeCodeForComparison(studentCode);
    const normalizedCorrected = normalizeCodeForComparison(correctedAnswer);
    if (normalizedStudent === normalizedCorrected) {
      console.warn(
        "[Grading] AI returned corrected_answer identical to student code despite deductions. Clearing corrected_answer."
      );
      result.correctedAnswer = undefined;
    }
  }

  // Check if feedback contradicts deductions
  const noIssuePatterns = [
    /完全正确/,
    /无主要问题/,
    /无问题/,
    /没有[^\s]*问题/,
    /逻辑.*正确[。，.]/,
    /代码.*完美/,
  ];
  const hasContradictoryFeedback = noIssuePatterns.some((p) => p.test(mainIssues));

  if (hasContradictoryFeedback) {
    const lowSkills = skillCompletions
      .filter((c) => c.completion < 1.0)
      .map((c) => `${c.skillId}(完成度${Math.round(c.completion * 100)}%)`)
      .join("、");
    const parts: string[] = [];
    if (lowSkills) parts.push(`以下能力点未完全达标：${lowSkills}`);
    parts.push("请根据以上反馈修改代码后重新提交。");

    console.warn(
      "[Grading] AI feedback says no issues but deductions exist. Supplementing mainIssues."
    );
    result.mainIssues = parts.join("。");
  }

  return result;
};

// ─── Blank / failed results ───

export const createBlankGradingResult = (correctedAnswer?: string): GradingResult =>
  createSkillResultFromSummary(
    [],
    [],
    {
      highlights: "本题暂未作答，暂时没有可评价的亮点。",
      mainIssues: "当前答案为空，系统未检测到有效作答内容。",
      nextSteps: "先完成基础作答，再逐步检查输入、逻辑和输出。"
    },
    { blank: true, correctedAnswer }
  );

/** Stands in for a question that could not be graded. It keeps the sheet "pending". */
export const createFailedGradingResult = (reason: string): GradingResult => ({
  ...createSkillResultFromSummary(
    [],
    [],
    {
      highlights: "这道题还没有评分。",
      mainIssues: reason,
      nextSteps: "答案已经保存，等待重新评分。"
    }
  ),
  failed: true
});

// Versions before 1.6 stored a failed AI call as 0 points with this text.
const OLD_FAILURE_TEXT = "本次未能完成有效阅卷。";

export const isUngraded = (result: GradingResult | undefined): boolean =>
  !result || !!result.failed || result.summary?.highlights === OLD_FAILURE_TEXT;

// ─── Rubric inference ───

const rubricCache = new Map<string, SkillRubric[]>();

/**
 * AI 自动推断题目考察的能力点（Rubric）。
 * 用于旧题兼容：无 rubric 的题目可通过此函数自动生成评分标准。
 */
export const inferRubricForQuestion = async (
  title: string,
  description: string,
  provider: AiProvider = "deepseek"
): Promise<SkillRubric[] | null> => {
  const cacheKey = `${title}::${description}`;
  const cached = rubricCache.get(cacheKey);
  if (cached) return cached;

  try {
    const raw = await requestJson(
      provider,
      "rubric_inference",
      rubricInferencePrompt(),
      rubricInferenceUserPrompt(title, description),
      0.3
    );
    const rubric = (Array.isArray(raw.rubric) ? raw.rubric : []).filter(isRawObject).flatMap((item) => {
      const skillId = readText(item.skillId);
      const text = readText(item.description);
      const score = Number(item.score);
      return skillId && text && score > 0 ? [{ skillId, description: text, score }] : [];
    });
    if (!rubric.length) return null;
    rubricCache.set(cacheKey, rubric);
    return rubric;
  } catch (error) {
    console.error("Rubric Inference Error:", error);
    return null;
  }
};

// ─── Grading ───

const isMeaningfulCode = (code: string): boolean => {
  const compact = code.replace(/\s+/g, "").toLowerCase();
  if (!compact) return false;
  const placeholders = ["pass", "todo", "solution()", "defsolution():pass"];
  return !placeholders.includes(compact);
};

const FALLBACK_RUBRIC: SkillRubric[] = [
  { skillId: "input_processing", description: "输入处理", score: 20 },
  { skillId: "core_logic", description: "核心逻辑实现", score: 50 },
  { skillId: "output_result", description: "输出结果", score: 30 }
];

/**
 * 按能力点评分。有 rubric 直接用，没有就先让 AI 推断。
 * Throws when there is no usable AI answer; the caller decides whether to try again.
 */
export const gradeQuestion = async (
  title: string,
  description: string,
  code: string,
  provider: AiProvider = "deepseek",
  teacherRubric?: SkillRubric[]
): Promise<GradingResult> => {
  if (!isMeaningfulCode(code)) return createBlankGradingResult();

  const rubric = withUniqueSkillIds(
    teacherRubric?.length
      ? teacherRubric
      : (await inferRubricForQuestion(title, description, provider)) ?? FALLBACK_RUBRIC
  );

  const raw = await requestJson(
    provider,
    "grading",
    skillGradingPrompt(rubric),
    skillGradingUserPrompt(title, description, code),
    0.1
  );
  const skillCompletions = readSkillCompletions(raw.skill_completions, rubric);
  const feedback = isRawObject(raw.feedback) ? raw.feedback : {};
  const { correctedAnswer, mainIssues } = sanitizeGradingResponse(
    code,
    readText(raw.corrected_answer),
    skillCompletions,
    readText(feedback.main_issues) || "当前代码还有一些可以继续改进的地方。"
  );
  return createSkillResultFromSummary(
    rubric,
    skillCompletions,
    {
      highlights: readText(feedback.highlights) || "你已经做出了有效尝试，值得肯定。",
      mainIssues,
      nextSteps: readText(feedback.suggestions) || "建议先修正明显错误，再重新运行检查结果。"
    },
    { correctedAnswer }
  );
};

// ═══════════════════════════════════════════════════════════════
// Exam review summary (refactored for skill-based grading)
// ═══════════════════════════════════════════════════════════════

export const buildExamReviewSummary = (
  results: Record<string, GradingResult>,
  questions: Question[]
): ExamReviewSummary => {
  const graded = questions
    .map((question) => ({ question, result: results[question.id] }))
    .filter((item) => !!item.result);

  if (!graded.length) {
    return {
      overview: "本次还没有形成可分析的答题结果。",
      strengths: ["建议先完成基础作答，再查看系统总结。"],
      weaknesses: ["当前没有足够数据判断主要失分点。"],
      nextSteps: ["先完成每题的核心代码，再关注细节优化。"]
    };
  }

  const attempted = graded.filter((item) => !item.result.blank);
  if (!attempted.length) {
    return {
      overview: "本次交卷中各题均未作答，当前还无法从代码表现中分析你的强项与薄弱点。",
      strengths: ["你已经看过了全部题目，可以先从最有把握的一道开始练习。"],
      weaknesses: ["本次各题都没有形成有效代码，因此暂时无法判断具体失分类型。"],
      nextSteps: [
        "先从前几道基础题开始补写可运行代码，再逐步检查输入、处理和输出。",
        "下次至少先完成每题的基础骨架，避免整题空白。"
      ]
    };
  }

  const avgScore = graded.reduce((sum, item) => sum + item.result.score, 0) / graded.length;

  // Find questions with high scores
  const highScoreTitles = graded
    .filter((item) => item.result.score >= 80)
    .slice(0, 2)
    .map((item) => `《${item.question.title}》`);

  // Find lowest skill completions across all questions
  const lowSkills: { desc: string; avgCompletion: number }[] = [];
  const skillAccumulator = new Map<string, { total: number; count: number; desc: string }>();

  for (const { result } of graded) {
    for (const comp of result.skillCompletions) {
      const rubricDef = result.rubricUsed.find((r) => r.skillId === comp.skillId);
      const desc = rubricDef?.description || comp.skillId;
      const key = comp.skillId;
      if (!skillAccumulator.has(key)) {
        skillAccumulator.set(key, { total: 0, count: 0, desc });
      }
      const acc = skillAccumulator.get(key)!;
      acc.total += comp.completion;
      acc.count += 1;
    }
  }

  for (const [, acc] of skillAccumulator) {
    lowSkills.push({ desc: acc.desc, avgCompletion: acc.total / acc.count });
  }
  lowSkills.sort((a, b) => a.avgCompletion - b.avgCompletion);

  // Build strengths
  const strengths: string[] = [];
  const highCompletionSkills = lowSkills.filter((s) => s.avgCompletion >= 0.7).length;
  const totalSkills = lowSkills.length;
  if (totalSkills > 0 && highCompletionSkills / totalSkills >= 0.5) {
    strengths.push("多数能力点完成度较高，说明解题思路比较清晰。");
  }
  if (highScoreTitles.length > 0) {
    strengths.push(`在 ${highScoreTitles.join("、")} 这类题目上，你已经能比较稳定地完成主要逻辑。`);
  }
  if (strengths.length === 0) {
    strengths.push("你已经在每道题上做出了尝试，这本身就是建立编程能力的重要一步。");
  }

  // Build weaknesses
  const weaknesses: string[] = [];
  for (const skill of lowSkills.slice(0, 3)) {
    if (skill.avgCompletion < 0.6) {
      weaknesses.push(`"${skill.desc}"能力点完成度偏低（${Math.round(skill.avgCompletion * 100)}%），需要重点加强。`);
    }
  }
  if (weaknesses.length === 0) {
    weaknesses.push("本次没有检测到集中的失分点，说明主要问题更偏向细节波动。");
  }

  // Build next steps
  const nextSteps: string[] = [];
  for (const skill of lowSkills.slice(0, 2)) {
    if (skill.avgCompletion < 0.7) {
      nextSteps.push(`重点练习"${skill.desc}"相关题目，提升该能力点的熟练度。`);
    }
  }
  if (nextSteps.length === 0) {
    nextSteps.push("继续保持当前节奏，多做几道类似题巩固解题流程。");
  }

  let overview = "本次作答整体表现比较均衡。";
  if (avgScore >= 85) {
    overview = "本次作答整体完成度较高，已经表现出比较稳定的编程基础。";
  } else if (avgScore >= 60) {
    overview = "本次作答已经具备较清晰的解题意识，后续重点是减少低级失误。";
  } else {
    overview = "本次作答说明你已经开始建立解题路径，下一步要优先提升代码稳定性和核心逻辑完整度。";
  }

  return {
    overview,
    strengths,
    weaknesses,
    nextSteps
  };
};
