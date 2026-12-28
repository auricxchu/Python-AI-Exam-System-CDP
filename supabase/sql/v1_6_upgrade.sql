-- 1.6 升级脚本（README 第 2 节第 2 步）。只新增，不改旧权限，1.5 的客户端不受影响。可以重复执行。
-- 执行顺序见 supabase/README.md。

-- 成绩列表要用的字段都从 report_json 自动算出来，旧版本写入的成绩也会有。
alter table public.exam_reports
  add column if not exists exam_title text generated always as (report_json ->> 'examTitle') stored,
  add column if not exists exam_started_at text generated always as (report_json ->> 'startTime') stored,
  add column if not exists exam_finished_at text generated always as (report_json ->> 'endTime') stored,
  add column if not exists session_id text generated always as (report_json ->> 'sessionId') stored,
  -- 1.5 及更早的版本遇到 AI 故障会按 0 分存，并写下这句固定的话。这些成绩也算“待评分”。
  add column if not exists grading_status text generated always as (
    case
      when jsonb_path_exists(report_json, '$.results.*.summary ? (@.highlights == "本次未能完成有效阅卷。")') then 'pending'
      else coalesce(report_json ->> 'gradingStatus', 'graded')
    end
  ) stored;

-- 同一场考试重复提交时只保留一份。旧成绩没有 session_id，空值之间不冲突。
create unique index if not exists exam_reports_session_id_key
  on public.exam_reports (session_id);

create index if not exists exam_reports_title_student_idx
  on public.exam_reports (exam_title, student_id);

-- 每次保存题库都记下它是从哪个版本改来的。两位老师同时保存时，后到的一份会撞上唯一索引，不会盖掉先到的。
alter table public.question_bank
  add column if not exists previous_id bigint;

create unique index if not exists question_bank_previous_id_key
  on public.question_bank (previous_id);

-- IP 记录：开考、断线重连、交卷各记一条。只记录，不判断。
create table if not exists public.exam_ip_records (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  session_id text not null,
  event text not null check (event in ('start', 'reconnect', 'submit')),
  exam_title text not null default '',
  student_id text not null default '',
  student_name text not null default '',
  public_ip text,
  lan_ips text[] not null default '{}',
  device_name text not null default '',
  app_version text not null default '',
  focus_loss_count integer not null default 0,
  offline_seconds integer not null default 0
);

create index if not exists exam_ip_records_session_id_idx
  on public.exam_ip_records (session_id);

-- 没有任何策略，也收回了权限，所以只有服务端函数能读写。
alter table public.exam_ip_records enable row level security;
revoke all on public.exam_ip_records from public, anon, authenticated;
grant select, insert, delete on public.exam_ip_records to service_role;
