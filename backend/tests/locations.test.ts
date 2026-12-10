import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let viewer: Awaited<ReturnType<typeof authenticatedClient>>;

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  admin = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_admin' }));
  viewer = await authenticatedClient(app, await createUser(owner, { roleKey: 'viewer' }));
});
afterAll(async () => {
  await owner.end();
});

describe('locations API', () => {
  it('creates an office and a storage location under it, edits and deactivates, with audit', async () => {
    const office = await admin.post('/api/locations').send({ name: 'Branch 1', type: 'office', address: 'Main St' });
    expect(office.status).toBe(201);
    const store = await admin.post('/api/locations').send({ name: 'Cupboard A', type: 'storage', parentLocationId: office.body.id });
    expect(store.status).toBe(201);
    expect(store.body.parentLocationId).toBe(office.body.id);

    const edit = await admin.patch(`/api/locations/${store.body.id}`).send({ name: 'Cupboard B' });
    expect(edit.status).toBe(200);
    expect(edit.body.name).toBe('Cupboard B');
    const off = await admin.patch(`/api/locations/${store.body.id}`).send({ isActive: false });
    expect(off.body.isActive).toBe(false);

    const list = await admin.get('/api/locations?isActive=true');
    expect(list.body.data.map((l: { name: string }) => l.name)).not.toContain('Cupboard B');
    const audit = await owner.query(`SELECT action FROM audit_logs WHERE record_type = 'asset_location' ORDER BY id`);
    expect(audit.rows.map((r) => r.action)).toEqual(['location.create', 'location.create', 'location.update', 'location.update']);
  });

  it('rejects duplicate names, office parents and a non-office parent', async () => {
    const office = await admin.post('/api/locations').send({ name: 'HQ2', type: 'office' });
    expect((await admin.post('/api/locations').send({ name: 'hq2', type: 'office' })).status).toBe(400);
    expect((await admin.post('/api/locations').send({ name: 'X', type: 'office', parentLocationId: office.body.id })).status).toBe(400);
    const store = await admin.post('/api/locations').send({ name: 'S1', type: 'storage' });
    expect((await admin.post('/api/locations').send({ name: 'S2', type: 'storage', parentLocationId: store.body.id })).status).toBe(400);
  });

  it('only users with locations.manage can change locations or departments', async () => {
    expect((await viewer.post('/api/locations').send({ name: 'Z', type: 'office' })).status).toBe(403);
    expect((await viewer.post('/api/departments').send({ name: 'Z' })).status).toBe(403);
  });
});

describe('departments API', () => {
  it('creates, renames, deactivates and rejects duplicates', async () => {
    const d = await admin.post('/api/departments').send({ name: 'Legal' });
    expect(d.status).toBe(201);
    expect((await admin.post('/api/departments').send({ name: 'legal' })).status).toBe(400);
    expect((await admin.patch(`/api/departments/${d.body.id}`).send({ name: 'Legal Ops' })).body.name).toBe('Legal Ops');
    expect((await admin.patch(`/api/departments/${d.body.id}`).send({ isActive: false })).body.isActive).toBe(false);
    expect((await admin.patch('/api/departments/00000000-0000-4000-8000-000000000000').send({ isActive: false })).status).toBe(404);
  });
});