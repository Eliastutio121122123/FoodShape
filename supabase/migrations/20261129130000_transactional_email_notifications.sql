-- Durable event outbox for personalized FoodShare email notifications.
-- Configure the Edge Function and Vault secrets before applying this migration.
create extension if not exists pg_net with schema extensions;
create extension if not exists supabase_vault with schema vault;

create table if not exists public.email_notification_outbox (
  id uuid primary key default gen_random_uuid(),
  event_key text not null unique,
  recipient_user_id uuid not null references public.profiles(id) on delete cascade,
  event_type text not null,
  title text not null,
  message text not null,
  context jsonb not null default '{}'::jsonb,
  status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed')),
  attempts integer not null default 0,
  error_message text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists email_notification_outbox_queue on public.email_notification_outbox(status, created_at);
alter table public.email_notification_outbox enable row level security;
revoke all on public.email_notification_outbox from anon, authenticated;
grant select, update on public.email_notification_outbox to service_role;

create or replace function private.queue_foodshare_email(
  p_event_key text, p_recipient uuid, p_event_type text, p_title text, p_message text, p_context jsonb default '{}'::jsonb
) returns uuid
language plpgsql security definer set search_path = public, private, pg_temp
as $$
declare queued_id uuid;
begin
  if p_recipient is null then return null; end if;
  insert into public.email_notification_outbox(event_key, recipient_user_id, event_type, title, message, context)
  values (p_event_key, p_recipient, p_event_type, p_title, p_message, coalesce(p_context, '{}'::jsonb))
  on conflict (event_key) do nothing
  returning id into queued_id;
  return queued_id;
end;
$$;
revoke all on function private.queue_foodshare_email(text, uuid, text, text, text, jsonb) from public, anon, authenticated;

create or replace function private.dispatch_foodshare_email()
returns trigger language plpgsql security definer set search_path = public, private, vault, net, pg_temp
as $$
declare hook_url text; hook_secret text; issued_at bigint;
begin
  select decrypted_secret into hook_url from vault.decrypted_secrets where name = 'foodshare_email_function_url' limit 1;
  select decrypted_secret into hook_secret from vault.decrypted_secrets where name = 'foodshare_email_hook_secret' limit 1;
  if hook_url is null or hook_secret is null then
    raise warning 'FoodShare email webhook secrets are not configured; outbox item % remains queued', new.id;
    return new;
  end if;
  issued_at := extract(epoch from new.created_at)::bigint;
  perform net.http_post(
    url := hook_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-foodshare-hook-signature', encode(extensions.hmac(new.id::text || ':' || issued_at::text, hook_secret, 'sha256'), 'hex')
    ),
    body := jsonb_build_object('outbox_id', new.id, 'issued_at', issued_at)
  );
  return new;
end;
$$;
drop trigger if exists dispatch_foodshare_email_after_insert on public.email_notification_outbox;
create trigger dispatch_foodshare_email_after_insert after insert on public.email_notification_outbox
for each row execute function private.dispatch_foodshare_email();

create or replace function private.notify_foodshare_organization_review()
returns trigger language plpgsql security definer set search_path = public, private, pg_temp
as $$
declare status_label text;
begin
  if old.verification_status is not distinct from new.verification_status
     or new.verification_status not in ('approved', 'rejected') then return new; end if;
  status_label := case new.verification_status when 'approved' then 'aprobada' else 'no aprobada' end;
  perform private.queue_foodshare_email(
    'organization-review:' || new.id::text || ':' || new.verification_status,
    new.owner_id, 'organization_' || new.verification_status,
    case when new.verification_status = 'approved' then 'Tu organización ya puede participar' else 'Actualización de tu registro en FoodShare' end,
    'La solicitud de ' || new.name || ' fue ' || status_label || '.',
    jsonb_build_object('organization_name', new.name, 'status', new.verification_status)
  );
  return new;
end;
$$;
drop trigger if exists email_foodshare_organization_review on public.organizations;
create trigger email_foodshare_organization_review after update of verification_status on public.organizations
for each row execute function private.notify_foodshare_organization_review();

create or replace function private.notify_foodshare_new_organization()
returns trigger language plpgsql security definer set search_path = public, private, pg_temp
as $$
declare admin_row record;
begin
  for admin_row in select id from public.profiles where role = 'admin' and status = 'active' loop
    perform private.queue_foodshare_email(
      'organization:new:' || new.id::text || ':admin:' || admin_row.id::text,
      admin_row.id, 'organization_new', 'Hay una organización nueva por revisar',
      'La organización ' || new.name || ' se registró en FoodShare y espera revisión.',
      jsonb_build_object('organization_name', new.name, 'organization_type', new.organization_type)
    );
  end loop;
  return new;
end;
$$;
drop trigger if exists email_foodshare_new_organization on public.organizations;
create trigger email_foodshare_new_organization after insert on public.organizations
for each row execute function private.notify_foodshare_new_organization();

create or replace function private.notify_foodshare_individual_aid()
returns trigger language plpgsql security definer set search_path = public, private, pg_temp
as $$
declare org_row record; person_name text; event_label text;
begin
  select owner_id, name into org_row from public.organizations where id = new.organization_id;
  select full_name into person_name from public.profiles where id = new.person_id;
  if tg_op = 'INSERT' then
    event_label := case new.request_type when 'membership' then 'solicitud para unirse' else 'solicitud de apoyo alimentario' end;
    perform private.queue_foodshare_email(
      'individual-aid:new:' || new.id::text, org_row.owner_id, 'individual_aid_new',
      'Tienes una nueva solicitud de apoyo',
      coalesce(person_name, 'Una persona') || ' envió una ' || event_label || ' a ' || coalesce(org_row.name, 'tu organización') || '.',
      jsonb_build_object('request_type', new.request_type, 'person_name', person_name, 'organization_name', org_row.name)
    );
    return new;
  end if;
  if old.status is not distinct from new.status or new.status not in ('approved', 'rejected') then return new; end if;
  event_label := case when new.status = 'approved' then 'aprobada' else 'no aprobada' end;
  perform private.queue_foodshare_email(
    'individual-aid:review:' || new.id::text || ':' || new.status,
    new.person_id, 'individual_aid_' || new.status,
    case when new.status = 'approved' then 'Tu solicitud recibió respuesta' else 'Hay una actualización sobre tu solicitud' end,
    'Tu solicitud para ' || coalesce(org_row.name, 'una organización') || ' fue ' || event_label || '.',
    jsonb_build_object('request_type', new.request_type, 'organization_name', org_row.name,
      'scheduled_at', new.scheduled_at, 'response_message', new.response_message)
  );
  return new;
end;
$$;
drop trigger if exists email_foodshare_individual_aid_insert on public.individual_aid_requests;
create trigger email_foodshare_individual_aid_insert after insert on public.individual_aid_requests
for each row execute function private.notify_foodshare_individual_aid();
drop trigger if exists email_foodshare_individual_aid_update on public.individual_aid_requests;
create trigger email_foodshare_individual_aid_update after update of status on public.individual_aid_requests
for each row execute function private.notify_foodshare_individual_aid();

create or replace function private.notify_foodshare_donation_request()
returns trigger language plpgsql security definer set search_path = public, private, pg_temp
as $$
declare donation_name text; org_name text; recipient uuid; label text;
begin
  if tg_op = 'INSERT' then
    select d.food_name, o.owner_id, o.name into donation_name, recipient, org_name
      from public.donations d join public.organizations o on o.id = d.donor_organization_id where d.id = new.donation_id;
    perform private.queue_foodshare_email(
      'donation-request:new:' || new.id::text, recipient, 'donation_request_new', 'Nueva solicitud para una donación',
      coalesce(org_name, 'Tu organización') || ' recibió una solicitud para “' || coalesce(donation_name, 'una donación') || '”.',
      jsonb_build_object('food_name', donation_name, 'organization_name', org_name)
    );
    return new;
  end if;
  if old.status is not distinct from new.status or new.status not in ('accepted', 'rejected') then return new; end if;
  select d.food_name, o.owner_id, o.name into donation_name, recipient, org_name
    from public.donations d join public.organizations o on o.id = new.beneficiary_organization_id where d.id = new.donation_id;
  label := case new.status when 'accepted' then 'aceptada' else 'rechazada' end;
  perform private.queue_foodshare_email(
    'donation-request:review:' || new.id::text || ':' || new.status, recipient, 'donation_request_' || new.status,
    'Tu solicitud de donación fue actualizada',
    'La solicitud de “' || coalesce(donation_name, 'una donación') || '” fue ' || label || '.',
    jsonb_build_object('food_name', donation_name, 'organization_name', org_name, 'status', new.status)
  );
  return new;
end;
$$;
drop trigger if exists email_foodshare_donation_request_insert on public.donation_requests;
create trigger email_foodshare_donation_request_insert after insert on public.donation_requests
for each row execute function private.notify_foodshare_donation_request();
drop trigger if exists email_foodshare_donation_request_update on public.donation_requests;
create trigger email_foodshare_donation_request_update after update of status on public.donation_requests
for each row execute function private.notify_foodshare_donation_request();

create or replace function private.notify_foodshare_delivery_received()
returns trigger language plpgsql security definer set search_path = public, private, pg_temp
as $$
declare request_row record;
begin
  if old.received_confirmed_at is not null or new.received_confirmed_at is null then return new; end if;
  select donor.owner_id as donor_owner_id, beneficiary.name as beneficiary_name, donation.food_name
    into request_row
    from public.donation_requests req
    join public.donations donation on donation.id = req.donation_id
    join public.organizations donor on donor.id = donation.donor_organization_id
    join public.organizations beneficiary on beneficiary.id = req.beneficiary_organization_id
   where req.id = new.request_id;
  if request_row.donor_owner_id is not null then
    perform private.queue_foodshare_email(
      'delivery:received:' || new.id::text, request_row.donor_owner_id, 'delivery_received',
      'Recepción confirmada',
      coalesce(request_row.beneficiary_name, 'La organización beneficiaria') || ' confirmó la recepción de “' || coalesce(request_row.food_name, 'la donación') || '”.',
      jsonb_build_object('food_name', request_row.food_name, 'organization_name', request_row.beneficiary_name)
    );
  end if;
  return new;
end;
$$;
drop trigger if exists email_foodshare_delivery_received on public.deliveries;
create trigger email_foodshare_delivery_received after update of received_confirmed_at on public.deliveries
for each row execute function private.notify_foodshare_delivery_received();

create or replace function private.notify_foodshare_chat_message()
returns trigger language plpgsql security definer set search_path = public, private, pg_temp
as $$
declare conversation_row record; recipient uuid; recipient_name text;
begin
  select person_id, organization_id, person_display_name, organization_name
    into conversation_row from public.chat_conversations where id = new.conversation_id;
  select owner_id into recipient from public.organizations where id = conversation_row.organization_id;
  if new.sender_id = conversation_row.person_id then
    recipient_name := conversation_row.organization_name;
  else
    recipient := conversation_row.person_id;
    recipient_name := conversation_row.person_display_name;
  end if;
  if recipient is not null and recipient <> new.sender_id then
    perform private.queue_foodshare_email(
      'chat-message:' || new.id::text, recipient, 'chat_message', 'Tienes un mensaje nuevo en FoodShare',
      coalesce(recipient_name, 'Una persona de tu conversación') || ' te escribió. Entra a FoodShare para responder.',
      '{}'::jsonb
    );
  end if;
  return new;
end;
$$;
drop trigger if exists email_foodshare_chat_message on public.chat_messages;
create trigger email_foodshare_chat_message after insert on public.chat_messages
for each row execute function private.notify_foodshare_chat_message();
