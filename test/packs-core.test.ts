import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, maxUint128, maxUint256, zeroAddress, zeroHash, type TransactionReceipt } from 'viem';
import { packsAbi, repacksAbi } from '../src/sdk/contracts.js';
import { parsePackEvent, planPackCreation, planPackReservation, planPacks } from '../src/sdk/packs-core.js';

const input = { tierCounts: [3, 2, 5, 2], floorPriceWei: '100' };

describe('Packs issuance and settlement', () => {
  it('distributes remainders in artist order for both escrow and a partial sale', () => {
    expect(planPacks({ ...input, reserved: 147 })).toEqual({
      maxSupply: 200, sold: 100, refunded: 47,
      tiers: [
        { name: 'Common', editions: [54, 53, 53], allocated: [27, 27, 26], buybackWei: '60' },
        { name: 'Uncommon', editions: [15, 15], allocated: [8, 7], buybackWei: '100' },
        { name: 'Rare', editions: [2, 2, 2, 1, 1], allocated: [1, 1, 1, 1, 0], buybackWei: '300' },
        { name: 'Super Rare', editions: [1, 1], allocated: [1, 0], buybackWei: '1000' },
      ],
      clearingPriceWei: '100', grossWei: '10000', feeWei: '500', artistWei: '1000', reserveWei: '8500',
    });
  });

  it('refunds every reservation below one complete block', () => {
    const plan = planPacks({ ...input, reserved: 99 });
    expect(plan).toMatchObject({ sold: 0, refunded: 99, grossWei: '0', clearingPriceWei: '0' });
    expect(plan.tiers.every(tier => tier.allocated.every(n => n === 0) && tier.buybackWei === '0')).toBe(true);
  });

  it('fully funds offers at the highest supported sellout price without rounding loss', () => {
    const floor = maxUint128 / 100n * 100n;
    const plan = planPacks({ ...input, floorPriceWei: String(floor), clearingPriceWei: String(floor * 5n) });
    const offers = plan.tiers.reduce((total, tier) =>
      total + tier.allocated.reduce((sum, n) => sum + BigInt(n) * BigInt(tier.buybackWei), 0n), 0n);
    expect(plan.sold).toBe(200);
    expect(offers).toBe(BigInt(plan.reserveWei));
    expect(offers + BigInt(plan.feeWei) + BigInt(plan.artistWei)).toBe(1000n * floor);
  });

  it.each([
    { tierCounts: [1, 1, 1] }, { tierCounts: [0, 1, 1, 1] }, { tierCounts: [1, 1.5, 1, 1] },
    { tierCounts: [81, 1, 1, 1] }, { tierCounts: [1, 1, 1, 126] }, { tierCounts: [1, 1, 5, 1] },
    { reserved: -1 }, { reserved: 201 }, { reserved: 1.5 }, { floorPriceWei: '00100' },
    { floorPriceWei: '101' }, { floorPriceWei: '0' }, { floorPriceWei: String(maxUint128 + 45n) },
    { clearingPriceWei: '600' }, { clearingPriceWei: '250' }, { reserved: 199, clearingPriceWei: '200' },
  ])('rejects invalid plan %j', params => {
    expect(() => planPacks({ ...input, ...params })).toThrow();
  });
});

describe('Packs transaction planning', () => {
  const contract = '0x1000000000000000000000000000000000000000';
  const collection = '0x2000000000000000000000000000000000000000';
  const creation = { contract, collection, ids: [[2n, 1n], [3n], [4n], [5n]], floorPrice: 100n, startsAt: 0n } as const;

  it('preserves supplied token order and rejects duplicate inventory and out-of-range terms', () => {
    expect(planPackCreation(creation)).toEqual([collection, creation.ids, 100n, 0n]);
    expect(() => planPackCreation({ ...creation, ids: [[1n], [1n], [2n], [3n]] })).toThrow(/unique/);
    expect(() => planPackCreation({ ...creation, startsAt: 2n ** 64n })).toThrow(/startsAt/);
    expect(() => planPackCreation({ ...creation, collection: zeroAddress })).toThrow(/address/);
  });

  it('recognizes a stale draw and ignores a matching event emitted by another address', () => {
    const log = {
      address: contract,
      topics: encodeEventTopics({ abi: packsAbi, eventName: 'DrawRescheduled', args: { openingId: 42n } }),
      data: encodeAbiParameters([{ type: 'uint256' }], [123n]),
    };
    const transaction = { txHash: zeroHash, receipt: { logs: [log] } as TransactionReceipt };
    expect(parsePackEvent(packsAbi, contract, transaction, ['Revealed', 'DrawRescheduled']))
      .toMatchObject({ openingId: 42n, drawBlock: 123n });
    expect(parsePackEvent(repacksAbi, contract, transaction, ['Revealed', 'DrawRescheduled']))
      .toMatchObject({ openingId: 42n, drawBlock: 123n });
    expect(() => parsePackEvent(packsAbi, collection, transaction, ['DrawRescheduled'])).toThrow(/Missing/);
    expect(() => parsePackEvent(packsAbi, contract, transaction, ['Revealed'])).toThrow(/Missing/);
  });

  it('uses an exact price cap times quantity and rejects a uint256 overflow', () => {
    const reservation = { contract, dropId: 1n, quantity: 4n, maxPrice: 500n } as const;
    expect(planPackReservation(reservation)).toEqual({ args: [1n, 4n], value: 2000n });
    expect(() => planPackReservation({ ...reservation, maxPrice: maxUint256 })).toThrow(/deposit/);
    expect(() => planPackReservation({ ...reservation, quantity: 0n })).toThrow(/quantity/);
  });
});
