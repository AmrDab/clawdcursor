/**
 * 2026-12 audit (F-b62d6bf97e): GET / set the full-control token cookie for any local connection. The cookie now comes
 * only with the key from the link the daemon prints, and a request without it gets the page and no token.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createUtilityServer } from '../surface/http-utility';
import { dashboardKey, initServerToken } from '../surface/auth';

describe('dashboard key', () => {
  let token: string;
  beforeAll(() => { token = initServerToken(); });
  const app = () => createUtilityServer({ host: '127.0.0.1', onStop: () => {} });

  it('a bare GET / gets the page but no token cookie', async () => {
    const res = await request(app()).get('/');
    expect(res.status).toBe(200);
    expect(res.type).toMatch(/html/);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.text).not.toContain(token);
  });

  it('a wrong key gets a 403 and no cookie', async () => {
    const res = await request(app()).get('/?key=' + 'f'.repeat(48));
    expect(res.status).toBe(403);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('the printed key sets the cookie and redirects to / without the key', async () => {
    const res = await request(app()).get('/?key=' + dashboardKey());
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/');
    expect(String(res.headers['set-cookie'])).toContain(`clawdcursor_token=${token}`);
    expect(String(res.headers['set-cookie'])).toMatch(/HttpOnly/i);
  });

  it('the key is not the token', () => {
    expect(dashboardKey()).toMatch(/^[0-9a-f]{48}$/);
    expect(dashboardKey()).not.toBe(token);
  });
});
