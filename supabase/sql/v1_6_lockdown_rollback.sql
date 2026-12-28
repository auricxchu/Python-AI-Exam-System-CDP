-- 紧急回退：恢复 1.5 时的公开权限。只在收回权限后考试出问题时使用。
-- 内容照 2026-12-28 线上的策略写。没有程序用到的几条（登录用户读反馈、改配图）不恢复。

begin;

drop policy if exists "Old clients can hand in reports" on public.exam_reports;
drop policy if exists "Anyone can read the exam config" on public.question_bank;
drop policy if exists "Enable all access for all users" on public.exam_reports;
drop policy if exists "Enable all access for all users" on public.question_bank;

grant select, insert, update, delete on public.exam_reports to anon, authenticated;
grant select, insert, update, delete on public.question_bank to anon, authenticated;

create policy "Enable all access for all users"
  on public.exam_reports for all to public using (true) with check (true);

create policy "Enable all access for all users"
  on public.question_bank for all to public using (true) with check (true);

drop policy if exists "Allow Public Read Reports" on storage.objects;
create policy "Allow Public Read Reports"
  on storage.objects for select to public using (bucket_id = 'exam-reports');

update storage.buckets set public = true where id = 'exam-reports';

commit;
