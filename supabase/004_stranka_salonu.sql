-- 004: stránka salonu (popis, kontakty, sítě, fotky)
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
