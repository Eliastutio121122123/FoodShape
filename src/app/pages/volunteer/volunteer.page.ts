import { Component, computed, inject, OnInit, signal } from '@angular/core';
import { IonContent } from '@ionic/angular';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AccountProfile, AuthService, CommunityOrganization, VolunteerDashboardSnapshot, VolunteerDeliveryItem, VolunteerOrganizationApplication } from '../../services/auth.service';
import { NotificationCenterComponent } from '../../components/notification-center/notification-center.component';

type VolunteerSection = 'dashboard' | 'deliveries' | 'organizations' | 'detail' | 'update' | 'history';

@Component({
  selector: 'app-volunteer',
  templateUrl: './volunteer.page.html',
  styleUrls: ['./volunteer.page.scss'],
  imports: [IonContent, RouterLink, NotificationCenterComponent],
})
export class VolunteerPage implements OnInit {
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly auth = inject(AuthService);

  readonly session = this.auth.session;
  readonly section = signal<VolunteerSection>('dashboard');
  readonly menuOpen = signal(false);
  readonly profile = signal<AccountProfile | null>(null);
  readonly dashboard = signal<VolunteerDashboardSnapshot | null>(null);
  readonly dashboardLoading = signal(true);
  readonly dashboardError = signal('');
  readonly selectedDelivery = signal<VolunteerDeliveryItem | null>(null);
  readonly isAvailable = signal(false);
  readonly togglingAvailability = signal(false);
  readonly organizations = signal<CommunityOrganization[]>([]);
  readonly applications = signal<VolunteerOrganizationApplication[]>([]);
  readonly organizationsLoading = signal(false);
  readonly organizationsError = signal('');
  readonly applicationSendingId = signal<string | null>(null);
  readonly applicationMessage = signal('');
  readonly deliveryActionBusy = signal(false);
  readonly deliveryActionError = signal('');
  readonly deliveryActionMessage = signal('');

  // ── Datos derivados del perfil ─────────────────────────────────────
  readonly avatarUrl = computed(() => this.profile()?.avatarUrl ?? this.auth.currentAvatarUrl() ?? null);

  readonly avatarLetter = computed(() => {
    const name = this.profile()?.fullName || this.session()?.email || '';
    return name.slice(0, 1).toUpperCase();
  });

  readonly firstName = computed(() => {
    const full = this.profile()?.fullName?.trim();
    return full ? full.split(' ')[0] : (this.session()?.email ?? 'Voluntario');
  });

  readonly displayName = computed(() =>
    this.profile()?.fullName || this.session()?.email || 'Mi cuenta'
  );

  // ── Datos derivados del dashboard ──────────────────────────────────
  readonly activeCount = computed(() => this.dashboard()?.activeDeliveries.length ?? 0);
  readonly completedThisMonth = computed(() => this.dashboard()?.completedThisMonth ?? 0);
  readonly totalCompleted = computed(() => this.dashboard()?.totalCompleted ?? 0);

  /** Siguiente entrega activa ordenada por pickup_starts_at */
  readonly nextDelivery = computed(() =>
    this.dashboard()?.activeDeliveries[0] ?? null
  );

  readonly welcomeMessage = computed(() => {
    const count = this.activeCount();
    if (count === 0) return 'No tienes entregas asignadas ahora mismo.';
    if (count === 1) return 'Tienes 1 entrega asignada. ¡Gracias por tu ayuda!';
    return `Tienes ${count} entregas asignadas. Gracias por hacer que la ayuda llegue.`;
  });

  ngOnInit(): void {
    const section = this.route.snapshot.queryParamMap.get('section');
    if (section === 'deliveries' || section === 'organizations' || section === 'history') this.select(section);
    this.auth.loadAccountProfile().subscribe({
      next: (p) => {
        this.profile.set(p);
        this.isAvailable.set(p.volunteer?.status === 'available');
      },
      error: () => {},
    });

    this.loadDashboard();
  }

  loadDashboard(): void {
    this.dashboardLoading.set(true);
    this.dashboardError.set('');
    this.auth.loadVolunteerDashboard().subscribe({
      next: (data) => {
        this.dashboard.set(data);
        this.isAvailable.set(data.volunteerStatus === 'available');
        this.dashboardLoading.set(false);
      },
      error: (err: Error) => {
        this.dashboardError.set(err.message || 'No se pudo cargar el panel.');
        this.dashboardLoading.set(false);
      },
    });
  }

  toggleAvailability(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.togglingAvailability.set(true);
    this.auth.updateVolunteerStatus(checked ? 'available' : 'inactive').subscribe({
      next: () => {
        this.isAvailable.set(checked);
        this.togglingAvailability.set(false);
      },
      error: () => {
        // Revertir si falla
        this.isAvailable.set(!checked);
        this.togglingAvailability.set(false);
      },
    });
  }

  openDetail(delivery: VolunteerDeliveryItem): void {
    this.selectedDelivery.set(delivery);
    this.section.set('detail');
  }

  /** Formatea una fecha ISO a hora local "3:30 p. m." */
  formatTime(isoDate: string | null): string {
    if (!isoDate) return '—';
    return new Date(isoDate).toLocaleTimeString('es', { hour: 'numeric', minute: '2-digit', hour12: true });
  }

  formatDateTime(isoDate: string | null): string {
    if (!isoDate) return '—';
    return new Date(isoDate).toLocaleString('es-DO', { dateStyle: 'medium', timeStyle: 'short' });
  }

  /** Etiqueta de estado legible */
  statusLabel(status: string, receivedConfirmedAt: string | null = null): string {
    if (status === 'delivered') return receivedConfirmedAt ? 'Recepción confirmada' : 'Entregada · por confirmar';
    const map: Record<string, string> = {
      pending: 'Disponible para asignar', assigned: 'Asignada',
      pickup_in_progress: 'Recogida en curso', picked_up: 'Alimento recogido',
      cancelled: 'Cancelada',
    };
    return map[status] ?? status;
  }

  nextDeliveryStatus(): 'pickup_in_progress' | 'picked_up' | 'delivered' | null {
    const status = this.selectedDelivery()?.status;
    if (status === 'assigned') return 'pickup_in_progress';
    if (status === 'pickup_in_progress') return 'picked_up';
    if (status === 'picked_up') return 'delivered';
    return null;
  }

  deliveryActionLabel(): string {
    switch (this.nextDeliveryStatus()) {
      case 'pickup_in_progress': return 'Iniciar recogida';
      case 'picked_up': return 'Confirmar alimento recogido';
      case 'delivered': return 'Reportar entrega realizada';
      default: return 'Sin acciones pendientes';
    }
  }

  beginDeliveryUpdate(): void {
    if (!this.nextDeliveryStatus() || this.deliveryActionBusy()) return;
    this.deliveryActionError.set('');
    this.deliveryActionMessage.set('');
    this.section.set('update');
  }

  advanceDelivery(): void {
    const delivery = this.selectedDelivery();
    const nextStatus = this.nextDeliveryStatus();
    if (!delivery || !nextStatus || this.deliveryActionBusy()) return;
    if (nextStatus === 'delivered' && !window.confirm('¿Confirmas que entregaste el alimento a la organización beneficiaria?')) return;

    this.deliveryActionBusy.set(true);
    this.deliveryActionError.set('');
    this.deliveryActionMessage.set('');
    this.auth.updateVolunteerDeliveryStatus(delivery.id, nextStatus).subscribe({
      next: () => {
        const message = nextStatus === 'pickup_in_progress'
          ? 'Recogida iniciada. La organización ya puede ver el avance.'
          : nextStatus === 'picked_up'
            ? 'Recogida confirmada. Cuando llegues, registra la entrega.'
            : 'Entrega reportada. La organización beneficiaria debe confirmar la recepción.';
        this.selectedDelivery.set({ ...delivery, status: nextStatus, deliveredAt: nextStatus === 'delivered' ? new Date().toISOString() : delivery.deliveredAt });
        this.deliveryActionBusy.set(false);
        this.deliveryActionMessage.set(message);
        this.section.set('detail');
        this.loadDashboard();
      },
      error: (error: Error) => {
        this.deliveryActionBusy.set(false);
        this.deliveryActionError.set(error.message || 'No se pudo actualizar la entrega. Inténtalo de nuevo.');
      },
    });
  }

  declineDelivery(): void {
    const delivery = this.selectedDelivery();
    if (!delivery || delivery.status !== 'assigned' || this.deliveryActionBusy()) return;
    if (!window.confirm('¿Liberar esta asignación? La organización podrá asignarla a otro voluntario.')) return;
    this.deliveryActionBusy.set(true);
    this.deliveryActionError.set('');
    this.auth.declineVolunteerDelivery(delivery.id).subscribe({
      next: () => {
        this.deliveryActionBusy.set(false);
        this.deliveryActionMessage.set('Asignación liberada. La organización podrá elegir a otra persona.');
        this.section.set('deliveries');
        this.loadDashboard();
      },
      error: (error: Error) => {
        this.deliveryActionBusy.set(false);
        this.deliveryActionError.set(error.message || 'No se pudo liberar la asignación.');
      },
    });
  }

  select(section: VolunteerSection): void {
    this.section.set(section);
    this.menuOpen.set(false);
    if (section === 'organizations') this.loadOrganizations();
    if (section === 'deliveries' || section === 'history') this.loadDashboard();
  }

  loadOrganizations(): void {
    this.organizationsLoading.set(true);
    this.organizationsError.set('');
    this.auth.loadVolunteerOrganizations().subscribe({
      next: (result) => {
        this.organizations.set(result.organizations);
        this.applications.set(result.applications);
        this.organizationsLoading.set(false);
      },
      error: (error: Error) => {
        this.organizationsError.set(error.message || 'No se pudieron cargar las organizaciones.');
        this.organizationsLoading.set(false);
      },
    });
  }

  applicationFor(organizationId: string): VolunteerOrganizationApplication | null {
    return this.applications().find((application) => application.organizationId === organizationId) ?? null;
  }

  applyToOrganization(organization: CommunityOrganization): void {
    if (this.applicationSendingId()) return;
    this.applicationSendingId.set(organization.id);
    this.applicationMessage.set('');
    this.organizationsError.set('');
    this.auth.submitVolunteerOrganizationApplication(organization.id).subscribe({
      next: () => {
        this.applicationSendingId.set(null);
        this.applicationMessage.set(`Tu solicitud para unirte a ${organization.name} fue enviada.`);
        this.loadOrganizations();
      },
      error: (error: Error) => {
        this.applicationSendingId.set(null);
        this.organizationsError.set(error.message || 'No se pudo enviar la solicitud.');
      },
    });
  }

  applicationStatusLabel(status: VolunteerOrganizationApplication['status']): string {
    return status === 'approved' ? 'Aceptada' : status === 'rejected' ? 'No aceptada' : 'Pendiente';
  }

  organizationTypeLabel(type: CommunityOrganization['organizationType']): string {
    return type === 'donor' ? 'Organización donante' : 'Organización beneficiaria';
  }

  toggleMenu(): void {
    this.menuOpen.update((open) => !open);
  }

  openProfile(): void { void this.router.navigateByUrl('/app/profile'); }
}
