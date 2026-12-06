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
