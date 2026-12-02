import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { AuthService } from '../../services/auth.service';
import { TrustPage } from './trust.page';

describe('TrustPage', () => {
  const authMock = {
    loadReputationTasks: async () => [],
    loadMyIncidents: async () => [],
    loadMyReputationSummaries: async () => [{ label: 'Tu perfil', data: { average: null, count: 0, criteria: {}, reviews: [] } }],
    submitReputation: async () => undefined,
    submitIncident: async () => undefined,
    uploadIncidentEvidence: async () => 'private/path',
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TrustPage],
      providers: [
        { provide: AuthService, useValue: authMock },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => null } } } },
      ],
    }).compileComponents();
  });

  it('loads empty reputation and incident states for a new account', async () => {
    const fixture = TestBed.createComponent(TrustPage);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.componentInstance.tasks()).toEqual([]);
    expect(fixture.componentInstance.incidents()).toEqual([]);
    expect(fixture.nativeElement.textContent).toContain('No tienes evaluaciones pendientes');
    expect(fixture.nativeElement.textContent).toContain('Todavía no has enviado reportes');
  });

  it('shows human readable incident states and categories', async () => {
    const fixture = TestBed.createComponent(TrustPage);
    await fixture.whenStable();
    expect(fixture.componentInstance.statusLabel('waiting_for_info')).toBe('Esperamos información');
    expect(fixture.componentInstance.categoryLabel('food_safety')).toBe('Seguridad alimentaria');
  });
});
