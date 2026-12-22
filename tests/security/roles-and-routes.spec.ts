import { randomUUID } from 'node:crypto';
import { Controller, Get, Module } from '@nestjs/common';
import { ROLE_PERMISSIONS, STAFF_ROLES, type StaffRole } from '@core-field/shared-types';
import { CSRF_HEADER } from '@core-field/validation';
import { SignJWT } from 'jose';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AppModule } from '../../apps/backend/src/app.module.js';
import { configureApp } from '../../apps/backend/src/app.setup.js';
import { connect, startApp, type TestApp, type TestTenant } from '../support/harness.js';
import { discoverRoutes, type Route } from '../support/routes.js';

let t: TestApp;
let a: TestTenant;
let routes: Route[];
const tokens = new Map<StaffRole, string>();

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('matrix');
  routes = discoverRoutes(t.app);
  tokens.set('tenant_admin', a.adminToken);
  for (const role of STAFF_ROLES) {
    if (role !== 'tenant_admin') tokens.set(role, (await t.createSignedInUser(a, [role])).token);
  }
});
afterAll(() => t.close());

const call = (route: Route, token?: string) =>
  t.as(a.host, token)[route.method](route.path.replace(/:\w+/g, () => randomUUID()));

describe('routes', () => {
  it('all declare who may call them', () => {
    expect(routes.length).toBeGreaterThanOrEqual(25);
    expect(routes.filter((r) => !r.access)).toEqual([]);
  });

  it('are public only where intended', () => {
    const open = routes.filter((r) => r.access?.kind === 'public').map((r) => `${r.method} ${r.path}`);
    expect(open.sort()).toEqual(
      [
        'get /health/live',
        'get /health/ready',
        // Meta has no session. Its signature is checked instead: tests/integration/whatsapp.spec.ts.
        'get /webhooks/whatsapp',
        'post /api/v1/auth/invitation/accept',
        'post /api/v1/auth/login',
        'post /api/v1/auth/password/forgot',
        'post /api/v1/auth/password/reset',
        'post /api/v1/auth/refresh',
        'post /api/v1/signup',
        'post /api/v1/signup/verify',
        'post /webhooks/whatsapp',
      ].sort(),
    );
    // The one way into the portal. Everything else there needs the session it opens.
    const portalOpen = routes.filter((r) => r.access?.kind === 'portal-public').map((r) => `${r.method} ${r.path}`);
    expect(portalOpen).toEqual(['post /portal/v1/session']);
  });

  it('keep the staff and portal boundaries apart', () => {
    const portalKinds = new Set(['portal', 'portal-public']);
    const onPortal = routes.filter((r) => r.path.startsWith('/portal/'));
    expect(onPortal.length).toBeGreaterThanOrEqual(16);
    expect(onPortal.filter((r) => !portalKinds.has(r.access!.kind))).toEqual([]);
    expect(onPortal.filter((r) => !r.path.startsWith('/portal/v1/'))).toEqual([]);
    expect(routes.filter((r) => portalKinds.has(r.access!.kind) && !r.path.startsWith('/portal/'))).toEqual([]);
  });

  it('are denied when a new one declares nothing', async () => {
    @Controller('api/v1/forgotten')
    class ForgottenController {
      @Get()
      read() {
        return { leaked: true };
      }
    }
    @Module({ controllers: [ForgottenController] })
    class ForgottenModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.register(t.config), ForgottenModule],
    }).compile();
    const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureApp(app, t.config);
    await app.init();
    const response = await request(app.getHttpServer())
      .get('/api/v1/forgotten')
      .set('Host', a.host)
      .set('Authorization', `Bearer ${a.adminToken}`);
    expect(response.status).toBe(403);
    await app.close();
  });
});

describe('role matrix', () => {
  it('seeds the database exactly as the code catalogue says', async () => {
    const admin = await connect(inject('database').adminUrl);
    const { rows } = await admin.query('SELECT role::text, permission, scope FROM role_permissions');
    await admin.end();
    const key = (r: { role: string; permission: string; scope: string }) => `${r.role} ${r.permission} ${r.scope}`;
    expect(rows.map(key).sort()).toEqual(ROLE_PERMISSIONS.map(key).sort());
  });

  it.each(STAFF_ROLES)('gives %s exactly its permissions on every protected route', async (role) => {
    const protectedRoutes = routes.filter((r) => r.access?.kind === 'permission');
    expect(protectedRoutes.length).toBeGreaterThanOrEqual(13);
    for (const route of protectedRoutes) {
      const permission = route.access?.kind === 'permission' ? route.access.permission : '';
      const allowed = ROLE_PERMISSIONS.some((p) => p.role === role && p.permission === permission);
      const response = await call(route, tokens.get(role));
      const label = `${role} ${route.method} ${route.path}: ${response.status}`;
      if (allowed) expect([401, 403], label).not.toContain(response.status);
      else expect(response.status, label).toBe(403);
      expect(response.status, label).toBeLessThan(500);
    }
  });

  it('refuses anonymous and portal callers on every non-public route', async () => {
    const portal = await new SignJWT({ tid: a.id, sid: randomUUID() })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(randomUUID())
      .setIssuer('corefield')
      .setAudience('portal')
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('a-separate-portal-signing-key-0123456789'));
    for (const route of routes.filter((r) => r.access?.kind !== 'public' && r.access?.kind !== 'portal-public')) {
      for (const token of [undefined, portal]) {
        const response = await call(route, token).set(CSRF_HEADER, '1');
        expect(response.status, `${route.method} ${route.path}`).toBe(401);
      }
    }
  });

  it('combines the permissions of a user with several roles', async () => {
    const user = await t.createSignedInUser(a, ['dispatcher', 'sales_support']);
    const me = await t.as(a.host, user.token).get('/api/v1/me');
    expect(me.body.roles.sort()).toEqual(['dispatcher', 'sales_support']);
    expect(me.body.permissions).toMatchObject({ 'job.assign': 'all', 'lead.edit': 'all', 'user.view': 'all' });
    expect(me.body.permissions).not.toHaveProperty('user.manage');
  });

  it('applies a role change to a live session', async () => {
    const user = await t.createSignedInUser(a, ['supervisor']);
    await t.as(a.host, user.token).get('/api/v1/users').expect(200);
    await t.as(a.host, a.adminToken).put(`/api/v1/users/${user.id}/roles`).send({ roles: ['storekeeper'] }).expect(200);
    await t.as(a.host, user.token).get('/api/v1/users').expect(403);
  });

  it('never accepts the customer role for a user', async () => {
    const invite = await t
      .as(a.host, a.adminToken)
      .create('/api/v1/users')
      .send({ name: 'c', email: 'c@c.example', roles: ['customer'] });
    expect(invite.status).toBe(400);
    const change = await t.as(a.host, a.adminToken).put(`/api/v1/users/${a.adminId}/roles`).send({ roles: ['customer'] });
    expect(change.status).toBe(400);
  });
});
