import { getAddress, isAddress, isAddressEqual, maxUint256, parseAbi, parseEventLogs, zeroAddress, type Address, type TransactionReceipt } from 'viem';
import { z } from 'zod';
import { hashCartFulfillmentActions, hashCartListing, hashCartOrderLines, hashCartPayoutRoute } from './cart-core.js';
import type { CartApiPreparedPurchase } from './types/cart-api.js';
import { cartFulfillmentKinds, type DomainRegistrationInput, type DomainRegistrationQuote } from './types/cart.js';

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
  label: labelSchema,
  terms: z.number().int().min(1).max(3),
  recipient: addressSchema,
});
const registrationQuoteSchema = registrationInputSchema.extend({
  chainId: positiveUint256Schema,
  cartAddress: addressSchema,
  registry: addressSchema,
  tokenId: positiveUint256Schema,
  paymentCurrency: addressSchema,
  paymentAmount: positiveUint256Schema,
});
const registryAbi = parseAbi([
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

export function readDomainRegistrationExpiry(
  logs: TransactionReceipt['logs'],
  quote: Pick<DomainRegistrationQuote, 'registry' | 'tokenId' | 'recipient'>,
): string | undefined {
  const [registration, ...duplicates] = parseEventLogs({
    abi: registryAbi,
    eventName: 'Registered',
    logs: logs.filter((log) => isAddressEqual(log.address, quote.registry)),
  });
  if (!registration || duplicates.length !== 0 || registration.args.id.toString() !== quote.tokenId ||
    !isAddressEqual(registration.args.holder, quote.recipient) || registration.args.expiry === 0n) {
    return undefined;
  }
  const expiry = new Date(Number(registration.args.expiry) * 1000);
  return Number.isFinite(expiry.getTime()) ? expiry.toISOString() : undefined;
}
