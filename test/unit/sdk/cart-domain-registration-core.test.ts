import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, getAddress, parseAbi, type Hex, type TransactionReceipt } from 'viem';
import { contractAddresses, resolveCurrency } from '../../../src/contracts/addresses.js';
import { buildCartOrder, hashCartListing } from '../../../src/sdk/cart-core.js';
import {
  normalizeDomainRegistrationInput,
  normalizeDomainRegistrationQuote,
  readDomainRegistrationExpiry,
  validatePreparedDomainRegistration,
} from '../../../src/sdk/cart-domain-registration-core.js';
import type { CartApiPreparedPurchase } from '../../../src/sdk/types/cart-api.js';
import { cartFulfillmentKinds, type CartListing, type DomainRegistrationQuote } from '../../../src/sdk/types/cart.js';

const recipient = getAddress('0x0000000000000000000000000000000000000001');
const seller = getAddress('0x0000000000000000000000000000000000000002');
const { cart, subdomainRegistrar } = contractAddresses.sepolia!;
const quote: DomainRegistrationQuote = {
  label: 'proof-of-wonder',
  generation: '0',
  expiry: '0',
  terms: 3,
  recipient,
  chainId: '11155111',
  cartAddress: cart!,
  registry: subdomainRegistrar!,
  tokenId: '148678673529667834339516',
  paymentCurrency: resolveCurrency('usdc', 'sepolia'),
  paymentAmount: '750000',
};

const bytes32 = (value: string): Hex => `0x${value.repeat(64)}`;
const listing: CartListing = {
  listingSalt: bytes32('1'),
  seller,
  sku: bytes32('2'),
  fulfillmentKind: cartFulfillmentKinds.erc1155MintTo,
  tokenContract: quote.registry,
  tokenId: BigInt(quote.tokenId),
  settlementCurrency: quote.paymentCurrency,
  minimumUnitPrice: 250000n,
  availableQuantity: 3n,
  paymentRecipient: seller,
  splits: [],
};
const plan = buildCartOrder({
  orderId: bytes32('3'),
  paymentCurrency: quote.paymentCurrency,
  deadline: 200n,
  paymentAmount: 750000n,
  spreadRecipient: seller,
  lines: [{
    sku: listing.sku,
    listingDigest: hashCartListing(listing, 11155111, quote.cartAddress),
    fulfillmentKind: listing.fulfillmentKind,
    quantity: 3n,
    settlementCurrency: listing.settlementCurrency,
    amount: 750000n,
    paymentRecipient: seller,
  }],
  actions: [{ lineIndex: 0n, quantity: 3n, recipient }],
});
const purchase: CartApiPreparedPurchase = {
  schemaVersion: 1,
  chainId: 11155111n,
  cartAddress: quote.cartAddress,
  preparedAt: '2026-12-10T00:00:00.000Z',
  executePurchase: {
    ...plan,
    listings: [listing],
    authorization: { listingRoots: [], listingRootSignatures: [], listingRootIndexes: [], listingProofs: [] },
    platformSignature: '0x01',
  },
};

describe('Cart domain registration', () => {
  it('normalizes a label and requires one to three terms and a recipient', () => {
    expect(normalizeDomainRegistrationInput({ label: ' Proof-Of-Wonder ', terms: 3, recipient })).toEqual({
      label: 'proof-of-wonder', terms: 3, recipient,
    });
    expect(normalizeDomainRegistrationInput({ ...quote, terms: 4 })).toBeUndefined();
    expect(normalizeDomainRegistrationInput({ ...quote, label: 'proof.superrare.co' })).toBeUndefined();
  });

  it('preserves a token ID larger than int64 and requires trusted quote scope', () => {
    expect(normalizeDomainRegistrationQuote(quote, quote, quote)).toEqual(quote);
    expect(normalizeDomainRegistrationQuote({ ...quote, tokenId: '42' }, quote)).toBeUndefined();
    expect(normalizeDomainRegistrationQuote({ ...quote, registry: seller }, quote)).toBeUndefined();
    expect(normalizeDomainRegistrationQuote({ ...quote, paymentCurrency: seller }, quote)).toBeUndefined();
    expect(normalizeDomainRegistrationQuote({ ...quote, recipient: seller }, quote, quote)).toBeUndefined();
  });

  it('accepts one Cart mint action for all three terms', () => {
    expect(validatePreparedDomainRegistration(purchase, quote, 100n)).toEqual({ valid: true });
  });

  it('rejects a differently priced, redirected, expired, or tampered order', () => {
    const execute = purchase.executePurchase;
    expect(validatePreparedDomainRegistration({
      ...purchase,
      executePurchase: { ...execute, order: { ...execute.order, paymentAmount: 1000000n } },
    }, quote, 100n).valid).toBe(false);
    expect(validatePreparedDomainRegistration({
      ...purchase,
      executePurchase: { ...execute, actions: [{ lineIndex: 0n, quantity: 3n, recipient: seller }] },
    }, quote, 100n).valid).toBe(false);
    expect(validatePreparedDomainRegistration({
      ...purchase,
      executePurchase: { ...execute, order: { ...execute.order, fulfillmentActionsHash: bytes32('f') } },
    }, quote, 100n).valid).toBe(false);
    expect(validatePreparedDomainRegistration(purchase, quote, 200n).valid).toBe(false);
  });

  it('requires a Registered event for the expected registrar, ID, and recipient', () => {
    const expiry = 1800000000n;
    const abi = parseAbi(['event Registered(uint256 indexed id, address indexed holder, uint256 expiry)']);
    const [signature, ...indexedTopics] = encodeEventTopics({
      abi, eventName: 'Registered', args: { id: BigInt(quote.tokenId), holder: recipient },
    });
    const log: TransactionReceipt['logs'][number] = {
      address: quote.registry,
      topics: [signature, ...indexedTopics.filter((topic) => typeof topic === 'string')],
      data: encodeAbiParameters([{ type: 'uint256' }], [expiry]),
      blockHash: bytes32('a'),
      blockNumber: 100n,
      transactionHash: bytes32('b'),
      transactionIndex: 1,
      logIndex: 2,
      removed: false,
    };
    expect(readDomainRegistrationExpiry([log], quote)).toBe(new Date(Number(expiry) * 1000).toISOString());
    expect(readDomainRegistrationExpiry([{ ...log, address: seller }], quote)).toBeUndefined();
    expect(readDomainRegistrationExpiry([log], { ...quote, recipient: seller })).toBeUndefined();
    expect(readDomainRegistrationExpiry([log], { ...quote, tokenId: '42' })).toBeUndefined();
    const renewal = { ...quote, operation: 'renew' as const, expiry: '1799999999' };
    const [renewed] = encodeEventTopics({
      abi: parseAbi(['event Renewed(uint256 indexed id, uint256 expiry)']), eventName: 'Renewed',
    });
    const renewedLog: typeof log = { ...log, topics: [renewed, log.topics[1]!] };
    expect(readDomainRegistrationExpiry([renewedLog], renewal)).toBe(new Date(Number(expiry) * 1000).toISOString());
    expect(readDomainRegistrationExpiry([log], renewal)).toBeUndefined();
    expect(readDomainRegistrationExpiry([renewedLog], quote)).toBeUndefined();
    expect(readDomainRegistrationExpiry([renewedLog], { ...renewal, expiry: expiry.toString() })).toBeUndefined();
    expect(normalizeDomainRegistrationQuote(renewal, quote, quote)).toBeUndefined();
    expect(readDomainRegistrationExpiry([log, log], quote)).toBeUndefined();
  });
});
