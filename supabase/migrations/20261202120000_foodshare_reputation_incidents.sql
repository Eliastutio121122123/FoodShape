-- FoodShare trust workflows. Additive; review and apply in Supabase manually.
begin;

alter table public.reputations
  alter column target_user_id drop not null,
  add column if not exists target_entity_type text not null default 'profile',
  add column if not exists target_organization_id uuid references public.organizations(id) on delete cascade,
  add column if not exists criteria jsonb not null default '{}'::jsonb,
  add column if not exists submission_key text,
  add column if not exists moderation_status text not null default 'published',
  add column if not exists moderated_by uuid references public.profiles(id),
  add column if not exists moderation_reason text,
  add column if not exists moderated_at timestamptz;
alter table public.reputations drop constraint if exists reputations_target_entity_type_check;
alter table public.reputations add constraint reputations_target_entity_type_check
  check (target_entity_type in ('profile','organization'));
alter table public.reputations drop constraint if exists reputations_moderation_status_check;
alter table public.reputations add constraint reputations_moderation_status_check
  check (moderation_status in ('published','hidden'));
alter table public.reputations drop constraint if exists reputations_target_check;
alter table public.reputations add constraint reputations_target_check check (
  (target_entity_type='profile' and target_user_id is not null and target_organization_id is null)
  or (target_entity_type='organization' and target_organization_id is not null and target_user_id is null)
);
create unique index if not exists reputations_delivery_submission_unique
  on public.reputations(delivery_id, reviewer_id, submission_key)
  where delivery_id is not null and submission_key is not null;
create index if not exists reputations_target_profile_idx on public.reputations(target_user_id, created_at desc) where moderation_status='published';
create index if not exists reputations_target_org_idx on public.reputations(target_organization_id, created_at desc) where moderation_status='published';

alter table public.incidents
  add column if not exists category text not null default 'other',
  add column if not exists context_type text not null default 'delivery',
  add column if not exists context_id uuid,
  add column if not exists reported_profile_id uuid references public.profiles(id),
  add column if not exists reported_organization_id uuid references public.organizations(id),
  add column if not exists evidence_path text,
  add column if not exists assigned_admin_id uuid references public.profiles(id),
  add column if not exists internal_notes text,
  add column if not exists decision text,
  add column if not exists resolution_summary text,
  add column if not exists updated_at timestamptz not null default now(),
  add column if not exists resolved_at timestamptz;
alter table public.incidents drop constraint if exists incidents_status_check;
alter table public.incidents add constraint incidents_status_check
  check (status in ('open','submitted','in_review','waiting_for_info','resolved','dismissed'));
alter table public.incidents drop constraint if exists incidents_category_check;
alter table public.incidents add constraint incidents_category_check
  check (category in ('delivery','food_safety','harassment','fraud','abuse','profile','other'));
alter table public.incidents drop constraint if exists incidents_context_type_check;
alter table public.incidents add constraint incidents_context_type_check
  check (context_type in ('delivery','request','donation','conversation','profile','organization','reputation','general'));
update public.incidents set status='submitted' where status='open';
create index if not exists incidents_status_created_idx on public.incidents(status, created_at desc);
create index if not exists incidents_category_created_idx on public.incidents(category, created_at desc);
create index if not exists incidents_reporter_created_idx on public.incidents(reporter_id, created_at desc);

create table if not exists public.incident_events (
  id uuid primary key default gen_random_uuid(), incident_id uuid not null references public.incidents(id) on delete cascade,
  actor_id uuid not null references public.profiles(id), event_type text not null,
  from_status text, to_status text, public_message text, internal_note text,
  created_at timestamptz not null default now()
);
alter table public.incident_events enable row level security;
revoke all on public.incident_events from anon, authenticated;
create index if not exists incident_events_case_idx on public.incident_events(incident_id, created_at);
create table if not exists public.account_moderation_audit (
  id uuid primary key default gen_random_uuid(), target_type text not null check(target_type in ('profile','organization')),
  target_id uuid not null, actor_id uuid not null references public.profiles(id), banned boolean not null,
  reason text not null, incident_id uuid references public.incidents(id), created_at timestamptz not null default now()
);
alter table public.account_moderation_audit enable row level security;
revoke all on public.account_moderation_audit from anon;
grant select on public.account_moderation_audit to authenticated;
drop policy if exists account_moderation_audit_admin_read on public.account_moderation_audit;
create policy account_moderation_audit_admin_read on public.account_moderation_audit for select to authenticated using(public.is_foodshare_admin());
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('foodshare-incident-evidence','foodshare-incident-evidence',false,10485760,array['image/jpeg','image/png','image/webp','application/pdf'])
on conflict (id) do update set public=false,file_size_limit=10485760,allowed_mime_types=excluded.allowed_mime_types;
drop policy if exists foodshare_incident_evidence_upload on storage.objects;
create policy foodshare_incident_evidence_upload on storage.objects for insert to authenticated
  with check(bucket_id='foodshare-incident-evidence' and (storage.foldername(name))[1]=auth.uid()::text);
drop policy if exists foodshare_incident_evidence_read on storage.objects;
create policy foodshare_incident_evidence_read on storage.objects for select to authenticated using(
  bucket_id='foodshare-incident-evidence' and (public.is_foodshare_admin() or exists(select 1 from public.incidents i where i.reporter_id=auth.uid() and i.evidence_path=name))
);

insert into public.platform_settings(key,value) values ('reputation.evaluation_window_days','14'::jsonb)
on conflict (key) do nothing;

create or replace function public.admin_get_reputation_evaluation_window() returns integer
language plpgsql stable security definer set search_path=public as $$
begin
  if not public.is_foodshare_admin() then raise exception 'Solo administración puede consultar esta configuración.'; end if;
  return coalesce((select (value#>>'{}')::integer from public.platform_settings where key='reputation.evaluation_window_days'),14);
end $$;
create or replace function public.admin_set_reputation_evaluation_window(p_days integer) returns void
language plpgsql security definer set search_path=public as $$
begin
  if not public.is_foodshare_admin() then raise exception 'Solo administración puede cambiar esta configuración.'; end if;
  if p_days not between 1 and 90 then raise exception 'El plazo debe estar entre 1 y 90 días.'; end if;
  insert into public.platform_settings(key,value,updated_at) values('reputation.evaluation_window_days',to_jsonb(p_days),now())
    on conflict(key) do update set value=excluded.value,updated_at=now();
end $$;

drop policy if exists reputations_read on public.reputations;
drop policy if exists reputations_insert on public.reputations;
drop policy if exists incidents_own_admin on public.incidents;
create policy reputations_read on public.reputations for select to authenticated
  using (public.is_foodshare_admin() or reviewer_id=auth.uid());
create policy incidents_own_admin on public.incidents for select to authenticated
  using (reporter_id=auth.uid() or public.is_foodshare_admin());
revoke insert, update, delete on public.reputations, public.incidents from authenticated;

create or replace function public.submit_foodshare_reputation(
  p_delivery_id uuid, p_target_type text, p_target_id uuid, p_score smallint,
  p_criteria jsonb default '{}'::jsonb, p_comment text default null
) returns uuid language plpgsql security definer set search_path=public,private as $$
declare v_req public.donation_requests%rowtype; v_delivery public.deliveries%rowtype;
  v_donor uuid; v_beneficiary uuid; v_reviewer_org uuid; v_other_party boolean := false;
  v_reputation_id uuid; v_days int;
begin
  if auth.uid() is null then raise exception 'Debes iniciar sesión.'; end if;
  if not exists(select 1 from public.profiles where id=auth.uid() and status='active') then raise exception 'Tu cuenta no está activa para evaluar.'; end if;
  if p_score not between 1 and 5 or p_target_type not in ('profile','organization') then raise exception 'Evaluación inválida.'; end if;
  if jsonb_typeof(coalesce(p_criteria,'{}'::jsonb))<>'object' or exists(select 1 from jsonb_each_text(coalesce(p_criteria,'{}'::jsonb)) c where c.key not in ('comunicacion','cumplimiento','trato') or c.value !~ '^[1-5]$') then raise exception 'Los criterios deben ser valores de 1 a 5.'; end if;
  select * into v_delivery from public.deliveries where id=p_delivery_id;
  if not found or v_delivery.status <> 'delivered' or v_delivery.received_confirmed_at is null then
    raise exception 'La evaluación solo está disponible después de confirmar la recepción.';
  end if;
  if now() > v_delivery.received_confirmed_at + make_interval(days => coalesce((select (value#>>'{}')::int from public.platform_settings where key='reputation.evaluation_window_days'),14)) then
    raise exception 'El plazo de evaluación ha vencido.';
  end if;
  select * into v_req from public.donation_requests r where r.id=v_delivery.request_id;
  select d.donor_organization_id into v_donor from public.donations d where d.id=v_req.donation_id;
  v_beneficiary := v_req.beneficiary_organization_id;
  select id into v_reviewer_org from public.organizations where owner_id=auth.uid();
  if v_delivery.volunteer_id=auth.uid() then
    v_other_party := (p_target_type='organization' and p_target_id in (v_donor,v_beneficiary))
      or (p_target_type='profile' and p_target_id in ((select owner_id from public.organizations where id=v_donor),(select owner_id from public.organizations where id=v_beneficiary)));
  elsif auth.uid() in ((select owner_id from public.organizations where id=v_donor),(select owner_id from public.organizations where id=v_beneficiary)) then
    v_other_party := (p_target_type='profile' and p_target_id=v_delivery.volunteer_id)
      or (p_target_type='organization' and p_target_id in (v_donor,v_beneficiary) and p_target_id<>v_reviewer_org);
  end if;
  if not v_other_party then raise exception 'Solo puedes evaluar a otra persona u organización que participó en esta entrega.'; end if;
  if (p_target_type='profile' and p_target_id=auth.uid()) then raise exception 'No puedes evaluarte a ti mismo.'; end if;
  if exists(select 1 from public.reputations e where e.delivery_id=p_delivery_id and e.reviewer_id=auth.uid() and e.target_entity_type=p_target_type and coalesce(e.target_user_id,e.target_organization_id)=p_target_id) then raise exception 'Ya enviaste una evaluación para esta relación y entrega.'; end if;
  insert into public.reputations(reviewer_id,target_user_id,target_organization_id,target_entity_type,delivery_id,score,submission_key,criteria,comment)
  values(auth.uid(),case when p_target_type='profile' then p_target_id end,case when p_target_type='organization' then p_target_id end,p_target_type,p_delivery_id,p_score,p_target_type||':'||p_target_id::text,
    case when jsonb_typeof(p_criteria)='object' then p_criteria else '{}'::jsonb end,nullif(left(trim(coalesce(p_comment,'')),1500),'')) returning id into v_reputation_id;
  return v_reputation_id;
end $$;

create or replace function public.get_foodshare_reputation_summary(p_target_type text,p_target_id uuid)
returns jsonb language sql stable security definer set search_path=public as $$
  select jsonb_build_object('average',round(avg(score)::numeric,2),'count',count(*),
    'criteria',coalesce((select jsonb_object_agg(k,stats) from (select e.key k,jsonb_build_object('average',round(avg(e.value::numeric),2),'count',count(*)) stats from public.reputations r2 cross join lateral jsonb_each_text(r2.criteria) e where r2.moderation_status='published' and r2.target_entity_type=p_target_type and coalesce(r2.target_user_id,r2.target_organization_id)=p_target_id group by e.key) c), '{}'::jsonb),
    'reviews',coalesce(jsonb_agg(jsonb_build_object('id',r.id,'score',r.score,'criteria',r.criteria,'comment',r.comment) order by r.created_at desc) filter(where r.id is not null),'[]'::jsonb))
  from public.reputations r where r.moderation_status='published' and r.target_entity_type=p_target_type and coalesce(r.target_user_id,r.target_organization_id)=p_target_id
$$;

create or replace function public.get_foodshare_reputation_tasks() returns setof jsonb
language sql stable security definer set search_path=public as $$
  select jsonb_build_object('delivery_id',d.id,'target_type',x.target_type,'target_id',x.target_id,'target_name',x.target_name,'food_name',n.food_name,'confirmed_at',d.received_confirmed_at)
  from public.deliveries d join public.donation_requests r on r.id=d.request_id join public.donations n on n.id=r.donation_id
  join public.organizations donor on donor.id=n.donor_organization_id join public.organizations beneficiary on beneficiary.id=r.beneficiary_organization_id
  cross join lateral (values
    ('organization'::text,donor.id,donor.name,donor.owner_id),('organization'::text,beneficiary.id,beneficiary.name,beneficiary.owner_id),
    ('profile'::text,d.volunteer_id,coalesce((select full_name from public.profiles where id=d.volunteer_id),''),d.volunteer_id)
  ) x(target_type,target_id,target_name,target_user)
  where d.status='delivered' and d.received_confirmed_at is not null
    and d.received_confirmed_at + make_interval(days=>coalesce((select (value#>>'{}')::int from public.platform_settings where key='reputation.evaluation_window_days'),14)) >= now()
    and x.target_id is not null and x.target_user<>auth.uid() and (d.volunteer_id=auth.uid() or donor.owner_id=auth.uid() or beneficiary.owner_id=auth.uid())
    and not exists(select 1 from public.reputations e where e.delivery_id=d.id and e.reviewer_id=auth.uid() and e.target_entity_type=x.target_type and coalesce(e.target_user_id,e.target_organization_id)=x.target_id)
$$;

create or replace function public.notify_foodshare_reputation_received() returns trigger
language plpgsql security definer set search_path=public,private as $$
declare v_owner uuid; v_target_name text;
begin
  if new.target_entity_type='organization' then select owner_id,name into v_owner,v_target_name from public.organizations where id=new.target_organization_id;
  else select id,full_name into v_owner,v_target_name from public.profiles where id=new.target_user_id; end if;
  if v_owner is not null and v_owner<>new.reviewer_id then
    insert into public.notifications(user_id,title,message) values(v_owner,'Recibiste una nueva evaluación','Una persona que colaboró contigo dejó una evaluación. Consulta tu reputación en FoodShare.');
    perform private.queue_foodshare_email('reputation-received:'||new.id::text,v_owner,'reputation_received','Recibiste una nueva evaluación','Una persona que colaboró contigo dejó una evaluación en FoodShare.',jsonb_build_object('reputation_id',new.id));
  end if;
  return new;
end $$;
drop trigger if exists reputation_received_notice on public.reputations;
create trigger reputation_received_notice after insert on public.reputations for each row execute function public.notify_foodshare_reputation_received();

create or replace function public.notify_foodshare_rating_pending() returns trigger
language plpgsql security definer set search_path=public,private as $$
declare v_donor_owner uuid; v_beneficiary_owner uuid; v_volunteer uuid; v_days int; v_recipient uuid;
begin
  if old.received_confirmed_at is not null or new.received_confirmed_at is null then return new; end if;
  select donor.owner_id,beneficiary.owner_id into v_donor_owner,v_beneficiary_owner
    from public.donation_requests r join public.donations n on n.id=r.donation_id join public.organizations donor on donor.id=n.donor_organization_id join public.organizations beneficiary on beneficiary.id=r.beneficiary_organization_id
    where r.id=new.request_id;
  select coalesce((select (value#>>'{}')::int from public.platform_settings where key='reputation.evaluation_window_days'),14) into v_days;
  v_volunteer := new.volunteer_id;
  foreach v_recipient in array array[v_donor_owner,v_beneficiary_owner,v_volunteer] loop
    if v_recipient is not null then
      insert into public.notifications(user_id,title,message) values(v_recipient,'Evalúa una entrega reciente','Tienes hasta '||v_days::text||' días para compartir tu experiencia en FoodShare.');
      perform private.queue_foodshare_email('reputation-pending:'||new.id::text||':'||v_recipient::text,v_recipient,'reputation_pending','Cuéntanos cómo fue tu entrega','Tienes hasta '||v_days::text||' días para compartir tu experiencia en FoodShare.',jsonb_build_object('delivery_id',new.id));
    end if;
  end loop;
  return new;
end $$;
drop trigger if exists delivery_reputation_pending_notice on public.deliveries;
create trigger delivery_reputation_pending_notice after update of received_confirmed_at on public.deliveries for each row execute function public.notify_foodshare_rating_pending();

create or replace function public.submit_foodshare_incident(
  p_category text,p_context_type text,p_context_id uuid,p_description text,
  p_reported_profile_id uuid default null,p_reported_organization_id uuid default null,p_evidence_path text default null
) returns uuid language plpgsql security definer set search_path=public as $$
declare v_authorized boolean := false; v_target_valid boolean; v_id uuid; v_admin_id uuid;
begin
  if auth.uid() is null then raise exception 'Debes iniciar sesión.'; end if;
  if not exists(select 1 from public.profiles where id=auth.uid() and status='active') then raise exception 'Tu cuenta no está activa para enviar reportes.'; end if;
  if length(trim(coalesce(p_description,'')))<10 then raise exception 'Describe lo ocurrido (mínimo 10 caracteres).'; end if;
  if p_category not in ('delivery','food_safety','harassment','fraud','abuse','profile','other') or p_context_type not in ('delivery','request','donation','conversation','profile','organization','reputation','general') then raise exception 'Categoría o contexto inválido.'; end if;
  if p_reported_profile_id=auth.uid() then raise exception 'No puedes reportarte a ti mismo.'; end if;
  if p_reported_organization_id is not null and exists(select 1 from public.organizations where id=p_reported_organization_id and owner_id=auth.uid()) then raise exception 'No puedes reportar tu propia organización.'; end if;
  if p_reported_profile_id is not null and not exists(select 1 from public.profiles where id=p_reported_profile_id) then raise exception 'El perfil reportado no existe.'; end if;
  if p_reported_organization_id is not null and not exists(select 1 from public.organizations where id=p_reported_organization_id) then raise exception 'La organización reportada no existe.'; end if;
  if p_context_type='delivery' then
    select exists(select 1 from public.deliveries d join public.donation_requests r on r.id=d.request_id join public.donations n on n.id=r.donation_id
      where d.id=p_context_id and (d.volunteer_id=auth.uid() or exists(select 1 from public.organizations o where o.id in (r.beneficiary_organization_id,n.donor_organization_id) and o.owner_id=auth.uid()))) into v_authorized;
  elsif p_context_type='request' then
    select exists(select 1 from public.donation_requests r join public.donations d on d.id=r.donation_id where r.id=p_context_id and (exists(select 1 from public.organizations o where o.id=r.beneficiary_organization_id and o.owner_id=auth.uid()) or exists(select 1 from public.organizations o where o.id=d.donor_organization_id and o.owner_id=auth.uid())))
      or exists(select 1 from public.individual_aid_requests r where r.id=p_context_id and (r.person_id=auth.uid() or exists(select 1 from public.organizations o where o.id=r.organization_id and o.owner_id=auth.uid()))) into v_authorized;
  elsif p_context_type='donation' then
    select exists(select 1 from public.donations d where d.id=p_context_id and (exists(select 1 from public.organizations o where o.id=d.donor_organization_id and o.owner_id=auth.uid()) or exists(select 1 from public.donation_requests r join public.organizations o on o.id=r.beneficiary_organization_id where r.donation_id=d.id and o.owner_id=auth.uid()))) into v_authorized;
  elsif p_context_type='profile' then v_authorized := exists(select 1 from public.profiles where id=p_context_id) and (p_reported_profile_id is null or p_reported_profile_id=p_context_id);
  elsif p_context_type='organization' then v_authorized := exists(select 1 from public.organizations where id=p_context_id) and (p_reported_organization_id is null or p_reported_organization_id=p_context_id);
  elsif p_context_type='reputation' then select exists(select 1 from public.reputations where id=p_context_id and moderation_status='published') into v_authorized;
  elsif p_context_type='conversation' then
    -- Conversation membership is checked against the app's existing chat participant records.
    select exists(select 1 from public.chat_conversations c where c.id=p_context_id and (c.person_id=auth.uid() or exists(select 1 from public.organizations o where o.id=c.organization_id and o.owner_id=auth.uid()))) into v_authorized;
  elsif p_context_type='general' then v_authorized := true;
  end if;
  if not v_authorized then raise exception 'No tienes acceso para reportar ese contexto.'; end if;
  if p_reported_profile_id is not null then
    select exists(select 1 from public.profiles p where p.id=p_reported_profile_id and (
      (p_context_type='profile' and p.id=p_context_id)
      or (p_context_type='delivery' and exists(select 1 from public.deliveries d join public.donation_requests r on r.id=d.request_id join public.donations n on n.id=r.donation_id where d.id=p_context_id and (d.volunteer_id=p.id or exists(select 1 from public.organizations o where o.id in (r.beneficiary_organization_id,n.donor_organization_id) and o.owner_id=p.id))))
      or (p_context_type='request' and (exists(select 1 from public.donation_requests r join public.donations n on n.id=r.donation_id join public.organizations o on o.id in (r.beneficiary_organization_id,n.donor_organization_id) where r.id=p_context_id and o.owner_id=p.id) or exists(select 1 from public.individual_aid_requests r join public.organizations o on o.id=r.organization_id where r.id=p_context_id and (r.person_id=p.id or o.owner_id=p.id))))
      or (p_context_type='conversation' and exists(select 1 from public.chat_conversations c where c.id=p_context_id and (c.person_id=p.id or exists(select 1 from public.organizations o where o.id=c.organization_id and o.owner_id=p.id))))
      or (p_context_type='reputation' and exists(select 1 from public.reputations e where e.id=p_context_id and (e.target_user_id=p.id or e.reviewer_id=p.id)))
    )) into v_target_valid;
    if not v_target_valid then raise exception 'El perfil reportado no participa en el contexto indicado.'; end if;
  end if;
  if p_reported_organization_id is not null then
    select exists(select 1 from public.organizations o where o.id=p_reported_organization_id and (
      (p_context_type='organization' and o.id=p_context_id)
      or (p_context_type='delivery' and exists(select 1 from public.deliveries d join public.donation_requests r on r.id=d.request_id join public.donations n on n.id=r.donation_id where d.id=p_context_id and o.id in (r.beneficiary_organization_id,n.donor_organization_id)))
      or (p_context_type='request' and (exists(select 1 from public.donation_requests r join public.donations n on n.id=r.donation_id where r.id=p_context_id and o.id in (r.beneficiary_organization_id,n.donor_organization_id)) or exists(select 1 from public.individual_aid_requests r where r.id=p_context_id and r.organization_id=o.id)))
      or (p_context_type='conversation' and exists(select 1 from public.chat_conversations c where c.id=p_context_id and c.organization_id=o.id))
      or (p_context_type='reputation' and exists(select 1 from public.reputations e where e.id=p_context_id and e.target_organization_id=o.id))
    )) into v_target_valid;
    if not v_target_valid then raise exception 'La organización reportada no participa en el contexto indicado.'; end if;
  end if;
  if p_evidence_path is not null and split_part(p_evidence_path,'/',1)<>auth.uid()::text then raise exception 'La evidencia no pertenece a tu cuenta.'; end if;
  insert into public.incidents(reporter_id,donation_id,description,status,category,context_type,context_id,reported_profile_id,reported_organization_id,evidence_path)
    values(auth.uid(),case when p_context_type='donation' then p_context_id when p_context_type='delivery' then (select r.donation_id from public.deliveries d join public.donation_requests r on r.id=d.request_id where d.id=p_context_id) when p_context_type='request' then coalesce((select r.donation_id from public.donation_requests r where r.id=p_context_id),(select r.donation_id from public.individual_aid_requests r where r.id=p_context_id)) else null end,
      left(trim(p_description),5000),'submitted',p_category,p_context_type,p_context_id,coalesce(p_reported_profile_id,case when p_context_type='profile' then p_context_id end),coalesce(p_reported_organization_id,case when p_context_type='organization' then p_context_id end),p_evidence_path) returning id into v_id;
  insert into public.incident_events(incident_id,actor_id,event_type,to_status,created_at) values(v_id,auth.uid(),'submitted','submitted',now());
  for v_admin_id in select id from public.profiles where role='admin' and status='active' loop
    insert into public.notifications(user_id,title,message) values(v_admin_id,'Nueva incidencia para revisar','Se recibió un nuevo reporte. Revisa la sección Incidencias del panel administrativo.');
    perform private.queue_foodshare_email('incident-new:'||v_id::text||':'||v_admin_id::text,v_admin_id,'incident_new','Nuevo reporte confidencial','Se recibió un reporte en FoodShare. Revisa la sección Incidencias del panel administrativo.',jsonb_build_object('incident_id',v_id));
  end loop;
  return v_id;
end $$;

create or replace function public.get_my_foodshare_incidents() returns setof jsonb
language sql stable security definer set search_path=public as $$
  select jsonb_build_object('id',i.id,'category',i.category,'context_type',i.context_type,'context_id',i.context_id,'description',i.description,'status',case when i.status='open' then 'submitted' else i.status end,'decision',i.decision,'resolution_summary',i.resolution_summary,'created_at',i.created_at,'updated_at',i.updated_at,
    'events',coalesce((select jsonb_agg(jsonb_build_object('event_type',e.event_type,'to_status',e.to_status,'public_message',e.public_message,'created_at',e.created_at) order by e.created_at) from public.incident_events e where e.incident_id=i.id and e.public_message is not null),'[]'::jsonb))
  from public.incidents i where i.reporter_id=auth.uid() order by i.created_at desc
$$;

create or replace function public.admin_list_foodshare_incidents(p_status text default null,p_category text default null,p_from timestamptz default null,p_to timestamptz default null)
returns setof jsonb language plpgsql stable security definer set search_path=public as $$
begin
  if not public.is_foodshare_admin() then raise exception 'Solo administración puede consultar incidencias.'; end if;
  return query select jsonb_build_object('id',i.id,'reporter_id',i.reporter_id,'reporter_name',p.full_name,'reporter_email',p.email,'category',i.category,'context_type',i.context_type,'context_id',i.context_id,'description',i.description,'status',case when i.status='open' then 'submitted' else i.status end,'reported_profile_id',i.reported_profile_id,'reported_organization_id',i.reported_organization_id,'evidence_path',i.evidence_path,'assigned_admin_id',i.assigned_admin_id,'internal_notes',i.internal_notes,'decision',i.decision,'resolution_summary',i.resolution_summary,'created_at',i.created_at,'updated_at',i.updated_at)
    from public.incidents i join public.profiles p on p.id=i.reporter_id
    where (p_status is null or i.status=p_status or (p_status='submitted' and i.status='open')) and (p_category is null or i.category=p_category) and (p_from is null or i.created_at>=p_from) and (p_to is null or i.created_at<p_to) order by i.created_at desc;
end $$;

create or replace function public.admin_update_foodshare_incident(p_id uuid,p_status text,p_public_message text default null,p_internal_note text default null,p_decision text default null,p_resolution_summary text default null)
returns void language plpgsql security definer set search_path=public as $$
declare v_old text; v_reporter uuid; v_message text;
begin
  if not public.is_foodshare_admin() then raise exception 'Solo administración puede gestionar incidencias.'; end if;
  if p_status not in ('submitted','in_review','waiting_for_info','resolved','dismissed') then raise exception 'Estado inválido.'; end if;
  if p_status='waiting_for_info' and length(trim(coalesce(p_public_message,'')))<10 then raise exception 'Escribe qué información necesitas antes de cambiar el estado.'; end if;
  if p_status in ('resolved','dismissed') and (length(trim(coalesce(p_decision,'')))<5 or length(trim(coalesce(p_resolution_summary,'')))<5) then raise exception 'Documenta una decisión y un resumen de cierre antes de cerrar el caso.'; end if;
  select status,reporter_id into v_old,v_reporter from public.incidents where id=p_id for update;
  if not found then raise exception 'Caso no encontrado.'; end if;
  update public.incidents set status=p_status,assigned_admin_id=auth.uid(),internal_notes=case when p_internal_note is null then internal_notes else concat_ws(E'\n',internal_notes,p_internal_note) end,
    decision=coalesce(p_decision,decision),resolution_summary=coalesce(p_resolution_summary,resolution_summary),updated_at=now(),resolved_at=case when p_status in ('resolved','dismissed') then now() else null end where id=p_id;
  v_message := coalesce(nullif(trim(p_public_message),''),nullif(trim(p_resolution_summary),''),case p_status when 'in_review' then 'El equipo de FoodShare está revisando tu reporte.' when 'waiting_for_info' then null when 'resolved' then 'Tu reporte fue resuelto.' when 'dismissed' then 'Tu reporte fue cerrado.' else 'El estado de tu reporte cambió.' end);
  insert into public.incident_events(incident_id,actor_id,event_type,from_status,to_status,public_message,internal_note) values(p_id,auth.uid(),case when p_status='waiting_for_info' then 'information_requested' when p_status in ('resolved','dismissed') then 'decision' else 'status_changed' end,v_old,p_status,left(nullif(trim(p_public_message),''),2000),left(nullif(trim(p_internal_note),''),5000));
  if v_message is not null then
    insert into public.notifications(user_id,title,message) values(v_reporter,'Actualización de tu reporte',left(v_message,500));
    perform private.queue_foodshare_email('incident-update:'||p_id::text||':'||extract(epoch from clock_timestamp())::bigint::text,v_reporter,'incident_update','Actualización de tu reporte en FoodShare',left(v_message,500),jsonb_build_object('incident_id',p_id));
  end if;
end $$;

create or replace function public.admin_moderate_foodshare_reputation(p_id uuid,p_hide boolean,p_reason text)
returns void language plpgsql security definer set search_path=public as $$
begin
  if not public.is_foodshare_admin() then raise exception 'Solo administración puede moderar evaluaciones.'; end if;
  if length(trim(coalesce(p_reason,'')))<5 then raise exception 'Indica el motivo de moderación.'; end if;
  update public.reputations set moderation_status=case when p_hide then 'hidden' else 'published' end,moderated_by=auth.uid(),moderation_reason=left(trim(p_reason),1000),moderated_at=now() where id=p_id;
  if not found then raise exception 'Evaluación no encontrada.'; end if;
end $$;

create or replace function public.admin_moderate_foodshare_account(p_target_type text,p_target_id uuid,p_banned boolean,p_reason text,p_incident_id uuid default null)
returns void language plpgsql security definer set search_path=public as $$
begin
  if not public.is_foodshare_admin() then raise exception 'Solo administración puede moderar cuentas.'; end if;
  if length(trim(coalesce(p_reason,'')))<10 then raise exception 'Un motivo de al menos 10 caracteres es obligatorio.'; end if;
  if p_incident_id is not null and not exists(select 1 from public.incidents where id=p_incident_id) then raise exception 'Incidencia no encontrada.'; end if;
  if p_target_type='profile' then update public.profiles set status=case when p_banned then 'inactive' else 'active' end,updated_at=now() where id=p_target_id;
  elsif p_target_type='organization' then update public.organizations set status=case when p_banned then 'inactive' else 'active' end,updated_at=now() where id=p_target_id;
  else raise exception 'Tipo de cuenta inválido.'; end if;
  if not found then raise exception 'Cuenta no encontrada.'; end if;
  insert into public.account_moderation_audit(target_type,target_id,actor_id,banned,reason,incident_id) values(p_target_type,p_target_id,auth.uid(),p_banned,left(trim(p_reason),2000),p_incident_id);
  if p_incident_id is not null then
    insert into public.incident_events(incident_id,actor_id,event_type,internal_note) values(p_incident_id,auth.uid(),case when p_banned then 'account_suspended' else 'account_reinstated' end,left(p_target_type||':'||p_target_id::text||' · '||trim(p_reason),2000));
  end if;
end $$;

revoke all on function public.submit_foodshare_reputation(uuid,text,uuid,smallint,jsonb,text) from public,anon;
grant execute on function public.submit_foodshare_reputation(uuid,text,uuid,smallint,jsonb,text) to authenticated;
revoke all on function public.get_foodshare_reputation_summary(text,uuid) from public,anon;
grant execute on function public.get_foodshare_reputation_summary(text,uuid) to authenticated;
revoke all on function public.get_foodshare_reputation_tasks() from public,anon;
grant execute on function public.get_foodshare_reputation_tasks() to authenticated;
revoke all on function public.admin_get_reputation_evaluation_window() from public,anon;
grant execute on function public.admin_get_reputation_evaluation_window() to authenticated;
revoke all on function public.admin_set_reputation_evaluation_window(integer) from public,anon;
grant execute on function public.admin_set_reputation_evaluation_window(integer) to authenticated;
revoke all on function public.submit_foodshare_incident(text,text,uuid,text,uuid,uuid,text) from public,anon;
grant execute on function public.submit_foodshare_incident(text,text,uuid,text,uuid,uuid,text) to authenticated;
revoke all on function public.get_my_foodshare_incidents() from public,anon;
grant execute on function public.get_my_foodshare_incidents() to authenticated;
revoke all on function public.admin_list_foodshare_incidents(text,text,timestamptz,timestamptz) from public,anon;
grant execute on function public.admin_list_foodshare_incidents(text,text,timestamptz,timestamptz) to authenticated;
revoke all on function public.admin_update_foodshare_incident(uuid,text,text,text,text,text) from public,anon;
grant execute on function public.admin_update_foodshare_incident(uuid,text,text,text,text,text) to authenticated;
revoke all on function public.admin_moderate_foodshare_reputation(uuid,boolean,text) from public,anon;
grant execute on function public.admin_moderate_foodshare_reputation(uuid,boolean,text) to authenticated;
revoke all on function public.admin_moderate_foodshare_account(text,uuid,boolean,text,uuid) from public,anon;
grant execute on function public.admin_moderate_foodshare_account(text,uuid,boolean,text,uuid) to authenticated;
commit;
