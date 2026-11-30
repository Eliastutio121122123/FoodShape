-- Let volunteers request to join approved FoodShare organizations.
create table if not exists public.volunteer_organization_applications (
  id uuid primary key default gen_random_uuid(),
  volunteer_id uuid not null references public.profiles(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  message text not null default '' check (char_length(message) <= 1000),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  unique (volunteer_id, organization_id)
);

create or replace function private.can_volunteer_apply_to_organization(p_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.organizations organization
    where organization.id = p_organization_id
      and organization.verification_status = 'approved'
      and organization.status = 'active'
      and organization.organization_type in ('donor', 'beneficiary')
  );
$$;
revoke all on function private.can_volunteer_apply_to_organization(uuid) from public, anon;
grant execute on function private.can_volunteer_apply_to_organization(uuid) to authenticated;

create index if not exists volunteer_organization_applications_org_status
  on public.volunteer_organization_applications (organization_id, status, created_at desc);
create index if not exists volunteer_organization_applications_volunteer
  on public.volunteer_organization_applications (volunteer_id, created_at desc);

alter table public.volunteer_organization_applications enable row level security;
revoke all on public.volunteer_organization_applications from anon;
grant select, insert on public.volunteer_organization_applications to authenticated;
grant update(status, message, created_at, reviewed_at) on public.volunteer_organization_applications to authenticated;

drop policy if exists volunteer_org_applications_read on public.volunteer_organization_applications;
create policy volunteer_org_applications_read
  on public.volunteer_organization_applications for select to authenticated
  using (
    volunteer_id = auth.uid()
    or exists (
      select 1 from public.organizations organization
      where organization.id = organization_id and organization.owner_id = auth.uid()
    )
  );

drop policy if exists volunteer_org_applications_insert on public.volunteer_organization_applications;
create policy volunteer_org_applications_insert
  on public.volunteer_organization_applications for insert to authenticated
  with check (
    volunteer_id = auth.uid()
    and exists (select 1 from public.profiles profile where profile.id = auth.uid() and profile.role = 'volunteer' and profile.status = 'active')
    and private.can_volunteer_apply_to_organization(organization_id)
  );

drop policy if exists volunteer_org_applications_update on public.volunteer_organization_applications;
create policy volunteer_org_applications_update
  on public.volunteer_organization_applications for update to authenticated
  using (
    (volunteer_id = auth.uid() and status = 'rejected')
    or (status = 'pending' and exists (
      select 1 from public.organizations organization
      where organization.id = organization_id and organization.owner_id = auth.uid()
    ))
  )
  with check (
    (volunteer_id = auth.uid() and status = 'pending')
    or (status in ('approved', 'rejected') and exists (
      select 1 from public.organizations organization
      where organization.id = organization_id and organization.owner_id = auth.uid()
    ))
  );

create or replace function public.get_organization_volunteer_applications()
returns table (
  application_id uuid,
  volunteer_id uuid,
  volunteer_name text,
  availability_zone text,
  transport_type text,
  status text,
  message text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public, auth, pg_temp
as $$
begin
  if not exists (
    select 1 from public.organizations organization
    where organization.owner_id = auth.uid()
      and organization.organization_type in ('donor', 'beneficiary')
  ) then
    raise exception 'No tienes una organización habilitada para consultar voluntarios.' using errcode = '42501';
  end if;

  return query
  select application.id, application.volunteer_id, profile.full_name,
         volunteer.availability_zone, volunteer.transport_type,
         application.status, application.message, application.created_at
    from public.volunteer_organization_applications application
    join public.organizations organization on organization.id = application.organization_id
    join public.profiles profile on profile.id = application.volunteer_id
    left join public.volunteer_profiles volunteer on volunteer.user_id = application.volunteer_id
   where organization.owner_id = auth.uid()
   order by application.created_at desc;
end;
$$;

revoke all on function public.get_organization_volunteer_applications() from public, anon;
grant execute on function public.get_organization_volunteer_applications() to authenticated;

create or replace function public.get_volunteer_organization_applications()
returns table (
  application_id uuid,
  organization_id uuid,
  organization_name text,
  organization_type text,
  city text,
  status text,
  message text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public, auth, pg_temp
as $$
begin
  if not exists (
    select 1 from public.profiles profile
    where profile.id = auth.uid() and profile.role = 'volunteer' and profile.status = 'active'
  ) then
    raise exception 'Esta sección es solo para cuentas activas de voluntariado.' using errcode = '42501';
  end if;

  return query
  select application.id, organization.id, organization.name,
         organization.organization_type, organization.city,
         application.status, application.message, application.created_at
    from public.volunteer_organization_applications application
    join public.organizations organization on organization.id = application.organization_id
   where application.volunteer_id = auth.uid()
   order by application.created_at desc;
end;
$$;

revoke all on function public.get_volunteer_organization_applications() from public, anon;
grant execute on function public.get_volunteer_organization_applications() to authenticated;

create or replace function public.get_volunteer_organization_directory()
returns table (
  id uuid,
  name text,
  organization_type text,
  profile_type text,
  address text,
  city text,
  phone text,
  latitude numeric,
  longitude numeric,
  location_precision text
)
language plpgsql
stable
security definer
set search_path = public, auth, pg_temp
as $$
begin
  if not exists (
    select 1 from public.profiles profile
    where profile.id = auth.uid() and profile.role = 'volunteer' and profile.status = 'active'
  ) then
    raise exception 'Esta sección es solo para cuentas activas de voluntariado.' using errcode = '42501';
  end if;

  return query
  select organization.id, organization.name, organization.organization_type,
         organization.profile_type, organization.address, organization.city,
         organization.phone, organization.latitude, organization.longitude,
         organization.location_precision
    from public.organizations organization
   where organization.verification_status = 'approved'
     and organization.status = 'active'
     and organization.organization_type in ('donor', 'beneficiary')
   order by organization.name;
end;
$$;

revoke all on function public.get_volunteer_organization_directory() from public, anon;
grant execute on function public.get_volunteer_organization_directory() to authenticated;
