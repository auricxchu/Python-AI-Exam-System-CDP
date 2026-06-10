create table if not exists public.satisfaction_ratings (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  student_id text not null,
  student_name text not null,
  exam_title text not null,
  score integer not null,
  rating integer not null check (rating >= 1 and rating <= 5),
  ai_provider text
);

create index if not exists satisfaction_ratings_created_at_idx
  on public.satisfaction_ratings (created_at desc);

create index if not exists satisfaction_ratings_rating_idx
  on public.satisfaction_ratings (rating);

alter table public.satisfaction_ratings enable row level security;

drop policy if exists "Public can create satisfaction ratings" on public.satisfaction_ratings;
create policy "Public can create satisfaction ratings"
on public.satisfaction_ratings
for insert
to anon, authenticated
with check (true);

drop policy if exists "Authenticated can read satisfaction ratings" on public.satisfaction_ratings;
create policy "Authenticated can read satisfaction ratings"
on public.satisfaction_ratings
for select
to authenticated
using (true);
