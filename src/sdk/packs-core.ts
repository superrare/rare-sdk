import { keccak256, stringToHex, getAddress, isAddress, isAddressEqual, maxUint64, maxUint128, maxUint256, zeroAddress, type Address, type Hex } from 'viem';
import { sepolia } from 'viem/chains';
import { z } from 'zod';
import { resolveCurrency } from '../contracts/addresses.js';
import { parseEventLogs, type Abi, type ContractEventName, type ContractEventArgsFromTopics } from 'viem';
import type { TransactionResult } from './types/common.js';
import { packsAbi } from '../contracts/abis/packs.js';
import type { PackClaim, PackDecideParams, PackDecision, PackCreateCollectionParams, PackCreateDropParams, PackPlan, PackPlanParams, PackQuote, PackQuoteParams } from './types/packs.js';

const tiers = [
  { name: 'Common', slots: 80, percent: 55n },
  { name: 'Uncommon', slots: 15, percent: 100n },
  { name: 'Rare', slots: 4, percent: 275n },
  { name: 'Super Rare', slots: 1, percent: 1000n },
] as const;

function distribute(total: number, count: number) {
  return Array.from({ length: count }, (_, i) => Math.floor(total / count) + Number(i < total % count));
}

const uint = z.string().regex(/^(0|[1-9][0-9]{0,77})$/, { abort: true }).refine(s => BigInt(s) <= maxUint256);
const positive = uint.refine(s => s !== '0');
const address = z.string().refine(s => isAddress(s)).transform(s => getAddress(s));
const nonzero = address.refine(a => !isAddressEqual(a, zeroAddress));
const packDropQuery = z.object({
  page: z.int().positive().optional(), perPage: z.int().min(1).max(100).optional(),
});
const packDropPage = z.object({
  data: z.array(z.object({
    dropId: positive, artist: nonzero, maxSupply: positive, startsAt: uint,
    status: z.enum(['auction', 'funded', 'refunded']),
  })).max(100),
  pagination: z.object({
    page: z.int().positive(), perPage: z.int().positive().max(100),
    totalCount: z.int().nonnegative(), totalPages: z.int().nonnegative(),
  }),
});
const hash = z.string().regex(/^0x[0-9a-fA-F]{64}$/).transform(s => s as Hex);
const bps = z.int().min(0).max(10000);
function validateCounts(values: number[]) {
  if (values.length !== tiers.length || values.reduce((a, b) => a + b, 0) > 64 ||
      tiers.some((tier, i) => !values[i] || values[i]! > values[3]! * tier.slots)) {
    throw new Error('Artwork counts exceed tier capacity or the 64-work limit, or a tier is empty.');
  }
}

const planParams = z.object({
  tierCounts: z.array(z.int().min(1).max(64)).length(4),
  floorPriceRare: positive, clearingPriceRare: positive.optional(),
  reserved: z.int().nonnegative().optional(), depositedRare: uint.optional(),
});

export function parsePlanParams(value: unknown) {
  return planParams.parse(value);
}

export function planPacks(params: PackPlanParams): PackPlan {
  const { tierCounts, floorPriceRare, reserved, clearingPriceRare, depositedRare } = parsePlanParams(params);
  validateCounts(tierCounts);
  const blocks = tierCounts[3]!;
  const maxSupply = blocks * 100;
  const requested = reserved ?? maxSupply;
  const floor = BigInt(floorPriceRare);
  const price = BigInt(clearingPriceRare ?? floorPriceRare);
  if (floor % 100n || price % 100n || floor >= 2n ** 96n || price < floor || price > floor * 5n ||
      requested > maxSupply || (requested < maxSupply && price !== floor)) {
    throw new Error('Invalid floor, clearing price or reservation count.');
  }
  const minimum = BigInt(requested) * price;
  const deposits = depositedRare === undefined ? minimum : BigInt(depositedRare);
  if (deposits < minimum || deposits > 5n * floor * BigInt(requested)) throw new Error('Deposits outside auction limits.');
  const batches = Math.floor(requested / 100);
  const sold = 100 * batches;
  const clearing = sold ? price : 0n;
  const gross = clearing * BigInt(sold);
  const artist = gross / 10n;
  const fee = gross / 20n;
  const reserve = gross - artist - fee;
  const locked = tiers.reduce((sum, t) => sum + (clearing * t.percent / 100n) * BigInt(t.slots * batches), 0n);
  return {
    maxSupply, sold, refunded: requested - sold,
    tiers: tiers.map(({ name, slots, percent }, i) => ({
      name, editions: distribute(slots * blocks, tierCounts[i]!), allocated: distribute(slots * batches, tierCounts[i]!),
      buybackRare: String(clearing * percent / 100n),
    })),
    clearingPriceRare: String(clearing), grossRare: String(gross), reserveRare: String(reserve),
    artistRare: String(artist), feeRare: String(fee), lockedRare: String(locked),
    freeRare: String(reserve - locked), refundRare: String(deposits - gross),
  };
}

export function verifyPlan(value: unknown, expected: PackPlan) {
  const data = z.object({
    maxSupply: z.int(), sold: z.int(), refunded: z.int(),
    tiers: z.array(z.object({ name: z.string(), editions: z.array(z.int()), allocated: z.array(z.int()), buybackRare: uint })),
    clearingPriceRare: uint, grossRare: uint, reserveRare: uint, artistRare: uint, feeRare: uint,
    lockedRare: uint, freeRare: uint, refundRare: uint,
  }).parse(value);
  if (JSON.stringify(data) !== JSON.stringify(expected)) throw new Error('API disagrees with Packs settlement plan.');
  return data;
}

export function planCollection({ name, symbol, uris }: PackCreateCollectionParams) {
  const bytes = new TextEncoder();
  if (!name.trim() || !symbol.trim() || bytes.encode(name).length > 80 || bytes.encode(symbol).length > 16 || !Array.isArray(uris) || !uris.every(Array.isArray)) throw new Error('Invalid artwork.');
  validateCounts(uris.map(row => row.length));
  const all = uris.flat();
  if (all.length !== uris.reduce((n, row) => n + row.length, 0) || new Set(all).size !== all.length ||
      all.some(uri => !uri.trim() || bytes.encode(uri).length > 160)) {
    throw new Error('Use unique artwork URIs of 1 to 160 bytes.');
  }
  return [name, symbol, [uris[0]!, uris[1]!, uris[2]!, uris[3]!]] as const;
}

export function planDrop({ collection, floorPrice, startsAt }: PackCreateDropParams) {
  const floor = packUint(floorPrice, 'floorPrice', 100n, 2n ** 96n - 1n);
  if (floor % 100n) throw new Error('Floor price must be a multiple of 100 base units.');
  return [packAddress(collection), floor, packUint(startsAt, 'startsAt', 0n, maxUint64)] as const;
}

export const rare = resolveCurrency('rare', 'sepolia');
export const usdc = resolveCurrency('usdc', 'sepolia');

function checkRoute(route: number, dropId: string, quantity: string, maxRare?: string) {
  if ((route === 2) !== (dropId === '0') || (route !== 0 && quantity !== '1') ||
      (maxRare !== undefined && BigInt(maxRare) % BigInt(quantity) !== 0n)) {
    throw new Error('Invalid Packs route, drop ID, quantity or total cap.');
  }
}

export function quoteRequest(value: unknown) {
  const params = z.object({
    contract: nonzero, payer: nonzero, recipient: nonzero.optional(), route: z.union([z.literal(0), z.literal(1), z.literal(2)]),
    dropId: uint, quantity: positive, input: z.enum(['RARE','ETH','USDC']),
    credit: uint.optional(), amountIn: uint.optional(), maxRare: positive.optional(), slippageBps: bps.optional(),
  }).parse(value);
  checkRoute(params.route, params.dropId, params.quantity, params.maxRare);
  const credit = BigInt(params.credit ?? '0');
  if (credit && params.recipient && !isAddressEqual(params.payer, params.recipient)) {
    throw new Error('Credit can only be applied to a self-purchase.');
  }
  if (params.maxRare && (credit > BigInt(params.maxRare) || (credit === BigInt(params.maxRare) && params.input !== 'RARE'))) {
    throw new Error('Invalid credit for this input and total.');
  }
  if (params.amountIn === '0' && (params.input !== 'RARE' || !credit)) throw new Error('Invalid wallet amount.');
  return params;
}

const orderSchema = z.object({
  payer: nonzero, recipient: nonzero, route: z.enum(['0','1','2']), dropId: uint, quantity: positive,
  input: address, amountIn: uint, minOut: uint, credit: uint, maxRare: positive, maximum: uint,
  quoteSignature: z.string().regex(/^0x[0-9a-fA-F]{162}$/).transform(v => v as Hex), terms: hash, nonce: uint, deadline: positive,
});
const quoteSchema = z.object({
  contract: nonzero, chainId: z.literal(sepolia.id), order: orderSchema, blockNumber: uint, unitPriceRare: positive,
  expectedOut: uint, change: uint, priceImpactBps: bps, windowSeconds: z.int().positive(), refundTerms: z.string().min(1),
  odds: z.array(z.object({
    dropId: positive, tier: z.int().min(0).max(3), copies: uint, total: positive, original: uint, offer: uint,
  })).min(1),
});

export function buildOrder(contract: Address, value: unknown, now: bigint) {
  const order = orderSchema.parse(value);
  const { payer, recipient, input, terms } = order;
  if (isAddressEqual(packAddress(contract), recipient)) throw new Error('Vault cannot receive a pack.');
  checkRoute(Number(order.route), order.dropId, order.quantity, order.maxRare);
  if ((order.route === '0') !== (order.maximum === '0')) throw new Error('Invalid maximum liability.');
  const credit = BigInt(order.credit);
  const remainder = BigInt(order.maxRare) - credit;
  if ((credit && !isAddressEqual(payer, recipient)) || remainder < 0n) throw new Error('Invalid credit or recipient.');
  if (![rare, usdc, zeroAddress].some(token => isAddressEqual(input, token)) ||
      BigInt(order.minOut) < remainder ||
      (!isAddressEqual(input, rare) && (!remainder || !BigInt(order.amountIn) || BigInt(order.amountIn) > maxUint128 || BigInt(order.minOut) > maxUint128)) ||
      (isAddressEqual(input, rare) && (BigInt(order.amountIn) !== remainder || BigInt(order.minOut) !== remainder))) {
    throw new Error('Unsupported input or invalid RARE coverage.');
  }
  if (BigInt(order.deadline) <= now || BigInt(order.deadline) > now + 300n) {
    throw new Error('Order expired or deadline exceeds five minutes.');
  }
  const message = {
    payer, recipient, route: BigInt(order.route), dropId: BigInt(order.dropId), quantity: BigInt(order.quantity), input,
    amountIn: BigInt(order.amountIn), minOut: BigInt(order.minOut), maxRare: BigInt(order.maxRare), maximum: BigInt(order.maximum), terms,
    nonce: BigInt(order.nonce), deadline: BigInt(order.deadline), credit,
  };
  const typedData = {
    domain: { name: 'SuperRare Packs', version: '2', chainId: sepolia.id, verifyingContract: packAddress(contract) },
    primaryType: 'Order',
    types: { Order: [
      { name: 'payer', type: 'address' }, { name: 'recipient', type: 'address' },
      { name: 'route', type: 'uint256' }, { name: 'dropId', type: 'uint256' }, { name: 'quantity', type: 'uint256' },
      { name: 'input', type: 'address' }, { name: 'amountIn', type: 'uint256' }, { name: 'minOut', type: 'uint256' },
      { name: 'maxRare', type: 'uint256' }, { name: 'maximum', type: 'uint256' }, { name: 'terms', type: 'bytes32' }, { name: 'nonce', type: 'uint256' },
      { name: 'deadline', type: 'uint256' }, { name: 'credit', type: 'uint256' },
    ] },
    message,
  } as const;
  return { order, typedData, value: isAddressEqual(input, zeroAddress) ? message.amountIn : 0n };
}

export function offerTerms(windowSeconds: number, odds: PackQuote['odds']) {
  return keccak256(stringToHex(JSON.stringify([windowSeconds,
    odds.map(r => [r.dropId, r.tier, r.copies, r.total, r.original, r.offer]),
  ])));
}

export function verifyQuote(contract: Address, value: unknown, now: bigint, request?: PackQuoteParams): PackQuote {
  const quote = quoteSchema.parse(value);
  const { order, odds } = quote;
  const { typedData: { message } } = buildOrder(contract, order, now);
  const expected = BigInt(quote.expectedOut);
  const remainder = message.maxRare - message.credit;
  const sale = BigInt(quote.unitPriceRare) * message.quantity;
  if (!isAddressEqual(contract, quote.contract) || expected - remainder !== BigInt(quote.change) ||
      expected < message.minOut || (isAddressEqual(order.input, rare) && expected !== remainder) ||
      (message.route === 0n ? sale > message.maxRare : sale !== message.maxRare)) {
    throw new Error('Quote contract or RARE totals do not match the order.');
  }
  const copies = odds.reduce((sum, row) => sum + BigInt(row.copies), 0n);
  if (odds.some(row => BigInt(row.total) !== copies || BigInt(row.offer) > BigInt(row.original) ||
      (order.route !== '2' && row.dropId !== order.dropId))) throw new Error('Invalid Packs odds or offers.');
  if (order.route === '0') {
    if (odds.length !== tiers.length || tiers.some(({ slots, percent }, tier) => {
      const row = odds.find(item => item.tier === tier);
      return !row || row.copies !== String(slots) || row.original !== row.offer ||
        BigInt(row.offer) !== BigInt(quote.unitPriceRare) * percent / 100n;
    })) throw new Error('Invalid auction odds or indicative offers.');
  } else {
    const highest = odds.reduce((max, row) => max > BigInt(row.offer) ? max : BigInt(row.offer), 0n);
    if (highest <= sale || highest !== message.maximum || offerTerms(quote.windowSeconds, odds) !== message.terms ||
        odds.some(row => BigInt(row.offer) !== (BigInt(row.original) < highest ? BigInt(row.original) : highest))) {
      throw new Error('Invalid repack price or capped offers.');
    }
  }
  if (request) {
    const minimum = expected * BigInt(10000 - (request.slippageBps ?? 100)) / 10000n;
    if (!isAddressEqual(request.payer, order.payer) || !isAddressEqual(request.recipient ?? request.payer, order.recipient) ||
        !isAddressEqual(resolveCurrency(request.input, 'sepolia'), order.input) || String(request.route) !== order.route ||
        request.dropId !== order.dropId || request.quantity !== order.quantity || (request.credit ?? '0') !== order.credit || message.minOut < minimum ||
        (request.maxRare ?? String(sale)) !== order.maxRare || (request.amountIn ?? order.amountIn) !== order.amountIn) {
      throw new Error('Rare API order differs from the requested purchase.');
    }
  }
  return quote;
}

export function transactionHash(value: unknown) {
  return hash.parse(value);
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

// A claim either refunds in full or queues one contiguous range. Trust the
// receipt for its first ID because other buyers may claim in the same block.
export function parseClaim(contract: Address, reservationId: bigint, tx: TransactionResult): PackClaim {
  const claimed = parsePackEvent(packsAbi, contract, tx, ['Claimed']);
  const logs = tx.receipt.logs.filter(log => isAddressEqual(log.address, contract));
  const ranges = parseEventLogs({ abi: packsAbi, logs, eventName: 'OpenRequested' });
  const commits = parseEventLogs({ abi: packsAbi, logs, eventName: 'Committed' });
  const range = ranges[0]?.args;
  const openingId = range?.openingId ?? 0n;
  if (claimed.reservationId !== reservationId ||
      ranges.length !== (claimed.quantity ? 1 : 0) ||
      (range && (!openingId || range.route !== 0n || range.quantity !== claimed.quantity || !isAddressEqual(range.collector, claimed.recipient))) ||
      BigInt(commits.length) !== claimed.quantity ||
      commits.some(({ args }, i) => args.openingId !== openingId + BigInt(i))) {
    throw new Error(`Unexpected claim for reservation ${reservationId} at ${contract} in ${tx.txHash}.`);
  }
  return { ...claimed, openingId };
}

export function planDecision({ keepIds, sellIds }: PackDecideParams) {
  const ids = [...keepIds, ...sellIds];
  if (!ids.length || ids.length > 50 || new Set(ids).size !== ids.length) {
    throw new Error('Choose 1–50 distinct opening IDs.');
  }
  ids.forEach(id => packUint(id, 'openingId'));
  return [[...keepIds], [...sellIds]] as const;
}

export function parseDecision({ contract, keepIds, sellIds }: PackDecideParams, tx: TransactionResult): PackDecision {
  const logs = tx.receipt.logs.filter(log => isAddressEqual(log.address, contract));
  const kept = parseEventLogs({ abi: packsAbi, logs, eventName: 'Kept' }).map(log => log.args);
  const sold = parseEventLogs({ abi: packsAbi, logs, eventName: 'SoldBack' }).map(log => log.args);
  if (kept.length !== keepIds.length || sold.length !== sellIds.length ||
      kept.some((event, index) => event.openingId !== keepIds[index]) ||
      sold.some((event, index) => event.openingId !== sellIds[index])) {
    throw new Error(`Unexpected decisions in ${tx.txHash}.`);
  }
  return { ...tx, kept, sold };
}

export function marketRequest(params: unknown) {
  const body = z.object({
    input: z.enum(['RARE', 'ETH', 'USDC']).optional(), auction: z.boolean().optional(),
    credit: uint.default('0'), payer: nonzero.optional(), quantity: positive.default('1'), dropId: uint,
  }).parse(params);
  checkRoute(body.auction ? 0 : body.dropId === '0' ? 2 : 1, body.dropId, body.quantity);
  if (!body.payer && body.credit !== '0') throw new Error('Market credit requires a payer.');
  return body;
}

const marketSchema = quoteSchema.pick({ contract: true, unitPriceRare: true, odds: true, windowSeconds: true, priceImpactBps: true, change: true }).extend({ revision: uint, amountIn: uint, minOut: uint, maxRare: positive, credit: uint, quantity: positive });
const progressInput = z.object({ openingId: positive, payment: hash.optional() });
const progressSchema = z.union([
  z.strictObject({ openingId: positive, state: z.enum(['confirming', 'allocating', 'settling']) }),
  z.strictObject({ openingId: positive, state: z.literal('confirmed'), commitment: hash, settlement: hash,
    dropId: positive, tokenId: positive, collector: nonzero, offer: uint, price: uint, expiresAt: positive, status: z.int().min(2).max(5) }),
]);

export function parseDropQuery(value: unknown) {
  return packDropQuery.parse(value);
}

export function parseDropPage(value: unknown) {
  return packDropPage.parse(value);
}

export function parseProgress(value: unknown) {
  return progressSchema.parse(value);
}

export function parseProgressInput(value: unknown) {
  return progressInput.parse(value);
}

export function parseMarket(value: unknown, request: ReturnType<typeof marketRequest>) {
  const market = marketSchema.parse(value);
  const due = BigInt(market.unitPriceRare) * BigInt(request.quantity);
  const remainder = due - BigInt(request.credit);
  const direct = (request.input ?? 'RARE') === 'RARE';
  if (market.quantity !== request.quantity || market.credit !== request.credit || BigInt(market.maxRare) !== due ||
      remainder < 0n || BigInt(market.minOut) < remainder ||
      (direct ? BigInt(market.amountIn) !== remainder || market.minOut !== market.amountIn || market.change !== '0'
        : !remainder || !BigInt(market.amountIn))) {
    throw new Error('Unexpected market payment amounts.');
  }
  return market;
}
