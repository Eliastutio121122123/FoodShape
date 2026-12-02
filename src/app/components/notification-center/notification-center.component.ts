import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService } from '../../services/auth.service';

interface AppNotification { id: string; title: string; message: string; createdAt: string; readAt: string | null; relatedDonationId: string | null; }

@Component({
  selector: 'app-notification-center',
  templateUrl: './notification-center.component.html',
  styleUrls: ['./notification-center.component.scss'],
})
export class NotificationCenterComponent implements OnInit, OnDestroy {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private refreshTimer?: ReturnType<typeof setInterval>;
  readonly open = signal(false);
  readonly notifications = signal<AppNotification[]>([]);
  readonly loading = signal(true);
  readonly error = signal('');
  readonly busyId = signal<string | null>(null);
  readonly unreadCount = signal(0);
  readonly detailId = signal<string | null>(null);

  ngOnInit(): void {
    void this.refresh();
    this.refreshTimer = setInterval(() => void this.refresh(), 30_000);
  }

  ngOnDestroy(): void { if (this.refreshTimer) clearInterval(this.refreshTimer); }

  async refresh(): Promise<void> {
    this.loading.set(true);
    try {
      const rows = await this.auth.loadNotifications();
      this.notifications.set(rows);
      this.unreadCount.set(rows.filter((row) => !row.readAt).length);
      this.error.set('');
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'No se pudieron cargar las notificaciones.');
    } finally { this.loading.set(false); }
  }

  async toggle(): Promise<void> {
    this.open.update((value) => !value);
    if (this.open()) { this.loading.set(true); await this.refresh(); this.loading.set(false); }
  }

  async markRead(item: AppNotification): Promise<void> {
    if (item.readAt || this.busyId()) return;
    this.busyId.set(item.id);
    try { await this.auth.markNotificationRead(item.id); await this.refresh(); }
    catch (error) { this.error.set(error instanceof Error ? error.message : 'No se pudo marcar como vista.'); }
    finally { this.busyId.set(null); }
  }

  async markAllRead(): Promise<void> {
    if (!this.unreadCount() || this.busyId()) return;
    this.busyId.set('all');
    try { await this.auth.markAllNotificationsRead(); await this.refresh(); }
    catch (error) { this.error.set(error instanceof Error ? error.message : 'No se pudieron marcar como vistas.'); }
    finally { this.busyId.set(null); }
  }

  async remove(item: AppNotification): Promise<void> {
    if (this.busyId()) return;
    this.busyId.set(item.id);
    try { await this.auth.deleteNotification(item.id); this.notifications.update((rows) => rows.filter((row) => row.id !== item.id)); await this.refresh(); }
    catch (error) { this.error.set(error instanceof Error ? error.message : 'No se pudo borrar la notificación.'); }
    finally { this.busyId.set(null); }
  }

  destination(item: AppNotification): { url: string; label: string } | null {
    const text = `${item.title} ${item.message}`.replace(/\\u([0-9a-f]{4})/gi, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))).toLocaleLowerCase();
    const role = this.auth.currentRole();
    if (text.includes('chat') || text.includes('mensaje')) return { url: '/app/chat', label: 'Abrir conversación' };
    if (text.includes('donaci') || text.includes('alimento')) {
      if (role === 'person') return { url: item.relatedDonationId ? `/app/person?section=offers&donation=${encodeURIComponent(item.relatedDonationId)}` : '/app/person?section=offers', label: item.relatedDonationId ? 'Ver donación' : 'Ver donaciones' };
      if (role === 'donor') return { url: '/app/donor?section=donations', label: 'Ver mis donaciones' };
      if (role === 'beneficiary') return { url: '/app/beneficiary?section=search', label: 'Ver donaciones' };
      if (role === 'volunteer') return { url: '/app/volunteer?section=deliveries', label: 'Ver entregas' };
    }
    if (text.includes('solicitud') || text.includes('raci')) {
      if (role === 'person') return { url: '/app/person?section=rations', label: 'Ver mis solicitudes' };
      if (role === 'donor' || role === 'beneficiary') return { url: '/app/aid-requests', label: 'Ver solicitudes' };
      if (role === 'volunteer') return { url: '/app/volunteer?section=organizations', label: 'Ver solicitudes' };
    }
    if (text.includes('entrega') || text.includes('recogida') || text.includes('voluntari')) {
      if (role === 'volunteer') return { url: '/app/volunteer?section=deliveries', label: 'Ver entregas' };
      if (role === 'donor' || role === 'beneficiary') return { url: '/app/aid-requests', label: 'Ver actividad' };
    }
    if (text.includes('organizaci') || text.includes('verificaci') || text.includes('aprob')) {
      if (role === 'admin') return { url: '/app/admin', label: 'Abrir administración' };
      if (role === 'donor' || role === 'beneficiary') return { url: '/app/profile', label: 'Ver mi perfil' };
    }
    return null;
  }

  async openActivity(item: AppNotification): Promise<void> {
    const destination = this.destination(item);
    if (!destination) { this.detailId.set(item.id); return; }
    this.error.set('');
    if (!item.readAt) await this.markRead(item);
    if (this.error()) return;
    this.open.set(false);
    await this.router.navigateByUrl(destination.url);
  }

  async toggleDetails(item: AppNotification): Promise<void> {
    if (this.detailId() !== item.id && !item.readAt) {
      this.error.set('');
      await this.markRead(item);
      if (this.error()) return;
    }
    this.detailId.update((id) => id === item.id ? null : item.id);
  }

  formatDate(value: string): string {
    return new Date(value).toLocaleString('es-DO', { dateStyle: 'short', timeStyle: 'short' });
  }
}
