import { AI_PROVIDERS, normalizeSettingsRows } from "../_shared/ai.ts";
import { corsHeaders, json, requireAdminPassword } from "../_shared/admin.ts";
import { cleanText, isRecord } from "../_shared/request.ts";

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const auth = await requireAdminPassword(request);
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const input = isRecord(body) ? body.settings : null;
  if (!isRecord(input)) {
    return json({ error: "Missing settings payload" }, 400);
  }

  const { data, error: readError } = await auth.supabase
    .from("ai_provider_settings")
    .select("provider, api_key, model");
  if (readError) {
    return json({ error: readError.message }, 500);
  }

  // An empty key means "leave it as it is", so saving one provider can never wipe the others.
  // Removing a key has to be asked for with clearKey.
  const current = normalizeSettingsRows(data);
  const rows = AI_PROVIDERS.flatMap((provider) => {
    const next = input[provider];
    if (!isRecord(next)) return [];
    return [{
      provider,
      api_key: next.clearKey === true ? "" : cleanText(next.apiKey, 400) || current[provider].apiKey,
      model: cleanText(next.model, 100) || current[provider].model,
      updated_at: new Date().toISOString()
    }];
  });
  if (rows.length === 0) {
    return json({ error: "Missing settings payload" }, 400);
  }

  const { error } = await auth.supabase
    .from("ai_provider_settings")
    .upsert(rows, { onConflict: "provider" });

  if (error) {
    return json({ error: error.message }, 500);
  }

  return json({ success: true });
});
