import { describe, expect, it, vi } from 'vitest';
import { createCartApiNamespace } from '../../../src/sdk/cart-api.js';

const recipient = '0x1111111111111111111111111111111111111111';
const payer = '0x2222222222222222222222222222222222222222';
const key = '1b7c3c4e-5a1f-4e25-9f5d-6c0d3f0b8a11';
const baseUrl = 'https://api.example';

describe('domain checkout transport', () => {
  it.each(['register', 'renew'] as const)('prepares %s without fetching a session', async operation => {
    const send = vi.fn(async (input: RequestInfo | URL) => {
      const request = new Request(input);
      expect(request.url).toBe(baseUrl + '/v1/cart/domains/registration/prepare?chainId=11155111');
      expect(request.headers.has('authorization')).toBe(false);
      expect(request.headers.get('idempotency-key')).toBe(key);
      expect(await request.json()).toMatchObject({ operation, payer, recipient, expectedPaymentAmount: '250000' });
      throw new Error('guest transport');
    });
    const authenticated = vi.fn(async () => { throw new Error('authenticated transport'); });
    const api = createCartApiNamespace({ baseUrl, fetch: send }, { chainId: 11155111, cartAddress: recipient }, authenticated);
    await expect(api.domainRegistration.prepare({
      operation, payer, label: 'glade', terms: 1, recipient, generation: '1', expiry: '1900000000',
    }, '250000', key)).rejects.toThrow('guest transport');
    expect(authenticated).not.toHaveBeenCalled();
    await expect(api.wire.prepare(key)).rejects.toThrow('authenticated transport');
    expect(send).toHaveBeenCalledOnce();
  });
});
