import { Component, computed, inject, signal } from '@angular/core';
import { IonContent } from '@ionic/angular';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import ExcelJS from 'exceljs';
import { NotificationCenterComponent } from '../../components/notification-center/notification-center.component';
import { AccountProfile, AdminDashboardSnapshot, AdminReportSnapshot, AdminUser, AppRole, AuthService, FoodCategory, FoodShareIncident, OrganizationApplication, OrganizationApplicationStatus, OrganizationCategory } from '../../services/auth.service';

type AdminSection = 'dashboard' | 'users' | 'organizations' | 'bans' | 'catalogs' | 'reports' | 'incidents' | 'settings';
type SettingsSubsection = null | 'account' | 'notifications' | 'locale' | 'security';
type Confirmation = { message: string; acceptLabel: string; execute: () => void };
type BanReasonDialog = { key: string; prompt: string; save: (reason: string) => void };
type IncidentDialog = { mode: 'update' | 'moderate'; incident: FoodShareIncident; status: string; publicMessage: string; internalNote: string; decision: string; resolutionSummary: string; moderationReason: string };

@Component({
  selector: 'app-admin',
  templateUrl: './admin.page.html',
  styleUrls: ['./admin.page.scss'],
  imports: [IonContent, RouterLink, FormsModule, NotificationCenterComponent],
})
export class AdminPage {
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);
  readonly pendingOrganizations = this.auth.pendingOrganizations;
  readonly session = this.auth.session;
  readonly dashboard = signal<AdminDashboardSnapshot | null>(null);
  readonly report = signal<AdminReportSnapshot | null>(null);
  readonly reportLoading = signal(false);
  readonly reportExporting = signal(false);
  readonly excelExporting = signal(false);
  readonly reportNotice = signal('');
  readonly reportError = signal('');
  readonly reportPeriod = signal<'month' | 'quarter' | 'halfYear' | 'year'>('month');
  readonly incidents = signal<FoodShareIncident[]>([]);
  readonly pendingIncidentCount = signal(0);
  readonly incidentStatusFilter = signal('');
  readonly incidentCategoryFilter = signal('');
  readonly incidentFromFilter = signal('');
  readonly incidentToFilter = signal('');
  readonly incidentLoading = signal(false);
  readonly incidentError = signal('');
  readonly incidentNotice = signal('');
  readonly incidentBusy = signal<string | null>(null);
  readonly incidentDialog = signal<IncidentDialog | null>(null);
  readonly incidentDialogError = signal('');
  readonly evaluationWindowDays = signal(14);
  readonly savingEvaluationWindow = signal(false);
  readonly foodCategories = signal<FoodCategory[]>([]);
  readonly organizationCategories = signal<OrganizationCategory[]>([]);
  readonly catalogLoading = signal(false);
  readonly catalogSaving = signal(false);
  readonly catalogError = signal('');
  readonly newFoodCategory = signal('');
  readonly newOrganizationCategory = signal('');
  readonly newOrganizationType = signal<'donor' | 'beneficiary'>('donor');
  readonly dashboardLoading = signal(false);
  readonly dashboardError = signal('');
  readonly section = signal<AdminSection>('dashboard');
  readonly menuOpen = signal(false);
  readonly settingsSubsection = signal<SettingsSubsection>(null);
  readonly notificationsEnabled = signal(this.loadNotificationPref());
  readonly settingsSaved = signal(false);
  readonly settingsSavedMessage = signal('');
  readonly accountProfile = signal<AccountProfile | null>(null);
  readonly accountLoading = signal(false);
  readonly accountError = signal('');
  readonly accountEditingName = signal(false);
  readonly accountEditName = signal('');
  readonly accountEditPhone = signal('');
  readonly accountSaving = signal(false);
  readonly passwordCurrent = signal('');
  readonly passwordNew = signal('');
  readonly passwordConfirm = signal('');
  readonly passwordChanging = signal(false);
  readonly passwordError = signal('');
  readonly passwordShowCurrent = signal(false);
  readonly passwordShowNew = signal(false);

  // Notification detailed settings
  readonly notifyNewOrgs = signal(this.loadBoolPref('fs_admin_notify_orgs', true));
  readonly notifyNewUsers = signal(this.loadBoolPref('fs_admin_notify_users', true));
  readonly notifyNewDonations = signal(this.loadBoolPref('fs_admin_notify_donations', true));
  readonly notifyDeliveries = signal(this.loadBoolPref('fs_admin_notify_deliveries', true));
  readonly notifyEmail = signal(this.loadBoolPref('fs_admin_notify_email', false));
  readonly notifyDailyDigest = signal(this.loadBoolPref('fs_admin_notify_digest', false));

  // Locale detailed settings
  readonly localeLanguage = signal(localStorage.getItem('fs_admin_locale_lang') || 'es-DO');
  readonly localeCountry = signal(localStorage.getItem('fs_admin_locale_country') || 'DO');
  readonly localeTimezone = signal(localStorage.getItem('fs_admin_locale_tz') || 'America/Santo_Domingo');
  readonly localeDateFormat = signal(localStorage.getItem('fs_admin_locale_date_format') || 'DD/MM/YYYY');
  readonly localeWeightUnit = signal(localStorage.getItem('fs_admin_locale_weight_unit') || 'kg');
  readonly organizations = signal<OrganizationApplication[]>([]);
  readonly organizationsLoading = signal(false);
  readonly organizationsError = signal('');
  readonly organizationActionError = signal('');
  readonly organizationTab = signal<OrganizationApplicationStatus>('pending');
  readonly organizationSearch = signal('');
  readonly reviewingOrganizationId = signal<string | null>(null);
  readonly openActionMenu = signal<string | null>(null);
  readonly actionLoading = signal<string | null>(null);
  readonly actionError = signal('');
  readonly inspection = signal<{ title: string; details: string[] } | null>(null);
  readonly confirmation = signal<Confirmation | null>(null);
  readonly banReasonDialog = signal<BanReasonDialog | null>(null);
  readonly banReason = signal('');
  readonly banReasonError = signal('');
  readonly visibleOrganizations = computed(() => {
    const search = this.organizationSearch().trim().toLocaleLowerCase();
    return this.organizations().filter((organization) => organization.status === this.organizationTab()
      && (!search || organization.organizationName.toLocaleLowerCase().includes(search)
        || organization.email.toLocaleLowerCase().includes(search)
        || organization.representativeName.toLocaleLowerCase().includes(search)));
  });
  readonly users = signal<AdminUser[]>([]);
  readonly usersLoading = signal(false);
  readonly usersError = signal('');
  readonly userSearch = signal('');
  readonly userRoleFilter = signal<'all' | AppRole>('all');
  readonly userStatusFilter = signal<'all' | 'active' | 'inactive' | 'pending'>('all');
  readonly filteredUsers = computed(() => {
    const search = this.userSearch().trim().toLocaleLowerCase();
    return this.users().filter((user) => {
      const matchesSearch = !search || user.fullName.toLocaleLowerCase().includes(search) || user.email.toLocaleLowerCase().includes(search);
      const matchesRole = this.userRoleFilter() === 'all' || user.role === this.userRoleFilter();
      const matchesStatus = this.userStatusFilter() === 'all' || user.status === this.userStatusFilter();
      return matchesSearch && matchesRole && matchesStatus;
    });
  });
  readonly bannedUsers = computed(() => this.users().filter((user) => user.status === 'inactive'));
  readonly bannedOrganizations = computed(() => this.organizations().filter((organization) => organization.accountStatus === 'inactive'));

  constructor() {
    this.loadOrganizations();
    this.loadUsers();
    this.loadDashboard();
    this.loadCatalogs();
  }

  select(section: AdminSection): void {
    this.section.set(section);
    this.menuOpen.set(false);
    this.settingsSubsection.set(null);
    this.settingsSaved.set(false);
    if (section === 'reports') this.loadReport();
    if (section === 'incidents') void this.loadIncidents();
  }

  async loadIncidents(): Promise<void> {
    this.incidentLoading.set(true); this.incidentError.set('');
    try { const [incidents, allIncidents, days] = await Promise.all([this.auth.loadAdminIncidents({ status: this.incidentStatusFilter(), category: this.incidentCategoryFilter(), from: this.incidentFromFilter() ? new Date(`${this.incidentFromFilter()}T00:00:00`).toISOString() : '', to: this.incidentToFilter() ? new Date(`${this.incidentToFilter()}T23:59:59.999`).toISOString() : '' }), this.auth.loadAdminIncidents(), this.auth.loadReputationEvaluationWindow()]); this.incidents.set(incidents); this.pendingIncidentCount.set(allIncidents.filter((incident) => ['submitted', 'open', 'in_review', 'waiting_for_info'].includes(String(incident.status))).length); this.evaluationWindowDays.set(days); }
    catch (error) { this.incidentError.set(error instanceof Error ? error.message : 'No se pudieron cargar las incidencias.'); }
    finally { this.incidentLoading.set(false); }
  }

  async updateIncident(incident: FoodShareIncident, status: string): Promise<void> {
    this.incidentDialogError.set('');
    this.incidentDialog.set({ mode: 'update', incident, status, publicMessage: '', internalNote: '', decision: '', resolutionSummary: '', moderationReason: '' });
  }

  setIncidentDialogField(field: keyof IncidentDialog, value: string): void {
    this.incidentDialog.update((dialog) => dialog ? { ...dialog, [field]: value } : null);
  }

  closeIncidentDialog(): void {
    if (this.incidentBusy()) return;
    this.incidentDialog.set(null);
    this.incidentDialogError.set('');
  }

  async saveIncidentDialog(): Promise<void> {
    const dialog = this.incidentDialog();
    if (!dialog) return;
    this.incidentDialogError.set('');
    if (dialog.mode === 'moderate') {
      if (dialog.moderationReason.trim().length < 5) { this.incidentDialogError.set('Escribe un motivo de al menos 5 caracteres.'); return; }
      const id = String(dialog.incident['context_id'] ?? '');
      this.incidentBusy.set(dialog.incident.id);
      try {
        await this.auth.moderateReputation(id, true, dialog.moderationReason.trim());
        this.incidentNotice.set('El comentario quedó oculto. La puntuación se mantiene sin cambios.');
        this.incidentDialog.set(null);
      } catch (error) { this.incidentDialogError.set(error instanceof Error ? error.message : 'No se pudo moderar el comentario.'); }
      finally { this.incidentBusy.set(null); }
      return;
    }
    if (dialog.status === 'waiting_for_info' && !dialog.publicMessage.trim()) { this.incidentDialogError.set('Escribe la información que necesitas antes de solicitarla.'); return; }
    const closing = dialog.status === 'resolved' || dialog.status === 'dismissed';
    if (closing && !dialog.decision.trim()) { this.incidentDialogError.set('La decisión documentada es obligatoria para cerrar el caso.'); return; }
    if (closing && !dialog.resolutionSummary.trim()) { this.incidentDialogError.set('Escribe un resumen de cierre para la persona que reportó.'); return; }
    this.incidentBusy.set(dialog.incident.id); this.incidentError.set(''); this.incidentNotice.set('');
    try {
      await this.auth.updateAdminIncident({ id: dialog.incident.id, status: dialog.status, publicMessage: dialog.publicMessage.trim(), internalNote: dialog.internalNote.trim(), decision: dialog.decision.trim(), resolutionSummary: dialog.resolutionSummary.trim() });
      this.incidentNotice.set('El caso se actualizó. Se notificó a la persona si agregaste un mensaje visible.');
      this.incidentDialog.set(null);
      await this.loadIncidents();
    } catch (error) { this.incidentDialogError.set(error instanceof Error ? error.message : 'No se pudo actualizar el caso.'); }
    finally { this.incidentBusy.set(null); }
  }

  async openIncidentEvidence(incident: FoodShareIncident): Promise<void> {
    const path = incident['evidence_path']; if (typeof path !== 'string' || !path) return;
    try { const url = await this.auth.getAdminIncidentEvidenceUrl(path); window.open(url, '_blank', 'noopener'); }
    catch (error) { this.incidentError.set(error instanceof Error ? error.message : 'No se pudo abrir la evidencia privada.'); }
  }

  async moderateReportedComment(incident: FoodShareIncident): Promise<void> {
    const id = String(incident['context_id'] ?? '');
    if (!id || incident['context_type'] !== 'reputation') return;
    this.incidentDialogError.set('');
    this.incidentDialog.set({ mode: 'moderate', incident, status: '', publicMessage: '', internalNote: '', decision: '', resolutionSummary: '', moderationReason: '' });
  }

  async saveEvaluationWindow(): Promise<void> {
    this.savingEvaluationWindow.set(true); this.incidentError.set(''); this.incidentNotice.set('');
    try { await this.auth.saveReputationEvaluationWindow(this.evaluationWindowDays()); this.incidentNotice.set('Plazo de evaluación actualizado.'); }
    catch (error) { this.incidentError.set(error instanceof Error ? error.message : 'No se pudo guardar el plazo.'); }
    finally { this.savingEvaluationWindow.set(false); }
  }

  incidentPublicEvents(incident: FoodShareIncident): { event_type: string; to_status: string | null; public_message: string; created_at: string }[] {
    const events = incident['events'];
    return Array.isArray(events) ? events.filter((event): event is {event_type:string;to_status:string|null;public_message:string;created_at:string} => !!event && typeof event === 'object' && typeof (event as Record<string,unknown>)['public_message'] === 'string') as {event_type:string;to_status:string|null;public_message:string;created_at:string}[] : [];
  }

  incidentStatusLabel(rawStatus: unknown): string { const status = String(rawStatus ?? ''); return ({ submitted: 'Recibido', open: 'Recibido', in_review: 'En revisión', waiting_for_info: 'Espera información', resolved: 'Resuelto', dismissed: 'Descartado' } as Record<string,string>)[status] ?? status; }
  incidentTitle(rawCategory: unknown): string {
    const category = String(rawCategory ?? 'other');
    return ({ delivery: 'Problema con una entrega', food_safety: 'Reporte de seguridad alimentaria', harassment: 'Reporte de conducta inapropiada', fraud: 'Reporte de posible fraude', abuse: 'Reporte de abuso', profile: 'Problema relacionado con un perfil', other: 'Reporte de otro problema' } as Record<string,string>)[category] ?? 'Reporte recibido';
  }
  incidentCreatedAt(incident: FoodShareIncident): string { return String(incident['created_at'] ?? ''); }
  incidentCategoryLabel(rawCategory: unknown): string { const category = String(rawCategory ?? ''); return ({ delivery: 'Entrega', food_safety: 'Seguridad alimentaria', harassment: 'Acoso', fraud: 'Fraude', abuse: 'Abuso', profile: 'Perfil', other: 'Otro' } as Record<string,string>)[category] ?? category; }
  incidentContextLabel(rawContext: unknown): string { const context = String(rawContext ?? 'general'); return ({ delivery: 'Entrega', donation: 'Donación', donation_request: 'Solicitud', profile: 'Perfil de usuario', organization: 'Organización', conversation: 'Conversación', reputation: 'Evaluación', general: 'Reporte general', request: 'Solicitud' } as Record<string,string>)[context] ?? 'Reporte general'; }
  incidentContextReference(rawId: unknown): string { const id = String(rawId ?? ''); return id.length > 12 ? `${id.slice(0,8)}…` : id; }
  incidentReporterName(incident: FoodShareIncident): string { const name = String(incident['reporter_name'] ?? '').trim(); return name || 'Usuario'; }
  incidentReporterEmail(incident: FoodShareIncident): string { return String(incident['reporter_email'] ?? '').trim(); }
  incidentReporterInitial(incident: FoodShareIncident): string { return this.incidentReporterName(incident).slice(0,1).toUpperCase(); }

  toggleMenu(): void {
    this.menuOpen.update((open) => !open);
  }

  openProfile(): void { void this.router.navigateByUrl('/app/profile'); }

  // Settings
  openSettingsSubsection(sub: SettingsSubsection): void { this.settingsSubsection.set(sub); this.settingsSaved.set(false); }
  closeSettingsSubsection(): void { this.settingsSubsection.set(null); this.settingsSaved.set(false); }

  openAccountSubsection(): void {
    this.openSettingsSubsection('account');
    this.loadAccountDetails();
  }

  loadAccountDetails(): void {
    this.accountLoading.set(true);
    this.accountError.set('');
    this.auth.loadAccountProfile().subscribe({
      next: (profile) => { this.accountProfile.set(profile); this.accountLoading.set(false); },
      error: (error: Error) => { this.accountError.set(error.message || 'No se pudo cargar el perfil.'); this.accountLoading.set(false); },
    });
  }

  startEditingName(): void {
    const profile = this.accountProfile();
    this.accountEditName.set(profile?.fullName ?? '');
    this.accountEditPhone.set(profile?.phone ?? '');
    this.accountEditingName.set(true);
  }

  cancelEditingName(): void { this.accountEditingName.set(false); }

  saveAccountName(): void {
    const name = this.accountEditName().trim();
    const phone = this.accountEditPhone().trim();
    if (!name) return;
    this.accountSaving.set(true);
    this.auth.updateAccountProfile(name, phone).subscribe({
      next: () => {
        this.accountSaving.set(false);
        this.accountEditingName.set(false);
        this.loadAccountDetails();
        this.flashSaved('Perfil actualizado.');
      },
      error: (error: Error) => {
        this.accountError.set(error.message || 'No se pudo guardar.');
        this.accountSaving.set(false);
      },
    });
  }

  setAccountEditName(event: Event): void { this.accountEditName.set((event.target as HTMLInputElement).value); }
  setAccountEditPhone(event: Event): void { this.accountEditPhone.set((event.target as HTMLInputElement).value); }
  setPasswordCurrent(event: Event): void { this.passwordCurrent.set((event.target as HTMLInputElement).value); }
  setPasswordNew(event: Event): void { this.passwordNew.set((event.target as HTMLInputElement).value); }
  setPasswordConfirm(event: Event): void { this.passwordConfirm.set((event.target as HTMLInputElement).value); }
  togglePasswordShowCurrent(): void { this.passwordShowCurrent.update((v) => !v); }
  togglePasswordShowNew(): void { this.passwordShowNew.update((v) => !v); }

  changePassword(): void {
    this.passwordError.set('');
    const newPwd = this.passwordNew().trim();
    const confirm = this.passwordConfirm().trim();
    if (!newPwd || newPwd.length < 6) { this.passwordError.set('La nueva contraseña debe tener al menos 6 caracteres.'); return; }
    if (newPwd !== confirm) { this.passwordError.set('Las contraseñas no coinciden.'); return; }
    this.passwordChanging.set(true);
    this.auth.updatePassword(newPwd).subscribe({
      next: () => {
        this.passwordChanging.set(false);
        this.passwordCurrent.set('');
        this.passwordNew.set('');
        this.passwordConfirm.set('');
        this.flashSaved('Contraseña actualizada correctamente.');
      },
      error: (error: Error) => {
        this.passwordError.set(error.message || 'No se pudo cambiar la contraseña.');
        this.passwordChanging.set(false);
      },
    });
  }

  accountCreatedAt(): string {
    const profile = this.accountProfile();
    if (!profile) return '';
    return new Date().toLocaleDateString('es-DO', { day: '2-digit', month: 'long', year: 'numeric' });
  }

  toggleNotifications(): void {
    this.notificationsEnabled.update((v) => !v);
    localStorage.setItem('fs_admin_notifications', this.notificationsEnabled() ? '1' : '0');
    this.flashSaved('Preferencia guardada.');
  }

  private flashSaved(message: string): void {
    this.settingsSavedMessage.set(message);
    this.settingsSaved.set(true);
    setTimeout(() => this.settingsSaved.set(false), 2500);
  }

  toggleNotifyNewOrgs(): void {
    this.notifyNewOrgs.update((v) => !v);
    localStorage.setItem('fs_admin_notify_orgs', this.notifyNewOrgs() ? '1' : '0');
    this.flashSaved('Preferencia de alertas actualizada.');
  }

  toggleNotifyNewUsers(): void {
    this.notifyNewUsers.update((v) => !v);
    localStorage.setItem('fs_admin_notify_users', this.notifyNewUsers() ? '1' : '0');
    this.flashSaved('Preferencia de alertas actualizada.');
  }

  toggleNotifyNewDonations(): void {
    this.notifyNewDonations.update((v) => !v);
    localStorage.setItem('fs_admin_notify_donations', this.notifyNewDonations() ? '1' : '0');
    this.flashSaved('Preferencia de alertas actualizada.');
  }

  toggleNotifyDeliveries(): void {
    this.notifyDeliveries.update((v) => !v);
    localStorage.setItem('fs_admin_notify_deliveries', this.notifyDeliveries() ? '1' : '0');
    this.flashSaved('Preferencia de alertas actualizada.');
  }

  toggleNotifyEmail(): void {
    this.notifyEmail.update((v) => !v);
    localStorage.setItem('fs_admin_notify_email', this.notifyEmail() ? '1' : '0');
    this.flashSaved('Preferencia de alertas actualizada.');
  }

  toggleNotifyDailyDigest(): void {
    this.notifyDailyDigest.update((v) => !v);
    localStorage.setItem('fs_admin_notify_digest', this.notifyDailyDigest() ? '1' : '0');
    this.flashSaved('Preferencia de alertas actualizada.');
  }

  resetNotificationPreferences(): void {
    this.notificationsEnabled.set(true);
    this.notifyNewOrgs.set(true);
    this.notifyNewUsers.set(true);
    this.notifyNewDonations.set(true);
    this.notifyDeliveries.set(true);
    this.notifyEmail.set(false);
    this.notifyDailyDigest.set(false);
    localStorage.setItem('fs_admin_notifications', '1');
    localStorage.setItem('fs_admin_notify_orgs', '1');
    localStorage.setItem('fs_admin_notify_users', '1');
    localStorage.setItem('fs_admin_notify_donations', '1');
    localStorage.setItem('fs_admin_notify_deliveries', '1');
    localStorage.setItem('fs_admin_notify_email', '0');
    localStorage.setItem('fs_admin_notify_digest', '0');
    this.flashSaved('Preferencias de notificaciones restablecidas.');
  }

  setLocaleLanguage(event: Event): void {
    const val = (event.target as HTMLSelectElement).value;
    this.localeLanguage.set(val);
    localStorage.setItem('fs_admin_locale_lang', val);
  }

  setLocaleCountry(event: Event): void {
    const val = (event.target as HTMLSelectElement).value;
    this.localeCountry.set(val);
    localStorage.setItem('fs_admin_locale_country', val);
  }

  setLocaleTimezone(event: Event): void {
    const val = (event.target as HTMLSelectElement).value;
    this.localeTimezone.set(val);
    localStorage.setItem('fs_admin_locale_tz', val);
  }

  setLocaleDateFormat(event: Event): void {
    const val = (event.target as HTMLSelectElement).value;
    this.localeDateFormat.set(val);
    localStorage.setItem('fs_admin_locale_date_format', val);
  }

  setLocaleWeightUnit(event: Event): void {
    const val = (event.target as HTMLSelectElement).value;
    this.localeWeightUnit.set(val);
    localStorage.setItem('fs_admin_locale_weight_unit', val);
  }

  saveLocalePreferences(): void {
    this.flashSaved('Configuración regional guardada exitosamente.');
  }

  private loadBoolPref(key: string, defaultValue: boolean): boolean {
    const val = localStorage.getItem(key);
    if (val === null) return defaultValue;
    return val === '1';
  }

  private loadNotificationPref(): boolean {
    return localStorage.getItem('fs_admin_notifications') !== '0';
  }

  supabaseUrlMasked(): string {
    try {
      const url = new URL((globalThis as typeof globalThis & { FOODSHARE_CONFIG?: { supabaseUrl?: string } }).FOODSHARE_CONFIG?.supabaseUrl ?? '');
      return url.hostname;
    } catch { return 'No configurado'; }
  }

  async signOutFromSettings(): Promise<void> {
    await this.auth.signOut();
    void this.router.navigateByUrl('/login');
  }

  loadDashboard(): void {
    this.dashboardLoading.set(true);
    this.dashboardError.set('');
    this.auth.loadAdminDashboard().subscribe({
      next: (snapshot) => { this.dashboard.set(snapshot); this.dashboardLoading.set(false); },
      error: (error: Error) => { this.dashboardError.set(error.message || 'No se pudieron cargar las metricas.'); this.dashboardLoading.set(false); },
    });
  }

  loadReport(): void {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    if (this.reportPeriod() === 'quarter') start.setMonth(start.getMonth() - 2);
    else if (this.reportPeriod() === 'halfYear') start.setMonth(start.getMonth() - 5);
    else if (this.reportPeriod() === 'year') start.setMonth(0);
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    this.reportLoading.set(true); this.reportError.set('');
    this.auth.loadAdminReport(start.toISOString(), end.toISOString()).subscribe({
      next: (snapshot) => { this.report.set(snapshot); this.reportLoading.set(false); },
      error: (error: Error) => { this.reportError.set(error.message || 'No se pudo generar el reporte.'); this.reportLoading.set(false); },
    });
  }

  setReportPeriod(event: Event): void {
    this.reportPeriod.set((event.target as HTMLSelectElement).value as 'month' | 'quarter' | 'halfYear' | 'year');
    this.loadReport();
  }

  reportPeriodLabel(): string {
    return ({ month: 'Este mes', quarter: 'Ultimos 3 meses', halfYear: 'Ultimos 6 meses', year: 'Este ano' })[this.reportPeriod()];
  }

  async exportExcel(): Promise<void> {
    const report = this.report(); if (!report || this.reportExporting() || !report.donations.length) return;
    this.reportExporting.set(true); this.excelExporting.set(true); this.reportNotice.set(''); this.reportError.set('');
    try {
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'FoodShare'; workbook.subject = `Reporte ${this.reportPeriodLabel()}`;
      workbook.title = 'FoodShare | Informe de donaciones'; workbook.created = new Date();
      const green = '28754A'; const leaf = '75BC68'; const pale = 'EAF4E6'; const border = 'DDE8D9'; const white = 'FFFFFF'; const ink = '294735';
      const addTitle = (sheet: ExcelJS.Worksheet, lastColumn: number, title: string) => {
        sheet.mergeCells(1, 1, 1, lastColumn); const cell = sheet.getCell(1, 1); cell.value = title;
        cell.font = { name: 'Aptos Display', size: 18, bold: true, color: { argb: `FF${white}` } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${green}` } };
        cell.alignment = { vertical: 'middle', horizontal: 'left' }; sheet.getRow(1).height = 34;
        sheet.mergeCells(2, 1, 2, lastColumn); sheet.getCell(2, 1).value = `Periodo: ${this.reportPeriodLabel()}`;
        sheet.getCell(2, 1).font = { name: 'Aptos', size: 11, italic: true, color: { argb: `FF${green}` } };
        sheet.mergeCells(3, 1, 3, lastColumn); sheet.getCell(3, 1).value = `Generado: ${new Intl.DateTimeFormat('es-DO', { dateStyle: 'long', timeStyle: 'short' }).format(new Date())}`;
        sheet.getCell(3, 1).font = { name: 'Aptos', size: 10, color: { argb: 'FF718076' } };
      };
      const styleHeader = (row: ExcelJS.Row) => {
        row.height = 24;
        row.eachCell((cell) => { cell.font = { name: 'Aptos', bold: true, color: { argb: `FF${white}` } }; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${green}` } }; cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }; cell.border = { bottom: { style: 'thin', color: { argb: `FF${border}` } } }; });
      };
      const styleBody = (sheet: ExcelJS.Worksheet, startRow: number, endRow: number, dateColumns: number[] = []) => {
        for (let rowNumber = startRow; rowNumber <= endRow; rowNumber++) {
          const row = sheet.getRow(rowNumber); row.height = 21;
          row.eachCell((cell, column) => {
            cell.font = { name: 'Aptos', size: 10, color: { argb: `FF${ink}` } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowNumber % 2 ? `FF${pale}` : `FF${white}` } };
            cell.border = { bottom: { style: 'hair', color: { argb: `FF${border}` } } };
            cell.alignment = { vertical: 'middle', horizontal: typeof cell.value === 'number' ? 'right' : 'left', wrapText: true };
            if (dateColumns.includes(column) && cell.value instanceof Date) cell.numFmt = 'dd/mm/yyyy';
          });
        }
      };
      const summary = workbook.addWorksheet('Resumen', { properties: { defaultRowHeight: 21 } });
      summary.views = [{ state: 'frozen', ySplit: 3 }];
      summary.columns = [{ width: 34 }, { width: 20 }, { width: 26 }, { width: 30 }, { width: 18 }, { width: 18 }];
      addTitle(summary, 6, 'FOODSHARE | INFORME DE DONACIONES');
      const metricCards = [
        { first: 1, last: 2, label: 'Donaciones publicadas', value: report.donationCount },
        { first: 3, last: 4, label: 'Alimentos estimados (kg)', value: Number(report.estimatedKilograms.toFixed(2)) },
        { first: 5, last: 5, label: 'Donantes participantes', value: report.participatingDonors },
        { first: 6, last: 6, label: 'Entregas completadas', value: report.completedDeliveries },
      ];
      for (const card of metricCards) {
        if (card.first < card.last) summary.mergeCells(5, card.first, 5, card.last);
        summary.mergeCells(6, card.first, 7, card.last);
        const labelCell = summary.getCell(5, card.first); labelCell.value = card.label; labelCell.font = { name: 'Aptos', size: 10, bold: true, color: { argb: `FF${green}` } }; labelCell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        const valueCell = summary.getCell(6, card.first); valueCell.value = card.value; valueCell.font = { name: 'Aptos Display', size: 22, bold: true, color: { argb: `FF${green}` } }; valueCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${pale}` } }; valueCell.alignment = { horizontal: 'center', vertical: 'middle' };
      }
      summary.mergeCells(9, 1, 9, 4); summary.getCell(9, 1).value = 'DONACIONES POR CATEGORIA'; summary.getCell(9, 1).font = { bold: true, color: { argb: `FF${white}` } }; summary.getCell(9, 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${green}` } };
      const categoryHeader = summary.getRow(10); categoryHeader.values = ['Categoria', 'Donaciones', 'Alimentos estimados (kg)', 'Actividad']; styleHeader(categoryHeader);
      report.categoryBreakdown.forEach((item, index) => {
        const row = summary.getRow(11 + index); row.values = [item.name, item.donationCount, Number(item.estimatedKilograms.toFixed(2)), '■'.repeat(Math.max(1, Math.round(item.percent / 10)))];
        styleBody(summary, row.number, row.number); row.getCell(4).font = { name: 'Aptos', bold: true, color: { argb: `FF${leaf}` } };
      });
      const donations = workbook.addWorksheet('Donaciones');
      donations.views = [{ state: 'frozen', ySplit: 4 }];
      donations.columns = [{ width: 30 }, { width: 24 }, { width: 14 }, { width: 18 }, { width: 18 }, { width: 34 }, { width: 22 }, { width: 22 }];
      addTitle(donations, 8, 'FOODSHARE | DONACIONES');
      donations.addTable({ name: 'DonacionesFoodShare', ref: 'A4', headerRow: true, style: { theme: 'TableStyleMedium4', showRowStripes: true }, columns: ['Alimento', 'Categoria', 'Cantidad', 'Unidad de medida', 'Estado', 'Institucion donante', 'Fecha de publicacion', 'Fecha de entrega'].map((name) => ({ name })), rows: report.donations.map((item) => [item.foodName, item.categoryName, item.quantity, item.unit, item.status, item.donorName ?? '', new Date(item.createdAt), item.deliveredAt ? new Date(item.deliveredAt) : '']) });
      styleHeader(donations.getRow(4)); styleBody(donations, 5, report.donations.length + 4, [7, 8]);
      const deliveries = workbook.addWorksheet('Entregas');
      deliveries.views = [{ state: 'frozen', ySplit: 4 }];
      deliveries.columns = [{ width: 30 }, { width: 36 }, { width: 15 }, { width: 18 }, { width: 22 }, { width: 20 }];
      addTitle(deliveries, 6, 'FOODSHARE | ENTREGAS COMPLETADAS');
      deliveries.addTable({ name: 'EntregasFoodShare', ref: 'A4', headerRow: true, style: { theme: 'TableStyleMedium4', showRowStripes: true }, columns: ['Alimento o donacion', 'Institucion correspondiente', 'Cantidad', 'Unidad', 'Fecha de entrega', 'Estado de entrega'].map((name) => ({ name })), rows: report.deliveries.map((item) => [item.foodName, item.donorName, item.quantity, item.unit, new Date(item.deliveredAt), item.status]) });
      styleHeader(deliveries.getRow(4)); styleBody(deliveries, 5, report.deliveries.length + 4, [5]);
      const raw = await workbook.xlsx.writeBuffer(); const data = new Uint8Array(raw as ArrayBufferLike);
      const buffer = new ArrayBuffer(data.byteLength); new Uint8Array(buffer).set(data);
      const url = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      const link = document.createElement('a'); link.href = url; link.download = `foodshare-reporte-${this.reportPeriod()}-${new Date().toISOString().slice(0, 10)}.xlsx`; link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000); this.reportNotice.set('Excel generado correctamente.');
    } catch (error) { this.reportError.set(error instanceof Error ? error.message : 'No se pudo generar el archivo Excel.'); }
    finally { this.excelExporting.set(false); this.reportExporting.set(false); }
  }

  exportDate(value: string): string {
    return new Intl.DateTimeFormat('es-DO', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));
  }

  exportPdf(): void {
    const report = this.report(); if (!report || this.reportExporting() || !report.donations.length) return;
    this.reportExporting.set(true); this.reportNotice.set(''); this.reportError.set('');
    const printWindow = window.open('', '_blank');
    if (!printWindow) { this.reportExporting.set(false); this.reportError.set('El navegador bloqueo la ventana del PDF. Permite las ventanas emergentes e intentalo de nuevo.'); return; }
    const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
    const rows = report.donations.map((item, index) => `<tr><td>${index + 1}</td><td>${escape(item.foodName)}</td><td>${escape(item.categoryName)}</td><td>${escape(item.quantity)} ${escape(item.unit)}</td><td>${escape(item.status)}</td><td>${escape(item.donorName)}</td><td>${escape(this.exportDate(item.createdAt))}</td></tr>`).join('');
    const bars = report.categoryBreakdown.map((item) => `<div class="bar-row"><span>${escape(item.name)}</span><div class="bar"><i style="width:${item.percent}%"></i></div><b>${item.donationCount}</b></div>`).join('');
    const deliveries = report.deliveries.length ? report.deliveries.map((item) => `<tr><td>${escape(item.foodName)}</td><td>${escape(item.donorName)}</td><td>${escape(this.exportDate(item.deliveredAt))}</td></tr>`).join('') : '<tr><td colspan="3">No hay entregas completadas en este periodo.</td></tr>';
    printWindow.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Informe FoodShare</title><style>
      @page{size:A4;margin:18mm 15mm 20mm;@bottom-right{content:"Pagina " counter(page) " de " counter(pages);font:9px Arial;color:#77867a}}*{box-sizing:border-box}body{font:11px Arial,sans-serif;color:#294735;margin:0}header{display:flex;align-items:center;gap:14px;border-bottom:3px solid #28754a;padding:0 0 14px;margin-bottom:18px}header img{width:62px;height:62px;object-fit:contain}header h1{font-size:23px;margin:0 0 5px;color:#1d412e}header p{margin:0;color:#718076}.generated{margin-left:auto;text-align:right;font-size:10px;line-height:1.7;color:#617466}h2{font-size:15px;color:#28754a;margin:20px 0 9px;border-bottom:1px solid #dce9d7;padding-bottom:6px}.metrics{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}.metric{border:1px solid #e0e9dd;background:#f5faf2;border-radius:8px;padding:10px}.metric span{display:block;color:#718076;font-size:9px}.metric b{display:block;font-size:19px;margin-top:6px}.bar-row{display:grid;grid-template-columns:120px 1fr 25px;gap:10px;align-items:center;margin:9px 0}.bar{height:9px;background:#edf2eb;border-radius:9px;overflow:hidden}.bar i{display:block;height:100%;background:#75bc68;border-radius:9px}table{width:100%;border-collapse:collapse;font-size:9px;margin:8px 0 16px}thead{display:table-header-group}tr{break-inside:avoid}th{background:#28754a;color:#fff;text-align:left;padding:8px 6px}td{padding:7px 6px;border-bottom:1px solid #e7ece5}tbody tr:nth-child(even){background:#f3f8f0}.section{break-inside:avoid}footer{position:fixed;bottom:-13mm;left:0;right:0;border-top:1px solid #dce5d9;padding-top:6px;color:#77867a;font-size:9px;display:flex;justify-content:space-between}.muted{color:#718076}@media print{body{print-color-adjust:exact;-webkit-print-color-adjust:exact}}</style></head><body>
      <header><img src="${new URL('assets/foodshare-logo.png', document.baseURI).href}" alt="FoodShare"><div><h1>FoodShare</h1><p>Informe de donaciones y entregas</p></div><div class="generated"><b>Periodo:</b> ${escape(this.reportPeriodLabel())}<br><b>Generado:</b> ${escape(new Intl.DateTimeFormat('es-DO', { dateStyle: 'long', timeStyle: 'short' }).format(new Date()))}</div></header>
      <section class="section"><h2>Resumen general</h2><div class="metrics"><div class="metric"><span>Donaciones publicadas</span><b>${report.donationCount}</b></div><div class="metric"><span>Alimentos estimados</span><b>${escape(this.formattedKilograms(report.estimatedKilograms))} kg</b></div><div class="metric"><span>Donantes participantes</span><b>${report.participatingDonors}</b></div><div class="metric"><span>Entregas completadas</span><b>${report.completedDeliveries}</b></div></div></section>
      <section class="section"><h2>Actividad por categoria</h2>${bars || '<p class="muted">Sin actividad en este periodo.</p>'}</section>
      <h2>Detalle de donaciones (${report.donations.length})</h2><table><thead><tr><th>#</th><th>Alimento</th><th>Categoria</th><th>Cantidad</th><th>Estado</th><th>Institucion donante</th><th>Publicacion</th></tr></thead><tbody>${rows}</tbody></table>
      <h2>Resumen de entregas (${report.deliveries.length})</h2><table><thead><tr><th>Alimento</th><th>Institucion donante</th><th>Fecha de entrega</th></tr></thead><tbody>${deliveries}</tbody></table>
      <footer><span>FoodShare · Informe administrativo</span><span>Generado el ${escape(this.exportDate(new Date().toISOString()))}</span></footer></body></html>`);
    printWindow.document.close();
    printWindow.onload = () => { printWindow.focus(); printWindow.print(); this.reportNotice.set('Informe listo. En el dialogo, elige Guardar como PDF.'); this.reportExporting.set(false); };
  }

  donationCount(): number {
    const dashboard = this.dashboard();
    return dashboard ? dashboard.availableDonations + dashboard.reservedDonations + dashboard.inDeliveryDonations : 0;
  }

  donationStatusGradient(): string {
    const dashboard = this.dashboard();
    if (!dashboard) return 'conic-gradient(#e7ece7 0 100%)';
    const total = this.donationCount();
    if (!total) return 'conic-gradient(#e7ece7 0 100%)';
    const availableEnd = (dashboard.availableDonations / total) * 100;
    const reservedEnd = availableEnd + (dashboard.reservedDonations / total) * 100;
    return `conic-gradient(#2e7d4b 0 ${availableEnd}%, #f6a33f ${availableEnd}% ${reservedEnd}%, #8abce5 ${reservedEnd}% 100%)`;
  }

  formattedKilograms(value: number): string { return new Intl.NumberFormat('es-DO', { maximumFractionDigits: 1 }).format(value); }
  recentAge(value: string): string {
    const minutes = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 60000));
    if (minutes < 1) return 'Hace un momento';
    if (minutes < 60) return `Hace ${minutes} min`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `Hace ${hours} h`;
    return `Hace ${Math.floor(hours / 24)} d`;
  }

  loadUsers(): void {
    this.usersLoading.set(true);
    this.usersError.set('');
    this.auth.loadAdminUsers().subscribe({
      next: (users) => { this.users.set(users); this.usersLoading.set(false); },
      error: (error: Error) => { this.usersError.set(error.message || 'No se pudieron cargar los usuarios.'); this.usersLoading.set(false); },
    });
  }


  loadOrganizations(): void {
    this.organizationsLoading.set(true);
    this.organizationsError.set('');
    this.auth.loadAdminOrganizations().subscribe({
      next: (organizations) => {
        this.organizations.set(organizations);
        this.auth.setPendingOrganizations(organizations.filter((organization) => organization.status === 'pending'));
        this.organizationsLoading.set(false);
      },
      error: (error: Error) => { this.organizationsError.set(error.message || 'No se pudieron cargar las instituciones.'); this.organizationsLoading.set(false); },
    });
  }

  loadCatalogs(): void {
    this.catalogLoading.set(true); this.catalogError.set('');
    const foods = new Promise<FoodCategory[] | null>((resolve) => this.auth.loadFoodCategories(true).subscribe({ next: resolve, error: () => resolve(null) }));
    const organizations = new Promise<OrganizationCategory[] | null>((resolve) => this.auth.loadOrganizationCategories(true).subscribe({ next: resolve, error: () => resolve(null) }));
    Promise.all([foods, organizations]).then(([foodRows, organizationRows]) => {
      if (foodRows) this.foodCategories.set(foodRows);
      if (organizationRows) this.organizationCategories.set(organizationRows);
      if (!foodRows || !organizationRows) this.catalogError.set('No se pudieron cargar todos los catalogos. Aplica la migracion supabase/migrations/20261025000000_foodshare_admin_catalogs.sql en Supabase y vuelve a actualizar.');
    }).finally(() => this.catalogLoading.set(false));
  }

  setNewFoodCategory(event: Event): void { this.newFoodCategory.set((event.target as HTMLInputElement).value); }
  setNewOrganizationCategory(event: Event): void { this.newOrganizationCategory.set((event.target as HTMLInputElement).value); }
  setNewOrganizationType(event: Event): void { this.newOrganizationType.set((event.target as HTMLSelectElement).value as 'donor' | 'beneficiary'); }
  addFoodCategory(): void {
    const name = this.newFoodCategory().trim(); if (!name || this.catalogSaving()) return;
    this.saveCatalog(this.auth.addFoodCategory(name), () => { this.newFoodCategory.set(''); this.loadCatalogs(); });
  }
  toggleFoodCategory(category: FoodCategory): void { this.saveCatalog(this.auth.setFoodCategoryActive(category.id, !category.active), () => this.loadCatalogs()); }
  addOrganizationCategory(): void {
    const name = this.newOrganizationCategory().trim(); if (!name || this.catalogSaving()) return;
    this.saveCatalog(this.auth.addOrganizationCategory(this.newOrganizationType(), name), () => { this.newOrganizationCategory.set(''); this.loadCatalogs(); });
  }
  toggleOrganizationCategory(category: OrganizationCategory): void { this.saveCatalog(this.auth.setOrganizationCategoryActive(category.id, !category.active), () => this.loadCatalogs()); }
  organizationCategoriesFor(type: string): OrganizationCategory[] { return this.organizationCategories().filter((category) => category.organizationType === type); }
  private saveCatalog(operation: import('rxjs').Observable<void>, onSuccess: () => void): void {
    this.catalogSaving.set(true); this.catalogError.set('');
    operation.subscribe({ next: () => { this.catalogSaving.set(false); onSuccess(); }, error: (error: Error) => { this.catalogError.set(error.message || 'No se pudo guardar el catalogo.'); this.catalogSaving.set(false); } });
  }
  selectOrganizationTab(status: OrganizationApplicationStatus): void { this.organizationTab.set(status); this.organizationActionError.set(''); }
  setOrganizationSearch(event: Event): void { this.organizationSearch.set((event.target as HTMLInputElement).value); }
  organizationCount(status: OrganizationApplicationStatus): number { return this.organizations().filter((organization) => organization.status === status).length; }
  organizationStatusLabel(status: OrganizationApplicationStatus): string { return ({ pending: 'Pendiente', approved: 'Verificada', rejected: 'Rechazada' })[status]; }

  setUserSearch(event: Event): void { this.userSearch.set((event.target as HTMLInputElement).value); }
  setUserRoleFilter(event: Event): void { this.userRoleFilter.set((event.target as HTMLSelectElement).value as 'all' | AppRole); }
  setUserStatusFilter(event: Event): void { this.userStatusFilter.set((event.target as HTMLSelectElement).value as 'all' | 'active' | 'inactive' | 'pending'); }
  roleLabel(role: AppRole): string { return ({ admin: 'Administracion', donor: 'Donante', beneficiary: 'Organización beneficiaria', volunteer: 'Voluntariado', person: 'Personas necesitadas' })[role]; }
  statusLabel(status: string): string { return ({ active: 'Activo', inactive: 'Inactivo', pending: 'Pendiente' })[status as 'active' | 'inactive' | 'pending'] ?? status; }
  registrationDate(value: string): string { return new Date(value).toLocaleDateString('es-DO', { day: '2-digit', month: 'short', year: 'numeric' }); }
  toggleActionMenu(key: string): void { this.openActionMenu.update((open) => open === key ? null : key); }
  closeInspection(): void { this.inspection.set(null); }

  inspectUser(user: AdminUser): void {
    this.openActionMenu.set(null);
    this.inspection.set({ title: user.fullName, details: [`Correo: ${user.email}`, `Rol: ${this.roleLabel(user.role)}`, `Estado: ${this.statusLabel(user.status)}`, `Registro: ${this.registrationDate(user.createdAt)}`] });
  }

  inspectOrganization(organization: OrganizationApplication): void {
    this.openActionMenu.set(null);
    this.inspection.set({ title: organization.organizationName, details: [`Correo: ${organization.email}`, `Representante: ${organization.representativeName}`, `RNC: ${organization.rnc || 'No indicado'}`, `Dirección: ${organization.address}${organization.city ? ', ' + organization.city : ''}`] });
  }

  toggleUserBan(user: AdminUser): void {
    const banned = user.status !== 'inactive';
    this.confirmation.set({
      message: `${banned ? '¿Banear' : '¿Desbanear'} a ${user.fullName}?`, acceptLabel: banned ? 'Banear' : 'Desbanear',
      execute: () => this.openBanReasonDialog(`user:${user.id}`, `Motivo para ${banned ? 'banear' : 'desbanear'} a ${user.fullName}`, (reason) => this.updateAction(`user:${user.id}`, this.auth.setUserBanned(user.id, banned, reason), () => this.users.update((items) => items.map((item) => item.id === user.id ? { ...item, status: banned ? 'inactive' : 'active' } : item)))),
    });
  }

  toggleOrganizationBan(organization: OrganizationApplication): void {
    const banned = organization.accountStatus !== 'inactive';
    this.confirmation.set({
      message: `${banned ? '¿Banear' : '¿Desbanear'} a ${organization.organizationName}?`, acceptLabel: banned ? 'Banear' : 'Desbanear',
      execute: () => this.openBanReasonDialog(`organization:${organization.id}`, `Motivo para ${banned ? 'banear' : 'desbanear'} a ${organization.organizationName}`, (reason) => this.updateAction(`organization:${organization.id}`, this.auth.setOrganizationBanned(organization.id, banned, reason), () => this.organizations.update((items) => items.map((item) => item.id === organization.id ? { ...item, accountStatus: banned ? 'inactive' : 'active' } : item)))),
    });
  }

  private openBanReasonDialog(key: string, prompt: string, save: (reason: string) => void): void {
    this.banReason.set('');
    this.banReasonError.set('');
    this.banReasonDialog.set({ key, prompt, save });
  }

  cancelBanReason(): void { this.banReasonDialog.set(null); this.banReasonError.set(''); }

  saveBanReason(): void {
    const dialog = this.banReasonDialog();
    const reason = this.banReason().trim();
    if (!dialog) return;
    if (reason.length < 10) { this.banReasonError.set('Escribe un motivo de al menos 10 caracteres.'); return; }
    this.banReasonDialog.set(null);
    dialog.save(reason);
  }

  deleteUser(user: AdminUser): void {
    this.confirmation.set({
      message: `¿Eliminar definitivamente a ${user.fullName}? Esta acción no se puede deshacer.`, acceptLabel: 'Eliminar',
      execute: () => this.updateAction(`user:${user.id}`, this.auth.deleteAdminUser(user.id), () => this.users.update((items) => items.filter((item) => item.id !== user.id))),
    });
  }

  deleteOrganization(organization: OrganizationApplication): void {
    this.confirmation.set({
      message: `¿Eliminar definitivamente a ${organization.organizationName}? Esta acción no se puede deshacer.`, acceptLabel: 'Eliminar',
      execute: () => this.updateAction(`organization:${organization.id}`, this.auth.deleteAdminOrganization(organization.id), () => this.organizations.update((items) => items.filter((item) => item.id !== organization.id))),
    });
  }

  cancelConfirmation(): void { this.confirmation.set(null); }
  confirmAction(): void {
    const confirmation = this.confirmation();
    this.confirmation.set(null);
    confirmation?.execute();
  }

  private updateAction(key: string, operation: import('rxjs').Observable<void>, onSuccess: () => void): void {
    this.actionError.set(''); this.openActionMenu.set(null); this.actionLoading.set(key);
    operation.subscribe({ next: () => { onSuccess(); this.actionLoading.set(null); }, error: (error: Error) => { this.actionError.set(error.message || 'No se pudo completar la acción.'); this.actionLoading.set(null); } });
  }

  approveOrganization(id: string): void { this.reviewOrganization(id, 'approved'); }
  rejectOrganization(id: string): void { this.reviewOrganization(id, 'rejected'); }

  private reviewOrganization(id: string, status: 'approved' | 'rejected'): void {
    this.organizationActionError.set('');
    this.reviewingOrganizationId.set(id);
    this.auth.reviewOrganization(id, status).subscribe({
      next: () => {
        const updated = this.organizations().map((organization) => organization.id === id ? { ...organization, status } : organization);
        this.organizations.set(updated);
        this.auth.setPendingOrganizations(updated.filter((organization) => organization.status === 'pending'));
        this.reviewingOrganizationId.set(null);
      },
      error: (error: Error) => {
        this.organizationActionError.set(error.message || 'No se pudo actualizar la institucion.');
        this.reviewingOrganizationId.set(null);
      },
    });
  }
}
