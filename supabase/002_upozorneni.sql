-- Diář pro salony – upozornění (zvoneček)
-- Spusťte jednou v Supabase: SQL Editor → New query → vložit → Run. Jde spustit i opakovaně.

-- Zprávy od správce portálu. salon_id prázdné = pro všechny salony.
-- Novou zprávu přidáte v Supabase: Table Editor → announcements → Insert row (vyplňte title a body).
create table if not exists public.announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 120),
  body text not null default '' check (char_length(body) <= 2000),
  salon_id uuid references public.salons(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists announcements_created on public.announcements (created_at desc);

alter table public.announcements enable row level security;
drop policy if exists announcements_read on public.announcements;
create policy announcements_read on public.announcements for select to authenticated
  using (salon_id is null or salon_id = public.my_salon_id());
revoke all on public.announcements from anon;
grant select on public.announcements to authenticated;

-- Živé změny: diář se dozví o nové žádosti okamžitě (RLS platí i tady).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'records') then
      alter publication supabase_realtime add table public.records;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'announcements') then
      alter publication supabase_realtime add table public.announcements;
    end if;
  end if;
end $$;
