import { describe, expect, it } from 'vitest';
import { createPublicClient, http, zeroAddress } from 'viem';
import { sepolia } from 'viem/chains';
import { getCartAddress } from '../../src/sdk/contracts.js';
import { createRareClient, type ArtworkPrintListingRoots, type CartCheckoutRule, type CartCheckoutRuleItem } from '../../src/sdk/index.js';
import { createMemoryAccountSessionStore } from '../../src/sdk/account-session-store.js';

const origin = 'https://prints.example';
const tokenId = `1-${zeroAddress}-123`;
const scope = { chainId: '11155111', cartAddress: zeroAddress, seller: zeroAddress };
const digest = '0x1111111111111111111111111111111111111111111111111111111111111111';
const rootDigest = '0x2222222222222222222222222222222222222222222222222222222222222222';

async function createClient(apiFetch: typeof fetch) {
  const sessionStore = createMemoryAccountSessionStore();
  await sessionStore.set({
    revision: 'print-session',
    authBaseUrl: `${origin}/auth/v2`,
    apiBaseUrl: origin,
    clientId: 'rare-sdk',
    accessToken: 'print-access',
    refreshToken: 'print-refresh',
    expiresAt: Date.now() + 300_000,
    scope: 'rare:account offline_access',
  });
  return createRareClient({
    apiBaseUrl: origin,
    apiFetch,
    sessionStore,
    publicClient: createPublicClient({ chain: sepolia, transport: http('http://127.0.0.1:1') }),
  });
}

describe('Account Cart listing roots', () => {
  it('uses the account session and pages across deployments', async () => {
    const data = {
      roots: [{
        ...scope, rootDigest, deadline: '2030-01-01T00:00:00.000Z', cancelled: false,
        listings: [{
          listingDigest: digest, sku: digest, fulfillmentKind: '1', title: 'Print',
          specificationId: 'GLOBAL-FAP-8X8', imageUri: 'ipfs://listing-preview', tokenContract: null, tokenId: null,
          displayUnitPrice: '100', settlementCurrency: zeroAddress,
          settlementCurrencySymbol: 'ETH', settlementCurrencyDecimals: 18,
        }],
      }],
      nextCursor: '5',
    };
    const rare = await createClient(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      expect(url.pathname).toBe('/v1/cart/listing-roots/mine');
      expect(url.search).toBe('?cursor=10');
      expect(request.headers.get('authorization')).toBe('Bearer print-access');
      return Response.json({ data });
    });

    await expect(rare.cart.listing.roots.listMine({ cursor: '10' })).resolves.toEqual(data);
  });
});

describe('Cart listing roots by digest', () => {
  it('uses the authenticated Cart deployment and requires no NFT identifier', async () => {
    const cartAddress = getCartAddress('sepolia');
    const data = { ...scope, cartAddress, listingDigest: digest, rootDigests: [rootDigest] };
    const rare = await createClient(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      expect(url.pathname).toBe(`/v1/cart/listings/${digest}/roots`);
      expect(url.searchParams.get('chainId')).toBe(scope.chainId);
      expect(url.searchParams.get('cartAddress')).toBe(cartAddress);
      expect(url.searchParams.has('universalTokenId')).toBe(false);
      expect(request.headers.get('authorization')).toBe('Bearer print-access');
      return Response.json({ data });
    });

    await expect(rare.cart.listing.getRoots(digest)).resolves.toEqual(data);
  });

  it('rejects a response for a different listing in the same deployment', async () => {
    const rare = await createClient(async () => Response.json({
      data: { ...scope, cartAddress: getCartAddress('sepolia'), listingDigest: rootDigest, rootDigests: [rootDigest] },
    }));

    await expect(rare.cart.listing.getRoots(digest)).rejects.toThrow('mismatched Cart listing roots');
  });
});

describe('Cart listing bundle', () => {
  const bundle = { nftListingDigest: digest, printListingDigest: rootDigest, mode: 'BOTH_REQUIRED' } as const;

  it('links two listings using the seller session and deployment', async () => {
    const rare = await createClient(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      expect(request.method).toBe('PUT');
      expect(url.pathname).toBe(`/v1/cart/listings/${digest}/bundle`);
      expect(url.searchParams.get('chainId')).toBe(scope.chainId);
      expect(url.searchParams.get('cartAddress')).toBe(getCartAddress('sepolia'));
      expect(request.headers.get('authorization')).toBe('Bearer print-access');
      expect(await request.json()).toEqual({ printListingDigest: rootDigest, mode: 'BOTH_REQUIRED' });
      return Response.json({ data: bundle });
    });
    await expect(rare.cart.listing.setBundle(bundle)).resolves.toEqual(bundle);
  });

  it('rejects a saved link with a different policy', async () => {
    const rare = await createClient(async () => Response.json({
      data: { ...bundle, mode: 'PRINT_REQUIRES_NFT' },
    }));
    await expect(rare.cart.listing.setBundle(bundle)).rejects.toThrow('mismatched Cart listing bundle');
  });
});

describe('Cart checkout rules', () => {
  const thirdDigest = '0x3333333333333333333333333333333333333333333333333333333333333333';
  const requirements: CartCheckoutRuleItem[] = [{ listingDigest: rootDigest, quantity: '1' }, { listingDigest: thirdDigest, quantity: '2' }];
  const dependency = { kind: 'REQUIRES', triggerListingDigest: digest, requiredItems: requirements } as const;

  it('sets a dependency with two prerequisites using the seller session', async () => {
    const rare = await createClient(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      expect(url.pathname).toBe(`/v1/cart/listings/${digest}/requirements`);
      expect(url.searchParams.get('chainId')).toBe(scope.chainId);
      expect(url.searchParams.get('cartAddress')).toBe(getCartAddress('sepolia'));
      expect(request.method).toBe('PUT');
      expect(request.headers.get('authorization')).toBe('Bearer print-access');
      expect(await request.json()).toEqual({ requiredItems: requirements });
      return Response.json({ data: dependency });
    });
    await expect(rare.cart.listing.require(digest, requirements)).resolves.toEqual(dependency);
  });

  it('creates the same bundle regardless of item order', async () => {
    const first: CartCheckoutRuleItem = { listingDigest: digest, quantity: '1' };
    const rest = [...requirements];
    const rule: CartCheckoutRule = { kind: 'ALL_REQUIRED', items: [first, ...rest] };
    const rare = await createClient(async (input, init) => {
      const request = new Request(input, init);
      expect(new URL(request.url).pathname).toBe('/v1/cart/bundles');
      expect(request.method).toBe('POST');
      expect(await request.json()).toEqual({ items: rule.items });
      return Response.json({ data: { ...rule, items: [...rest, first] } });
    });
    await expect(rare.cart.listing.bundle([...rest, first])).resolves.toEqual(rule);
  });

  it('rejects a different saved quantity', async () => {
    const rare = await createClient(async () => Response.json({
      data: { ...dependency, requiredItems: [{ listingDigest: rootDigest, quantity: '3' }] },
    }));
    await expect(rare.cart.listing.require(digest, requirements)).rejects.toThrow('mismatched Cart checkout rule');
  });
});

describe('print listing roots', () => {
  it('uses the account session and returns digests suitable for wallet cancellation', async () => {
    const data: ArtworkPrintListingRoots = {
      roots: [{ ...scope, rootDigest, listingDigests: [digest] }],
      individualListings: [{ ...scope, listingDigest: digest }],
    };
    const rare = await createClient(async (input, init) => {
      const request = new Request(input, init);
      expect(new URL(request.url).pathname).toBe('/v1/prints/listing-roots');
      expect(new URL(request.url).searchParams.get('universalTokenId')).toBe(tokenId);
      expect(request.method).toBe('GET');
      expect(request.headers.get('authorization')).toBe('Bearer print-access');
      return Response.json({ data });
    });

    await expect(rare.prints.listings.rootsForArtwork(tokenId)).resolves.toEqual(data);
  });

  it('rejects a malformed root digest before returning it to the caller', async () => {
    const rare = await createClient(async () => Response.json({
      data: {
        roots: [{ ...scope, rootDigest: '0x1234', listingDigests: [digest] }],
        individualListings: [],
      },
    }));

    await expect(rare.prints.listings.rootsForArtwork(tokenId)).rejects.toThrow('invalid Cart digest');
  });
});
