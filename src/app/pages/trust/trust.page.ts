import { Component, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { IonContent } from '@ionic/angular';
import { AuthService, FoodShareIncident, ReputationTask } from '../../services/auth.service';

type RatingTask = ReputationTask & { score: number; communication: number; reliability: number; care: number; comment: string; saving?: boolean; saved?: boolean; error?: string };
type EvaluationDelivery = { id: string; foodName: string; confirmedAt: string; pendingCount: number };

@Component({
  selector: 'app-trust', templateUrl: './trust.page.html', styleUrls: ['./trust.page.scss'],
  imports: [IonContent, FormsModule, RouterLink, DatePipe],
})
export class TrustPage {
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  readonly tasks = signal<RatingTask[]>([]);
  readonly selectedDeliveryId = signal('');
  readonly evaluationDeliveries = computed<EvaluationDelivery[]>(() => {
    const deliveries = new Map<string, EvaluationDelivery>();
    for (const task of this.tasks()) {
      const current = deliveries.get(task.delivery_id);
      if (current) current.pendingCount += 1;
      else deliveries.set(task.delivery_id, { id: task.delivery_id, foodName: task.food_name, confirmedAt: task.confirmed_at, pendingCount: 1 });
    }
    return [...deliveries.values()].sort((a, b) => Date.parse(b.confirmedAt) - Date.parse(a.confirmedAt));
  });
  readonly selectedEvaluationDelivery = computed(() => this.evaluationDeliveries().find((delivery) => delivery.id === this.selectedDeliveryId()) ?? null);
  readonly selectedDeliveryTasks = computed(() => this.tasks().filter((task) => task.delivery_id === this.selectedDeliveryId()));
  readonly incidents = signal<FoodShareIncident[]>([]);
  readonly summaries = signal<{ label: string; average: number | null; count: number; criteria: { name: string; average: number; count: number }[]; reviews: { id: string; score: number; comment: string | null; created_at: string }[] }[]>([]);
  readonly loading = signal(true);
  readonly error = signal('');
  readonly notice = signal('');
  readonly saving = signal(false);
  readonly category = signal('other');
  readonly description = signal('');
  readonly file = signal<File | null>(null);
  readonly contextType = signal('general');
  readonly contextId = signal<string | null>(null);
  readonly reportedProfileId = signal<string | null>(null);
  readonly reportedOrganizationId = signal<string | null>(null);

  constructor() {
    this.contextType.set(this.route.snapshot.queryParamMap.get('contextType') || 'general');
    this.contextId.set(this.route.snapshot.queryParamMap.get('contextId'));
    this.reportedProfileId.set(this.route.snapshot.queryParamMap.get('reportedProfileId'));
    this.reportedOrganizationId.set(this.route.snapshot.queryParamMap.get('reportedOrganizationId'));
    const category = this.route.snapshot.queryParamMap.get('category');
    if (category && ['delivery','food_safety','harassment','fraud','abuse','profile','other'].includes(category)) this.category.set(category);
    void this.load();
  }

  async load(): Promise<void> {
    this.loading.set(true); this.error.set('');
    try {
      const [tasks, incidents, rawSummaries] = await Promise.all([this.auth.loadReputationTasks(), this.auth.loadMyIncidents(), this.auth.loadMyReputationSummaries()]);
      const ratingTasks = tasks.map((task) => ({ ...task, score: 5, communication: 5, reliability: 5, care: 5, comment: '' }));
      this.tasks.set(ratingTasks);
      if (this.selectedDeliveryId() && !ratingTasks.some((task) => task.delivery_id === this.selectedDeliveryId())) this.selectedDeliveryId.set('');
      this.incidents.set(incidents);
      this.summaries.set(rawSummaries.map(({ label, data }) => {
        const criteria = (data['criteria'] ?? {}) as Record<string,{average:number;count:number}>;
        return { label, average: typeof data['average'] === 'number' ? data['average'] : null, count: Number(data['count'] ?? 0), criteria: Object.entries(criteria).map(([name,value]) => ({ name, ...value })).sort((a,b) => b.average-a.average), reviews: (data['reviews'] ?? []) as { id:string; score:number; comment:string|null; created_at:string }[] };
      }));
    } catch (error) { this.error.set(error instanceof Error ? error.message : 'No pudimos cargar tus datos.'); }
    finally { this.loading.set(false); }
  }

  async submitRating(task: RatingTask): Promise<void> {
    task.saving = true; task.error = '';
    try {
      await this.auth.submitReputation({ deliveryId: task.delivery_id, targetType: task.target_type, targetId: task.target_id, score: task.score, criteria: { comunicacion: task.communication, cumplimiento: task.reliability, trato: task.care }, comment: task.comment });
      this.notice.set('Evaluación enviada. La publicaremos sin mostrar quién la escribió.');
      this.tasks.update((items) => items.filter((item) => item !== task));
      if (!this.tasks().some((item) => item.delivery_id === task.delivery_id)) this.selectedDeliveryId.set('');
    } catch (error) { task.error = error instanceof Error ? error.message : 'No se pudo enviar la evaluación.'; }
    finally { task.saving = false; }
  }

  onFile(event: Event): void { this.file.set((event.target as HTMLInputElement).files?.[0] ?? null); }

  async submitIncident(): Promise<void> {
    this.saving.set(true); this.error.set(''); this.notice.set('');
    try {
      const evidencePath = this.file() ? await this.auth.uploadIncidentEvidence(this.file()!) : null;
      await this.auth.submitIncident({ category: this.category(), contextType: this.contextType(), contextId: this.contextId(), description: this.description(), reportedProfileId: this.reportedProfileId(), reportedOrganizationId: this.reportedOrganizationId(), evidencePath });
      this.description.set(''); this.file.set(null); this.notice.set('Reporte enviado. Puedes seguir su estado aquí; la evidencia solo la verá el equipo autorizado.');
      await this.load();
    } catch (error) { this.error.set(error instanceof Error ? error.message : 'No se pudo enviar el reporte.'); }
    finally { this.saving.set(false); }
  }

  statusLabel(status: string): string { return ({ submitted: 'Recibido', open: 'Recibido', in_review: 'En revisión', waiting_for_info: 'Esperamos información', resolved: 'Resuelto', dismissed: 'Cerrado' } as Record<string,string>)[status] ?? status; }
  categoryLabel(category: string): string { return ({ delivery: 'Entrega', food_safety: 'Seguridad alimentaria', harassment: 'Acoso', fraud: 'Fraude', abuse: 'Abuso', profile: 'Perfil', other: 'Otro' } as Record<string,string>)[category] ?? category; }
  contextLabel(): string { return ({ delivery: 'Entrega', request: 'Solicitud', donation: 'Donación', conversation: 'Conversación', profile: 'Perfil', organization: 'Organización', reputation: 'Evaluación', general: 'General' } as Record<string,string>)[this.contextType()] ?? 'General'; }
  publicEvents(incident: FoodShareIncident): { event_type: string; public_message: string; created_at: string }[] {
    const events = incident['events'];
    return Array.isArray(events) ? events.filter((event): event is {event_type:string;public_message:string;created_at:string} => !!event && typeof event === 'object' && typeof (event as Record<string,unknown>)['public_message'] === 'string') as {event_type:string;public_message:string;created_at:string}[] : [];
  }
}
