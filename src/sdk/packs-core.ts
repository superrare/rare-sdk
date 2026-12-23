import { getAddress, parseEventLogs, isAddress, isAddressEqual, maxUint64, maxUint128, maxUint256, zeroAddress, type Address, type Abi, type ContractEventName, type ContractEventArgsFromTopics } from 'viem';
import { z } from 'zod';
import type { TransactionResult } from './types/common.js';
import type { PackCreateDropParams, PackPlan, PackPlanParams, PackReserveParams } from './types/packs.js';

const tiers = [
  { name: 'Common', slots: 80, offerPercent: 60n },
  { name: 'Uncommon', slots: 15, offerPercent: 100n },
  { name: 'Rare', slots: 4, offerPercent: 300n },
  { name: 'Super Rare', slots: 1, offerPercent: 1000n },
] as const;

function distribute(total: number, count: number): number[] {
  const each = Math.floor(total / count);
  return Array.from({ length: count }, (_, index) => each + Number(index < total % count));
}

export function planPacks({ tierCounts, floorPriceWei, reserved, clearingPriceWei = floorPriceWei }: PackPlanParams): PackPlan {
  if (!Array.isArray(tierCounts) || tierCounts.length !== 4 ||
      tiers.some((_, i) => !Number.isSafeInteger(tierCounts[i]) || tierCounts[i]! < 1) ||
      tierCounts.reduce((sum, count) => sum + count, 0) > 128) {
    throw new Error('tierCounts must contain four positive artwork counts totaling at most 128.');
  }
  if (typeof floorPriceWei !== 'string' || !/^[1-9][0-9]{0,36}00$/.test(floorPriceWei) || BigInt(floorPriceWei) > maxUint128) {
    throw new Error('floorPriceWei must be a decimal uint128 and a positive multiple of 100 wei.');
  }
  const floor = BigInt(floorPriceWei);
  const blocks = tierCounts[3]!;
  const maxSupply = 100 * blocks;
  const requested = reserved === undefined ? maxSupply : reserved;
  if (!Number.isSafeInteger(requested) || requested < 0 || requested > maxSupply) {
    throw new Error(`reserved must be a whole number between 0 and ${maxSupply}.`);
  }
  if (typeof clearingPriceWei !== 'string' || !/^[1-9][0-9]{0,37}00$/.test(clearingPriceWei) ||
      BigInt(clearingPriceWei) < floor || BigInt(clearingPriceWei) > 5n * floor ||
      (requested < maxSupply && clearingPriceWei !== floorPriceWei)) {
    throw new Error('clearingPriceWei must equal floor for a partial sale or a multiple of 100 from floor to 5x floor for a sellout.');
  }
  const soldBlocks = Math.floor(requested / 100);
  const sold = 100 * soldBlocks;
  const price = sold === 0 ? 0n : BigInt(clearingPriceWei);
  const gross = BigInt(sold) * price;
  return {
    maxSupply, sold, refunded: requested - sold,
    tiers: tiers.map(({ name, slots, offerPercent }, index) => {
      const count = tierCounts[index]!;
      if (count > slots * blocks) throw new Error(`${name} artwork count exceeds capacity of ${slots * blocks}.`);
      return {
        name,
        editions: distribute(slots * blocks, count),
        allocated: distribute(slots * soldBlocks, count),
        buybackWei: String(price * offerPercent / 100n),
      };
    }),
    clearingPriceWei: String(price),
    grossWei: String(gross),
    reserveWei: String(gross * 85n / 100n),
    artistWei: String(gross * 10n / 100n),
    feeWei: String(gross * 5n / 100n),
  };
}

// Normalize key order and discard additive API fields before comparing the two plans.
const responseSchema = z.object({
  maxSupply: z.number(), sold: z.number(), refunded: z.number(),
  tiers: z.array(z.object({
    name: z.string(), editions: z.array(z.number()), allocated: z.array(z.number()), buybackWei: z.string(),
  })),
  clearingPriceWei: z.string(), grossWei: z.string(), reserveWei: z.string(), artistWei: z.string(), feeWei: z.string(),
});

export function verifyPackPlan(value: unknown, expected: PackPlan): PackPlan {
  const result = responseSchema.safeParse(value);
  if (!result.success || JSON.stringify(result.data) !== JSON.stringify(expected)) {
    throw new Error('Rare API pack plan does not match the local allocation and proceeds preview.');
  }
  return result.data;
}

export function packAddress(value: Address): Address {
  if (!isAddress(value) || isAddressEqual(value, zeroAddress)) throw new Error('Expected a nonzero address.');
  return getAddress(value);
}

export function packUint(value: bigint, field: string, minimum = 1n, maximum = maxUint256): bigint {
  if (typeof value !== 'bigint' || value < minimum || value > maximum) {
    throw new Error(`${field} must be a bigint between ${minimum} and ${maximum}.`);
  }
  return value;
}

export function planPackCreation({ collection, ids, floorPrice, startsAt }: PackCreateDropParams) {
  if (!Array.isArray(ids) || ids.length !== 4 || !ids.every(Array.isArray)) {
    throw new Error('ids must contain four arrays of ERC-1155 token IDs.');
  }
  planPacks({ tierCounts: ids.map(row => row.length), floorPriceWei: String(packUint(floorPrice, 'floorPrice')) });
  const row = (index: number) => Array.from(ids[index]!, id => packUint(id, 'tokenId', 0n));
  const tokens = [row(0), row(1), row(2), row(3)] as const;
  const flat = tokens.flat();
  if (new Set(flat).size !== flat.length) throw new Error('Each artwork token ID must be unique within the drop.');
  return [packAddress(collection), tokens, floorPrice, packUint(startsAt, 'startsAt', 0n, maxUint64)] as const;
}

export function planPackReservation({ dropId, quantity, maxPrice }: PackReserveParams) {
  const args = [packUint(dropId, 'dropId'), packUint(quantity, 'quantity')] as const;
  const value = packUint(quantity * packUint(maxPrice, 'maxPrice'), 'deposit');
  return { args, value };
}

export function packFlag(value: boolean, field: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${field} must be a boolean.`);
  return value;
}

type PackReceipt<A extends Abi, E extends ContractEventName<A>> =
  E extends ContractEventName<A> ? TransactionResult & ContractEventArgsFromTopics<A, E> : never;

export function parsePackEvent<A extends Abi, E extends ContractEventName<A>>(
  abi: A, address: Address, transaction: TransactionResult, events: E[],
): PackReceipt<A, E> {
  const logs = transaction.receipt.logs.filter(log => isAddressEqual(log.address, address));
  const [event] = parseEventLogs({ abi: abi as Abi, logs, eventName: events });
  if (!event) throw new Error(`Missing ${events.join(' or ')} from ${address} in transaction ${transaction.txHash}.`);
  // viem filters the log by event name at runtime but loses the generic name in its array overload.
  return { ...transaction, ...event.args } as PackReceipt<A, E>;
}
