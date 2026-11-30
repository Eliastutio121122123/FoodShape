-- Recover deliveries assigned before assigned_by_organization_id existed or
-- before the updated assignment RPC was applied.
update public.deliveries delivery
   set assigned_by_organization_id = coalesce(
     (
       select donation.donor_organization_id
         from public.donation_requests request
         join public.donations donation on donation.id = request.donation_id
         join public.volunteer_organization_applications application
           on application.organization_id = donation.donor_organization_id
          and application.volunteer_id = delivery.volunteer_id
          and application.status = 'approved'
        where request.id = delivery.request_id
     ),
     (
       select request.beneficiary_organization_id
         from public.donation_requests request
         join public.volunteer_organization_applications application
           on application.organization_id = request.beneficiary_organization_id
          and application.volunteer_id = delivery.volunteer_id
          and application.status = 'approved'
        where request.id = delivery.request_id
     )
   )
 where delivery.volunteer_id is not null
   and delivery.assigned_by_organization_id is null
   and delivery.status in ('assigned', 'pickup_in_progress', 'picked_up', 'delivered');
