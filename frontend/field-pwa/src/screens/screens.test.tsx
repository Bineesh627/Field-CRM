/** What the worker is told, for states that are hard to reach by hand. */
import type { SyncJob, Workflow } from '@core-field/shared-types';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../app.js';
import { field, type State } from '../controller.js';
import { NEW_META } from '../engine/store.js';
import type { LocalJob, Op } from '../engine/types.js';
import { I18nProvider } from '../ui.js';

const statuses = [
  { id: 's1', label: 'Working', category: 'in_progress', active: true }, { id: 's2', label: 'Completed', category: 'done', active: true },
];
const workflow = {
  id: 'w', statuses,
  transitions: [{ fromStatusId: 's1', toStatusId: 's2', permission: 'job.transition', requiresReason: false, requiredFields: ['form_complete'] }],
} as unknown as Workflow;
const form = { id: 'f', name: 'Form', version: 1, fields: [{ key: 'work_done', type: 'text', label: 'Work done', required: true }] };

const server = (change: Partial<SyncJob> = {}) => ({
  id: 'j', number: '7', version: 3, status: { id: 's1', label: 'Working', category: 'in_progress' }, workflowId: 'w', formTemplateId: 'f',
  typeName: 'AC service', priority: 'normal', description: 'Clean it', startsAt: '2026-12-22T08:00:00Z', endsAt: null, exception: null,
  customer: { name: 'Harbour Offices', phone: null }, contact: null, site: null, asset: null, answers: {}, answersVersion: 0,
  attachments: [], readings: [], extraWork: [], partsUsed: [], surveyed: false,
  scope: { description: 'Clean it', assetId: null, jobTypeId: 't', extraWork: [] }, ...change,
}) as unknown as SyncJob;
const local = (change: Partial<SyncJob> = {}, rest: Partial<LocalJob> = {}): LocalJob =>
  ({ id: 'j', server: server(change), gone: false, changed: [], ...rest });
const op = (change: object) => ({
  id: 'o', key: 'o', jobId: 'j', seq: 1, capturedAt: '2026-12-22T09:00:00Z', state: 'queued', body: null, attempts: 0,
  nextAttemptAt: 0, error: null, ...change,
}) as unknown as Op;
const finish = op({ type: 'transition', payload: { fromStatusId: 's1', toStatusId: 's2' } });

function show(change: Partial<State>, path = '/jobs/j') {
  field.state = {
    ...field.state, phase: 'ready', online: true, outcome: 'ok', expired: false, jobs: [local()], ops: [], holds: [],
    catalog: { workflows: [workflow], forms: [form], reviews: [], van: null } as unknown as State['catalog'],
    meta: { ...NEW_META, session: 'ok', lastSyncAt: Date.now() },
    profile: {
      tenantId: 't', userId: 'u', name: 'Sam', company: 'Acme', timezone: 'Asia/Dubai', currency: 'AED', currencyDecimals: 2,
      permissions: { 'execution.edit': 'assigned', 'job.transition': 'assigned', 'extra_work.request': 'assigned' } as never,
    },
    ...change,
  };
  render(<MemoryRouter initialEntries={[path]}><I18nProvider><App /></I18nProvider></MemoryRouter>);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('a job finished on the phone', () => {
  it('is never shown as confirmed before the server has it', () => {
    show({ ops: [finish] });
    expect(screen.getByText('Completed – not confirmed')).toBeTruthy();
    expect(screen.getByText(/The office does not have it yet/)).toBeTruthy();
    expect(screen.queryByText('Completed and confirmed by the office.')).toBeNull();
    expect(screen.queryByText('Completed')).toBeNull();
  });

  it('stays with the open jobs in the list', () => {
    show({ ops: [finish] }, '/jobs');
    expect(screen.queryByRole('heading', { name: 'Finished' })).toBeNull();
    cleanup();
    show({ jobs: [local({ status: { id: 's2', label: 'Completed', category: 'done' } })] }, '/jobs');
    expect(screen.getByRole('heading', { name: 'Finished' })).toBeTruthy();
  });

  it('is confirmed once nothing waits', () => {
    show({ jobs: [local({ status: { id: 's2', label: 'Completed', category: 'done' } })] });
    expect(screen.getByText('Completed and confirmed by the office.')).toBeTruthy();
  });

  it('cannot be finished while something required is missing, and says what', () => {
    show({});
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Finish job' }).disabled).toBe(true);
    expect(screen.getByText('Still needed: Work done')).toBeTruthy();
  });
});

describe('a conflict', () => {
  const conflict = op({
    type: 'answers', state: 'conflict', payload: { base: {}, mine: { work_done: 'Mine' } },
    error: { code: 'BOTH_CHANGED', message: '', fields: [{ key: 'work_done', mine: 'Mine', theirs: 'Theirs' }], server: { answers: { work_done: 'Theirs' } } },
  });

  it('shows both answers and applies nothing until one is chosen', () => {
    const act = vi.spyOn(field, 'act').mockResolvedValue(undefined);
    show({ ops: [conflict] });
    const card = within(screen.getByRole('region', { name: 'This needs your decision' }));
    const apply = card.getByRole<HTMLButtonElement>('button', { name: 'Keep these answers' });
    expect(apply.disabled).toBe(true);
    expect(card.queryByRole('button', { name: 'Discard mine' })).toBeNull();
    fireEvent.click(card.getByLabelText('Office: Theirs'));
    expect(apply.disabled).toBe(false);
    fireEvent.click(apply);
    expect(act).toHaveBeenCalledOnce();
  });

  it('asks before captured work is thrown away', () => {
    const act = vi.spyOn(field, 'act').mockResolvedValue(undefined);
    show({ ops: [{ ...finish, state: 'conflict', error: { code: 'STATUS_CHANGED', message: '', server: { status: 'Cancelled' } } }] });
    expect(screen.getByText(/moved this job to "Cancelled"/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Discard mine' }));
    expect(act).not.toHaveBeenCalled();
    expect(screen.getByText('Discard this and lose it?')).toBeTruthy();
  });
});

describe('limits', () => {
  it('hides jobs after the offline period, but not the way to unsent work', () => {
    const other = { ...local({ id: 'k', number: '8' }), id: 'k' };
    show({ expired: true, jobs: [local(), other], ops: [finish] }, '/jobs');
    expect(screen.getByText(/offline for more than 7 days/)).toBeTruthy();
    expect(screen.getByText('Job 7')).toBeTruthy();
    expect(screen.queryByText('Job 8')).toBeNull();
  });

  it('lets nobody sign out over unsent work, and offers a colleague a way in', () => {
    show({ ops: [finish] }, '/account');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /Sign out/ }).disabled).toBe(true);
    expect(screen.getByRole('link', { name: 'Someone else signs in' })).toBeTruthy();
  });

  it('stops a blocked phone and offers its unsent work as a file', () => {
    show({ ops: [finish], meta: { ...NEW_META, session: 'device_revoked' } }, '/sync');
    expect(screen.getByRole('alert').textContent).toContain('may no longer be used');
    expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Save unsent work to a file' })).toBeTruthy();
  });
});

describe('parts from the van', () => {
  const van = {
    locationId: 'v', name: 'Van 1',
    items: [
      { id: 'i1', sku: 'CAP', name: 'Capacitor', unit: 'piece', onHand: '2.000' }, { id: 'i2', sku: 'FAN', name: 'Fan', unit: 'piece', onHand: '0.000' },
    ],
  };
  const catalog = { workflows: [workflow], forms: [form], reviews: [], van } as unknown as State['catalog'];

  it('counts what waits on this phone, and warns without refusing', () => {
    show({ catalog, ops: [op({ type: 'stock_use', payload: { itemId: 'i1', locationId: 'v', qty: '1', sku: 'CAP', name: 'Capacitor', unit: 'piece' } })] });
    const part = screen.getByLabelText<HTMLSelectElement>('Part (left in the van)');
    expect([...part.options].map((o) => o.text)).toEqual(['Choose', 'CAP Capacitor (1 piece)']);
    fireEvent.change(part, { target: { value: 'i1' } });
    expect(screen.queryByText(/should not have this many/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '2' } });
    expect(screen.getByText(/should not have this many/)).toBeTruthy();
    // Something the books say is not there can still be found and recorded.
    fireEvent.change(screen.getByLabelText('Find a part'), { target: { value: 'fan' } });
    expect([...part.options].map((o) => o.text)).toContain('FAN Fan (0 piece)');
  });

  it('are not offered to somebody without a van', () => {
    show({});
    expect(screen.queryByText('Parts used')).toBeNull();
  });
});
