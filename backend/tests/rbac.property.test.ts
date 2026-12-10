import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import fc from 'fast-check';
import type { Router } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_MODULES_DIR } from '../src/core/moduleLoader.js';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool } from './helpers/db.js';

/**
 * Feature: it-asset-management-system, Property 16: RBAC
 * **Validates: Requirements 12.6, 12.12, 18.6**
 *
 * Routes are discovered from the real module routers: every route whose handler chain holds a
 * requirePermission guard (tagged with `permissionKey`) is exercised for each of the four roles.
 * The expected permission set per role is read from role_permissions. No truncation: other
 * test files share the database, so the test only creates its own users.
 */
const owner = ownerPool();
const ROLES = ['super_admin', 'it_admin', 'it_manager', 'viewer'] as const;
type Role = (typeof ROLES)[number];
type Client = Awaited<ReturnType<typeof authenticatedClient>>;

interface GuardedRoute {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  url: string;
  key: string;
}

interface Layer {
  route?: { path: string; methods: Record<string, boolean>; stack: { handle: { permissionKey?: string } }[] };
  handle?: { stack?: Layer[] };
  regexp?: { fast_slash?: boolean };
}

const SAMPLE_ID = '00000000-0000-4000-8000-000000000001';

function collect(stack: Layer[], prefix: string, out: GuardedRoute[]): void {
  for (const layer of stack) {
    if (layer.route) {
      const key = layer.route.stack.map((s) => s.handle.permissionKey).find((k) => typeof k === 'string');
      if (!key) continue;
      const url = (prefix + layer.route.path).replace(/:\w+/g, SAMPLE_ID);
      for (const m of Object.keys(layer.route.methods)) {
        if (['get', 'post', 'put', 'patch', 'delete'].includes(m)) out.push({ method: m as GuardedRoute['method'], url, key });
      }
    } else if (layer.handle?.stack && layer.regexp?.fast_slash) {
      collect(layer.handle.stack, prefix, out);
    }
  }
}

async function discoverRoutes(): Promise<GuardedRoute[]> {
  const out: GuardedRoute[] = [];
  const dirs = readdirSync(DEFAULT_MODULES_DIR, { withFileTypes: true }).filter((d) => d.isDirectory());
  for (const d of dirs) {
    const file = ['routes.ts', 'routes.js'].map((f) => path.join(DEFAULT_MODULES_DIR, d.name, f)).find(existsSync);
    if (!file) continue;
    const mod = (await import(pathToFileURL(file).href)) as { default: Router; basePath?: string };
    const base = mod.basePath ?? `/api/${d.name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()}`;
    collect((mod.default as unknown as { stack: Layer[] }).stack, base, out);
  }
  return out;
}

let app: Awaited<ReturnType<typeof createTestApp>>;
let routes: GuardedRoute[];
const perms = {} as Record<Role, Set<string>>;
const clients = {} as Record<Role, Client>;

const send = (c: Client, r: GuardedRoute) => c[r.method](r.url).send({});
const isDenied = (status: number, body: { error?: { code?: string } }) =>
  status === 403 && body.error?.code === 'FORBIDDEN';

beforeAll(async () => {
  app = await createTestApp();
  routes = await discoverRoutes();
  for (const role of ROLES) {
    const { rows } = await owner.query<{ permission_key: string }>(
      `SELECT rp.permission_key FROM role_permissions rp JOIN roles r ON r.id = rp.role_id WHERE r.key = $1`,
      [role],
    );
    perms[role] = new Set(rows.map((x) => x.permission_key));
    clients[role] = await authenticatedClient(app, await createUser(owner, { roleKey: role }));
  }
});

afterAll(async () => {
  await owner.end();
});

describe('Property 16: RBAC', () => {
  it('discovers the guarded routes', () => {
    expect(routes.length).toBeGreaterThan(30);
  });

  it('grants access to a route iff the role holds its permission key', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...routes), fc.constantFrom(...ROLES), async (route, role) => {
        const res = await send(clients[role], route);
        const holds = perms[role].has(route.key);
        expect(res.status, `${role} ${route.method} ${route.url}`).not.toBe(401);
        if (holds) {
          expect(isDenied(res.status, res.body), `${role} ${route.method} ${route.url}`).toBe(false);
        } else {
          expect(isDenied(res.status, res.body), `${role} ${route.method} ${route.url}`).toBe(true);
          expect(res.body.error.details?.required).toBe(route.key);
        }
      }),
      { numRuns: 150 },
    );
  });

  it('a role change applies to the next request on an existing session', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...routes),
        fc.constantFrom(...ROLES),
        fc.constantFrom(...ROLES),
        async (route, from, to) => {
          const creds = await createUser(owner, { roleKey: from });
          const client = await authenticatedClient(app, creds);
          const before = await send(client, route);
          expect(isDenied(before.status, before.body)).toBe(!perms[from].has(route.key));

          await owner.query(`UPDATE users SET role_id = (SELECT id FROM roles WHERE key = $1) WHERE id = $2`, [
            to,
            creds.id,
          ]);
          const after = await send(client, route);
          expect(after.status).not.toBe(401);
          expect(isDenied(after.status, after.body), `${from}->${to} ${route.method} ${route.url}`).toBe(
            !perms[to].has(route.key),
          );
        },
      ),
      { numRuns: 40 },
    );
  });
});
