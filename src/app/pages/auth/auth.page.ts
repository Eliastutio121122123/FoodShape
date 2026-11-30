import { Component, DestroyRef, inject, signal } from '@angular/core';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { NavigationEnd, Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { filter, map } from 'rxjs';
import { AppRole, AuthService } from '../../services/auth.service';

type RegistrationRole = 'donor' | 'beneficiary' | 'volunteer' | 'person';

const phonePattern = /^(?:\+?1[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?){2}\d{4}$/;
const rncPattern = /^\d{3}-?\d{5}-?\d$/;

@Component({
  selector: 'app-auth',
  templateUrl: './auth.page.html',
  styleUrls: ['./auth.page.scss'],
  imports: [ReactiveFormsModule, RouterLink],
})
export class AuthPage {
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);
  private readonly formBuilder = inject(FormBuilder).nonNullable;
  private readonly destroyRef = inject(DestroyRef);

  readonly isRegister = toSignal(
    this.router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      map(() => this.router.url.includes('register')),
    ),
    { initialValue: this.router.url.includes('register') },
  );
  readonly selectedRole = signal<RegistrationRole | null>(null);
  readonly submitted = signal(false);
  readonly loginError = signal('');
  readonly googleError = signal('');
  readonly googleLoading = signal(false);
  readonly registrationMessage = signal('');
  readonly registrationError = signal('');
  readonly organizationCategories = signal<import('../../services/auth.service').OrganizationCategory[]>([]);
  readonly catalogError = signal('');
  readonly showPassword = signal(false);
  readonly authView = signal<'login' | 'forgot' | 'reset'>('login');
  readonly recoveryLoading = signal(false);
  readonly recoveryMessage = signal('');
  readonly recoveryError = signal('');
  readonly newPassword = signal('');
  readonly confirmNewPassword = signal('');
  readonly passwordUpdated = signal(false);
  private handlingAuthCallback = false;

  togglePasswordVisibility(): void {
    this.showPassword.update((visible) => !visible);
  }

  readonly loginForm = this.formBuilder.group({
    email: ['', [Validators.required, Validators.email]],
    password: ['', [Validators.required, Validators.minLength(8)]],
  });
  readonly donorForm = this.formBuilder.group({
    organizationName: ['', [Validators.required, Validators.minLength(2), Validators.maxLength(150)]],
    rnc: ['', [Validators.required, Validators.pattern(rncPattern)]],
    email: ['', [Validators.required, Validators.email]],
    password: ['', [Validators.required, Validators.minLength(8)]],
    phone: ['', [Validators.required, Validators.pattern(phonePattern)]],
    address: ['', [Validators.required, Validators.minLength(8), Validators.maxLength(250)]],
    city: ['', [Validators.required, Validators.minLength(2), Validators.maxLength(100)]],
    representativeName: ['', [Validators.required, Validators.minLength(3), Validators.maxLength(150)]],
    institutionType: ['', Validators.required],
  });
  readonly beneficiaryForm = this.formBuilder.group({
    organizationName: ['', [Validators.required, Validators.minLength(2), Validators.maxLength(150)]],
    institutionType: ['', Validators.required],
    otherInstitutionType: [''],
    rnc: ['', Validators.pattern(rncPattern)],
    email: ['', [Validators.required, Validators.email]],
    password: ['', [Validators.required, Validators.minLength(8)]],
    phone: ['', [Validators.required, Validators.pattern(phonePattern)]],
    address: ['', [Validators.required, Validators.minLength(8), Validators.maxLength(250)]],
    city: ['', [Validators.required, Validators.minLength(2), Validators.maxLength(100)]],
    representativeName: ['', [Validators.required, Validators.minLength(3), Validators.maxLength(150)]],
  });
  readonly volunteerForm = this.formBuilder.group({
    fullName: ['', [Validators.required, Validators.minLength(3), Validators.maxLength(150)]],
    email: ['', [Validators.required, Validators.email]],
    password: ['', [Validators.required, Validators.minLength(8)]],
    phone: ['', [Validators.required, Validators.pattern(phonePattern)]],
    transportType: ['', Validators.required],
    otherTransportType: [''],
    availabilityZone: ['', [Validators.required, Validators.minLength(3), Validators.maxLength(100)]],
    volunteerAgreement: [false, Validators.requiredTrue],
  });
  readonly personForm = this.formBuilder.group({
    fullName: ['', [Validators.required, Validators.minLength(3), Validators.maxLength(150)]],
    email: ['', [Validators.required, Validators.email]],
    password: ['', [Validators.required, Validators.minLength(8)]],
    phone: ['', [Validators.required, Validators.pattern(phonePattern)]],
    city: ['', [Validators.required, Validators.minLength(2), Validators.maxLength(100)]],
  });

  constructor() {
    this.router.events.pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd), takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.handleAuthCallback());
  }

  ngOnInit(): void {
    if (this.router.url.startsWith('/reset-password')) this.authView.set('reset');
    this.handleAuthCallback();
    this.auth.loadOrganizationCategories().subscribe({ next: (items) => this.organizationCategories.set(items), error: (error: Error) => this.catalogError.set(error.message || 'No se pudieron cargar los tipos de organizacion.') });
  }

  selectRole(role: RegistrationRole): void { this.selectedRole.set(role); this.submitted.set(false); }
  resetRole(): void { this.selectedRole.set(null); this.submitted.set(false); this.registrationMessage.set(''); }
  submitLogin(): void {
    this.loginError.set('');
    this.submit(this.loginForm);
    if (this.loginForm.invalid) return;
    const { email, password } = this.loginForm.getRawValue();
    this.auth.login(email, password).subscribe({
      next: (result) => {
        this.auth.signIn(result.email, result.role);
        void this.router.navigateByUrl(`/app/${result.role}`);
      },
      error: (error: { status?: number; code?: string; message?: string }) => {
        const code = error.code?.toLowerCase();
        const message = error.message || '';
        if (code === 'email_not_confirmed') {
          this.loginError.set('Confirma tu correo electrónico desde el enlace que te envió FoodShare para poder iniciar sesión.');
        } else if (code === 'invalid_credentials' || /invalid login credentials/i.test(message)) {
          this.loginError.set('El correo o la contraseña no coinciden. Verifica tus datos o restablece la contraseña.');
        } else if (/perfil|organización.*pendiente|cuenta.*inactiva/i.test(message)) {
          this.loginError.set(message);
        } else if (error.status === 400 || error.status === 401) {
          this.loginError.set('Supabase rechazó el inicio de sesión. Verifica el correo, la contraseña y la confirmación del correo.');
        } else {
          this.loginError.set(message || 'No se pudo conectar con Supabase. Revisa la configuración e inténtalo de nuevo.');
        }
      }
    });
  }

  showPasswordRecovery(): void {
    this.authView.set('forgot');
    this.recoveryMessage.set('');
    this.recoveryError.set('');
  }

  backToLogin(): void {
    this.authView.set('login');
    this.recoveryMessage.set('');
    this.recoveryError.set('');
    if (this.router.url.startsWith('/reset-password')) void this.router.navigateByUrl('/login');
  }

  sendPasswordRecovery(): void {
    const email = this.loginForm.controls.email;
    email.markAsTouched();
    this.recoveryMessage.set('');
    this.recoveryError.set('');
    if (email.invalid) {
      this.recoveryError.set('Escribe un correo electrónico válido para enviarte el enlace.');
      return;
    }
    this.recoveryLoading.set(true);
    this.auth.requestPasswordReset(email.value, `${window.location.origin}/reset-password`).subscribe({
      next: () => {
        this.recoveryLoading.set(false);
        this.recoveryMessage.set('Si existe una cuenta con ese correo, recibirás un enlace para crear una contraseña nueva. Revisa también la carpeta de spam.');
      },
      error: (error: Error) => {
        this.recoveryLoading.set(false);
        this.recoveryError.set(error.message || 'No pudimos enviar el enlace. Espera un momento e inténtalo de nuevo.');
      },
    });
  }

  updatePasswordFromRecovery(): void {
    this.recoveryError.set('');
    this.recoveryMessage.set('');
    if (this.newPassword().length < 8) {
      this.recoveryError.set('La contraseña nueva debe tener al menos 8 caracteres.');
      return;
    }
    if (this.newPassword() !== this.confirmNewPassword()) {
      this.recoveryError.set('Las contraseñas no coinciden.');
      return;
    }
    this.recoveryLoading.set(true);
    this.auth.updatePassword(this.newPassword()).subscribe({
      next: () => {
        this.recoveryLoading.set(false);
        this.passwordUpdated.set(true);
        this.auth.signOut().finally(() => {
          this.authView.set('login');
          void this.router.navigateByUrl('/login');
        });
      },
      error: (error: Error) => {
        this.recoveryLoading.set(false);
        this.recoveryError.set(/session|auth session|jwt/i.test(error.message)
          ? 'Este enlace ya venció o ya fue utilizado. Solicita uno nuevo desde el inicio de sesión.'
          : error.message || 'No se pudo actualizar la contraseña. Solicita un enlace nuevo e inténtalo otra vez.');
      },
    });
  }

  setNewPassword(event: Event): void { this.newPassword.set((event.target as HTMLInputElement).value); }
  setConfirmNewPassword(event: Event): void { this.confirmNewPassword.set((event.target as HTMLInputElement).value); }

  loginWithGoogle(): void {
    if (this.googleLoading()) return;
    this.googleError.set('');
    this.googleLoading.set(true);
    void this.auth.loginWithGoogle(this.loginForm.controls.email.value).catch((error: Error) => {
      this.googleLoading.set(false);
      const message = error.message || '';
      this.googleError.set(/provider.*not enabled|unsupported provider/i.test(message)
        ? 'Google todavía no está habilitado en la configuración de acceso de Supabase.'
        : message || 'No se pudo iniciar sesión con Google. Inténtalo de nuevo.');
    });
  }

  private handleAuthCallback(): void {
    const search = new URLSearchParams(window.location.search);
    const hash = new URLSearchParams(window.location.hash.slice(1));
    if (this.router.url.startsWith('/reset-password') || search.get('type') === 'recovery' || hash.get('type') === 'recovery') {
      this.authView.set('reset');
      this.googleLoading.set(false);
      return;
    }
    const providerError = search.get('error_description') ?? hash.get('error_description');
    const callbackPresent = hash.has('access_token') || search.has('code');
    if (providerError) {
      this.googleError.set(`Google no pudo completar el acceso: ${providerError}`);
      this.googleLoading.set(false);
      this.clearAuthCallbackUrl();
      return;
    }
    if (!callbackPresent) return;
    if (this.handlingAuthCallback) return;
    this.handlingAuthCallback = true;
    this.googleLoading.set(true);
    void this.auth.refreshSession().then(async (session) => {
      this.clearAuthCallbackUrl();
      if (session) {
        await this.router.navigateByUrl(`/app/${session.role}`);
      } else {
        await this.auth.signOut().catch(() => undefined);
        this.googleError.set('Esta cuenta de Google no tiene un perfil FoodShare activo. Inicia sesión con tu cuenta registrada o pide al administrador que revise tu perfil.');
        this.googleLoading.set(false);
        this.handlingAuthCallback = false;
      }
    }).catch((error: Error) => {
      this.clearAuthCallbackUrl();
      this.googleError.set(error.message || 'No se pudo verificar tu perfil en FoodShare. Inténtalo de nuevo.');
      this.googleLoading.set(false);
      this.handlingAuthCallback = false;
    });
  }

  private clearAuthCallbackUrl(): void {
    window.history.replaceState({}, document.title, window.location.pathname);
  }

  submitRegistration(role: RegistrationRole): void {
    this.registrationMessage.set('');
    this.registrationError.set('');
    let form: typeof this.donorForm | typeof this.beneficiaryForm | typeof this.volunteerForm | typeof this.personForm;
    if (role === 'beneficiary') {
      this.setOtherValidation(this.beneficiaryForm.controls.otherInstitutionType, this.beneficiaryForm.controls.institutionType.value === 'other');
      form = this.beneficiaryForm;
    } else if (role === 'volunteer') {
      this.setOtherValidation(this.volunteerForm.controls.otherTransportType, this.volunteerForm.controls.transportType.value === 'other');
      form = this.volunteerForm;
    } else if (role === 'person') {
      form = this.personForm;
    } else {
      form = this.donorForm;
    }
    this.submit(form);
    if (form.invalid) return;

    let payload: import('../../services/auth.service').RegistrationPayload;
    if (role === 'donor') {
      const profile = this.donorForm.getRawValue();
      payload = { role, email: profile.email, password: profile.password, fullName: profile.representativeName, organizationName: profile.organizationName, rnc: profile.rnc, phone: profile.phone, address: profile.address, city: profile.city, profileType: profile.institutionType };
    } else if (role === 'beneficiary') {
      const profile = this.beneficiaryForm.getRawValue();
      const institutionTypes: Record<string, string> = { community_dining: 'Comedor comunitario', foundation: 'Fundación', ngo: 'ONG', food_bank: 'Banco de alimentos' };
      payload = { role, email: profile.email, password: profile.password, fullName: profile.representativeName, organizationName: profile.organizationName, rnc: profile.rnc, phone: profile.phone, address: profile.address, city: profile.city, profileType: profile.institutionType === 'other' ? profile.otherInstitutionType : profile.institutionType };
    } else if (role === 'person') {
      const profile = this.personForm.getRawValue();
      payload = { role, email: profile.email, password: profile.password, fullName: profile.fullName, phone: profile.phone, city: profile.city };
    } else {
      const profile = this.volunteerForm.getRawValue();
      payload = { role, email: profile.email, password: profile.password, fullName: profile.fullName, phone: profile.phone, transportType: profile.transportType, otherTransportType: profile.otherTransportType, availabilityZone: profile.availabilityZone, agreementAccepted: profile.volunteerAgreement };
    }
    this.auth.registerAccount(payload).subscribe({
      next: (result) => this.registrationMessage.set(result.status === 'pending'
        ? 'Registro guardado. Cuando administración verifique la institución, podrás iniciar sesión.'
        : 'Registro guardado. Revisa tu correo y luego inicia sesion.'),
      error: (error: Error) => this.registrationError.set(error.message || 'No se pudo guardar el registro en Supabase.'),
    });
  }

  isInvalid(controlName: string, form: 'login' | 'donor' | 'beneficiary' | 'volunteer' | 'person'): boolean {
    const control = this.getForm(form).get(controlName);
    return Boolean(control?.invalid && (control.touched || this.submitted()));
  }

  showOtherInstitutionType(): boolean { return this.beneficiaryForm.controls.institutionType.value === 'other'; }
  showOtherTransportType(): boolean { return this.volunteerForm.controls.transportType.value === 'other'; }

  private submit(form: typeof this.loginForm | typeof this.donorForm | typeof this.beneficiaryForm | typeof this.volunteerForm | typeof this.personForm): void {
    this.submitted.set(true);
    form.markAllAsTouched();
  }

  private getForm(form: 'login' | 'donor' | 'beneficiary' | 'volunteer' | 'person'): FormGroup {
    return form === 'login' ? this.loginForm : form === 'donor' ? this.donorForm : form === 'beneficiary' ? this.beneficiaryForm : form === 'person' ? this.personForm : this.volunteerForm;
  }

  private setOtherValidation(control: typeof this.beneficiaryForm.controls.otherInstitutionType, required: boolean): void {
    control.setValidators(required ? [Validators.required, Validators.minLength(3), Validators.maxLength(100)] : []);
    control.updateValueAndValidity({ emitEvent: false });
  }
}
