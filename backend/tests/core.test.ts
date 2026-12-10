import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { recordAudit, recordHistory } from '../src/core/audit.js';
import { createErrorHandler } from '../src/core/errorHandler.js';
import { AppError } from '../src/core/errors.js';
import { parsePagination, parseSort, toPage } from '../src/core/pagination.js';
import { validate } from '../src/core/validate.js';
import { withTx } from '../src/db/tx.js';
import { ALLOWED_TRANSITIONS, ASSET_STATUSES, assertTransition } from '../src/domain/assetStateMachine.js';
import { appPool, ownerPool } from './helpers/db.js';

const app = appPool();
const owner = ownerPool();
const noSleep = async () => {};

afterAll(async () => {
  await app.end();
  await owner.end();
});

function pgError(code: string, extra: Record<string, unknown> = {}) {
  return Object.assign(new Error('pg failure SELECT secret FROM x'), { code, ...extra });
}

function buildApp(production: boolean) {
  const a = express();
  a.use(express.json({ limit: '1kb' }));
  a.get('/app-error', () => {
    throw new AppError(409, 'ASSET_NOT_AVAILABLE', 'Not available', { tag: 'LAP-0001' });
  });
  a.get('/unique', () => {
    throw pgError('23505', {
      constraint: 'assets_serial_uq',
      detail: 'Key (lower(serial_number::text))=(abc) already exists.',
    });
  });
  a.get('/unique-other', () => {
    throw pgError('23505', { constraint: 'employees_code_uq', detail: 'Key (lower(employee_code::text))=(e1) already exists.' });
  });
  a.get('/fk', () => {
    throw pgError('23503');
  });
  a.get('/check', () => {
    throw pgError('23514', { constraint: 'x_chk' });
  });
  a.get('/deadlock', () => {
    throw pgError('40P01');
  });
  a.get('/boom', () => {
    throw new Error('kaboom at C:\\secret\\path');
  });
  a.post('/body', (_req, res) => {
    res.json({ ok: true });
  });
  a.post(
    '/v/:id',
    validate({
      params: z.object({ id: z.string().uuid() }),
      query: z.object({ n: z.coerce.number().int().default(1) }),
      body: z.object({ name: z.string().min(1), qty: z.number().int().min(1) }),
    }),
    (req, res) => {
      res.json({ query: req.query, body: req.body });
    },
  );
  a.use(createErrorHandler({ production }));
  return a;
}

describe('error handler', () => {
  const dev = request(buildApp(false));
  const prod = request(buildApp(true));

  it('serializes AppError with its stable code and details', async () => {
    const res = await dev.get('/app-error');
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'ASSET_NOT_AVAILABLE', details: { tag: 'LAP-0001' } });
  });

  it('maps Postgres errors', async () => {
    const serial = await dev.get('/unique');
    expect(serial.status).toBe(409);
    expect(serial.body.error.code).toBe('DUPLICATE_SERIAL');
    expect(serial.body.error.details.field).toBe('serialNumber');
    expect(JSON.stringify(serial.body)).not.toContain('abc');

    const other = await dev.get('/unique-other');
    expect(other.body.error).toMatchObject({ code: 'DUPLICATE_VALUE', details: { field: 'employeeCode' } });

    expect((await dev.get('/fk')).body.error.code).toBe('IN_USE');
    const check = await dev.get('/check');
    expect(check.status).toBe(422);
    expect(check.body.error.code).toBe('CONSTRAINT_VIOLATION');
    const dl = await dev.get('/deadlock');
    expect(dl.status).toBe(503);
    expect(dl.body.error.code).toBe('RETRY_LATER');
  });

  it('returns a generic 500 with request id and no stack in production', async () => {
    const res = await prod.get('/boom').set('x-request-id', 'req-12345678');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL');
    expect(res.body.error.message).toBe('Unexpected error');
    expect(res.body.error.details).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toMatch(/kaboom|secret|stack/);
  });

  it('includes the stack outside production only', async () => {
    const res = await dev.get('/boom');
    expect(res.body.error.details.stack).toContain('kaboom');
  });

  it('maps malformed JSON and oversized bodies', async () => {
    const bad = await dev.post('/body').set('content-type', 'application/json').send('{bad');
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('BAD_REQUEST');
    const big = await dev.post('/body').send({ x: 'a'.repeat(5000) });
    expect(big.status).toBe(413);
    expect(big.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });
});

describe('validate middleware', () => {
  const http = request(buildApp(false));
  const id = '5b1f4f0e-8f5f-4c5c-9d3e-0a1b2c3d4e5f';

  it('passes parsed values through', async () => {
    const res = await http.post(`/v/${id}?n=3`).send({ name: 'x', qty: 2 });
    expect(res.status).toBe(200);
    expect(res.body.query).toEqual({ n: 3 });
  });

  it('returns 400 with per-field reasons across body, query and params', async () => {
    const res = await http.post('/v/not-a-uuid').send({ name: '', qty: 'many' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(Object.keys(res.body.error.details.fields).sort()).toEqual(['id', 'name', 'qty']);
    expect(typeof res.body.error.details.fields.name).toBe('string');
  });
});

describe('pagination and sorting', () => {
  it('applies defaults and enforces bounds', () => {
    expect(parsePagination({})).toEqual({ page: 1, pageSize: 25, limit: 25, offset: 0 });
    expect(parsePagination({ page: '3', pageSize: '200' })).toMatchObject({ offset: 400, pageSize: 200 });
    for (const q of [{ pageSize: '201' }, { pageSize: '0' }, { page: '0' }, { page: 'x' }]) {
      expect(() => parsePagination(q)).toThrow(AppError);
    }
    expect(toPage([1], { page: 2, pageSize: 25 }, 30)).toEqual({ data: [1], page: 2, pageSize: 25, total: 30 });
  });

  it('only accepts whitelisted sort columns', () => {
    const wl = { name: 'a.name', created: 'a.created_at' };
    expect(parseSort(undefined, wl, { field: 'created', direction: 'desc' }, 'a.id').orderBy).toBe(
      'a.created_at DESC, a.id DESC',
    );
    expect(parseSort('name:asc', wl, { field: 'created' }).orderBy).toBe('a.name ASC');
    for (const bad of ['id:asc', 'name:up', 'name; DROP TABLE x', 'toString:asc', 'name:asc:x']) {
      expect(() => parseSort(bad, wl, { field: 'created' }, undefined, true)).toThrow(AppError);
      expect(parseSort(bad, wl, { field: 'created' }).orderBy).toBe('a.created_at ASC');
    }
  });
});

describe('asset state machine', () => {
  it('matches the asset_status_transitions table', async () => {
    const { rows } = await owner.query<{ from_status: string; to_status: string }>(
      'SELECT from_status, to_status FROM asset_status_transitions',
    );
    const db = new Set(rows.map((r) => `${r.from_status}>${r.to_status}`));
    const code = new Set<string>();
    for (const [from, tos] of Object.entries(ALLOWED_TRANSITIONS)) for (const to of tos) code.add(`${from}>${to}`);
    expect(code).toEqual(db);
  });

  it('allows and rejects transitions', () => {
    expect(() => assertTransition('available', 'assigned')).not.toThrow();
    for (const to of ASSET_STATUSES) expect(() => assertTransition('retired', to)).toThrow(/ILLEGAL|Cannot/);
    try {
      assertTransition('reserved', 'lost');
      expect.unreachable();
    } catch (e) {
      expect((e as AppError).code).toBe('ILLEGAL_STATUS_TRANSITION');
      expect((e as AppError).status).toBe(409);
    }
  });
});

describe('withTx', () => {
  beforeAll(async () => {
    await owner.query('CREATE TABLE IF NOT EXISTS tx_probe (v text)');
    await owner.query('GRANT ALL ON tx_probe TO itam_app');
    await owner.query('TRUNCATE tx_probe');
  });
  afterAll(async () => {
    await owner.query('DROP TABLE IF EXISTS tx_probe');
  });

  it('commits on success and rolls back on error', async () => {
    await withTx(app, (tx) => tx.query(`INSERT INTO tx_probe VALUES ('ok')`));
    await expect(
      withTx(app, async (tx) => {
        await tx.query(`INSERT INTO tx_probe VALUES ('bad')`);
        throw new Error('fail');
      }),
    ).rejects.toThrow('fail');
    const { rows } = await owner.query('SELECT v FROM tx_probe');
    expect(rows).toEqual([{ v: 'ok' }]);
  });

  it('retries 40001 and then succeeds', async () => {
    let calls = 0;
    const result = await withTx(
      app,
      async () => {
        if (++calls < 3) throw pgError('40001');
        return 'done';
      },
      { sleep: noSleep },
    );
    expect(result).toBe('done');
    expect(calls).toBe(3);
  });

  it('gives up after 3 attempts with 503 and does not retry other errors', async () => {
    let calls = 0;
    const err = await withTx(
      app,
      async () => {
        calls++;
        throw pgError('40P01');
      },
      { sleep: noSleep },
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ status: 503, code: 'RETRY_LATER' });
    expect(calls).toBe(3);

    calls = 0;
    await withTx(
      app,
      async () => {
        calls++;
        throw pgError('23505');
      },
      { sleep: noSleep },
    ).catch(() => undefined);
    expect(calls).toBe(1);
  });

  it('waits 50-500 ms between attempts', async () => {
    const waits: number[] = [];
    await withTx(
      app,
      async () => {
        throw pgError('40001');
      },
      { sleep: async (ms) => void waits.push(ms) },
    ).catch(() => undefined);
    expect(waits).toHaveLength(2);
    for (const w of waits) {
      expect(w).toBeGreaterThanOrEqual(50);
      expect(w).toBeLessThanOrEqual(500);
    }
  });
});

describe('recordAudit and recordHistory', () => {
  it('require a transaction client', async () => {
    const client = await app.connect();
    try {
      await expect(recordAudit(client as never, { action: 'x', recordType: 'y' })).rejects.toThrow(/transaction/);
      await expect(
        recordHistory(client as never, { assetId: '5b1f4f0e-8f5f-4c5c-9d3e-0a1b2c3d4e5f', eventType: 'created', summary: 's' }),
      ).rejects.toThrow(/transaction/);
    } finally {
      client.release();
    }
  });

  it('write rows that commit or roll back with the transaction', async () => {
    const assetId = '6c2f4f0e-8f5f-4c5c-9d3e-0a1b2c3d4e5f';
    const marker = `core-test-${Date.now()}`;
    await withTx(app, async (tx) => {
      await recordAudit(tx, {
        action: marker,
        recordType: 'asset',
        recordId: assetId,
        newValue: { a: 1 },
        ip: '127.0.0.1',
        requestId: 'r1',
      });
      await recordHistory(tx, { assetId, eventType: 'created', summary: marker, details: { k: 'v' } });
    });
    await expect(
      withTx(app, async (tx) => {
        await recordAudit(tx, { action: `${marker}-rolled`, recordType: 'asset' });
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');

    const audit = await owner.query('SELECT action, new_value FROM audit_logs WHERE action LIKE $1', [`${marker}%`]);
    expect(audit.rows).toEqual([{ action: marker, new_value: { a: 1 } }]);
    const hist = await owner.query('SELECT event_type, details FROM asset_history WHERE summary = $1', [marker]);
    expect(hist.rows).toEqual([{ event_type: 'created', details: { k: 'v' } }]);
  });
});
