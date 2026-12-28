-- 1.6 升级脚本（README 第 2 节第 5 步）：收回公开权限。
-- 必须等服务端函数部署好、老师的电脑装好 1.6 之后再执行，否则 1.5 的教师端看不到成绩。
-- 没更新的学生机不受影响：它们只新增成绩、只读题库。出问题就执行 v1_6_lockdown_rollback.sql。

begin;

do $$
declare
  item record;
begin
  for item in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public' and tablename in ('exam_reports', 'question_bank')
  loop
    execute format('drop policy %I on %I.%I', item.policyname, item.schemaname, item.tablename);
  end loop;

  -- 成绩单和反馈文件里有姓名和答案，去掉读取和删除。上传策略留给旧版本学生机。
  -- 配图只去掉“登录用户可以随便改”那条，公开读取和上传不变。
  for item in
    select policyname
    from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and (
        (cmd in ('SELECT', 'DELETE', 'UPDATE', 'ALL') and (qual like '%exam-reports%' or qual like '%exam-feedbacks%'))
        or (cmd in ('DELETE', 'UPDATE', 'ALL') and qual like '%exam-assets%')
      )
  loop
    execute format('drop policy %I on storage.objects', item.policyname);
  end loop;
end
$$;

alter table public.exam_reports enable row level security;
alter table public.question_bank enable row level security;

revoke all on public.exam_reports from public, anon, authenticated;
revoke all on public.question_bank from public, anon, authenticated;
grant insert on public.exam_reports to anon, authenticated;
grant select on public.question_bank to anon, authenticated;

-- 反馈里带着答卷。这个系统没有登录用户，所以不需要“登录用户可读”。
-- 反馈和满意度在 Supabase 后台看，不受影响。
drop policy if exists "Authenticated can read exam feedback tickets" on public.exam_feedback_tickets;
drop policy if exists "Authenticated can read satisfaction ratings" on public.satisfaction_ratings;
revoke all on public.exam_feedback_tickets, public.satisfaction_ratings from public, anon, authenticated;
grant insert on public.exam_feedback_tickets, public.satisfaction_ratings to anon, authenticated;

-- 1.6 的成绩都由服务端函数写入。带 sessionId 却直接写表的一定是伪造的。
create policy "Old clients can hand in reports"
  on public.exam_reports
  for insert
  to anon, authenticated
  with check (report_json ->> 'sessionId' is null);

create policy "Anyone can read the exam config"
  on public.question_bank
  for select
  to anon, authenticated
  using (true);

update storage.buckets set public = false where id = 'exam-reports';

commit;
