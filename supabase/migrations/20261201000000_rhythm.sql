create table public.rhythm_records (
  user_id uuid not null references auth.users(id) on delete cascade,
  record_key text not null check (char_length(record_key) between 3 and 125),
  kind text not null check (kind in ('program', 'preferences', 'exercise', 'plan', 'draft', 'run')),
  version bigint not null check (version between 1 and 8640000000000000),
  writer uuid not null,
  payload jsonb,
  primary key (user_id, record_key),
  check (payload is null or (jsonb_typeof(payload) = 'object' and pg_column_size(payload) <= 1250000)),
  check (kind <> 'run' or payload is not null)
);

create table public.rhythm_subscriptions (
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null primary key check (char_length(endpoint) between 10 and 2048),
  subscription jsonb not null check (jsonb_typeof(subscription) = 'object'),
  updated_at timestamptz not null default now()
);
create index rhythm_subscriptions_owner on public.rhythm_subscriptions(user_id);

create table public.rhythm_notifications (
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null references public.rhythm_subscriptions(endpoint) on delete cascade,
  target_day date not null,
  kind text not null check (kind in ('morning', 'evening')),
  state text not null default 'claimed' check (state in ('claimed', 'sent', 'failed')),
  recorded_at timestamptz not null default now(),
  primary key (user_id, endpoint, target_day, kind)
);

alter table public.rhythm_records enable row level security;
alter table public.rhythm_subscriptions enable row level security;
alter table public.rhythm_notifications enable row level security;
revoke all on public.rhythm_records, public.rhythm_subscriptions, public.rhythm_notifications from anon, authenticated;
grant select on public.rhythm_records, public.rhythm_subscriptions, public.rhythm_notifications to authenticated;
grant delete on public.rhythm_subscriptions to authenticated;
grant all on public.rhythm_records, public.rhythm_subscriptions, public.rhythm_notifications to service_role;

create policy select_own_rhythm_records on public.rhythm_records for select to authenticated using ((select auth.uid()) = user_id);
create policy select_own_rhythm_subscriptions on public.rhythm_subscriptions for select to authenticated using ((select auth.uid()) = user_id);
create policy delete_own_rhythm_subscriptions on public.rhythm_subscriptions for delete to authenticated using ((select auth.uid()) = user_id);
create policy select_own_rhythm_notifications on public.rhythm_notifications for select to authenticated using ((select auth.uid()) = user_id);

create or replace function public.merge_rhythm_records(expected_user uuid, changes jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  change jsonb;
  key_id text;
  item_kind text;
  item_key text;
  item_value jsonb;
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
    key_id := case
      when item_kind in ('program', 'preferences') then 'main'
      when item_value is null then split_part(item_key, ':', 2)
      when item_kind = 'plan' then item_value->>'date'
      else item_value->>'id' end;
    if item_kind is null or key_id is null or key_id !~ '^[a-zA-Z0-9_-]{1,100}$' or item_key is distinct from item_kind || ':' || key_id
      or (item_kind = 'run' and (item_value is null or item_value->>'unconfirmed' = 'true')) then
      raise exception 'Invalid record key or payload' using errcode = '22023';
    end if;
    insert into public.rhythm_records as old (user_id, record_key, kind, version, writer, payload)
      values (owner_id, item_key, item_kind, (change->>'version')::bigint, (change->>'writer')::uuid, item_value)
    on conflict (user_id, record_key) do update
      set version = excluded.version, writer = excluded.writer, payload = excluded.payload
      where old.kind <> 'run' and (
        (old.kind = 'draft' and old.payload is not null and excluded.payload is null)
        or ((old.kind <> 'draft' or (old.payload is null) = (excluded.payload is null))
          and (excluded.version, excluded.writer) > (old.version, old.writer))
      );
  end loop;
end;
$$;

create or replace function public.save_rhythm_subscription(expected_user uuid, subscription jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  target text := subscription->>'endpoint';
begin
  if owner_id is null or expected_user is distinct from owner_id then
    raise exception 'Invalid identity' using errcode = '42501';
  end if;
  if target is null or char_length(target) > 2048 or target !~ '^https://([a-z0-9-]+[.])*push[.]apple[.]com/'
    and target !~ '^https://(fcm[.]googleapis[.]com|updates[.]push[.]services[.]mozilla[.]com|([a-z0-9-]+[.])*notify[.]windows[.]com)/'
    or (subscription#>>'{keys,p256dh}') is null or (subscription#>>'{keys,p256dh}') !~ '^[A-Za-z0-9_-]{87}$'
    or (subscription#>>'{keys,auth}') is null or (subscription#>>'{keys,auth}') !~ '^[A-Za-z0-9_-]{22}$' then
    raise exception 'Unsupported or malformed Web Push subscription' using errcode = '22023';
  end if;
  insert into public.rhythm_subscriptions as current (user_id, endpoint, subscription)
    values (owner_id, target, subscription)
    on conflict (endpoint) do update set
      subscription = excluded.subscription, updated_at = now()
    where current.user_id = excluded.user_id;
  if not found then
    raise exception 'Subscription belongs to another profile' using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.merge_rhythm_records(uuid, jsonb), public.save_rhythm_subscription(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.merge_rhythm_records(uuid, jsonb), public.save_rhythm_subscription(uuid, jsonb) to authenticated;
