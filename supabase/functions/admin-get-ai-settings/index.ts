import { AI_PROVIDERS, normalizeSettingsRows } from "../_shared/ai.ts";
import { corsHeaders, json, requireAdminPassword } from "../_shared/admin.ts";

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const auth = await requireAdminPassword(request);
  if (!auth.ok) return auth.response;

  const { data, error } = await auth.supabase
    .from("ai_provider_settings")
    .select("provider, api_key, model");

  if (error) {
    return json({ error: error.message }, 500);
  }

  // The keys themselves never leave the server. The teacher only sees whether one is saved.
  const settings = normalizeSettingsRows(data);
  return json({
    settings: Object.fromEntries(
      AI_PROVIDERS.map((provider) => {
        const { apiKey, model } = settings[provider];
        return [provider, { apiKey: "", hasKey: Boolean(apiKey), keyHint: apiKey.length > 8 ? apiKey.slice(-4) : "", model }];
      })
    )
  });
});
