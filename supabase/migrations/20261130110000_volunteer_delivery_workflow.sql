-- Keep volunteer assignments tied to the organization that assigned them,
-- and let an assigned volunteer advance only the delivery stages they own.
alter table public.deliveries
  add column if not exists assigned_by_organization_id uuid
    references public.organizations(id) on delete set null;

-- Backfill older assignments from an approved membership at either end of the
-- delivery. New assignments always record the assigning organization below.
update public.deliveries delivery
   set assigned_by_organization_id = coalesce(
     (select donation.donor_organization_id
        from public.donation_requests request
        join public.donations donation on donation.id = request.donation_id
        join public.volunteer_organization_applications application
          on application.organization_id = donation.donor_organization_id
         and application.volunteer_id = delivery.volunteer_id
         and application.status = 'approved'
       where request.id = delivery.request_id),
     (select request.beneficiary_organization_id
        from public.donation_requests request
        join public.volunteer_organization_applications application
          on application.organization_id = request.beneficiary_organization_id
         and application.volunteer_id = delivery.volunteer_id
         and application.status = 'approved'
       where request.id = delivery.request_id)
   )
 where delivery.volunteer_id is not null
   and delivery.assigned_by_organization_id is null;

create index if not exists deliveries_assignment_membership_lookup
  on public.deliveries (assigned_by_organization_id, volunteer_id, status);
create index if not exists deliveries_volunteer_history
  on public.deliveries (volunteer_id, received_confirmed_at desc)
  where status = 'delivered';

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
       and volunteer.status = 'available'
  ) then
    raise exception 'El voluntario debe pertenecer a tu organización y estar disponible.' using errcode = '42501';
  end if;

  update public.deliveries
     set volunteer_id = p_volunteer_id,
         assigned_by_organization_id = current_organization_id,
         status = 'assigned'
   where id = p_delivery_id;
end;
$$;

create or replace function public.update_volunteer_delivery_status(
  p_delivery_id uuid,
  p_next_status text
)
returns void
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  delivery_row record;
begin
  if auth.uid() is null then
    raise exception 'Inicia sesión para actualizar esta entrega.' using errcode = '42501';
  end if;

  select delivery.status, delivery.volunteer_id, delivery.received_confirmed_at,
         delivery.assigned_by_organization_id, request.status as request_status
    into delivery_row
    from public.deliveries delivery
    join public.donation_requests request on request.id = delivery.request_id
   where delivery.id = p_delivery_id
   for update of delivery;
  if not found or delivery_row.volunteer_id <> auth.uid() then
    raise exception 'Esta entrega no está asignada a tu cuenta.' using errcode = '42501';
  end if;
  if delivery_row.assigned_by_organization_id is null or not exists (
    select 1 from public.volunteer_organization_applications application
     where application.organization_id = delivery_row.assigned_by_organization_id
       and application.volunteer_id = auth.uid()
       and application.status = 'approved'
  ) then
    raise exception 'Ya no perteneces a la organización que asignó esta entrega.' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.profiles profile
     where profile.id = auth.uid() and profile.role = 'volunteer' and profile.status = 'active'
  ) then
    raise exception 'Tu cuenta de voluntariado no está activa.' using errcode = '42501';
  end if;
  if delivery_row.request_status <> 'accepted' or delivery_row.received_confirmed_at is not null then
    raise exception 'Esta entrega ya no puede actualizarse.' using errcode = '22023';
  end if;
  if not (
    (delivery_row.status = 'assigned' and p_next_status = 'pickup_in_progress')
    or (delivery_row.status = 'pickup_in_progress' and p_next_status = 'picked_up')
    or (delivery_row.status = 'picked_up' and p_next_status = 'delivered')
  ) then
    raise exception 'El siguiente paso no corresponde al estado actual de la entrega.' using errcode = '22023';
  end if;

  update public.deliveries
     set status = p_next_status,
         delivered_at = case when p_next_status = 'delivered' then now() else delivered_at end
   where id = p_delivery_id;
end;
$$;

create or replace function public.decline_volunteer_delivery(p_delivery_id uuid)
returns void
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare delivery_row record;
begin
  if auth.uid() is null then
    raise exception 'Inicia sesión para rechazar esta asignación.' using errcode = '42501';
  end if;

  select delivery.status, delivery.volunteer_id, delivery.received_confirmed_at,
         delivery.assigned_by_organization_id, request.status as request_status
    into delivery_row
    from public.deliveries delivery
    join public.donation_requests request on request.id = delivery.request_id
   where delivery.id = p_delivery_id
   for update of delivery;
  if not found or delivery_row.volunteer_id <> auth.uid() then
    raise exception 'Esta entrega no está asignada a tu cuenta.' using errcode = '42501';
  end if;
  if delivery_row.status <> 'assigned' or delivery_row.received_confirmed_at is not null
     or delivery_row.request_status <> 'accepted' then
    raise exception 'Solo puedes rechazar una entrega antes de iniciar la recogida.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.volunteer_organization_applications application
     where application.organization_id = delivery_row.assigned_by_organization_id
       and application.volunteer_id = auth.uid()
       and application.status = 'approved'
  ) then
    raise exception 'Ya no perteneces a la organización que asignó esta entrega.' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.profiles profile
     where profile.id = auth.uid() and profile.role = 'volunteer' and profile.status = 'active'
  ) then
    raise exception 'Tu cuenta de voluntariado no está activa.' using errcode = '42501';
  end if;

  update public.deliveries
     set volunteer_id = null,
         assigned_by_organization_id = null,
         status = 'pending'
   where id = p_delivery_id;
end;
$$;

-- The underlying donation and request tables intentionally do not expose
-- reserved donor data to volunteers through direct table reads. Return only
-- the fields needed for the volunteer's assigned route through this guarded RPC.
create or replace function public.get_volunteer_delivery_dashboard()
returns table (
  delivery_id uuid,
  delivery_status text,
  pickup_at timestamptz,
  delivered_at timestamptz,
  received_confirmed_at timestamptz,
  notes text,
  food_name text,
  quantity numeric,
  unit text,
  pickup_address text,
  pickup_city text,
  pickup_starts_at timestamptz,
  donor_name text,
  beneficiary_name text,
  beneficiary_address text,
  beneficiary_city text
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
  select delivery.id, delivery.status, delivery.pickup_at, delivery.delivered_at,
         delivery.received_confirmed_at, delivery.notes,
         donation.food_name, coalesce(request.quantity_requested, donation.quantity), donation.unit,
         donation.address, donation.city, donation.pickup_starts_at,
         donor.name, beneficiary.name, beneficiary.address, beneficiary.city
    from public.deliveries delivery
    join public.donation_requests request on request.id = delivery.request_id
    join public.donations donation on donation.id = request.donation_id
    join public.organizations donor on donor.id = donation.donor_organization_id
    join public.organizations beneficiary on beneficiary.id = request.beneficiary_organization_id
   where delivery.volunteer_id = auth.uid()
     and (
       (
         delivery.status <> 'cancelled'
         and (delivery.status <> 'delivered' or delivery.received_confirmed_at is null)
         and exists (
           select 1 from public.volunteer_organization_applications application
            where application.organization_id = delivery.assigned_by_organization_id
              and application.volunteer_id = auth.uid()
              and application.status = 'approved'
         )
       )
       or (delivery.status = 'delivered' and delivery.received_confirmed_at is not null)
     )
   order by delivery.pickup_at asc nulls last, delivery.delivered_at desc nulls last;
end;
$$;

revoke all on function public.assign_delivery_to_volunteer(uuid, uuid) from public, anon;
revoke all on function public.update_volunteer_delivery_status(uuid, text) from public, anon;
revoke all on function public.decline_volunteer_delivery(uuid) from public, anon;
revoke all on function public.get_volunteer_delivery_dashboard() from public, anon;
grant execute on function public.assign_delivery_to_volunteer(uuid, uuid) to authenticated;
grant execute on function public.update_volunteer_delivery_status(uuid, text) to authenticated;
grant execute on function public.decline_volunteer_delivery(uuid) to authenticated;
grant execute on function public.get_volunteer_delivery_dashboard() to authenticated;

-- Delivery status and assignment changes are only allowed through the guarded
-- RPCs. This prevents direct client updates from skipping workflow stages.
revoke update on public.deliveries from authenticated;

-- Assigned volunteers may read a delivery only while their membership with
-- the assigning organization remains approved.
drop policy if exists deliveries_read on public.deliveries;
create policy deliveries_read on public.deliveries for select to authenticated
using (
  public.is_foodshare_admin()
  or exists (
    select 1 from public.donation_requests request
    join public.organizations organization on organization.id = request.beneficiary_organization_id
    where request.id = request_id and organization.owner_id = auth.uid()
  )
  or exists (
    select 1 from public.donation_requests request
    join public.donations donation on donation.id = request.donation_id
    join public.organizations organization on organization.id = donation.donor_organization_id
    where request.id = request_id and organization.owner_id = auth.uid()
  )
  or (
    volunteer_id = auth.uid()
    and (
      (status = 'delivered' and received_confirmed_at is not null)
      or exists (
        select 1 from public.volunteer_organization_applications application
        where application.organization_id = assigned_by_organization_id
          and application.volunteer_id = auth.uid()
          and application.status = 'approved'
      )
    )
  )
);

-- If a volunteer leaves before starting an assignment, release it for another
-- member. Do not silently detach someone from a route already in progress.
create or replace function private.handle_volunteer_membership_revocation()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if old.status <> 'approved' or new.status = 'approved' then return new; end if;
  if exists (
    select 1 from public.deliveries delivery
     where delivery.assigned_by_organization_id = new.organization_id
       and delivery.volunteer_id = new.volunteer_id
       and delivery.status in ('pickup_in_progress', 'picked_up')
  ) then
    raise exception 'No puedes retirar a este voluntario mientras tenga una entrega en curso.' using errcode = '22023';
  end if;
  update public.deliveries
     set volunteer_id = null, assigned_by_organization_id = null, status = 'pending'
   where assigned_by_organization_id = new.organization_id
     and volunteer_id = new.volunteer_id
     and status = 'assigned';
  return new;
end;
$$;
revoke all on function private.handle_volunteer_membership_revocation() from public, anon, authenticated;
drop trigger if exists volunteer_membership_revocation on public.volunteer_organization_applications;
create trigger volunteer_membership_revocation
  before update of status on public.volunteer_organization_applications
  for each row execute function private.handle_volunteer_membership_revocation();

create or replace function private.notify_foodshare_volunteer_delivery()
returns trigger
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  details record;
  organization_owner uuid;
begin
  select donation.food_name, donor.owner_id as donor_owner_id,
         beneficiary.owner_id as beneficiary_owner_id,
         donor.name as donor_name, beneficiary.name as beneficiary_name,
         assigning.name as assigning_organization_name
    into details
    from public.donation_requests request
    join public.donations donation on donation.id = request.donation_id
    join public.organizations donor on donor.id = donation.donor_organization_id
    join public.organizations beneficiary on beneficiary.id = request.beneficiary_organization_id
    left join public.organizations assigning on assigning.id = new.assigned_by_organization_id
   where request.id = new.request_id;

  if new.volunteer_id is distinct from old.volunteer_id and new.volunteer_id is not null then
    perform private.queue_foodshare_email(
      'delivery-assigned:' || new.id::text || ':' || gen_random_uuid()::text,
      new.volunteer_id, 'volunteer_delivery_assigned', 'Tienes una entrega asignada en FoodShare',
      coalesce(details.assigning_organization_name, 'Tu organización') || ' te asignó la entrega de “' || coalesce(details.food_name, 'un alimento') || '”. Revisa el horario y la ruta en tu panel.',
      jsonb_build_object('food_name', details.food_name, 'organization_name', details.assigning_organization_name)
    );
    if old.volunteer_id is not null then
      perform private.queue_foodshare_email(
        'delivery-reassigned:' || new.id::text || ':' || gen_random_uuid()::text,
        old.volunteer_id, 'volunteer_delivery_reassigned', 'Se actualizó una asignación de FoodShare',
        'La entrega de “' || coalesce(details.food_name, 'un alimento') || '” fue reasignada a otro voluntario.',
        jsonb_build_object('food_name', details.food_name)
      );
    end if;
  elsif old.volunteer_id is not null and new.volunteer_id is null and new.status = 'pending' then
    for organization_owner in
      select distinct owner_id from public.organizations
       where id in (details.donor_owner_id, details.beneficiary_owner_id)
         and owner_id is not null
    loop
      perform private.queue_foodshare_email(
        'delivery-declined:' || new.id::text || ':' || old.volunteer_id::text || ':' || organization_owner::text,
        organization_owner, 'volunteer_delivery_declined', 'Un voluntario no podrá realizar esta entrega',
        'La asignación para “' || coalesce(details.food_name, 'un alimento') || '” quedó libre para reasignarla.',
        jsonb_build_object('food_name', details.food_name)
      );
    end loop;
    perform private.queue_foodshare_email(
      'delivery-unassigned:' || new.id::text || ':' || old.volunteer_id::text || ':' || gen_random_uuid()::text,
      old.volunteer_id, 'volunteer_delivery_released', 'Se liberó una asignación de FoodShare',
      'La asignación de la entrega de “' || coalesce(details.food_name, 'un alimento') || '” quedó libre.',
      jsonb_build_object('food_name', details.food_name)
    );
  end if;

  if new.status = 'cancelled' and old.status is distinct from 'cancelled' and old.volunteer_id is not null then
    perform private.queue_foodshare_email(
      'delivery-cancelled:' || new.id::text || ':' || old.volunteer_id::text,
      old.volunteer_id, 'volunteer_delivery_cancelled', 'Se canceló una entrega de FoodShare',
      'La entrega de “' || coalesce(details.food_name, 'un alimento') || '” fue cancelada. Revisa tu panel para consultar tus asignaciones.',
      jsonb_build_object('food_name', details.food_name)
    );
  end if;

  if new.status is distinct from old.status and new.status in ('pickup_in_progress', 'picked_up', 'delivered') then
    for organization_owner in
      select distinct owner_id from public.organizations
       where id in (details.donor_owner_id, details.beneficiary_owner_id)
         and owner_id is not null
    loop
      perform private.queue_foodshare_email(
        'delivery-progress:' || new.id::text || ':' || new.status || ':' || organization_owner::text,
        organization_owner, 'volunteer_delivery_' || new.status,
        case new.status
          when 'pickup_in_progress' then 'El voluntario inició una entrega'
          when 'picked_up' then 'El alimento fue recogido'
          else 'El voluntario reportó la entrega como realizada'
        end,
        case new.status
          when 'pickup_in_progress' then 'La recogida de “' || coalesce(details.food_name, 'un alimento') || '” está en curso.'
          when 'picked_up' then 'El voluntario confirmó que recogió “' || coalesce(details.food_name, 'un alimento') || '”.'
          else 'El voluntario reportó la entrega de “' || coalesce(details.food_name, 'un alimento') || '”. La organización beneficiaria aún debe confirmar la recepción.'
        end,
        jsonb_build_object('food_name', details.food_name, 'delivery_status', new.status)
      );
    end loop;
  end if;

  return new;
end;
$$;
revoke all on function private.notify_foodshare_volunteer_delivery() from public, anon, authenticated;
drop trigger if exists email_foodshare_volunteer_delivery on public.deliveries;
create trigger email_foodshare_volunteer_delivery
  after update of volunteer_id, status on public.deliveries
  for each row execute function private.notify_foodshare_volunteer_delivery();
