import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { WarrantDeskApiError, WarrantDeskServer, WebhookSignatureError, verifyWebhook } from './index.js';

const SECRET = 'whsec_test-secret';
const sign = (body: string, t = Math.floor(Date.now() / 1000), secret = SECRET) =>
  `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;

describe('webhook verification', () => {
  const body = JSON.stringify({ id: 'e1', type: 'payment.received', created: '2026-12-21T00:00:00Z', app: 'a', livemode: false, data: { account: 'CABC' } });

  it('returns the event when the signature is right', () => {
    expect(verifyWebhook(body, sign(body), SECRET).type).toBe('payment.received');
    expect(verifyWebhook(Buffer.from(body), [sign(body)], SECRET).data.account).toBe('CABC');
  });
  it('refuses a changed body, another secret, an old signature, or none', () => {
    expect(() => verifyWebhook(body.replace('CABC', 'CXYZ'), sign(body), SECRET)).toThrow(WebhookSignatureError);
    expect(() => verifyWebhook(body, sign(body, undefined, 'whsec_other'), SECRET)).toThrow(/does not match/);
    expect(() => verifyWebhook(body, sign(body, Math.floor(Date.now() / 1000) - 600), SECRET)).toThrow(/too old/);
    expect(() => verifyWebhook(body, undefined, SECRET)).toThrow(/no WD-Signature/);
    expect(() => verifyWebhook(body, 'garbage', SECRET)).toThrow(/malformed/);
  });
});

describe('the API client', () => {
  it('sends the secret key as a Bearer token and reports refusals', async () => {
    const seen: { url: string; auth: string; method: string; body?: string }[] = [];
    const fake: typeof fetch = async (url, init) => {
      seen.push({ url: String(url), auth: String((init?.headers as Record<string, string>).authorization), method: String(init?.method), body: init?.body as string });
      if (String(url).endsWith('/v1/accounts/CNOPE')) return new Response(JSON.stringify({ error: 'no account' }), { status: 404 });
      return new Response(JSON.stringify({ address: 'CABC', reference: 'u1' }), { status: 200 });
    };
    const wd = new WarrantDeskServer({ secretKey: 'sk_test_abc', apiUrl: 'https://api.test/api/', fetch: fake });
    expect(await wd.accounts.update('CABC', { reference: 'u1' })).toMatchObject({ reference: 'u1' });
    expect(seen[0]).toEqual({ url: 'https://api.test/api/v1/accounts/CABC', auth: 'Bearer sk_test_abc', method: 'PATCH', body: '{"reference":"u1"}' });
    await expect(wd.accounts.get('CNOPE')).rejects.toEqual(new WarrantDeskApiError(404, 'no account'));
    expect(() => new WarrantDeskServer({ secretKey: 'pk_test_abc' })).toThrow(/secret key/);
  });
});
