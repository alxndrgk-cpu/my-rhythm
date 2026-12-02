begin;

create schema rhythm_private;
revoke all on schema rhythm_private from public, anon, authenticated;

create table rhythm_private.access_policy (
  singleton boolean primary key default true check (singleton),
  owner_id uuid references auth.users(id) on delete restrict,
  enforced boolean not null default false,
  guard_signup boolean not null default false,
  registration_paused boolean not null default true,
  user_limit integer check (user_limit between 1 and 1000000),
  terms_version text,
  privacy_version text
);
insert into rhythm_private.access_policy default values;

create table rhythm_private.access_users (
  user_id uuid primary key references auth.users(id) on delete cascade deferrable initially deferred,
  kind text check (kind in ('month','year','permanent')),
  activated_at timestamptz,
  expires_at timestamptz,
  blocked_at timestamptz,
  check ((kind is null and activated_at is null and expires_at is null) or
    (kind is not null and activated_at is not null and ((kind = 'permanent') = (expires_at is null))))
);

create table rhythm_private.invites (
  id uuid primary key default gen_random_uuid(),
  code_hash text not null unique check (code_hash ~ '^[0-9a-f]{64}$'),
  suffix text not null check (suffix ~ '^[0-9a-f]{4}$'),
  kind text not null check (kind in ('month','year')),
  created_at timestamptz not null,
  valid_until timestamptz not null,
  comment text not null default '' check (length(comment) <= 400),
  used_by uuid references auth.users(id) on delete set null deferrable initially deferred,
  used_at timestamptz,
  revoked_at timestamptz
);

create table rhythm_private.documents (
  kind text not null check (kind in ('terms','privacy')),
  version text not null check (version ~ '^[a-zA-Z0-9._-]{1,32}$'),
  body text not null check (length(body) between 1 and 30000),
  requires_consent boolean not null default false check (kind = 'privacy' or not requires_consent),
  published_at timestamptz not null,
  primary key (kind, version)
);

create table rhythm_private.acceptances (
  user_id uuid not null references auth.users(id) on delete cascade deferrable initially deferred,
  kind text not null,
  version text not null,
  accepted_at timestamptz not null,
  consent boolean not null,
  primary key (user_id, kind, version),
  foreign key (kind, version) references rhythm_private.documents(kind, version)
);

create table rhythm_private.signup_tickets (
  ticket_hash text primary key check (ticket_hash ~ '^[0-9a-f]{64}$'),
  email_hash text not null,
  invite_id uuid not null references rhythm_private.invites(id) on delete cascade,
  terms_version text not null,
  privacy_version text not null,
  privacy_consent boolean not null,
  expires_at timestamptz not null
);

create table rhythm_private.admin_tickets (
  ticket_hash text primary key check (ticket_hash ~ '^[0-9a-f]{64}$'),
  owner_id uuid not null references auth.users(id) on delete cascade,
  auth_session text not null,
  expires_at timestamptz not null,
  unique (owner_id, auth_session)
);

create table rhythm_private.access_rate (
  bucket text primary key,
  attempts integer not null,
  reset_at timestamptz not null
);

create table rhythm_private.access_audit (
  id bigint generated always as identity primary key,
  actor_id uuid,
  operation text not null,
  target_id uuid,
  details jsonb not null default '{}',
  happened_at timestamptz not null default clock_timestamp()
);

alter table rhythm_private.access_policy enable row level security;
alter table rhythm_private.access_users enable row level security;
alter table rhythm_private.invites enable row level security;
alter table rhythm_private.documents enable row level security;
alter table rhythm_private.acceptances enable row level security;
alter table rhythm_private.signup_tickets enable row level security;
alter table rhythm_private.admin_tickets enable row level security;
alter table rhythm_private.access_rate enable row level security;
alter table rhythm_private.access_audit enable row level security;
revoke all on all tables in schema rhythm_private from public, anon, authenticated;

create function rhythm_private.digest(p_input text) returns text
language sql immutable strict set search_path = '' as $$
  select encode(sha256(convert_to(p_input, 'UTF8')), 'hex');
$$;

create function rhythm_private.period_end(p_from timestamptz, p_kind text) returns timestamptz
language sql stable strict set search_path = '' as $$
  select ((p_from at time zone 'Asia/Irkutsk') + case p_kind when 'month' then interval '1 month' when 'year' then interval '1 year' end) at time zone 'Asia/Irkutsk';
$$;

create function rhythm_private.state_of(p_user rhythm_private.access_users, p_now timestamptz) returns text
language sql stable set search_path = '' as $$
  select case when p_user.blocked_at is not null then 'blocked' when p_user.kind is null then 'none'
    when p_user.expires_at <= p_now then 'expired' else 'active' end;
$$;

create function rhythm_private.can_write(p_user uuid) returns boolean
language sql volatile security definer set search_path = '' as $$
  select coalesce((select not policy.enforced or (access.kind is not null and access.blocked_at is null
    and (access.expires_at is null or access.expires_at > clock_timestamp()) and users.email_confirmed_at is not null)
    from rhythm_private.access_policy policy
    left join rhythm_private.access_users access on access.user_id = p_user
    left join auth.users users on users.id = p_user), false);
$$;

create function rhythm_private.valid_documents(p_terms text, p_privacy text, p_consent boolean) returns boolean
language sql stable set search_path = '' as $$
  select exists(select 1 from rhythm_private.access_policy policy
    join rhythm_private.documents terms on terms.kind = 'terms' and terms.version = policy.terms_version
    join rhythm_private.documents privacy on privacy.kind = 'privacy' and privacy.version = policy.privacy_version
    where p_terms = terms.version and p_privacy = privacy.version and (not privacy.requires_consent or p_consent is true));
$$;

create function rhythm_private.record_acceptance(p_user uuid, p_terms text, p_privacy text, p_consent boolean, p_now timestamptz)
returns void language sql set search_path = '' as $$
  insert into rhythm_private.acceptances(user_id, kind, version, accepted_at, consent)
    values (p_user, 'terms', p_terms, p_now, true), (p_user, 'privacy', p_privacy, p_now, p_consent is true)
    on conflict (user_id, kind, version) do nothing;
$$;

create function rhythm_private.check_signup() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  control rhythm_private.access_policy%rowtype;
  ticket rhythm_private.signup_tickets%rowtype;
  invitation rhythm_private.invites%rowtype;
  raw_ticket text := new.raw_user_meta_data->>'rhythm_ticket';
  moment timestamptz;
begin
  new.raw_user_meta_data := coalesce(new.raw_user_meta_data, '{}'::jsonb) - array['rhythm_ticket','invite_code','invitation_code'];
  -- The ticket is needed for every type of new account, even direct Auth API requests.
  select * into control from rhythm_private.access_policy for update;
  if not control.guard_signup then return new; end if;
  moment := clock_timestamp();
  if not control.enforced or control.registration_paused or raw_ticket is null or raw_ticket !~ '^[0-9a-f]{64}$' or coalesce(new.is_anonymous, false)
    or new.email is null or nullif(new.encrypted_password, '') is null or new.raw_app_meta_data->>'provider' is distinct from 'email' then
    raise exception 'Registration not available' using errcode = '42501';
  end if;
  if control.user_limit is not null and (select count(*) from auth.users) >= control.user_limit then
    raise exception 'Registration limit reached' using errcode = '42501';
  end if;
  select * into ticket from rhythm_private.signup_tickets where ticket_hash = rhythm_private.digest(raw_ticket)
    and expires_at > moment and email_hash = rhythm_private.digest(lower(btrim(new.email))) for update;
  if not found or not rhythm_private.valid_documents(ticket.terms_version, ticket.privacy_version, ticket.privacy_consent) then
    raise exception 'Registration not available' using errcode = '42501';
  end if;
  select * into invitation from rhythm_private.invites where id = ticket.invite_id for update;
  if not found or invitation.valid_until <= moment or invitation.revoked_at is not null or invitation.used_at is not null then
    raise exception 'Registration not available' using errcode = '42501';
  end if;
  insert into rhythm_private.access_users(user_id, kind, activated_at, expires_at)
    values (new.id, invitation.kind, moment, rhythm_private.period_end(moment, invitation.kind));
  perform rhythm_private.record_acceptance(new.id, ticket.terms_version, ticket.privacy_version, ticket.privacy_consent, moment);
  update rhythm_private.invites set used_by = new.id, used_at = moment where id = invitation.id;
  delete from rhythm_private.signup_tickets where invite_id = invitation.id;
  return new;
end;
$$;

create function rhythm_private.enable_access(p_owner uuid, p_permanent uuid[]) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  policy rhythm_private.access_policy%rowtype;
  target_count integer;
  moment timestamptz := clock_timestamp();
begin
  select * into policy from rhythm_private.access_policy for update;
  if p_owner is null or p_permanent is null or not coalesce(p_owner = any(p_permanent), false)
    or policy.enforced or (policy.owner_id is not null and policy.owner_id <> p_owner) then
    raise exception 'Invalid initial access configuration' using errcode = '22023';
  end if;
  select count(*) into target_count from auth.users where id = any(p_permanent) and email_confirmed_at is not null;
  if target_count = 0 or target_count <> cardinality(p_permanent) then
    raise exception 'Confirmed grandfathered accounts required' using errcode = '22023';
  end if;
  insert into rhythm_private.access_users as a (user_id, kind, activated_at, expires_at)
    select id, 'permanent', moment, null from unnest(p_permanent) x(id)
    on conflict (user_id) do update set kind = 'permanent', expires_at = null, blocked_at = null,
      activated_at = coalesce(a.activated_at, excluded.activated_at);
  update rhythm_private.access_policy set owner_id = p_owner, enforced = true, guard_signup = true, registration_paused = true;
  insert into rhythm_private.access_audit(actor_id, operation, details) values (p_owner, 'enable', jsonb_build_object('permanent_count', target_count));
  return target_count;
end;
$$;
create trigger rhythm_closed_registration before insert on auth.users
  for each row execute function rhythm_private.check_signup();

create function rhythm_private.check_training_write() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select enforced from rhythm_private.access_policy) and new.kind <> 'preferences'
    and (auth.uid() is distinct from new.user_id or not rhythm_private.can_write(new.user_id)) then
    raise exception 'Training access is read-only' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger rhythm_training_write_access before insert or update on public.rhythm_records
  for each row execute function rhythm_private.check_training_write();

alter table public.rhythm_notifications drop constraint rhythm_notifications_kind_check;
alter table public.rhythm_notifications add constraint rhythm_notifications_kind_check check (kind in ('morning','evening','access-7','access-1'));

create function public.rhythm_access_documents() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('open', policy.enforced and not policy.registration_paused
      and (policy.user_limit is null or (select count(*) from auth.users) < policy.user_limit) and terms.version is not null and privacy.version is not null,
    'terms', case when terms.version is not null then to_jsonb(terms) end,
    'privacy', case when privacy.version is not null then to_jsonb(privacy) end)
  from rhythm_private.access_policy policy
  left join rhythm_private.documents terms on terms.kind = 'terms' and terms.version = policy.terms_version
  left join rhythm_private.documents privacy on privacy.kind = 'privacy' and privacy.version = policy.privacy_version;
$$;

create function public.rhythm_access_status() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('enabled', policy.enforced, 'owner', coalesce(user_row.id = policy.owner_id, false) and user_row.email_confirmed_at is not null,
    'status', rhythm_private.state_of(access, now()), 'kind', access.kind, 'activated_at', access.activated_at,
    'expires_at', access.expires_at, 'server_at', now(), 'write', rhythm_private.can_write(auth.uid()),
    'terms_accepted', exists(select 1 from rhythm_private.acceptances a where a.user_id = auth.uid() and a.kind = 'terms' and a.version = policy.terms_version),
    'privacy_accepted', exists(select 1 from rhythm_private.acceptances a where a.user_id = auth.uid() and a.kind = 'privacy' and a.version = policy.privacy_version))
  from rhythm_private.access_policy policy
  left join rhythm_private.access_users access on access.user_id = auth.uid()
  left join auth.users user_row on user_row.id = auth.uid()
  where auth.uid() is not null;
$$;

create function public.rhythm_access_acknowledge(p_terms text, p_privacy text, p_accepted boolean, p_consent boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or p_accepted is not true or not rhythm_private.valid_documents(p_terms, p_privacy, p_consent) then
    raise exception 'Current documents must be accepted' using errcode = '22023';
  end if;
  perform rhythm_private.record_acceptance(auth.uid(), p_terms, p_privacy, p_consent, clock_timestamp());
end;
$$;

create function public.rhythm_access_throttle(p_action text, p_subject text, p_peer text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  moment timestamptz := clock_timestamp();
  key text;
  hit integer;
  allowed boolean := true;
  limits integer[];
  keys text[];
begin
  if p_subject is null or p_subject !~ '^[a-f0-9]{64}$' or p_peer is null or p_peer !~ '^[a-f0-9]{64}$' then return false; end if;
  case p_action
    when 'signup' then limits := array[90, 6, 16];
    when 'redeem' then limits := array[120, 8, 24];
    when 'password' then limits := array[40, 5, 12];
    when 'manage' then limits := array[1500, 400, 800];
    else return false;
  end case;
  keys := array[p_action || ':global', p_action || ':subject:' || p_subject, p_action || ':peer:' || p_peer];
  for i in 1..3 loop
    key := keys[i];
    insert into rhythm_private.access_rate as rate (bucket, attempts, reset_at) values (key, 1, moment + interval '15 minutes')
    on conflict (bucket) do update set
      attempts = case when rate.reset_at <= moment then 1 else least(100000, rate.attempts + 1) end,
      reset_at = case when rate.reset_at <= moment then excluded.reset_at else rate.reset_at end
    returning attempts into hit;
    allowed := allowed and hit <= limits[i];
    if not allowed then exit; end if;
  end loop;
  if allowed and random() < 0.02 then
    delete from rhythm_private.access_rate where reset_at < moment - interval '1 hour';
  end if;
  return allowed;
end;
$$;

create function public.rhythm_access_prepare(p_email text, p_code_hash text, p_ticket_hash text, p_terms text, p_privacy text,
  p_accepted boolean, p_consent boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  moment timestamptz := clock_timestamp();
  invitation uuid;
begin
  if p_accepted is not true or p_email is null or length(p_email) > 254 or not rhythm_private.valid_documents(p_terms, p_privacy, p_consent)
    or not exists(select 1 from rhythm_private.access_policy where enforced and not registration_paused and (user_limit is null or user_limit > (select count(*) from auth.users)))
    then return false; end if;
  select id into invitation from rhythm_private.invites where code_hash = p_code_hash
    and revoked_at is null and used_at is null and valid_until > moment;
  if not found then return false; end if;
  delete from rhythm_private.signup_tickets where expires_at <= moment;
  insert into rhythm_private.signup_tickets values (p_ticket_hash, rhythm_private.digest(lower(btrim(p_email))), invitation,
    p_terms, p_privacy, p_consent is true, moment + interval '3 minutes');
  return true;
end;
$$;

create function public.rhythm_access_redeem(p_user uuid, p_code_hash text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  moment timestamptz;
  invitation rhythm_private.invites%rowtype;
  previous rhythm_private.access_users%rowtype;
begin
  if not exists(select 1 from auth.users where id = p_user and email_confirmed_at is not null) then return false; end if;
  perform 1 from rhythm_private.access_policy where enforced for update;
  if not found then return false; end if;
  select * into invitation from rhythm_private.invites where code_hash = p_code_hash for update;
  if not found then return false; end if;
  select * into previous from rhythm_private.access_users where user_id = p_user for update;
  moment := clock_timestamp();
  if invitation.valid_until <= moment or invitation.revoked_at is not null or invitation.used_at is not null
    or previous.blocked_at is not null or previous.kind = 'permanent' then return false; end if;
  insert into rhythm_private.access_users as access (user_id, kind, activated_at, expires_at)
    values (p_user, invitation.kind, moment, rhythm_private.period_end(greatest(moment, previous.expires_at), invitation.kind))
    on conflict (user_id) do update set kind = excluded.kind,
      activated_at = case when access.expires_at > moment then access.activated_at else excluded.activated_at end,
      expires_at = excluded.expires_at;
  update rhythm_private.invites set used_by = p_user, used_at = moment where id = invitation.id;
  delete from rhythm_private.signup_tickets where invite_id = invitation.id;
  return true;
end;
$$;

create function public.rhythm_admin_owner(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from rhythm_private.access_policy policy join auth.users users on users.id = policy.owner_id
    where policy.enforced and users.id = p_user and users.email_confirmed_at is not null and rhythm_private.can_write(p_user));
$$;

create function public.rhythm_admin_open(p_user uuid, p_session text, p_ticket_hash text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if not public.rhythm_admin_owner(p_user) or p_session is null or p_session !~ '^[a-f0-9]{64}$' then return false; end if;
  delete from rhythm_private.admin_tickets where owner_id = p_user and expires_at <= clock_timestamp();
  insert into rhythm_private.admin_tickets values (p_ticket_hash, p_user, p_session, clock_timestamp() + interval '5 minutes')
    on conflict (owner_id, auth_session) do update set ticket_hash = excluded.ticket_hash, expires_at = excluded.expires_at;
  insert into rhythm_private.access_audit(actor_id, operation) values (p_user, 'open');
  return true;
end;
$$;

create function public.rhythm_admin_command(p_user uuid, p_session text, p_ticket_hash text, p_action text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  moment timestamptz := clock_timestamp();
  target uuid;
  control rhythm_private.access_policy%rowtype;
  previous rhythm_private.access_users%rowtype;
  kind text;
  duration integer;
  terms jsonb;
  privacy jsonb;
  details jsonb := '{}';
begin
  if not public.rhythm_admin_owner(p_user) or not exists(select 1 from rhythm_private.admin_tickets
    where ticket_hash = p_ticket_hash and auth_session = p_session and owner_id = p_user and expires_at > moment) then
    raise exception 'Administrator authentication required' using errcode = '42501';
  end if;
  if p_action = 'close' then
    delete from rhythm_private.admin_tickets where ticket_hash = p_ticket_hash;
    return '{}'::jsonb;
  end if;
  if p_action = 'overview' then
    return jsonb_build_object(
      'registration_paused', policy.registration_paused, 'user_limit', policy.user_limit, 'documents', public.rhythm_access_documents(),
      'counts', (select jsonb_build_object('total', count(*), 'active', count(*) filter(where u.email_confirmed_at is not null and rhythm_private.state_of(a, moment) = 'active'),
        'expired', count(*) filter(where rhythm_private.state_of(a, moment) = 'expired'), 'blocked', count(*) filter(where rhythm_private.state_of(a, moment) = 'blocked'))
        from auth.users u left join rhythm_private.access_users a on a.user_id = u.id),
      'users', coalesce((select jsonb_agg(rows) from (select u.id, u.email, u.created_at, a.kind, a.activated_at, a.expires_at,
        rhythm_private.state_of(a, moment) as status, u.email_confirmed_at is not null as confirmed
        from auth.users u left join rhythm_private.access_users a on a.user_id = u.id
        order by u.created_at desc, u.id limit 100 offset greatest(0, least(1000000, coalesce((p_data->>'user_offset')::integer, 0)))) rows), '[]'),
      'invites', coalesce((select jsonb_agg(rows) from (select id, suffix, i.kind, created_at, valid_until, used_at, revoked_at, comment,
        case when used_at is not null then 'used' when revoked_at is not null then 'revoked' when valid_until <= moment then 'expired' else 'active' end as status
        from rhythm_private.invites i order by created_at desc, id limit 100 offset greatest(0, least(1000000, coalesce((p_data->>'invite_offset')::integer, 0)))) rows), '[]'),
      'audit', coalesce((select jsonb_agg(rows) from (select operation, target_id, happened_at, a.details from rhythm_private.access_audit a order by id desc limit 50) rows), '[]')
    ) from rhythm_private.access_policy policy;
  end if;

  select * into control from rhythm_private.access_policy for update;
  moment := clock_timestamp();
  if not exists(select 1 from rhythm_private.admin_tickets where ticket_hash = p_ticket_hash and owner_id = p_user
    and auth_session = p_session and expires_at > moment) then raise exception 'Administrator authentication required' using errcode = '42501'; end if;
  case p_action
    when 'invite' then
      kind := p_data->>'kind';
      duration := (p_data->>'days')::integer;
      if kind not in ('month','year') or duration not between 1 and 365 then raise exception 'Invalid invitation settings' using errcode = '22023'; end if;
      insert into rhythm_private.invites(code_hash, suffix, kind, created_at, valid_until, comment)
        values (p_data->>'hash', p_data->>'suffix', kind, moment, moment + make_interval(days => duration), coalesce(p_data->>'comment', '')) returning id into target;
      details := jsonb_build_object('kind', kind, 'days', duration);
    when 'revoke' then
      target := (p_data->>'id')::uuid;
      update rhythm_private.invites set revoked_at = moment where id = target and used_at is null and revoked_at is null;
      if not found then raise exception 'Invitation unavailable' using errcode = '22023'; end if;
      delete from rhythm_private.signup_tickets where invite_id = target;
    when 'grant' then
      target := (p_data->>'id')::uuid;
      kind := p_data->>'kind';
      if kind not in ('month','year','permanent') or not exists(select 1 from auth.users where id = target) or
        (target = control.owner_id and kind <> 'permanent') then raise exception 'Invalid user or access type' using errcode = '22023'; end if;
      select * into previous from rhythm_private.access_users where user_id = target for update;
      insert into rhythm_private.access_users as a(user_id, kind, activated_at, expires_at)
        values (target, kind, moment, rhythm_private.period_end(greatest(previous.expires_at, moment), kind))
        on conflict (user_id) do update set kind = excluded.kind,
          activated_at = case when a.expires_at > moment or a.kind = 'permanent' and excluded.kind = 'permanent' then a.activated_at else moment end,
          expires_at = excluded.expires_at;
      details := jsonb_build_object('kind', kind);
    when 'block' then
      target := (p_data->>'id')::uuid;
      if target = control.owner_id or not exists(select 1 from auth.users where id = target) or jsonb_typeof(p_data->'blocked') is distinct from 'boolean' then
        raise exception 'Invalid block request' using errcode = '22023'; end if;
      insert into rhythm_private.access_users (user_id, blocked_at) values (target, case when (p_data->>'blocked')::boolean then moment end)
        on conflict (user_id) do update set blocked_at = excluded.blocked_at;
      details := jsonb_build_object('blocked', (p_data->>'blocked')::boolean);
    when 'policy' then
      if jsonb_typeof(p_data->'paused') is distinct from 'boolean' then raise exception 'Invalid registration policy' using errcode = '22023'; end if;
      if not (p_data->>'paused')::boolean and (control.terms_version is null or control.privacy_version is null) then
        raise exception 'Publish approved documents before enabling registration' using errcode = '22023';
      end if;
      update rhythm_private.access_policy set registration_paused = (p_data->>'paused')::boolean, user_limit = (p_data->>'user_limit')::integer;
      details := jsonb_build_object('paused', (p_data->>'paused')::boolean, 'user_limit', (p_data->>'user_limit')::integer);
    when 'documents' then
      if p_data->'approved' is distinct from 'true'::jsonb then raise exception 'Approval required' using errcode = '22023'; end if;
      terms := p_data->'terms'; privacy := p_data->'privacy';
      insert into rhythm_private.documents values
        ('terms', terms->>'version', btrim(terms->>'body'), false, moment),
        ('privacy', privacy->>'version', btrim(privacy->>'body'), coalesce((privacy->>'requires_consent')::boolean, false), moment)
        on conflict on constraint documents_pkey do nothing;
      if not exists (select 1 from rhythm_private.documents d where d.kind = 'terms' and d.version = terms->>'version' and d.body = btrim(terms->>'body'))
        or not exists (select 1 from rhythm_private.documents d where d.kind = 'privacy' and d.version = privacy->>'version' and d.body = btrim(privacy->>'body')
          and d.requires_consent = coalesce((privacy->>'requires_consent')::boolean, false)) then
        raise exception 'Published versions are immutable' using errcode = '22023';
      end if;
      update rhythm_private.access_policy set terms_version = terms->>'version', privacy_version = privacy->>'version';
      details := jsonb_build_object('terms', terms->>'version', 'privacy', privacy->>'version');
    else raise exception 'Unknown operation' using errcode = '22023';
  end case;
  insert into rhythm_private.access_audit(actor_id, operation, target_id, details) values (p_user, p_action, target, details);
  return jsonb_build_object('id', target);
end;
$$;

create function public.rhythm_access_push(p_users uuid[]) returns table(user_id uuid, enabled boolean, status text, expires_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select id, policy.enforced, rhythm_private.state_of(a, now()), a.expires_at
  from unnest(p_users) u(id) cross join rhythm_private.access_policy policy left join rhythm_private.access_users a on a.user_id = id;
$$;

revoke execute on all functions in schema rhythm_private from public, anon, authenticated;
revoke all on function public.rhythm_access_status(), public.rhythm_access_acknowledge(text,text,boolean,boolean), public.rhythm_access_documents(),
  public.rhythm_access_throttle(text,text,text), public.rhythm_access_prepare(text,text,text,text,text,boolean,boolean), public.rhythm_access_redeem(uuid,text),
  public.rhythm_admin_owner(uuid), public.rhythm_admin_open(uuid,text,text), public.rhythm_admin_command(uuid,text,text,text,jsonb),
  public.rhythm_access_push(uuid[]) from public, anon, authenticated;
grant execute on function public.rhythm_access_documents() to anon, authenticated;
grant execute on function public.rhythm_access_status(), public.rhythm_access_acknowledge(text,text,boolean,boolean) to authenticated;
grant execute on function public.rhythm_access_throttle(text,text,text), public.rhythm_access_prepare(text,text,text,text,text,boolean,boolean),
  public.rhythm_access_redeem(uuid,text), public.rhythm_admin_owner(uuid), public.rhythm_admin_open(uuid,text,text),
  public.rhythm_admin_command(uuid,text,text,text,jsonb), public.rhythm_access_push(uuid[]) to service_role;

commit;
