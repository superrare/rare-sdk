import { describe, it, expect } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, hashTypedData, maxUint128, zeroAddress, zeroHash, type TransactionReceipt } from 'viem';
import { getPacksAddress, packsAbi } from '../src/sdk/contracts.js';
import { parseDropPage, parseDropQuery, marketRequest, parseMarket, planDecision, offerTerms, buildOrder, parseClaim, planCollection, planDrop, planPacks, quoteRequest, rare, usdc, verifyPlan, verifyQuote } from '../src/sdk/packs-core.js';

const contract = '0x1000000000000000000000000000000000000000';
const payer = '0x2000000000000000000000000000000000000000';
const recipient = '0x3000000000000000000000000000000000000000';
const now = 100000n;
const units = 10n ** 18n;
const amount = (value: number) => String(BigInt(value) * units);
const primary = { tierCounts: [3, 1, 5, 7], floorPriceRare: amount(100) };

describe('Packs settlement in RARE', () => {
  it.each([[99,0,19800], [100,100,10000], [101,100,10200], [647,600,69400]])(
    'protects refunds, shares and outstanding offers for %i reservations', (reserved,sold,refund) => {
      const result = planPacks({ ...primary, reserved, depositedRare: amount(reserved * 200) });
      expect(result).toMatchObject({
        sold, refunded: reserved - sold, refundRare: amount(refund), grossRare: amount(100 * sold),
        lockedRare: amount(80 * sold), freeRare: amount(5 * sold), feeRare: amount(5 * sold), artistRare: amount(10 * sold),
      });
      expect(result.tiers.flatMap(t => t.allocated).reduce((sum,n) => sum + n)).toBe(sold);
      const locked = result.tiers.reduce((sum,t) => sum + BigInt(t.buybackRare) * BigInt(t.allocated.reduce((a,b) => a+b)), 0n);
      expect(locked).toBe(BigInt(result.lockedRare));
      expect(() => verifyPlan({ ...result, lockedRare: '1' }, result)).toThrow();
    });

  it('handles sellout pricing and partial issuance in artist order', () => {
    const partial = planPacks({ ...primary, reserved: 101 });
    expect(partial.tiers[0]?.allocated).toEqual([27,27,26]);
    expect(partial.tiers[2]?.allocated).toEqual([1,1,1,1,0]);
    const full = planPacks({ ...primary, clearingPriceRare: amount(500), depositedRare: amount(350000) });
    expect(full.tiers.map(t => t.buybackRare)).toEqual([275,500,1375,5000].map(amount));
    expect(full.refundRare).toBe('0');
  });

  it.each([
    { depositedRare: '1' }, { reserved: 701 }, { reserved: 101, clearingPriceRare: amount(200) },
    { tierCounts: [1,1,5,1] }, { tierCounts: [60,1,1,3] }, { floorPriceRare: String(2n ** 96n * 100n) },
    { floorPriceRare: '110' }, { floorPriceRare: '000' }, { clearingPriceRare: amount(501) },
  ])('rejects invalid terms %o', fields => {
    expect(() => planPacks({ ...primary, ...fields })).toThrow();
  });

  it('checks unique metadata, byte limits and ABI-compatible artist order', () => {
    const input = { contract, name: 'Works', symbol: 'WRK', uris: [['a'],['b'],['c'],['d','e']] } as const;
    const args = planCollection(input);
    expect(args).toEqual(['Works', 'WRK', input.uris]);
    expect(encodeFunctionData({ abi: packsAbi, functionName: 'createCollection', args })).toMatch(/^0x/);
    expect(() => planCollection({ ...input, uris: [['a'],['b'],['c'],['d','b']] })).toThrow(/unique/);
    expect(() => planCollection({ ...input, uris: [['é'.repeat(81)],['b'],['c'],['d']] })).toThrow(/160/);
    expect(() => planCollection({ ...input, uris: [['a'],['b'],['c'],[]] })).toThrow();
    expect(() => planCollection({ ...input, uris: [['a'],['b'],['c','d','e','f','g'],['h']] })).toThrow(/capacity/);
  });

  it('binds the auction to a configured collection, floor and time', () => {
    const drop = { contract, collection: recipient, floorPrice: 100n, startsAt: 0n } as const;
    expect(planDrop(drop)).toEqual([recipient, 100n, 0n]);
    expect(encodeFunctionData({ abi: packsAbi, functionName: 'createDrop', args: planDrop(drop) })).toMatch(/^0x/);
    for (const fields of [{ collection: zeroAddress }, { floorPrice: 199n }, { floorPrice: 2n ** 96n }, { startsAt: -1n }]) {
      expect(() => planDrop({ ...drop, ...fields })).toThrow();
    }
  });
});

describe('Primary claim receipts', () => {
  const abi = packsAbi;
  const transaction = (quantity: bigint, ids: bigint[], first = 71n) => {
    const logs = [
      {
        address: contract,
        topics: encodeEventTopics({ abi, eventName: 'Claimed', args: { reservationId: 7n, recipient } }),
        data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [quantity, 120n]),
      },
      ...ids.map(openingId => ({
        address: contract,
        topics: encodeEventTopics({ abi, eventName: 'Committed', args: { openingId, digest: zeroHash } }),
        data: zeroHash,
      })),
    ];
    if (first) logs.push({
      address: contract,
      topics: encodeEventTopics({ abi, eventName: 'OpenRequested', args: { openingId: first, collector: recipient } }),
      data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }], [0n, 1n, quantity]),
    });
    return { txHash: zeroHash, receipt: { logs } as TransactionReceipt };
  };

  it('returns the first opening ID even for a large gift claim', () => {
    const ids = Array.from({ length: 600 }, (_, i) => BigInt(i + 71));
    expect(parseClaim(contract, 7n, transaction(600n, ids))).toMatchObject({
      reservationId: 7n, recipient, openingId: 71n, quantity: 600n, refund: 120n,
    });
  });

  it('returns zero for a refund without creating a range', () => {
    expect(parseClaim(contract, 7n, transaction(0n, [], 0n))).toMatchObject({ openingId: 0n, quantity: 0n, refund: 120n });
  });

  it('rejects missing, non-contiguous or unrelated openings', () => {
    expect(() => parseClaim(contract, 7n, transaction(2n, [71n]))).toThrow(/Unexpected claim/);
    expect(() => parseClaim(contract, 7n, transaction(2n, [71n,73n]))).toThrow(/Unexpected claim/);
    expect(() => parseClaim(contract, 7n, transaction(1n, [71n], 0n))).toThrow(/Unexpected claim/);
    expect(() => parseClaim(contract, 8n, transaction(1n, [71n]))).toThrow(/Unexpected claim/);
    expect(() => parseClaim(contract, 7n, transaction(0n, []))).toThrow(/Unexpected claim/);
    expect(() => parseClaim(recipient, 7n, transaction(1n, [71n]))).toThrow(/Missing Claimed/);
  });
});

const order = {
  payer, recipient, credit: '0', route: '0', dropId: '1', quantity: '2', input: rare, amountIn: amount(200), maxRare: amount(200),
  maximum: '0', quoteSignature: '0x' + '11'.repeat(81), minOut: amount(200), nonce: '17', terms: zeroHash, deadline: String(now + 240n),
} as const;
const quote = {
  order, contract, chainId: 11155111, unitPriceRare: amount(100), blockNumber: '999', windowSeconds: 900,
  priceImpactBps: 0, expectedOut: amount(200), change: '0', refundTerms: 'Refunds in RARE.',
  odds: [80,15,4,1].map((copies,tier) => ({
    copies: String(copies), total: '100', tier, dropId: '1',
    original: amount([55,100,275,1000][tier]!), offer: amount([55,100,275,1000][tier]!),
  })),
};
const request = quoteRequest({ contract, payer, recipient, route: 0, dropId: '1', quantity: '2', input: 'RARE' });

describe('Packs checkout', () => {
  it.each([50, 200])('authorizes %i RARE credit separately from wallet payment', value => {
    const credit = amount(value);
    const remainder = amount(200 - value);
    const params = { ...request, recipient: payer, credit } as const;
    const partial = {
      ...quote, expectedOut: remainder,
      order: { ...order, recipient: payer, credit, amountIn: remainder, minOut: remainder },
    };
    const verified = verifyQuote(contract, partial, now, quoteRequest(params));
    expect(buildOrder(contract, verified.order, now).typedData.message.credit).toBe(BigInt(credit));
    expect(() => verifyQuote(contract, partial, now, { ...params, credit: '0' })).toThrow();
    expect(() => quoteRequest({ ...params, recipient })).toThrow();
    const market = { ...quote, revision: '2', maxRare: amount(200), quantity: '2', credit, amountIn: remainder, minOut: remainder };
    const view = marketRequest({ ...params, auction: true });
    expect(parseMarket(market, view)).toMatchObject({ amountIn: remainder });
    expect(() => parseMarket({ ...market, credit: '0' }, view)).toThrow();
    expect(() => marketRequest({ contract, dropId: '0', quantity: '2' })).toThrow();
    expect(() => marketRequest({ contract, dropId: '1', credit })).toThrow();
  });

  it.each([['ETH', zeroAddress], ['USDC', usdc]] as const)('only swaps the wallet portion with %s', (input, token) => {
    const credit = amount(50);
    const partial = {
      ...quote, expectedOut: amount(151), change: amount(1),
      order: { ...order, input: token, recipient: payer, credit, amountIn: '500', minOut: amount(150) },
    };
    const params = { ...request, recipient: payer, input, credit } as const;
    expect(verifyQuote(contract, partial, now, params)).toMatchObject({ change: amount(1) });
    expect(() => quoteRequest({ ...params, credit: amount(200), maxRare: amount(200) })).toThrow();
  });

  it('accepts up to fifty distinct decisions in one call', () => {
    const keepIds = Array.from({ length: 49 }, (_, i) => BigInt(i + 1));
    expect(planDecision({ contract, keepIds, sellIds: [50n] })).toEqual([keepIds, [50n]]);
    for (const sellIds of [[1n], [50n, 50n], [50n, 51n], [0n]]) {
      expect(() => planDecision({ contract, keepIds, sellIds })).toThrow();
    }
    expect(() => planDecision({ contract, keepIds: [], sellIds: [] })).toThrow();
  });

  it('resumes the same opening after an interrupted wait without another purchase', async () => {
    const { waitForAllocation } = await import('../src/sdk/packs-wait-shell.js');
    const read = async () => ({ status: 1, id: 77n });
    await expect(waitForAllocation(read, 10)).rejects.toThrow(/Resume/);
    await expect(waitForAllocation(async () => ({ status: 2, id: 77n }), 100)).resolves.toEqual({ status: 2, id: 77n });
    await expect(waitForAllocation(async () => ({ status: 0 }), 10)).rejects.toThrow(/Resume/);
  });

  it('uses the registered Sepolia vault and rejects unsupported chains', () => {
    expect(getPacksAddress('sepolia').toLowerCase()).toBe('0x69c050e7ea09566cf6f95e14e4f314b85bf0bf10');
    expect(() => getPacksAddress('mainnet')).toThrow(/not configured/);
  });

  it('credits the same RARE across inputs and attaches only native input as value', () => {
    for (const [input, token, amountIn] of [['ETH', zeroAddress, '500000000000'], ['USDC', usdc, '1000000'], ['RARE', rare, amount(200)]] as const) {
      const direct = input === 'RARE';
      const preview = verifyQuote(contract, {
        ...quote, order: { ...order, input: token, amountIn },
        expectedOut: amount(direct ? 200 : 201), change: amount(direct ? 0 : 1),
      }, now, { ...request, input, amountIn });
      const { typedData, value } = buildOrder(contract, preview.order, now);
      expect(typedData.message.maxRare).toBe(200n * units);
      expect(value).toBe(input === 'ETH' ? BigInt(amountIn) : 0n);
      expect(encodeFunctionData({ abi: packsAbi, functionName: 'buy', args: [typedData.message, '0x', '0x'] })).toMatch(/^0x/);
    }
  });

  it('distinguishes global and collection draws and rejects a changed cap or odds', () => {
    const odds = [
      { dropId: '1', tier: 0, copies: '3', total: '4', original: '55', offer: '55' },
      { dropId: '2', tier: 3, copies: '1', total: '4', original: '2000', offer: '700' },
    ];
    const global = {
      ...quote, odds, unitPriceRare: '677', expectedOut: '677',
      order: { ...order, route: '2', dropId: '0', quantity: '1', amountIn: '677', minOut: '677', maxRare: '677', maximum: '700', terms: offerTerms(900, odds) },
    };
    expect(verifyQuote(contract, global, now).odds).toEqual(odds);
    expect(() => verifyQuote(contract, { ...global, order: { ...global.order, route: '1', dropId: '1' } }, now)).toThrow();
    expect(() => verifyQuote(contract, { ...global, odds: odds.map(r => ({ ...r, offer: '50' })) }, now)).toThrow();
    expect(() => verifyQuote(contract, { ...global, odds: odds.slice(1) }, now)).toThrow();
  });

  it('binds the digest to the deployment, recipient, order and Sepolia domain', () => {
    const { typedData } = buildOrder(contract, order, now);
    expect(typedData.domain).toEqual({ name: 'SuperRare Packs', version: '2', chainId: 11155111, verifyingContract: contract });
    const digest = hashTypedData(typedData);
    expect(hashTypedData(buildOrder(payer, order, now).typedData)).not.toBe(digest);
    for (const patch of [{ recipient: payer }, { nonce: '18' }, { deadline: String(now + 5n) }, { dropId: '2' }]) {
      expect(hashTypedData(buildOrder(contract, { ...order, ...patch }, now).typedData)).not.toBe(digest);
    }
  });

  it.each([
    { dropId: '2' }, { route: '2' }, { payer: recipient }, { recipient: payer }, { input: usdc }, { input: contract },
    { deadline: String(now) }, { deadline: String(now + 301n) }, { quantity: '0' }, { quantity: '3' }, { nonce: '-1' },
    { amountIn: '0' }, { minOut: '1' }, { input: zeroAddress, amountIn: String(maxUint128 + 1n) },
    { terms: '0xab' }, { recipient: zeroAddress }, { recipient: contract },
  ])('rejects a malformed or substituted order %o', fields => {
    expect(() => verifyQuote(contract, { ...quote, order: { ...order, ...fields } }, now, request)).toThrow();
  });

  it.each([{ chainId: 1 }, { contract: payer }, { change: '1' }, { unitPriceRare: '1' }, { odds: [] }])(
    'rejects a substituted quote %o', fields => {
      expect(() => verifyQuote(contract, { ...quote, ...fields }, now, request)).toThrow();
    });
});

it('rejects a leaked pick before confirmation', async () => {
  const { parseProgress } = await import('../src/sdk/packs-core.js');
  for (const state of ['confirming', 'allocating', 'settling']) {
    expect(() => parseProgress({ state, openingId: '1', tokenId: '3' })).toThrow();
    expect(parseProgress({ state, openingId: '1' })).toEqual({ state, openingId: '1' });
  }
});

it('checks indexed drop identifiers and bounded page sizes', () => {
  const drop = { dropId: '5', artist: payer, maxSupply: '300', startsAt: '1000', status: 'funded' };
  const pagination = { page: 1, perPage: 20, totalCount: 1, totalPages: 1 };
  expect(parseDropPage({ data: [drop], pagination }).data).toEqual([drop]);
  expect(() => parseDropPage({ data: [{ ...drop, dropId: '0' }], pagination })).toThrow();
  expect(() => parseDropQuery({ perPage: 101 })).toThrow();
});
