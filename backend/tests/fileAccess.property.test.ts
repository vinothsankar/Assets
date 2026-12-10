import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser, type Credentials } from './helpers/auth.js';
import { ownerPool } from './helpers/db.js';

/**
 * Feature: it-asset-management-system, Property 15: File access
 * **Validates: Requirements 17.6, 17.7, 17.14**
 *
 * No truncation (other test files share the database in parallel): the test creates its own
 * users, category and asset, and checks "nothing stored" through rows keyed by the unique
 * file name / fresh asset id, plus its own temporary STORAGE_DIR.
 */
const owner = ownerPool();
const storageDir = mkdtempSync(path.join(tmpdir(), 'itam-fileaccess-'));
const MAX_SMALL = 2048;

type Client = Awaited<ReturnType<typeof authenticatedClient>>;
let app: Awaited<ReturnType<typeof createTestApp>>;
let smallApp: Awaited<ReturnType<typeof createTestApp>>;
let assetId: string;
let adminCreds: Credentials;
let adminSmall: Client;
let admin: Client;
const roleClients = {} as Record<string, Client>;

// Seed 001_rbac.sql: documents.view is held by super_admin (all keys), it_admin and it_manager.
const ROLES = ['super_admin', 'it_admin', 'it_manager', 'viewer'] as const;
const HOLDS_VIEW: Record<(typeof ROLES)[number], boolean> = {
  super_admin: true,
  it_admin: true,
  it_manager: true,
  viewer: false,
};

const SIGS = {
  pdf: { head: Buffer.from('%PDF-1.4\n'), exts: ['pdf'] },
  png: { head: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), exts: ['png'] },
  jpg: { head: Buffer.from([0xff, 0xd8, 0xff, 0xe0]), exts: ['jpg', 'jpeg'] },
} as const;
type Kind = keyof typeof SIGS;

const kindArb = fc.constantFrom<Kind>('pdf', 'png', 'jpg');
const caseArb = fc.constantFrom((s: string) => s, (s: string) => s.toUpperCase());
const bytesArb = (min: number, max: number) => fc.uint8Array({ minLength: min, maxLength: max }).map((u) => Buffer.from(u));
const extFor = (k: Kind) => fc.constantFrom(...SIGS[k].exts);

function startsWithKnownSignature(b: Buffer): boolean {
  return Object.values(SIGS).some((s) => b.subarray(0, s.head.length).equals(s.head));
}

function filesOnDisk(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir)) {
      const p = path.join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(p);
    }
  };
  walk(storageDir);
  return out;
}

async function expectNothingStored(fileName: string): Promise<void> {
  const files = await owner.query(`SELECT 1 FROM stored_files WHERE original_name = $1`, [fileName]);
  expect(files.rowCount).toBe(0);
  const docs = await owner.query(`SELECT 1 FROM asset_documents WHERE asset_id = $1`, [assetId]);
  expect(docs.rowCount).toBe(0);
  expect(filesOnDisk()).toEqual([]);
}

const parseBuffer = (res: request.Response, cb: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (d: Buffer) => chunks.push(d));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

beforeAll(async () => {
  app = await createTestApp({
    env: { STORAGE_DRIVER: 'local', STORAGE_DIR: storageDir, MAX_UPLOAD_BYTES: String(10 * 1024 * 1024) },
  });
  smallApp = await createTestApp({
    env: { STORAGE_DRIVER: 'local', STORAGE_DIR: storageDir, MAX_UPLOAD_BYTES: String(MAX_SMALL) },
  });
  for (const roleKey of ROLES) {
    const creds = await createUser(owner, { roleKey });
    roleClients[roleKey] = await authenticatedClient(app, creds);
    if (roleKey === 'it_admin') adminCreds = creds;
  }
  admin = roleClients.it_admin!;
  adminSmall = await authenticatedClient(smallApp, adminCreds);

  let categoryId: string | undefined;
  for (let i = 0; i < 10 && !categoryId; i++) {
    const code = Array.from({ length: 5 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join('');
    categoryId = (
      await owner.query<{ id: string }>(
        `INSERT INTO asset_categories (name, code) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id`,
        [`FA-${code}`, code],
      )
    ).rows[0]?.id;
  }
  assetId = (
    await owner.query<{ id: string }>(
      `INSERT INTO assets (asset_tag, category_id, name, condition) VALUES ($1, $2, 'FA asset', 'good') RETURNING id`,
      [`T-${randomUUID()}`, categoryId],
    )
  ).rows[0]!.id;
});

afterAll(async () => {
  await owner.end();
  rmSync(storageDir, { recursive: true, force: true });
});

describe('Property 15: File access', () => {
  it('rejects content that does not start with a PDF/PNG/JPG signature (415) and stores nothing', async () => {
    await fc.assert(
      fc.asyncProperty(
        bytesArb(1, 300).filter((b) => !startsWithKnownSignature(b)),
        kindArb.chain((k) => fc.tuple(extFor(k), caseArb)),
        async (content, [ext, cs]) => {
          const name = cs(`${randomUUID()}.${ext}`);
          const res = await admin.post(`/api/assets/${assetId}/documents`).attach('file', content, name);
          expect(res.status).toBe(415);
          await expectNothingStored(name);
        },
      ),
      { numRuns: 25 },
    );
  });

  it('rejects an extension that does not match the detected type (422) and stores nothing', async () => {
    await fc.assert(
      fc.asyncProperty(
        kindArb,
        kindArb,
        bytesArb(0, 200),
        fc.integer({ min: 0, max: 1 }),
        async (actual, claimed, tail, pick) => {
          fc.pre(actual !== claimed);
          const exts = SIGS[claimed].exts;
          const name = `${randomUUID()}.${exts[pick % exts.length]}`;
          const content = Buffer.concat([SIGS[actual].head, tail]);
          const res = await admin.post(`/api/assets/${assetId}/documents`).attach('file', content, name);
          expect(res.status).toBe(422);
          await expectNothingStored(name);
        },
      ),
      { numRuns: 25 },
    );
  });

  it('rejects files over MAX_UPLOAD_BYTES (413) and stores nothing', async () => {
    await fc.assert(
      fc.asyncProperty(kindArb, fc.integer({ min: 1, max: 4096 }), async (kind, extra) => {
        const name = `${randomUUID()}.${SIGS[kind].exts[0]}`;
        const content = Buffer.concat([SIGS[kind].head, Buffer.alloc(MAX_SMALL + extra, 0x20)]);
        const res = await adminSmall.post(`/api/assets/${assetId}/documents`).attach('file', content, name);
        expect(res.status).toBe(413);
        await expectNothingStored(name);
      }),
      { numRuns: 15 },
    );
  });

  // Runs last: it leaves stored documents behind, which the 'nothing stored' checks above forbid.
  it('downloads succeed only for roles holding documents.view; 401/403 carry no file content', async () => {
    await fc.assert(
      fc.asyncProperty(kindArb, bytesArb(0, 200), async (kind, tail) => {
        const marker = randomUUID();
        const content = Buffer.concat([SIGS[kind].head, Buffer.from(marker), tail]);
        const name = `${randomUUID()}.${SIGS[kind].exts[0]}`;
        const up = await admin.post(`/api/assets/${assetId}/documents`).attach('file', content, name);
        expect(up.status).toBe(201);
        const url = `/api/documents/${up.body.id as string}/download`;

        const anon = await request(app).get(url);
        expect(anon.status).toBe(401);
        expect(JSON.stringify(anon.body) + anon.text).not.toContain(marker);

        for (const role of ROLES) {
          const res = await roleClients[role]!.get(url).buffer(true).parse(parseBuffer);
          if (HOLDS_VIEW[role]) {
            expect(res.status).toBe(200);
            expect(Buffer.isBuffer(res.body) && (res.body as Buffer).equals(content)).toBe(true);
          } else {
            expect(res.status).toBe(403);
            const body = Buffer.isBuffer(res.body) ? (res.body as Buffer) : Buffer.from(JSON.stringify(res.body));
            expect(body.includes(Buffer.from(marker))).toBe(false);
            expect(body.includes(SIGS[kind].head)).toBe(false);
          }
        }
      }),
      { numRuns: 20 },
    );
  });
});
