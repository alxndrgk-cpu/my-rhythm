-- Explicit history corrections share the original record key and keep its actual times.
create or replace function public.merge_rhythm_records(expected_user uuid, changes jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  change jsonb;
  key_id text;
  item_kind text;
  item_key text;
  item_value jsonb;
  correction integer;
begin
  if owner_id is null or expected_user is distinct from owner_id then
    raise exception 'Invalid identity' using errcode = '42501';
  end if;
  if changes is null or jsonb_typeof(changes) <> 'array' or jsonb_array_length(changes) > 100 or pg_column_size(changes) > 15000000 then
    raise exception 'Invalid sync batch' using errcode = '22023';
  end if;

  for change in select value from jsonb_array_elements(changes) loop
    item_kind := change->>'kind';
    item_key := change->>'key';
    item_value := nullif(change->'value', 'null'::jsonb);
    correction := null;
    key_id := case
      when item_kind in ('program', 'preferences') then 'main'
      when item_value is null then split_part(item_key, ':', 2)
      when item_kind = 'plan' then item_value->>'date'
      else item_value->>'id' end;
    if item_kind is null or key_id is null or key_id !~ '^[a-zA-Z0-9_-]{1,100}$' or item_key is distinct from item_kind || ':' || key_id
      or (item_kind = 'run' and (item_value is null or item_value->>'unconfirmed' = 'true')) then
      raise exception 'Invalid record key or payload' using errcode = '22023';
    end if;
    if item_kind = 'run' and item_value ? 'editRevision' then
      if jsonb_typeof(item_value->'editRevision') is distinct from 'number' or item_value->>'editRevision' !~ '^[1-9][0-9]{0,8}$' then
        raise exception 'Invalid workout edit revision' using errcode = '22023';
      end if;
      correction := (item_value->>'editRevision')::integer;
    end if;

    insert into public.rhythm_records as old (user_id, record_key, kind, version, writer, payload)
      values (owner_id, item_key, item_kind, (change->>'version')::bigint, (change->>'writer')::uuid, item_value)
    on conflict (user_id, record_key) do update
      set version = excluded.version, writer = excluded.writer, payload = excluded.payload
      where (old.kind <> 'run' and (
        (old.kind = 'draft' and old.payload is not null and excluded.payload is null)
        or ((old.kind <> 'draft' or (old.payload is null) = (excluded.payload is null))
          and (excluded.version, excluded.writer) > (old.version, old.writer))
      )) or (old.kind = 'run' and correction is not null
        and old.payload->>'date' = excluded.payload->>'date'
        and coalesce(old.payload->>'startedAt', '0') = coalesce(excluded.payload->>'startedAt', '0')
        and coalesce(old.payload->>'endedAt', '0') = coalesce(excluded.payload->>'endedAt', '0')
        and coalesce(old.payload->>'pausedMs', '0') = coalesce(excluded.payload->>'pausedMs', '0')
        and (correction, excluded.version, excluded.writer) > (
          case when old.payload->>'editRevision' ~ '^[1-9][0-9]{0,8}$' then (old.payload->>'editRevision')::integer else 0 end,
          old.version, old.writer)
      );
  end loop;
end;
$$;

revoke all on function public.merge_rhythm_records(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.merge_rhythm_records(uuid, jsonb) to authenticated;
