-- Organizations can assign their real donation deliveries to volunteers who
-- have already been approved to join that organization.
create or replace function public.get_organization_approved_volunteers()
returns table (
  volunteer_id uuid,
  volunteer_name text,
  availability_zone text,
  transport_type text,
  volunteer_status text
)
language plpgsql
stable
security definer
set search_path = public, auth, pg_temp
as $$
declare current_organization_id uuid;
begin
  select organization.id into current_organization_id
    from public.organizations organization
   where organization.owner_id = auth.uid()
     and organization.organization_type in ('donor', 'beneficiary')
     and organization.status = 'active'
     and organization.verification_status = 'approved'
   limit 1;
  if current_organization_id is null then
    raise exception 'Tu organización debe estar activa y verificada para asignar entregas.' using errcode = '42501';
  end if;

  return query
  select profile.id, profile.full_name, volunteer.availability_zone,
         volunteer.transport_type, volunteer.status
    from public.volunteer_organization_applications application
    join public.profiles profile on profile.id = application.volunteer_id
    join public.volunteer_profiles volunteer on volunteer.user_id = profile.id
   where application.organization_id = current_organization_id
     and application.status = 'approved'
     and profile.role = 'volunteer'
     and profile.status = 'active'
     and volunteer.status <> 'inactive'
   order by profile.full_name;
end;
$$;

create or replace function public.assign_delivery_to_volunteer(p_delivery_id uuid, p_volunteer_id uuid)
returns void
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  current_organization_id uuid;
  request_status text;
  delivery_status text;
  donor_organization_id uuid;
  beneficiary_organization_id uuid;
  received_at timestamptz;
begin
  select organization.id into current_organization_id
    from public.organizations organization
   where organization.owner_id = auth.uid()
     and organization.organization_type in ('donor', 'beneficiary')
     and organization.status = 'active'
     and organization.verification_status = 'approved'
   limit 1;
  if current_organization_id is null then
    raise exception 'Tu organización debe estar activa y verificada para asignar entregas.' using errcode = '42501';
  end if;

  select request.status, delivery.status, donation.donor_organization_id,
         request.beneficiary_organization_id, delivery.received_confirmed_at
    into request_status, delivery_status, donor_organization_id,
         beneficiary_organization_id, received_at
    from public.deliveries delivery
    join public.donation_requests request on request.id = delivery.request_id
    join public.donations donation on donation.id = request.donation_id
   where delivery.id = p_delivery_id
   for update of delivery;
  if not found then
    raise exception 'No encontramos la entrega solicitada.' using errcode = 'P0002';
  end if;
  if current_organization_id not in (donor_organization_id, beneficiary_organization_id) then
    raise exception 'Esta entrega no pertenece a tu organización.' using errcode = '42501';
  end if;
  if request_status <> 'accepted' or delivery_status not in ('pending', 'assigned') or received_at is not null then
    raise exception 'Esta entrega ya no está disponible para asignar.' using errcode = '22023';
  end if;
  if not exists (
    select 1
      from public.volunteer_organization_applications application
      join public.profiles profile on profile.id = application.volunteer_id
      join public.volunteer_profiles volunteer on volunteer.user_id = profile.id
     where application.organization_id = current_organization_id
       and application.volunteer_id = p_volunteer_id
       and application.status = 'approved'
       and profile.role = 'volunteer'
       and profile.status = 'active'
       and volunteer.status <> 'inactive'
  ) then
    raise exception 'El voluntario debe tener su solicitud aceptada y estar activo.' using errcode = '42501';
  end if;

  update public.deliveries
     set volunteer_id = p_volunteer_id, status = 'assigned'
   where id = p_delivery_id;
end;
$$;

revoke all on function public.get_organization_approved_volunteers() from public, anon;
revoke all on function public.assign_delivery_to_volunteer(uuid, uuid) from public, anon;
grant execute on function public.get_organization_approved_volunteers() to authenticated;
grant execute on function public.assign_delivery_to_volunteer(uuid, uuid) to authenticated;
