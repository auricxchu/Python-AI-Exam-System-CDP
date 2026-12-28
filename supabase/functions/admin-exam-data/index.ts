import { corsHeaders, createServiceClient, json, requireAdminPassword } from "../_shared/admin.ts";
import { fullScoreOf, isRecord } from "../_shared/request.ts";

// Everything the teacher's screens do with exam data. Every action needs the teacher password.

const PAGE_SIZE = 1000;
const MAX_IDS = 50;
const LATEST_VERSIONS_TO_KEEP = 10;
const DAYS_TO_KEEP = 30;
const UNIQUE_VIOLATION = "23505";

type Db = ReturnType<typeof createServiceClient>;
type Body = Record<string, unknown>;
type Page<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

const readIds = (value: unknown): number[] | null => {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_IDS) return null;
  const ids = value.map(Number);
  return ids.every((id) => Number.isSafeInteger(id) && id > 0) ? ids : null;
};

// The database returns at most 1000 rows per request. Every page starts behind the last row of the one before:
// with row numbers, a sheet handed in between two pages would show up twice.
const readAll = async <T extends { id: number }>(page: (lastId: number | undefined) => Page<T>) => {
  const rows: T[] = [];
  for (;;) {
    const { data, error } = await page(rows.at(-1)?.id);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
};

const listReports = async (db: Db) => {
  const [reports, records] = await Promise.all([
    readAll((lastId = Number.MAX_SAFE_INTEGER) =>
      db
        .from("exam_reports")
        .select("id, created_at, student_id, student_name, score, exam_title, exam_started_at, exam_finished_at, session_id, grading_status")
        .lt("id", lastId)
        .order("id", { ascending: false })
        .limit(PAGE_SIZE)
    ),
    readAll((lastId = 0) =>
      db
        .from("exam_ip_records")
        .select("id, created_at, session_id, event, public_ip, lan_ips, device_name, app_version, focus_loss_count, offline_seconds")
        .gt("id", lastId)
        .order("id", { ascending: true })
        .limit(PAGE_SIZE)
    )
  ]);

  const recordsBySession = new Map<string, unknown[]>();
  for (const { id: _id, session_id, ...record } of records) {
    const list = recordsBySession.get(session_id);
    if (list) list.push(record);
    else recordsBySession.set(session_id, [record]);
  }
  return json({
    reports: reports.map((report) => ({
      ...report,
      ip_records: (report.session_id && recordsBySession.get(report.session_id)) || []
    }))
  });
};

const getReports = async (db: Db, ids: number[]) => {
  const { data, error } = await db.from("exam_reports").select("id, report_json").in("id", ids);
  return error ? json({ error: error.message }, 500) : json({ reports: data ?? [] });
};

const storedFilePath = (url: string | null): string | null => {
  const path = url?.match(/\/exam-reports\/(.+)$/)?.[1];
  if (!path) return null;
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};

const isPresent = <T>(value: T | null): value is T => value !== null;

const deleteReports = async (db: Db, ids: number[]) => {
  const { data: rows, error } = await db.from("exam_reports").select("report_url, session_id").in("id", ids);
  if (error) throw new Error(error.message);

  // What belongs to a sheet goes first. If that fails the sheet stays in the list and can be deleted again.
  const paths = rows.map((row) => storedFilePath(row.report_url)).filter(isPresent);
  if (paths.length) {
    const { error: fileError } = await db.storage.from("exam-reports").remove(paths);
    if (fileError) throw new Error(fileError.message);
  }
  const sessions = rows.map((row) => row.session_id as string | null).filter(isPresent);
  if (sessions.length) {
    const { error: recordError } = await db.from("exam_ip_records").delete().in("session_id", sessions);
    if (recordError) throw new Error(recordError.message);
  }

  const { error: deleteError } = await db.from("exam_reports").delete().in("id", ids);
  if (deleteError) throw new Error(deleteError.message);
  return json({ ok: true, deletedIds: ids });
};

const saveReport = async (db: Db, id: number, body: Body) => {
  if (!isRecord(body.results)) return json({ error: "missing_results" }, 400);
  const { data: current, error: readError } = await db
    .from("exam_reports")
    .select("score, grading_status, report_json")
    .eq("id", id)
    .maybeSingle();
  if (readError) return json({ error: readError.message }, 500);
  if (!current) return json({ error: "not_found" }, 404);

  const sheet = current.report_json as Body;
  // The student's computer or another teacher may have finished grading since the teacher opened the sheet.
  const revision = (sheet.gradedAt as string | undefined) ?? null;
  if (revision !== (body.basedOn ?? null)) return json({ error: "report_changed" }, 409);

  const graded = body.gradingStatus === "graded";
  // A sheet that still has ungraded questions keeps the score it had.
  const score = graded ? Math.min(fullScoreOf(sheet), Math.max(0, Number(body.totalScore) || 0)) : Number(current.score);
  const earlierScores = Array.isArray(sheet.earlierScores) ? sheet.earlierScores : [];
  const gradedAt = new Date().toISOString();
  const update = db
    .from("exam_reports")
    .update({
      score,
      report_json: {
        ...sheet,
        results: body.results,
        reviewSummary: body.reviewSummary ?? null,
        totalScore: score,
        gradingStatus: graded ? "graded" : "pending",
        gradedAt,
        // Lets the teacher explain a changed score later.
        earlierScores: current.grading_status === "graded"
          ? [...earlierScores, { score: Number(current.score), replacedAt: gradedAt }]
          : earlierScores
      }
    })
    .eq("id", id);
  const { data: updated, error } = await (revision === null
    ? update.is("report_json->>gradedAt", null)
    : update.eq("report_json->>gradedAt", revision)
  ).select("id");
  if (error) return json({ error: error.message }, 500);
  if (!updated.length) return json({ error: "report_changed" }, 409);
  return json({ ok: true, score, gradingStatus: graded ? "graded" : "pending", gradedAt });
};

// Keeps the newest versions plus the last one of each day, so a wrong save can still be undone days later.
const pruneVersions = async (db: Db) => {
  const { data, error } = await db
    .from("question_bank")
    .select("id, updated_at")
    .order("updated_at", { ascending: false })
    .limit(PAGE_SIZE);
  if (error || !data) return;

  const oldest = Date.now() - DAYS_TO_KEEP * 86_400_000;
  const daysSeen = new Set<string>();
  const expired = data.filter((row, index) => {
    const day = String(row.updated_at).slice(0, 10);
    const lastOfDay = !daysSeen.has(day);
    daysSeen.add(day);
    return index >= LATEST_VERSIONS_TO_KEEP && !(lastOfDay && Date.parse(row.updated_at) >= oldest);
  });
  if (expired.length) await db.from("question_bank").delete().in("id", expired.map((row) => row.id));
};

const saveConfig = async (db: Db, config: unknown, baseVersion: unknown) => {
  if (!isRecord(config) || !Array.isArray(config.questionBank)) return json({ error: "invalid_config" }, 400);

  const { data: current, error: readError } = await db
    .from("question_bank")
    .select("id, password_hash:data->>adminPasswordHash, first_question:data->questionBank->0->>id")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (readError) return json({ error: readError.message }, 500);
  // Every save replaces the whole configuration, so it has to start from the newest one.
  if ((current?.id ?? null) !== (baseVersion ?? null)) return json({ error: "config_changed" }, 409);
  // A client that failed to read the cloud holds only built-in defaults. Never let it replace the real bank.
  if (current?.password_hash && !config.adminPasswordHash) return json({ error: "config_without_password" }, 409);
  if (current?.first_question && config.questionBank.length === 0) return json({ error: "empty_question_bank" }, 409);

  const { data: saved, error } = await db
    .from("question_bank")
    .insert({ data: config, previous_id: current?.id ?? null })
    .select("id")
    .single();
  // Two teachers saved at the same moment. Only one version can follow the one both started from.
  if (error?.code === UNIQUE_VIOLATION) return json({ error: "config_changed" }, 409);
  if (error) return json({ error: error.message }, 500);
  await pruneVersions(db);
  return json({ ok: true, version: saved.id });
};

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const auth = await requireAdminPassword(request);
  if (!auth.ok) return auth.response;
  const body = await request.json().catch(() => null);
  if (!isRecord(body)) return json({ error: "invalid_request" }, 400);

  const db = auth.supabase;
  try {
    if (body.action === "list-reports") return await listReports(db);
    if (body.action === "save-config") return await saveConfig(db, body.config, body.baseVersion);

    const ids = readIds(body.ids);
    if (!ids) return json({ error: "invalid_request" }, 400);
    if (body.action === "get-reports") return await getReports(db, ids);
    if (body.action === "delete-reports") return await deleteReports(db, ids);
    if (body.action === "save-report" && ids.length === 1) return await saveReport(db, ids[0], body);
    return json({ error: "invalid_request" }, 400);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Unknown error" }, 500);
  }
});
