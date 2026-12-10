import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
type Client = Awaited<ReturnType<typeof authenticatedClient>>;
let superA: Client;
let superB: Client;
let manager: Client;
let adminC: Client;
let lapId: string;

const enable = (v: boolean) =>
  owner.query(`UPDATE application_settings SET value = $1::jsonb WHERE key = 'approval_workflow_enabled'`, [JSON.stringify(v)]);
const mk = async (n: number) =>
  (await adminC.post('/api/assets').send({ categoryId: lapId, name: `L${n}`, serialNumber: `SN-${n}` })).body as { id: string };
const statusOf = async (id: string) =>
  (await owner.query<{ status: string }>('SELECT status FROM assets WHERE id = $1', [id])).rows[0]!.status;

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  lapId = (await owner.query<{ id: string }>(`SELECT id FROM asset_categories WHERE code = 'LAP'`)).rows[0]!.id;
  superA = await authenticatedClient(app, await createUser(owner, { roleKey: 'super_admin' }));
  superB = await authenticatedClient(app, await createUser(owner, { roleKey: 'super_admin' }));
  manager = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_manager' }));
  adminC = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_admin' }));
});
afterAll(async () => {
  await owner.end();
});

describe('settings API', () => {
  it('returns typed settings and updates them with audit', async () => {
    const got = await superA.get('/api/settings');
    expect(got.status).toBe(200);
    expect(got.body.settings).toMatchObject({ default_currency: 'INR', approval_workflow_enabled: false });
    const res = await superA.patch('/api/settings').send({ default_currency: 'usd', warranty_expiry_days: 45, app_timezone: 'UTC' });
    expect(res.status).toBe(200);
    expect(res.body.settings).toMatchObject({ default_currency: 'USD', warranty_expiry_days: 45, app_timezone: 'UTC' });
    const audit = await owner.query(`SELECT 1 FROM audit_logs WHERE action = 'setting.update'`);
    expect(audit.rowCount).toBe(3);
  });

  it('rejects bad values, unknown keys and non-managers', async () => {
    expect((await superA.patch('/api/settings').send({ warranty_expiry_days: 0 })).status).toBe(400);
    expect((await superA.patch('/api/settings').send({ nope: 1 })).status).toBe(400);
    expect((await superA.patch('/api/settings').send({ app_timezone: 'Mars/Base' })).status).toBe(422);
    expect((await superA.patch('/api/settings').send({ default_currency: 'JPY' })).status).toBe(422);
    expect((await manager.patch('/api/settings').send({ warranty_expiry_days: 10 })).status).toBe(403);
    expect((await manager.get('/api/settings')).status).toBe(403);
  });

  it('applies the session idle timeout setting', async () => {
    await superA.patch('/api/settings').send({ session_idle_minutes: 5 });
    await owner.query(`UPDATE sessions SET last_seen_at = now() - interval '6 minutes'`);
    const r = await superA.get('/api/auth/me');
    expect(r.status).toBe(401);
  });
});

describe('approval workflow', () => {
  it('does not gate IT_Manager while disabled', async () => {
    const a = await mk(1);
    const r = await manager.post(`/api/assets/${a.id}/status`).send({ status: 'retired', reason: 'old' });
    expect(r.status).toBe(403);
  });

  it('holds retire as pending, then a different approver executes it', async () => {
    await enable(true);
    const a = await mk(1);
    const sub = await manager.post(`/api/assets/${a.id}/status`).send({ status: 'retired', reason: 'old' });
    expect(sub.status).toBe(202);
    expect(sub.body).toMatchObject({ pending: true, approvalRequest: { action: 'retire', status: 'pending' } });
    expect(await statusOf(a.id)).toBe('available');
    const id = sub.body.approvalRequest.id as string;

    const self = await manager.post(`/api/approvals/${id}/approve`).send({});
    expect(self.status).toBe(403);
    const selfByDb = await owner.query(`SELECT status FROM approval_requests WHERE id = $1`, [id]);
    expect(selfByDb.rows[0].status).toBe('pending');

    const ok = await superA.post(`/api/approvals/${id}/approve`).send({ note: 'fine' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: 'approved', decisionNote: 'fine' });
    expect(await statusOf(a.id)).toBe('retired');
    expect((await superB.post(`/api/approvals/${id}/approve`).send({})).status).toBe(409);
  });

  it('holds lost and bulk update, and reject leaves assets unchanged', async () => {
    await enable(true);
    const a = await mk(1);
    const b = await mk(2);
    const lost = await manager.post(`/api/assets/${a.id}/status`).send({ status: 'lost', reason: 'gone' });
    expect(lost.body.approvalRequest.action).toBe('mark_lost');
    const bulk = await manager.post('/api/assets/bulk-update').send({ assetIds: [b.id], condition: 'fair' });
    expect(bulk.status).toBe(202);
    expect(bulk.body.approvalRequest.action).toBe('bulk_update');

    const rej = await superA.post(`/api/approvals/${bulk.body.approvalRequest.id}/reject`).send({ note: 'no' });
    expect(rej.body.status).toBe('rejected');
    expect(await statusOf(a.id)).toBe('available');

    const ok = await superA.post(`/api/approvals/${lost.body.approvalRequest.id}/approve`).send({});
    expect(ok.body.status).toBe('approved');
    expect(await statusOf(a.id)).toBe('lost');

    const list = await superA.get('/api/approvals?status=pending');
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(0);
  });

  it('marks a request failed when the held action is no longer valid', async () => {
    await enable(true);
    const a = await mk(1);
    const sub = await manager.post(`/api/assets/${a.id}/status`).send({ status: 'retired', reason: 'old' });
    await adminC.post(`/api/assets/${a.id}/status`).send({ status: 'retired', reason: 'done' });
    const r = await superA.post(`/api/approvals/${sub.body.approvalRequest.id}/approve`).send({});
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('failed');
  });

  it('lets IT_Admin act directly and denies approval to roles without the permission', async () => {
    await enable(true);
    const a = await mk(1);
    const sub = await manager.post(`/api/assets/${a.id}/status`).send({ status: 'retired', reason: 'old' });
    expect((await adminC.post(`/api/approvals/${sub.body.approvalRequest.id}/approve`).send({})).status).toBe(403);
    const direct = await adminC.post(`/api/assets/${a.id}/status`).send({ status: 'lost', reason: 'gone' });
    expect(direct.status).toBe(200);
  });
});
