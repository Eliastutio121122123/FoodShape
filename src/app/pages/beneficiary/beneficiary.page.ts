import { Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { NotificationCenterComponent } from '../../components/notification-center/notification-center.component';
import { AuthService, BeneficiaryDashboardSnapshot, BeneficiaryDonation, BeneficiaryRequest, VolunteerApplicant, VolunteerOrganizationMember } from '../../services/auth.service';

type BeneficiarySection = 'home' | 'search' | 'requests' | 'history' | 'detail' | 'volunteers';

@Component({
  selector: 'app-beneficiary',
  templateUrl: './beneficiary.page.html',
  styleUrls: ['./beneficiary.page.scss'],
  imports: [RouterLink, NotificationCenterComponent],
})
export class BeneficiaryPage {
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  readonly data = signal<BeneficiaryDashboardSnapshot | null>(null);
  readonly loading = signal(true);
  readonly error = signal('');
  readonly section = signal<BeneficiarySection>('home');
  readonly query = signal('');
  readonly selectedCategory = signal('Todas');
  readonly sortMode = signal<'recent' | 'expiry' | 'quantity'>('recent');
  readonly failedDonationImages = signal<ReadonlySet<string>>(new Set());
  readonly selectedDonation = signal<BeneficiaryDonation | null>(null);
  readonly requestQuantity = signal(1);
  readonly requestMessage = signal('');
  readonly requestSending = signal(false);
  readonly requestError = signal('');
  readonly requestSent = signal(false);
  readonly expandedTrackingId = signal<string | null>(null);
  readonly confirmingDeliveryId = signal<string | null>(null);
  readonly confirmationError = signal('');
  readonly confirmationMessage = signal('');
  readonly cancellingRequestId = signal<string | null>(null);
  readonly cancellationError = signal('');
  readonly cancellationMessage = signal('');
  readonly volunteerApplications = signal<VolunteerApplicant[]>([]);
  readonly volunteerApplicationsLoading = signal(false);
  readonly volunteerApplicationsError = signal('');
  readonly volunteerReviewingId = signal<string | null>(null);
  readonly volunteerReviewMessage = signal('');
  readonly approvedVolunteers = signal<VolunteerOrganizationMember[]>([]);
  readonly assigningDeliveryId = signal<string | null>(null);
  readonly selectedVolunteerByDelivery = signal<Readonly<Record<string, string>>>({});
  readonly assignmentError = signal('');
  readonly assignmentMessage = signal('');

  readonly availableDonations = computed(() => this.data()?.donations ?? []);
  readonly donationCategories = computed(() => ['Todas', ...new Set(this.availableDonations().map((donation) => donation.categoryName))]);
  readonly filteredDonations = computed(() => {
    const needle = this.query().trim().toLocaleLowerCase();
    const category = this.selectedCategory();
    const results = this.availableDonations().filter((donation) =>
      (category === 'Todas' || donation.categoryName === category)
      && (!needle || `${donation.foodName} ${donation.categoryName} ${donation.city}`.toLocaleLowerCase().includes(needle)),
    );
    const sortMode = this.sortMode();
    return results.sort((a, b) => sortMode === 'expiry'
      ? Date.parse(a.expiresAt) - Date.parse(b.expiresAt)
      : sortMode === 'quantity'
        ? b.quantity - a.quantity
        : Date.parse(b.createdAt) - Date.parse(a.createdAt));
  });
  readonly pendingRequests = computed(() => (this.data()?.requests ?? []).filter((request) => request.status === 'pending'));
  readonly activeRequests = computed(() => (this.data()?.requests ?? []).filter((request) =>
    (request.status === 'accepted' && !request.receivedConfirmedAt && request.deliveryStatus !== 'cancelled')
      || ['assigned', 'pickup_in_progress', 'picked_up'].includes(request.deliveryStatus ?? ''),
  ));
  readonly completedRequests = computed(() => (this.data()?.requests ?? []).filter((request) => Boolean(request.receivedConfirmedAt)));
  readonly recentRequests = computed(() => (this.data()?.requests ?? []).slice(0, 4));
  readonly canRequest = computed(() => this.data()?.verificationStatus === 'approved' && this.data()?.organizationStatus === 'active');

  constructor() {
    const section = this.route.snapshot.queryParamMap.get('section');
    if (section === 'home' || section === 'search' || section === 'requests' || section === 'history' || section === 'volunteers') this.navigateTo(section);
    this.reload();
  }

  reload(): void {
    this.loading.set(true);
    this.error.set('');
    this.auth.loadBeneficiaryDashboard().subscribe({
      next: (snapshot) => { this.data.set(snapshot); this.loading.set(false); },
      error: (reason: Error) => {
        const message = reason?.message || 'No se pudo cargar el espacio de tu organización.';
        this.error.set(/network|fetch|conexión|conectar/i.test(message)
          ? 'No hay conexión con FoodShare en este momento. Revisa tu conexión e inténtalo de nuevo.'
          : message);
        this.loading.set(false);
      },
    });
  }

  navigateTo(section: BeneficiarySection): void {
    this.section.set(section);
    this.selectedDonation.set(null);
    if (section === 'requests' || section === 'history') this.reload();
    if (section === 'requests') this.loadApprovedVolunteers();
    if (section === 'volunteers') this.loadVolunteerApplications();
  }

  loadApprovedVolunteers(): void {
    this.auth.loadOrganizationApprovedVolunteers().subscribe({
      next: (volunteers) => this.approvedVolunteers.set(volunteers),
      error: () => this.approvedVolunteers.set([]),
    });
  }

  selectedVolunteerId(request: BeneficiaryRequest): string {
    return request.deliveryId
      ? this.selectedVolunteerByDelivery()[request.deliveryId] ?? request.volunteerId ?? ''
      : '';
  }

  selectVolunteerForDelivery(request: BeneficiaryRequest, event: Event): void {
    if (!request.deliveryId) return;
    const volunteerId = (event.target as HTMLSelectElement).value;
    this.selectedVolunteerByDelivery.update((selected) => ({ ...selected, [request.deliveryId!]: volunteerId }));
  }

  assignRequestDelivery(request: BeneficiaryRequest): void {
    const volunteerId = this.selectedVolunteerId(request);
    if (!request.deliveryId || !volunteerId || this.assigningDeliveryId()) return;
    this.assigningDeliveryId.set(request.deliveryId);
    this.assignmentError.set('');
    this.assignmentMessage.set('');
    this.auth.assignDeliveryToVolunteer(request.deliveryId, volunteerId).subscribe({
      next: () => {
        this.assigningDeliveryId.set(null);
        this.assignmentMessage.set('Entrega asignada al voluntario.');
        this.reload();
      },
      error: (reason: Error) => {
        this.assigningDeliveryId.set(null);
        this.assignmentError.set(reason.message || 'No se pudo asignar la entrega.');
      },
    });
  }

  assignedVolunteerName(volunteerId: string | null): string | null {
    return volunteerId ? this.approvedVolunteers().find((volunteer) => volunteer.volunteerId === volunteerId)?.volunteerName ?? 'Voluntario asignado' : null;
  }

  loadVolunteerApplications(): void {
    this.volunteerApplicationsLoading.set(true);
    this.volunteerApplicationsError.set('');
    this.auth.loadOrganizationVolunteerApplications().subscribe({
      next: (items) => { this.volunteerApplications.set(items); this.volunteerApplicationsLoading.set(false); },
      error: (error: Error) => { this.volunteerApplicationsError.set(error.message || 'No se pudieron cargar las solicitudes de voluntariado.'); this.volunteerApplicationsLoading.set(false); },
    });
  }

  reviewVolunteer(application: VolunteerApplicant, status: 'approved' | 'rejected'): void {
    if (this.volunteerReviewingId()) return;
    this.volunteerReviewingId.set(application.id);
    this.volunteerReviewMessage.set('');
    this.auth.reviewVolunteerOrganizationApplication(application.id, status).subscribe({
      next: () => {
        this.volunteerReviewingId.set(null);
        this.volunteerReviewMessage.set(status === 'approved' ? `Solicitud de ${application.volunteerName} aceptada.` : 'Solicitud rechazada.');
        this.loadVolunteerApplications();
      },
      error: (error: Error) => { this.volunteerReviewingId.set(null); this.volunteerApplicationsError.set(error.message || 'No se pudo responder a la solicitud.'); },
    });
  }
  updateSearch(event: Event): void { this.query.set((event.target as HTMLInputElement).value); }
  setCategory(category: string): void { this.selectedCategory.set(category); }
  setSortMode(event: Event): void { this.sortMode.set((event.target as HTMLSelectElement).value as 'recent' | 'expiry' | 'quantity'); }
  openDonation(donation: BeneficiaryDonation): void {
    this.selectedDonation.set(donation);
    this.requestQuantity.set(1);
    this.requestMessage.set('');
    this.requestError.set('');
    this.requestSent.set(false);
    this.section.set('detail');
  }
  goBackToDonations(): void { this.section.set('search'); this.selectedDonation.set(null); }
  setQuantity(event: Event): void { this.requestQuantity.set(Number((event.target as HTMLInputElement).value)); }
  setMessage(event: Event): void { this.requestMessage.set((event.target as HTMLTextAreaElement).value); }

  submitRequest(): void {
    const donation = this.selectedDonation();
    if (!donation || this.requestSending()) return;
    this.requestSending.set(true);
    this.requestError.set('');
    this.requestSent.set(false);
    this.auth.createBeneficiaryDonationRequest(donation.id, this.requestQuantity(), this.requestMessage()).subscribe({
      next: () => {
        this.requestSending.set(false);
        this.requestSent.set(true);
        this.reload();
      },
      error: (reason: Error) => {
        this.requestSending.set(false);
        this.requestError.set(reason.message || 'No se pudo enviar la solicitud. Inténtalo de nuevo.');
      },
    });
  }

  toggleTracking(requestId: string): void {
    this.expandedTrackingId.update((current) => current === requestId ? null : requestId);
    this.confirmationError.set('');
    this.confirmationMessage.set('');
  }

  confirmReceipt(request: BeneficiaryRequest): void {
    if (!request.deliveryId || request.status !== 'accepted' || request.receivedConfirmedAt
      || request.deliveryStatus === 'cancelled' || this.confirmingDeliveryId()) return;
    this.confirmingDeliveryId.set(request.deliveryId);
    this.confirmationError.set('');
    this.confirmationMessage.set('');
    this.auth.confirmBeneficiaryDelivery(request.deliveryId).subscribe({
      next: () => {
        this.confirmingDeliveryId.set(null);
        this.confirmationMessage.set('Recepción confirmada. El donante ya puede ver la confirmación.');
        this.reload();
      },
      error: (reason: Error) => {
        this.confirmingDeliveryId.set(null);
        this.confirmationError.set(reason.message || 'No se pudo confirmar la recepción. Inténtalo de nuevo.');
      },
    });
  }

  canCancelRequest(request: BeneficiaryRequest): boolean {
    return request.status === 'pending' || (request.status === 'accepted'
      && !request.receivedConfirmedAt && ['pending', 'assigned'].includes(request.deliveryStatus ?? 'pending'));
  }

  cancelRequest(request: BeneficiaryRequest): void {
    if (!this.canCancelRequest(request) || this.cancellingRequestId()) return;
    if (!window.confirm('¿Cancelar esta solicitud? Si la entrega aún no comenzó, la cantidad reservada volverá al inventario del donante.')) return;
    this.cancellingRequestId.set(request.id);
    this.cancellationError.set('');
    this.cancellationMessage.set('');
    this.auth.cancelBeneficiaryDonationRequest(request.id).subscribe({
      next: () => {
        this.cancellingRequestId.set(null);
        this.cancellationMessage.set('Solicitud cancelada. Si tenía una reserva segura, el stock volvió a estar disponible.');
        this.reload();
      },
      error: (reason: Error) => {
        this.cancellingRequestId.set(null);
        this.cancellationError.set(reason.message || 'No se pudo cancelar la solicitud.');
      },
    });
  }

  directionsUrl(request: BeneficiaryRequest): string | null {
    const origin = this.mapPlace(request.pickupAddress ?? '', request.pickupCity, request.pickupLatitude, request.pickupLongitude);
    const snapshot = this.data();
    const destination = snapshot ? this.mapPlace(snapshot.organizationAddress, snapshot.organizationCity, null, null) : '';
    if (!origin || !destination) return null;
    return `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(destination)}`;
  }

  private mapPlace(address: string, city: string, latitude: number | null, longitude: number | null): string {
    if (latitude !== null && longitude !== null && Number.isFinite(latitude) && Number.isFinite(longitude)
      && latitude >= -90 && latitude <= 90 && longitude >= -180 && longitude <= 180) return `${latitude},${longitude}`;
    return [address.trim(), city.trim()].filter(Boolean).join(', ');
  }

  handleDonationImageError(donationId: string): void {
    this.failedDonationImages.update((current) => new Set(current).add(donationId));
  }
  donationQuantity(donation: BeneficiaryDonation): string { return `${this.formatNumber(donation.quantity)} ${this.unitLabel(donation.unit)}`; }
  requestQuantityLabel(request: BeneficiaryRequest): string {
    const quantity = request.requestedQuantity ?? request.donationQuantity;
    return `${this.formatNumber(quantity)} ${this.unitLabel(request.unit)}`;
  }
  formatDate(value: string | null): string {
    if (!value) return 'Fecha pendiente';
    return new Intl.DateTimeFormat('es-DO', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(value));
  }
  statusLabel(request: BeneficiaryRequest): string {
    if (request.receivedConfirmedAt) return 'Recepción confirmada';
    if (request.deliveryStatus === 'delivered') return 'Entrega registrada · confirmar recepción';
    if (request.deliveryStatus === 'picked_up') return 'Recogida';
    if (request.deliveryStatus === 'pickup_in_progress') return 'En recogida';
    if (request.deliveryStatus === 'assigned') return 'En coordinación';
    return ({ pending: 'Pendiente', accepted: 'Aceptada', rejected: 'Rechazada', cancelled: 'Cancelada' } as Record<string, string>)[request.status] ?? request.status;
  }
  canConfirmReceipt(request: BeneficiaryRequest): boolean {
    return request.status === 'accepted' && Boolean(request.deliveryId) && !request.receivedConfirmedAt && request.deliveryStatus !== 'cancelled';
  }
  unitLabel(unit: string): string { return ({ unit: 'unidades', portion: 'porciones', box: 'cajas', package: 'paquetes' } as Record<string, string>)[unit] ?? unit; }
  formatNumber(value: number): string { return new Intl.NumberFormat('es-DO', { maximumFractionDigits: 2 }).format(value); }
  receivedSummary(): string {
    const amounts = this.data()?.receivedByUnitThisMonth ?? [];
    return amounts.length ? amounts.map((item) => `${this.formatNumber(item.quantity)} ${this.unitLabel(item.unit)}`).join(' · ') : 'Sin entregas registradas este mes';
  }
}
