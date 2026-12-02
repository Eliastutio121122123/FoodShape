import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { AuthService } from '../../services/auth.service';

interface AppNotification { id: string; title: string; message: string; createdAt: string; readAt: string | null; }

@Component({
  selector: 'app-notification-center',
  templateUrl: './notification-center.component.html',
  styleUrls: ['./notification-center.component.scss'],
})
export class NotificationCenterComponent implements OnInit, OnDestroy {
  private readonly auth = inject(AuthService);
  private refreshTimer?: ReturnType<typeof setInterval>;
  readonly open = signal(false);
  readonly notifications = signal<AppNotification[]>([]);
  readonly loading = signal(true);
  readonly error = signal('');
  readonly busyId = signal<string | null>(null);
  readonly unreadCount = signal(0);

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

  formatDate(value: string): string {
    return new Date(value).toLocaleString('es-DO', { dateStyle: 'short', timeStyle: 'short' });
  }
}
