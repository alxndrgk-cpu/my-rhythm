begin;

alter table rhythm_private.documents
  add column operator_name text,
  add column contact_email text,
  add column effective_on date;

create table rhythm_private.legal_drafts (
  singleton boolean primary key default true check (singleton),
  revision bigint not null default 0,
  payload jsonb not null default '{}',
  updated_at timestamptz
);
insert into rhythm_private.legal_drafts default values;
alter table rhythm_private.legal_drafts enable row level security;
revoke all on rhythm_private.legal_drafts from public, anon, authenticated, service_role;

alter function public.rhythm_admin_command(uuid,text,text,text,jsonb) set schema rhythm_private;
revoke all on function rhythm_private.rhythm_admin_command(uuid,text,text,text,jsonb) from public, anon, authenticated, service_role;

create function public.rhythm_admin_command(p_user uuid, p_session text, p_ticket_hash text, p_action text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  draft rhythm_private.legal_drafts%rowtype;
  body jsonb;
  document jsonb;
  document_kind text;
  version_name text;
  document_text text;
  effective_date date;
  publisher text;
  mailbox text;
  consent boolean;
  moment timestamptz;
  overview jsonb;
begin
  if p_action = 'overview' then
    overview := rhythm_private.rhythm_admin_command(p_user,p_session,p_ticket_hash,p_action,p_data);
    select * into strict draft from rhythm_private.legal_drafts;
    return overview || jsonb_build_object('drafts', jsonb_build_object('revision', draft.revision, 'payload', draft.payload, 'updated_at', draft.updated_at));
  end if;
  if p_action not in ('save_drafts','documents') then
    return rhythm_private.rhythm_admin_command(p_user,p_session,p_ticket_hash,p_action,p_data);
  end if;

  -- Take locks in the same order as other administration commands.
  perform 1 from rhythm_private.access_policy for update;
  moment := clock_timestamp();
  if not public.rhythm_admin_owner(p_user) or not exists(select 1 from rhythm_private.admin_tickets
    where owner_id = p_user and auth_session = p_session and ticket_hash = p_ticket_hash and expires_at > moment) then
    raise exception 'Administrator authentication required' using errcode = '42501';
  end if;
  select * into strict draft from rhythm_private.legal_drafts for update;
  if (p_data->>'expected_revision')::bigint is distinct from draft.revision then
    raise exception 'Draft changed' using errcode = '40001';
  end if;

  if p_action = 'save_drafts' then
    body := p_data->'draft';
    if jsonb_typeof(body) is distinct from 'object' or jsonb_typeof(body->'operator_name') is distinct from 'string'
      or jsonb_typeof(body->'contact_email') is distinct from 'string' or length(body->>'operator_name') > 240
      or length(body->>'contact_email') > 254 then
      raise exception 'Incorrect operator fields' using errcode = '22023';
    end if;
    foreach document_kind in array array['terms','privacy'] loop
      document := body->document_kind;
      if jsonb_typeof(document) is distinct from 'object' or jsonb_typeof(document->'version') is distinct from 'string'
        or jsonb_typeof(document->'body') is distinct from 'string' or jsonb_typeof(document->'effective_on') is distinct from 'string'
        or length(document->>'version') > 32 or length(document->>'body') > 30000 or length(document->>'effective_on') > 10 then
        raise exception 'Incorrect draft contents' using errcode = '22023';
      end if;
    end loop;
    if jsonb_typeof(body->'privacy'->'requires_consent') is distinct from 'boolean' or pg_column_size(body) > 200000 then
      raise exception 'Incorrect draft contents' using errcode = '22023';
    end if;
    update rhythm_private.legal_drafts set payload = body, revision = revision + 1, updated_at = moment;
    insert into rhythm_private.access_audit(actor_id,operation) values (p_user,'save_drafts');
    return '{}'::jsonb;
  end if;

  if p_data->'approved' is distinct from 'true'::jsonb then
    raise exception 'Approval required' using errcode = '22023';
  end if;
  body := draft.payload;
  publisher := btrim(body->>'operator_name');
  mailbox := lower(btrim(body->>'contact_email'));
  if publisher is null or length(publisher) not between 3 and 240 or publisher !~ '[[:alpha:]]'
    or publisher ~* '(будет заполнено|заполнить|укажите|\[\[|^\[|^ФИО$|^TBD$|^N/A$)'
    or mailbox is null or length(mailbox) > 254
    or mailbox !~ '^[^[:space:]@<>]+@[^[:space:]@<>]+\.[^[:space:]@<>]+$'
    or mailbox ~* '(@example\.(com|org|net)$|\.(invalid|test|example|localhost)$)' then
    raise exception 'Valid operator name and contact required' using errcode = '22023';
  end if;

  foreach document_kind in array array['terms','privacy'] loop
    document := body->document_kind;
    version_name := document->>'version';
    document_text := btrim(document->>'body');
    if version_name is null or version_name !~ '^[a-zA-Z0-9._-]{1,32}$' or document_text is null or length(document_text) not between 1 and 30000
      or document_text ~* '(\[\[|будет заполнено владельцем)' or not coalesce(document->>'effective_on' ~ '^\d{4}-\d{2}-\d{2}$',false) then
      raise exception 'Complete and resolve draft fields before publishing' using errcode = '22023';
    end if;
    effective_date := (document->>'effective_on')::date;
    if effective_date > (moment at time zone 'Asia/Irkutsk')::date then
      raise exception 'Effective date has not arrived' using errcode = '22023';
    end if;
    consent := document_kind = 'privacy' and coalesce((document->>'requires_consent')::boolean,false);
    insert into rhythm_private.documents(kind,version,body,requires_consent,published_at,operator_name,contact_email,effective_on)
      values(document_kind,version_name,document_text,consent,moment,publisher,mailbox,effective_date)
      on conflict on constraint documents_pkey do nothing;
    if not exists(select 1 from rhythm_private.documents d where d.kind = document_kind and d.version = version_name
      and d.body = document_text and d.requires_consent = consent and d.operator_name = publisher
      and d.contact_email = mailbox and d.effective_on = effective_date) then
      raise exception 'Published versions are immutable' using errcode = '22023';
    end if;
  end loop;
  update rhythm_private.access_policy set terms_version = body->'terms'->>'version', privacy_version = body->'privacy'->>'version';
  insert into rhythm_private.access_audit(actor_id,operation,details)
    values(p_user,'documents',jsonb_build_object('terms',body->'terms'->>'version','privacy',body->'privacy'->>'version'));
  return '{}'::jsonb;
end;
$$;

revoke all on function public.rhythm_admin_command(uuid,text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.rhythm_admin_command(uuid,text,text,text,jsonb) to service_role;

commit;
