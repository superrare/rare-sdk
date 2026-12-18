import { getAddress, isAddress, isAddressEqual, isHash, isHex, type Hex, maxUint256, parseAbi, parseEventLogs, zeroAddress, type Address, type TransactionReceipt } from 'viem';
import { cartAbi } from '../contracts/abis/cart.js';
import { z } from 'zod';
import { hashCartFulfillmentActions, hashCartListing, hashCartOrderLines, hashCartPayoutRoute } from './cart-core.js';
import type { CartApiPreparedPurchase } from './types/cart-api.js';
import { cartFulfillmentKinds } from './types/cart.js';

const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789-';
const labelSchema = z.string().trim().toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{1,47}[a-z0-9]$/)
  .refine((label) => !label.startsWith('xn--'));
const addressSchema = z.custom<Address>((value) => typeof value === 'string' && isAddress(value))
  .transform((value) => getAddress(value))
  .refine((value) => value !== zeroAddress);
const positiveUint256Schema = z.string()
  .refine((value) => /^[1-9][0-9]{0,77}$/.test(value) && BigInt(value) <= maxUint256);
const registrationInputSchema = z.object({
  operation: z.enum(['register', 'renew']).optional(),
  label: labelSchema,
  terms: z.number().int().min(1).max(3),
  recipient: addressSchema,
});
const registrationQuoteSchema = registrationInputSchema.extend({
  generation: z.union([z.literal('0'), positiveUint256Schema]),
  expiry: z.union([z.literal('0'), positiveUint256Schema]),
  chainId: positiveUint256Schema,
  cartAddress: addressSchema,
  registry: addressSchema,
  tokenId: positiveUint256Schema,
  paymentCurrency: addressSchema,
  paymentAmount: positiveUint256Schema,
});
export type DomainRegistrationInput = z.infer<typeof registrationInputSchema>;
export type DomainRegistrationQuote = z.infer<typeof registrationQuoteSchema>;

const uint = z.union([z.literal('0'), positiveUint256Schema]);
const bytes = z.custom<Hex>((value) => isHex(value) && value.length % 2 === 0);
const digest = z.custom<Hex>((value) => typeof value === 'string' && isHash(value));
const address = z.custom<Address>((value) => typeof value === 'string' && isAddress(value));
const lineFields = {
  sku: digest, fulfillmentKind: z.literal(cartFulfillmentKinds.erc1155MintTo),
  settlementCurrency: address, paymentRecipient: address,
};
export const domainPreparationSchema = z.object({
  schemaVersion: z.literal(1), chainId: positiveUint256Schema, cartAddress: address, preparedAt: z.string(),
  executePurchase: z.object({
    order: z.object({
      orderId: digest, paymentCurrency: address, deadline: uint, paymentAmount: uint,
      spreadRecipient: address, orderLinesHash: digest, payoutRouteHash: digest, fulfillmentActionsHash: digest,
    }),
    lines: z.array(z.object({ ...lineFields, listingDigest: digest, quantity: uint, amount: uint })).length(1),
    listings: z.array(z.object({
      ...lineFields, listingSalt: digest, seller: address, tokenContract: address, tokenId: uint,
      minimumUnitPrice: uint, availableQuantity: uint, splits: z.array(z.never()).length(0),
    })).length(1),
    authorization: z.object({
      listingRoots: z.array(z.object({ listingsRoot: digest, nonce: uint, deadline: uint })),
      listingRootSignatures: z.array(bytes), listingRootIndexes: z.array(uint), listingProofs: z.array(z.array(digest)),
    }),
    route: z.object({ commands: bytes, inputs: z.array(bytes), routerValue: uint }),
    actions: z.array(z.object({ lineIndex: uint, quantity: uint, recipient: address })).length(1),
    platformSignature: bytes,
  }),
});

export const registryAbi = parseAbi([
  'function generation(uint256) view returns (uint256)',
  'function expiresAt(uint256) view returns (uint256)',
  'function renewableOwner(uint256) view returns (address)',
  'event Renewed(uint256 indexed id, uint256 expiry)',
  'event Registered(uint256 indexed id, address indexed holder, uint256 expiry)',
]);

type RegistrationScope = Pick<DomainRegistrationQuote, 'chainId' | 'cartAddress' | 'registry' | 'paymentCurrency'>;

export function normalizeDomainRegistrationInput(input: unknown): DomainRegistrationInput | undefined {
  const parsed = registrationInputSchema.safeParse(input);
  return parsed.success ? parsed.data : undefined;
}

export function normalizeDomainRegistrationQuote(
  input: unknown,
  scope: RegistrationScope,
  expectedInput?: DomainRegistrationInput,
): DomainRegistrationQuote | undefined {
  const parsed = registrationQuoteSchema.safeParse(input);
  if (!parsed.success) return undefined;

  const quote = parsed.data;
  const tokenId = [...quote.label].reduce(
    (id, character) => id * BigInt(alphabet.length) + BigInt(alphabet.indexOf(character) + 1),
    0n,
  );
  if (quote.chainId !== scope.chainId || !isAddressEqual(quote.cartAddress, scope.cartAddress) ||
    !isAddressEqual(quote.registry, scope.registry) || !isAddressEqual(quote.paymentCurrency, scope.paymentCurrency) ||
    BigInt(quote.tokenId) !== tokenId || tokenId > maxUint256) {
    return undefined;
  }
  if (expectedInput !== undefined && (
    (quote.operation ?? 'register') !== (expectedInput.operation ?? 'register') ||
    quote.label !== expectedInput.label || quote.terms !== expectedInput.terms ||
    !isAddressEqual(quote.recipient, expectedInput.recipient)
  )) return undefined;

  return quote;
}

export function validatePreparedDomainRegistration(
  prepared: CartApiPreparedPurchase,
  quote: DomainRegistrationQuote,
  now: bigint,
): { valid: true } | { valid: false; message: string } {
  const { order, lines, listings, actions, route, platformSignature } = prepared.executePurchase;
  const [line] = lines;
  const [listing] = listings;
  const [action] = actions;
  if (prepared.chainId.toString() !== quote.chainId || !isAddressEqual(prepared.cartAddress, quote.cartAddress) ||
    order.paymentAmount.toString() !== quote.paymentAmount || !isAddressEqual(order.paymentCurrency, quote.paymentCurrency)) {
    return { valid: false, message: 'The Cart deployment, currency, or payment amount differs from the quote.' };
  }
  if (order.deadline <= now || platformSignature === '0x') {
    return { valid: false, message: 'The registration order has expired or lacks a platform signature.' };
  }
  if (lines.length !== 1 || listings.length !== 1 || actions.length !== 1 || !line || !listing || !action ||
    route.commands !== '0x' || route.inputs.length !== 0 || route.routerValue !== 0n) {
    return { valid: false, message: 'The order must contain one domain registration with direct USDC settlement.' };
  }
  const terms = BigInt(quote.terms);
  if (listing.fulfillmentKind !== cartFulfillmentKinds.erc1155MintTo || line.fulfillmentKind !== listing.fulfillmentKind ||
    !isAddressEqual(listing.tokenContract, quote.registry) || listing.tokenId.toString() !== quote.tokenId ||
    !isAddressEqual(listing.settlementCurrency, quote.paymentCurrency) ||
    !isAddressEqual(line.settlementCurrency, quote.paymentCurrency) ||
    !isAddressEqual(line.paymentRecipient, listing.paymentRecipient) || listing.splits.length !== 0 ||
    line.amount !== order.paymentAmount || line.quantity !== terms || action.quantity !== terms ||
    action.lineIndex !== 0n || !isAddressEqual(action.recipient, quote.recipient)) {
    return { valid: false, message: 'The order does not match the quoted domain, terms, or recipient.' };
  }
  if (line.listingDigest !== hashCartListing(listing, prepared.chainId, quote.cartAddress) ||
    order.orderLinesHash !== hashCartOrderLines(lines) || order.fulfillmentActionsHash !== hashCartFulfillmentActions(actions) ||
    order.payoutRouteHash !== hashCartPayoutRoute(route)) {
    return { valid: false, message: 'The supplied purchase data does not match its signed hashes.' };
  }
  return { valid: true };
}

export function readDomainSettlement(
  logs: TransactionReceipt['logs'],
  quote: DomainRegistrationQuote,
  orderId: string,
): { operation: 'register' | 'renew'; expiresAt: string } | undefined {
  const events = parseEventLogs({
    abi: registryAbi,
    logs: logs.filter((log) => isAddressEqual(log.address, quote.registry)),
  });
  const [event] = events;
  if (events.length !== 1 || !event || event.args.id.toString() !== quote.tokenId) return undefined;
  if (event.eventName === 'Renewed') {
    if (event.args.expiry <= BigInt(quote.expiry)) return undefined;
    // Renewed omits the holder. Bind the extension to this Cart order even
    // when an overlapping purchase registered the name after our last read.
    const actions = parseEventLogs({
      abi: cartAbi,
      eventName: 'FulfillmentActionExecuted',
      logs: logs.filter((log) => isAddressEqual(log.address, quote.cartAddress)),
    }).filter((log) => log.args.orderId === orderId);
    const action = actions[0]?.args;
    if (actions.length !== 1 || !action || action.fulfillmentKind !== cartFulfillmentKinds.erc1155MintTo ||
        !isAddressEqual(action.target, quote.registry) || !isAddressEqual(action.recipient, quote.recipient) ||
        action.tokenId !== event.args.id || action.quantity !== BigInt(quote.terms)) return undefined;
  } else if (quote.operation === 'renew' || !isAddressEqual(event.args.holder, quote.recipient) || event.args.expiry === 0n) {
    return undefined;
  }
  const expiry = new Date(Number(event.args.expiry) * 1000);
  if (!Number.isFinite(expiry.getTime())) return undefined;
  return { operation: event.eventName === 'Renewed' ? 'renew' : 'register', expiresAt: expiry.toISOString() };
}
