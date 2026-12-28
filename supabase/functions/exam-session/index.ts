import { corsHeaders, createServiceClient, json } from "../_shared/admin.ts";
import { cleanCount, cleanText, clientIp, fullScoreOf, isRecord } from "../_shared/request.ts";

// Called by the exam app on the student's computer.
//   start      check the access key and the retake rule, then record the IP
//   reconnect  record the IP again after a network or power interruption
//   submit     store the answer sheet before any grading happens
//   result     fill in the grading result of a sheet that is still waiting for it

const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const MAX_BODY_CHARS = 3_000_000;
const MAX_IP_RECORDS_PER_SESSION = 60;
const UNIQUE_VIOLATION = "23505";

type Db = ReturnType<typeof createServiceClient>;
type Body = Record<string, unknown>;

interface Student {
  sessionId: string;
  examTitle: string;
  studentId: string;
  studentName: string;
}

const readStudent = (body: Body): Student | null => {
  const sessionId = cleanText(body.sessionId, 36).toLowerCase();
  const examTitle = cleanText(body.examTitle, 200);
  const studentId = cleanText(body.studentId, 40);
  const studentName = cleanText(body.studentName, 60);
  if (!SESSION_ID.test(sessionId) || !examTitle || !studentId || !studentName) return null;
  return { sessionId, examTitle, studentId, studentName };
};

// The record is evidence for the teacher, not a condition for taking the exam: a failure is only logged.
const recordIp = async (db: Db, request: Request, event: "start" | "reconnect" | "submit", student: Student, body: Body) => {
  const { count } = await db
    .from("exam_ip_records")
    .select("id", { count: "exact", head: true })
    .eq("session_id", student.sessionId);
  // Keep room for the final "submit" record even when a bad connection drops all the time.
  if ((count ?? 0) >= MAX_IP_RECORDS_PER_SESSION && event !== "submit") return;

  const device = isRecord(body.device) ? body.device : {};
  const lanIps = Array.isArray(device.lanIps) ? device.lanIps : [];
  const { error } = await db.from("exam_ip_records").insert({
    session_id: student.sessionId,
    event,
    exam_title: student.examTitle,
    student_id: student.studentId,
    student_name: student.studentName,
    public_ip: clientIp(request),
    lan_ips: lanIps.map((ip) => cleanText(ip, 45)).filter(Boolean).slice(0, 6),
    device_name: cleanText(device.deviceName, 80),
    app_version: cleanText(device.appVersion, 20),
    focus_loss_count: cleanCount(body.focusLossCount, 9999),
    offline_seconds: cleanCount(body.offlineSeconds, 86_400)
  });
  if (error) console.error("exam_ip_records insert failed:", error.message);
};

const findReport = (db: Db, { sessionId, studentId }: Student) =>
  db
    .from("exam_reports")
    .select("id, grading_status, report_json")
    .eq("session_id", sessionId)
    .eq("student_id", studentId)
    .maybeSingle();

const readSettings = (db: Db) =>
  db
    .from("question_bank")
    .select("access_key:data->>accessKey, allow_retake:data->allowRetake, show_reference_answers:data->showReferenceAnswers")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

const start = async (db: Db, request: Request, student: Student, body: Body) => {
  const { data: config, error } = await readSettings(db);
  if (error) return json({ error: error.message }, 500);
  if (!config) return json({ error: "no_exam" }, 409);

  const accessKey = (config.access_key ?? "").trim();
  if (accessKey && cleanText(body.accessKey, 200) !== accessKey) {
    return json({ error: "bad_access_key" }, 403);
  }

  if (config.allow_retake === false) {
    const { data: earlier, error: lookupError } = await db
      .from("exam_reports")
      .select("id")
      .eq("exam_title", student.examTitle)
      .eq("student_id", student.studentId)
      .limit(1);
    if (lookupError) return json({ error: lookupError.message }, 500);
    if (earlier?.length) return json({ error: "already_submitted" }, 409);
  }

  await recordIp(db, request, "start", student, body);
  return json({ ok: true, serverTime: new Date().toISOString() });
};

// The app deletes its own copy of the answers after this, so it is only sent when the sheet is really stored.
const confirmSheet = async (db: Db, reportId: number, duplicate: boolean) => {
  const { data: settings } = await readSettings(db);
  // Read again because the teacher may have switched the reference answers off during the exam.
  return json({ ok: true, reportId, duplicate, showReferenceAnswers: settings?.show_reference_answers !== false });
};

const submit = async (db: Db, request: Request, student: Student, body: Body) => {
  if (!isRecord(body.report) || !isRecord(body.report.answers)) return json({ error: "missing_report" }, 400);

  const { data: existing, error: lookupError } = await findReport(db, student);
  if (lookupError) return json({ error: lookupError.message }, 500);
  // Handing in twice must never create a second sheet or overwrite the first one.
  if (existing) return confirmSheet(db, existing.id, true);

  const { data: created, error } = await db
    .from("exam_reports")
    .insert({
      student_id: student.studentId,
      student_name: student.studentName,
      score: 0,
      report_url: "",
      report_json: {
        ...body.report,
        sessionId: student.sessionId,
        examTitle: student.examTitle,
        studentId: student.studentId,
        studentName: student.studentName,
        totalScore: 0,
        results: {},
        gradingStatus: "pending"
      }
    })
    .select("id")
    .single();

  if (error) {
    if (error.code !== UNIQUE_VIOLATION) return json({ error: error.message }, 500);
    const { data: raced, error: racedError } = await findReport(db, student);
    if (racedError) return json({ error: racedError.message }, 500);
    return raced ? confirmSheet(db, raced.id, true) : json({ error: "session_taken" }, 409);
  }

  await recordIp(db, request, "submit", student, body);
  return confirmSheet(db, created.id, false);
};

// Somebody else, usually the teacher, has graded the sheet first. The student gets to see that grading.
const storedGrading = (reportId: number, sheet: Body) =>
  json({
    ok: true,
    reportId,
    alreadyGraded: true,
    grading: {
      results: sheet.results,
      reviewSummary: sheet.reviewSummary ?? null,
      totalScore: sheet.totalScore,
      gradingStatus: "graded"
    }
  });

const saveResult = async (db: Db, student: Student, body: Body) => {
  if (!isRecord(body.report) || !isRecord(body.report.results)) return json({ error: "missing_report" }, 400);

  const { data: current, error: lookupError } = await findReport(db, student);
  if (lookupError) return json({ error: lookupError.message }, 500);
  if (!current) return json({ error: "not_submitted" }, 409);
  if (current.grading_status !== "pending") return storedGrading(current.id, current.report_json);

  // The answers were fixed when the sheet was handed in. Only the grading fields may change now.
  const sheet = current.report_json as Body;
  const graded = body.report.gradingStatus === "graded";
  const score = graded ? Math.min(fullScoreOf(sheet), Math.max(0, Number(body.report.totalScore) || 0)) : 0;
  const { data: updated, error } = await db
    .from("exam_reports")
    .update({
      score,
      report_json: {
        ...sheet,
        results: body.report.results,
        reviewSummary: body.report.reviewSummary ?? null,
        totalScore: score,
        gradingStatus: graded ? "graded" : "pending",
        gradedAt: new Date().toISOString()
      }
    })
    .eq("id", current.id)
    .eq("grading_status", "pending")
    .select("id");
  if (error) return json({ error: error.message }, 500);
  if (updated?.length) return json({ ok: true, reportId: current.id, alreadyGraded: false });

  const { data: latest } = await findReport(db, student);
  return latest ? storedGrading(latest.id, latest.report_json) : json({ error: "not_submitted" }, 409);
};

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const text = await request.text();
  if (text.length > MAX_BODY_CHARS) return json({ error: "too_large" }, 413);
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    // Rejected by the check below.
  }
  const student = isRecord(body) ? readStudent(body) : null;
  if (!isRecord(body) || !student) return json({ error: "invalid_request" }, 400);

  const db = createServiceClient();
  switch (body.action) {
    case "start":
      return start(db, request, student, body);
    case "reconnect":
      await recordIp(db, request, "reconnect", student, body);
      return json({ ok: true, serverTime: new Date().toISOString() });
    case "submit":
      return submit(db, request, student, body);
    case "result":
      return saveResult(db, student, body);
    default:
      return json({ error: "invalid_request" }, 400);
  }
});
