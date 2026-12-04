import { describe, expect, it } from 'vitest';
import { createPublicClient, http, type Hex } from 'viem';
import { sepolia } from 'viem/chains';
import { getCartAddress } from '../../src/sdk/contracts.js';
import { createRareClient, type CartApiListingLookupItem } from '../../src/sdk/index.js';

const origin = 'https://cart.example';
const cartAddress = getCartAddress('sepolia');
const firstDigest: Hex = `0x${'1'.repeat(64)}`;
const secondDigest: Hex = `0x${'2'.repeat(64)}`;

const lookupItem = (listingDigest: Hex): CartApiListingLookupItem => ({
  chainId: '11155111',
  cartAddress,
  listingDigest,
  listing: {
    listingSalt: `0x${'a'.repeat(64)}`,
    seller: '0x0000000000000000000000000000000000000002',
    sku: `0x${'b'.repeat(64)}`,
    fulfillmentKind: 1,
    tokenContract: '0x0000000000000000000000000000000000000003',
    tokenId: '7',
    settlementCurrency: '0x0000000000000000000000000000000000000000',
    minimumUnitPrice: '1000',
    availableQuantity: '5',
    paymentRecipient: '0x0000000000000000000000000000000000000002',
    splits: [],
  },
  displayUnitPrice: '1000',
  invalidatedAt: null,
  metadata: {},
  presentation: { title: 'Print', imageUrl: null, print: { dropId: '8a6e0804-2bd0-4672-b79f-d97df2b5fd8a', paper: 'matte', size: 'A3' } },
});

const createClient = (apiFetch: typeof fetch) => createRareClient({
  apiBaseUrl: origin,
  apiFetch,
  publicClient: createPublicClient({ chain: sepolia, transport: http('http://127.0.0.1:1') }),
});

describe('Cart listing lookup', () => {
  it('reads several listings of the configured Cart in one request', async () => {
    const data = [lookupItem(firstDigest), lookupItem(secondDigest)];
    const requests: Request[] = [];
    const rare = createClient(async (input, init) => {
      const request = new Request(input, init);
      requests.push(request.clone());
      return Response.json({ data });
    });

    await expect(rare.cart.listing.lookup([firstDigest, secondDigest])).resolves.toEqual(data);

    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request?.method).toBe('POST');
    expect(new URL(request?.url ?? '').pathname).toBe('/v1/cart/listings/lookup');
    expect(await request?.json()).toEqual({ chainId: '11155111', cartAddress, listingDigests: [firstDigest, secondDigest] });
  });

  it('rejects an invalid lookup before calling Rare API', async () => {
    const rare = createClient(async () => {
      throw new Error('Rare API should not be called.');
    });

    await expect(rare.cart.listing.lookup([firstDigest, firstDigest])).rejects.toThrow('must be distinct');
  });

  it('rejects listings that were not requested', async () => {
    const rare = createClient(async () => Response.json({ data: [lookupItem(secondDigest)] }));

    await expect(rare.cart.listing.lookup([firstDigest])).rejects.toThrow('do not match the lookup');
  });
});
