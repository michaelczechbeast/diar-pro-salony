-- 006: online žádost spáruje klienta i podle e-mailu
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
