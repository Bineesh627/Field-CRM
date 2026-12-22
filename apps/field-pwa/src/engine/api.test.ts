// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { Api, SessionEnded } from './api.js';

const tokenFor = (person: string) => `h.${btoa(JSON.stringify({ sub: person, tid: 't', sid: `session-${person}` }))}.s`;
const answer = (status: number, body: object) => new Response(JSON.stringify(body), { status });

describe('a connection that belongs to one person', () => {
  it('sends nothing as a colleague who signed in on the same phone meanwhile', async () => {
    const sent: Array<{ path: string; as: string | undefined }> = [];
    const api = new Api(async (path, init) => {
      sent.push({ path, as: (init.headers as Record<string, string>)['Authorization'] });
      if (path.endsWith('/auth/login')) return answer(200, { accessToken: tokenFor('first') });
      // The browser's session cookie is the colleague's by now.
      if (path.endsWith('/auth/refresh')) return answer(200, { accessToken: tokenFor('second') });
      return answer(401, { error: { code: 'UNAUTHENTICATED', message: 'expired', details: {} } });
    });
    await api.signIn('first@x.example', 'x');
    api.bindTo({ userId: 'first', tenantId: 't' });

    await expect(api.call('POST', '/api/v1/jobs/j/readings', { body: {} })).rejects.toEqual(new SessionEnded('sign_in'));
    await expect(api.call('POST', '/api/v1/jobs/j/readings', { body: {} })).rejects.toBeInstanceOf(SessionEnded);
    expect(sent.filter((x) => x.path.endsWith('/readings'))).toEqual([{ path: '/api/v1/jobs/j/readings', as: `Bearer ${tokenFor('first')}` }]);
  });
});
