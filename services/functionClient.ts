import { supabase } from "./supabaseClient";

/** A server function refused the request or could not be reached. `status` is 0 when there was no answer at all. */
export class FunctionCallError extends Error {
  constructor(readonly code: string, readonly status: number) {
    super(code);
  }

  /** The network or the server had a problem, so the same request may work later. */
  get isTemporary(): boolean {
    return this.status === 0 || this.status === 408 || this.status === 429 || this.status >= 500;
  }
}

export const callFunction = async <T>(
  name: string,
  body: Record<string, unknown>,
  options: { headers?: Record<string, string>; timeoutMs?: number } = {}
): Promise<T> => {
  if (!supabase) throw new FunctionCallError("not_configured", 0);

  const { data, error } = await supabase.functions.invoke(name, {
    body,
    headers: options.headers,
    timeout: options.timeoutMs ?? 20_000
  });
  if (!error) return data as T;

  const response = error.context instanceof Response ? error.context : null;
  if (!response) throw new FunctionCallError("network", 0);
  const details = await response.json().catch(() => null);
  throw new FunctionCallError(details?.error || details?.message || "unknown", response.status);
};
