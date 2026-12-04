import { describe, expect, it } from 'vitest';
import { zeroAddress, type Hex } from 'viem';
import { isCartListingLookupConsistent, validateCartListingLookup } from '../../../src/sdk/cart-listing-lookup-core.js';

const digest = (character: string): Hex => `0x${character.repeat(64)}`;
const scope = { chainId: '11155111', cartAddress: zeroAddress };
const found = (listingDigest: Hex) => ({ ...scope, listingDigest });

describe('validateCartListingLookup', () => {
  it('accepts up to 64 distinct digests', () => {
    const digests = Array.from({ length: 64 }, (_, index): Hex => `0x${index.toString(16).padStart(64, '0')}`);
    expect(validateCartListingLookup(digests)).toBeUndefined();
  });

  it.each<[string, Hex[]]>([
    ['no digests', []],
    ['more than one Cart can hold', Array.from({ length: 65 }, (_, index): Hex => `0x${index.toString(16).padStart(64, '0')}`)],
    ['a malformed digest', ['0x1234']],
    ['the same digest in two cases', [digest('a'), digest('A')]],
  ])('rejects %s', (_, digests) => {
    expect(validateCartListingLookup(digests)).toBeTypeOf('string');
  });
});

describe('isCartListingLookupConsistent', () => {
  const requested = [digest('1'), digest('2'), digest('3')];

  it('accepts a subset of the requested listings in request order', () => {
    expect(isCartListingLookupConsistent(requested, scope, [found(digest('1')), found(digest('3'))])).toBe(true);
  });

  it('rejects listings out of request order', () => {
    expect(isCartListingLookupConsistent(requested, scope, [found(digest('3')), found(digest('1'))])).toBe(false);
  });

  it('rejects a listing that was not requested', () => {
    expect(isCartListingLookupConsistent(requested, scope, [found(digest('4'))])).toBe(false);
  });

  it('rejects a listing from another Cart deployment', () => {
    const otherCart = { ...found(digest('1')), cartAddress: '0x0000000000000000000000000000000000000001' };
    expect(isCartListingLookupConsistent(requested, scope, [otherCart])).toBe(false);
  });
});
