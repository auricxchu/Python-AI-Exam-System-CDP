import { AiProvider, AiProviderConfig, AiProviderSettings } from "./aiTypes";
import { callFunction } from "./functionClient";
import { teacherSessionService } from "./teacherSessionService";

type CloudJsonSchemaKind = "question_generation" | "reference_answer" | "grading" | "rubric_inference";

// A grading answer takes 10 to 30 seconds. Without a limit one lost connection would leave the student waiting forever.
const AI_TIMEOUT_MS = 75_000;

export const fetchCloudAiSettings = async (): Promise<AiProviderSettings> =>
  (await callFunction<{ settings: AiProviderSettings }>("admin-get-ai-settings", {}, { headers: teacherSessionService.getHeaders() })).settings;

/** Saves the given providers and leaves the others alone. An empty key keeps the saved one. */
export const saveCloudAiSettings = async (
  settings: Partial<Record<AiProvider, Pick<AiProviderConfig, "apiKey" | "model" | "clearKey">>>
): Promise<void> => {
  await callFunction("admin-upsert-ai-settings", { settings }, { headers: teacherSessionService.getHeaders() });
};

/** Asks the provider for a one-word answer with the saved key. */
export const pingCloudProvider = async (provider: AiProvider): Promise<boolean> => {
  try {
    return !!(await callFunction<{ ok: boolean }>("ai-proxy", { operation: "ping", provider })).ok;
  } catch (error) {
    console.warn(`Cloud AI ping failed for ${provider}:`, error);
    return false;
  }
};

export const requestCloudJsonText = async (
  provider: AiProvider,
  schemaKind: CloudJsonSchemaKind,
  systemPrompt: string,
  userPrompt: string,
  temperature: number
): Promise<string> => {
  const result = await callFunction<{ ok: boolean; text?: string; error?: string }>(
    "ai-proxy",
    { operation: "chat_json", provider, payload: { schemaKind, systemPrompt, userPrompt, temperature } },
    { timeoutMs: AI_TIMEOUT_MS }
  );
  if (!result?.ok || !result.text) throw new Error(result?.error || "AI 服务没有返回内容");
  return result.text;
};
