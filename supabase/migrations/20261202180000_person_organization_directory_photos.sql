-- Add organization owner avatars to the person-facing directory without
-- exposing account details or changing the volunteer directory RPC.
create or replace function public.get_person_organization_directory_with_photos()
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
  location_precision text,
  avatar_path text
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select organization.id, organization.name, organization.organization_type,
    organization.profile_type, organization.address, organization.city,
    organization.phone, organization.latitude, organization.longitude,
    organization.location_precision, profile.avatar_path
  from public.organizations as organization
  join public.profiles as profile on profile.id = organization.owner_id
  where public.is_foodshare_person()
    and organization.verification_status = 'approved'
    and organization.status = 'active'
  order by organization.name;
$$;

revoke all on function public.get_person_organization_directory_with_photos() from public, anon;
grant execute on function public.get_person_organization_directory_with_photos() to authenticated;
