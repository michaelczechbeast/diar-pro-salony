-- Diář pro salony – databáze
-- Spusťte celé jednou v Supabase: SQL Editor → New query → vložit → Run.
-- Skript jde spustit i opakovaně (nic nesmaže).

create extension if not exists pgcrypto;

-- Salon = jeden účet (majitel salonu). Nastavení (otevírací doba, text připomínky…) je v settings.
create table if not exists public.salons (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null unique default auth.uid() references auth.users(id) on delete cascade,
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{2,40}$'),
  name text not null check (char_length(name) between 1 and 80),
  settings jsonb not null default '{}'::jsonb,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Všechna data salonu: služby, klienti, termíny, pauzy, nepřítomnost.
create table if not exists public.records (
  id uuid primary key,
  salon_id uuid not null references public.salons(id) on delete cascade,
  kind text not null check (kind in ('service','client','appt','break','exc')),
  data jsonb not null,
  updated_at timestamptz not null default now()
);
create index if not exists records_salon_kind on public.records (salon_id, kind);
create index if not exists records_appt_start on public.records (salon_id, (data->>'start')) where kind = 'appt';

create or replace function public.touch_updated() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists records_touch on public.records;
create trigger records_touch before update on public.records for each row execute function public.touch_updated();

-- Salon přihlášeného účtu
create or replace function public.my_salon_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.salons where owner = auth.uid()
$$;

alter table public.salons enable row level security;
alter table public.records enable row level security;

drop policy if exists salons_owner on public.salons;
create policy salons_owner on public.salons for all to authenticated
  using (owner = auth.uid()) with check (owner = auth.uid());

drop policy if exists records_owner on public.records;
create policy records_owner on public.records for all to authenticated
  using (salon_id = public.my_salon_id()) with check (salon_id = public.my_salon_id());

revoke all on public.salons, public.records from anon;
grant select, insert, update, delete on public.salons, public.records to authenticated;

-- ===== Veřejné funkce pro objednávkovou stránku (klienti nejsou přihlášení) =====
-- Vrací jen to, co klient potřebuje: název, služby s „Online“, otevírací dobu, pauzy
-- a nepřítomnost (bez poznámek). Žádná jména ani telefony jiných klientů.

create or replace function public.public_salon(p_slug text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.salons; out jsonb;
begin
  select * into s from public.salons where slug = lower(p_slug) and active;
  if not found then return null; end if;
  select jsonb_build_object(
    'name', s.name,
    'open', coalesce(s.settings->'open', '{}'::jsonb),
    'slot', coalesce((s.settings->>'slot')::int, 30),
    'web', coalesce(s.settings->'web', '{}'::jsonb),
    'services', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.data->>'name', 'dur', (r.data->>'dur')::int, 'price', (r.data->>'price')::numeric, 'desc', nullif(r.data->>'desc', '')) order by r.data->>'name')
        from public.records r where r.salon_id = s.id and r.kind = 'service' and coalesce((r.data->>'online')::boolean, true)), '[]'::jsonb),
    'breaks', coalesce((select jsonb_agg(jsonb_build_object('days', r.data->'days', 'from', r.data->>'from', 'to', r.data->>'to'))
        from public.records r where r.salon_id = s.id and r.kind = 'break'), '[]'::jsonb),
    'exc', coalesce((select jsonb_agg(jsonb_build_object('date', r.data->>'date', 'type', r.data->>'type', 'from', r.data->>'from', 'to', r.data->>'to', 'all', coalesce((r.data->>'all')::boolean, false)))
        from public.records r where r.salon_id = s.id and r.kind = 'exc' and r.data->>'date' >= to_char((now() at time zone 'Europe/Prague')::date, 'YYYY-MM-DD')), '[]'::jsonb)
  ) into out;
  return out;
end $$;

-- Obsazené časy (jen začátek a délka) v rozmezí nejvýš 70 dní
create or replace function public.public_busy(p_slug text, p_from date, p_to date)
returns table(start text, dur int)
language sql stable security definer set search_path = public as $$
  select r.data->>'start', (r.data->>'dur')::int
  from public.records r join public.salons s on s.id = r.salon_id
  where s.slug = lower(p_slug) and s.active and r.kind = 'appt'
    and coalesce(r.data->>'status','ok') <> 'cancel'
    and p_to - p_from <= 70
    and r.data->>'start' >= to_char(p_from, 'YYYY-MM-DD')
    and r.data->>'start' < to_char(p_to + 1, 'YYYY-MM-DD')
$$;

-- Žádost o termín od klienta. Uloží se jako „čeká na potvrzení“.
create or replace function public.request_booking(
  p_slug text, p_service uuid, p_start text, p_name text, p_phone text,
  p_email text default '', p_note text default '', p_consent boolean default false
) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  s public.salons; svc public.records; st timestamp; en timestamp; dur int;
  ph text := regexp_replace(coalesce(p_phone,''), '\D', '', 'g');
  cid uuid; nowp timestamp := (now() at time zone 'Europe/Prague');
begin
  select * into s from public.salons where slug = lower(p_slug) and active;
  if not found then raise exception 'SALON_NOT_FOUND'; end if;
  select * into svc from public.records where id = p_service and salon_id = s.id and kind = 'service' and coalesce((data->>'online')::boolean, true);
  if not found then raise exception 'SERVICE_NOT_FOUND'; end if;
  if p_start !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$' then raise exception 'BAD_TIME'; end if;
  st := p_start::timestamp; dur := (svc.data->>'dur')::int; en := st + make_interval(mins => dur);
  if st <= nowp or st > nowp + interval '90 days' then raise exception 'BAD_TIME'; end if;
  if char_length(trim(coalesce(p_name,''))) not between 2 and 80 then raise exception 'BAD_NAME'; end if;
  if char_length(ph) not between 9 and 15 then raise exception 'BAD_PHONE'; end if;
  if char_length(coalesce(p_email,'')) > 120 or char_length(coalesce(p_note,'')) > 500 then raise exception 'TOO_LONG'; end if;

  -- souběžné žádosti na stejný salon se zpracují jedna po druhé
  perform pg_advisory_xact_lock(hashtext(s.id::text));

  if exists (select 1 from public.records r where r.salon_id = s.id and r.kind = 'appt'
      and coalesce(r.data->>'status','ok') <> 'cancel'
      and (r.data->>'start')::timestamp < en
      and (r.data->>'start')::timestamp + make_interval(mins => (r.data->>'dur')::int) > st) then
    raise exception 'SLOT_TAKEN';
  end if;
  if (select count(*) from public.records r where r.salon_id = s.id and r.kind = 'appt' and r.data->>'status' = 'pending'
      and r.data->>'phone9' = right(ph, 9)) >= 3 then
    raise exception 'TOO_MANY';
  end if;
  if (select count(*) from public.records r where r.salon_id = s.id and r.kind = 'appt' and r.data->>'status' = 'pending'
      and r.updated_at > now() - interval '1 hour') >= 30 then
    raise exception 'TOO_MANY';
  end if;

  select r.id into cid from public.records r where r.salon_id = s.id and r.kind = 'client'
    and right(regexp_replace(coalesce(r.data->>'phone',''), '\D', '', 'g'), 9) = right(ph, 9) limit 1;
  -- když telefon nesedí, zkusit stejný e-mail (aby se nevytvořil druhý záznam téhož klienta)
  if cid is null and position('@' in coalesce(p_email,'')) > 1 then
    select r.id into cid from public.records r where r.salon_id = s.id and r.kind = 'client'
      and lower(trim(r.data->>'email')) = lower(trim(p_email)) limit 1;
  end if;
  if cid is null then
    cid := gen_random_uuid();
    insert into public.records (id, salon_id, kind, data) values (cid, s.id, 'client', jsonb_build_object(
      'name', trim(p_name), 'phone', trim(p_phone), 'email', trim(coalesce(p_email,'')), 'note', '', 'consent', coalesce(p_consent,false)));
  elsif p_consent then
    update public.records set data = data || '{"consent":true}'::jsonb where id = cid;
  end if;

  insert into public.records (id, salon_id, kind, data) values (gen_random_uuid(), s.id, 'appt', jsonb_build_object(
    'clientId', cid, 'serviceId', svc.id, 'start', p_start, 'dur', dur, 'status', 'pending',
    'note', trim(coalesce(p_note,'')), 'phone9', right(ph, 9)));
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.public_salon(text), public.public_busy(text, date, date),
  public.request_booking(text, uuid, text, text, text, text, text, boolean), public.my_salon_id() from public;
grant execute on function public.public_salon(text), public.public_busy(text, date, date),
  public.request_booking(text, uuid, text, text, text, text, text, boolean) to anon, authenticated;
grant execute on function public.my_salon_id() to authenticated;
-- Úložiště fotek: veřejně čitelné, zapisovat smí jen majitel do složky svého salonu
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('salon-photos', 'salon-photos', true, 3145728, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "salon photos insert" on storage.objects;
drop policy if exists "salon photos update" on storage.objects;
drop policy if exists "salon photos delete" on storage.objects;
create policy "salon photos insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'salon-photos' and exists (select 1 from public.salons s where s.id::text = (storage.foldername(objects.name))[1] and s.owner = auth.uid()));
create policy "salon photos update" on storage.objects for update to authenticated
  using (bucket_id = 'salon-photos' and exists (select 1 from public.salons s where s.id::text = (storage.foldername(objects.name))[1] and s.owner = auth.uid()));
create policy "salon photos delete" on storage.objects for delete to authenticated
  using (bucket_id = 'salon-photos' and exists (select 1 from public.salons s where s.id::text = (storage.foldername(objects.name))[1] and s.owner = auth.uid()));
drop policy if exists "salon photos select" on storage.objects;
create policy "salon photos select" on storage.objects for select to authenticated
  using (bucket_id = 'salon-photos' and exists (select 1 from public.salons s where s.id::text = (storage.foldername(objects.name))[1] and s.owner = auth.uid()));

-- 005: dárkové poukázky a platby kartou (Stripe Connect)
-- Platby jdou přímo na Stripe účet salonu. Zápis plateb a poukázek dělá jen server (service role).

create table if not exists public.salon_pay (
  salon_id uuid primary key references public.salons(id) on delete cascade,
  stripe_account text unique,
  charges_enabled boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.salon_pay enable row level security;
drop policy if exists salon_pay_owner on public.salon_pay;
create policy salon_pay_owner on public.salon_pay for select to authenticated using (salon_id = public.my_salon_id());
revoke all on public.salon_pay from anon, authenticated;
grant select on public.salon_pay to authenticated;

create table if not exists public.vouchers (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  code text not null unique,
  token uuid not null unique default gen_random_uuid(),
  kind text not null check (kind in ('service','amount')),
  title text not null,
  amount numeric not null check (amount > 0),
  buyer_name text not null default '',
  buyer_email text not null default '',
  recipient text not null default '',
  message text not null default '',
  status text not null default 'paid' check (status in ('paid','redeemed','cancelled')),
  stripe_session text unique,
  valid_until date not null,
  created_at timestamptz not null default now(),
  redeemed_at timestamptz
);
create index if not exists vouchers_salon on public.vouchers (salon_id, created_at desc);
alter table public.vouchers enable row level security;
drop policy if exists vouchers_owner_sel on public.vouchers;
drop policy if exists vouchers_owner_upd on public.vouchers;
create policy vouchers_owner_sel on public.vouchers for select to authenticated using (salon_id = public.my_salon_id());
create policy vouchers_owner_upd on public.vouchers for update to authenticated using (salon_id = public.my_salon_id()) with check (salon_id = public.my_salon_id());
revoke all on public.vouchers from anon, authenticated;
grant select on public.vouchers to authenticated;
grant update (status, redeemed_at) on public.vouchers to authenticated;

-- Veřejné zobrazení jedné poukázky podle tajného odkazu (token)
create or replace function public.public_voucher(p_token uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('salon', s.name, 'slug', s.slug, 'code', v.code, 'title', v.title, 'amount', v.amount,
    'recipient', v.recipient, 'message', v.message, 'valid_until', v.valid_until, 'status', v.status, 'created_at', v.created_at)
  from public.vouchers v join public.salons s on s.id = v.salon_id where v.token = p_token
$$;
revoke all on function public.public_voucher(uuid) from public;
grant execute on function public.public_voucher(uuid) to anon, authenticated;

-- Funkce public_salon (verze s poukázkami)
create or replace function public.public_salon(p_slug text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.salons; out jsonb;
begin
  select * into s from public.salons where slug = lower(p_slug) and active;
  if not found then return null; end if;
  select jsonb_build_object(
    'name', s.name,
    'open', coalesce(s.settings->'open', '{}'::jsonb),
    'slot', coalesce((s.settings->>'slot')::int, 30),
    'web', coalesce(s.settings->'web', '{}'::jsonb),
    'vouchers', coalesce(s.settings->'vouchers', '{}'::jsonb),
    'pay', exists(select 1 from public.salon_pay p where p.salon_id = s.id and p.charges_enabled),
    'services', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.data->>'name', 'dur', (r.data->>'dur')::int, 'price', (r.data->>'price')::numeric, 'desc', nullif(r.data->>'desc', '')) order by r.data->>'name')
        from public.records r where r.salon_id = s.id and r.kind = 'service' and coalesce((r.data->>'online')::boolean, true)), '[]'::jsonb),
    'breaks', coalesce((select jsonb_agg(jsonb_build_object('days', r.data->'days', 'from', r.data->>'from', 'to', r.data->>'to'))
        from public.records r where r.salon_id = s.id and r.kind = 'break'), '[]'::jsonb),
    'exc', coalesce((select jsonb_agg(jsonb_build_object('date', r.data->>'date', 'type', r.data->>'type', 'from', r.data->>'from', 'to', r.data->>'to', 'all', coalesce((r.data->>'all')::boolean, false)))
        from public.records r where r.salon_id = s.id and r.kind = 'exc' and r.data->>'date' >= to_char((now() at time zone 'Europe/Prague')::date, 'YYYY-MM-DD')), '[]'::jsonb)
  ) into out;
  return out;
end $$;
