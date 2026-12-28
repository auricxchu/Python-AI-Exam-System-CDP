export type AiProvider = "deepseek" | "gemini" | "openai" | "qwen" | "moonshot";

export interface AiProviderConfig {
  // Only a key the teacher has just typed. The saved one never leaves the server.
  apiKey: string;
  model: string;
  hasKey?: boolean;
  keyHint?: string;
  // Tells the server to remove the saved key.
  clearKey?: boolean;
}

export type AiProviderSettings = Record<AiProvider, AiProviderConfig>;

export const AI_PROVIDERS: AiProvider[] = ["deepseek", "gemini", "openai", "qwen", "moonshot"];
