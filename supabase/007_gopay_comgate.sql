-- 007: platby poukázek přes GoPay nebo Comgate (místo Stripe)
-- Každá firma má vlastní smlouvu s bránou a peníze jdou přímo jí.
-- Přístupové údaje k bráně čte a zapisuje jen server (service role). Heslo je navíc šifrované.

create table if not exists public.salon_gateway (
  salon_id uuid primary key references public.salons(id) on delete cascade,
  provider text not null check (provider in ('gopay','comgate')),
  account_id text not null,          -- GoPay: GoID, Comgate: identifikátor e-shopu (merchant)
  client_id text not null default '', -- jen GoPay
  secret_enc text not null,          -- GoPay ClientSecret / Comgate heslo, šifrované (AES-256-GCM)
  test boolean not null default false,
  ok boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.salon_gateway enable row level security;
revoke all on public.salon_gateway from anon, authenticated;

-- Rozpracované platby (údaje o poukázce si drží server, brána zná jen číslo objednávky)
create table if not exists public.pay_orders (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  provider text not null,
  ext_id text,
  amount numeric not null,
  meta jsonb not null default '{}'::jsonb,
  status text not null default 'new' check (status in ('new','paid','cancelled')),
  voucher_token uuid,
  created_at timestamptz not null default now()
);
create index if not exists pay_orders_ext on public.pay_orders (provider, ext_id);
create index if not exists pay_orders_salon on public.pay_orders (salon_id, status, created_at desc);
alter table public.pay_orders enable row level security;
revoke all on public.pay_orders from anon, authenticated;

alter table public.vouchers add column if not exists pay_ref text unique;


-- public_salon: "pay" teď znamená ověřenou bránu GoPay nebo Comgate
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
    'pay', exists(select 1 from public.salon_gateway g where g.salon_id = s.id and g.ok),
    'pay_provider', (select g.provider from public.salon_gateway g where g.salon_id = s.id and g.ok),
    'services', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.data->>'name', 'dur', (r.data->>'dur')::int, 'price', (r.data->>'price')::numeric, 'desc', nullif(r.data->>'desc', '')) order by r.data->>'name')
        from public.records r where r.salon_id = s.id and r.kind = 'service' and coalesce((r.data->>'online')::boolean, true)), '[]'::jsonb),
    'breaks', coalesce((select jsonb_agg(jsonb_build_object('days', r.data->'days', 'from', r.data->>'from', 'to', r.data->>'to'))
        from public.records r where r.salon_id = s.id and r.kind = 'break'), '[]'::jsonb),
    'exc', coalesce((select jsonb_agg(jsonb_build_object('date', r.data->>'date', 'type', r.data->>'type', 'from', r.data->>'from', 'to', r.data->>'to', 'all', coalesce((r.data->>'all')::boolean, false)))
        from public.records r where r.salon_id = s.id and r.kind = 'exc' and r.data->>'date' >= to_char((now() at time zone 'Europe/Prague')::date, 'YYYY-MM-DD')), '[]'::jsonb)
  ) into out;
  return out;
end $$;
