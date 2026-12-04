import { isHash, type Hex } from 'viem';
import { cartMaximumCheckoutItems } from './cart-core.js';

type CartListingLookupScope = { chainId: string; cartAddress: string };
type CartListingLookupResult = { chainId: string; cartAddress: string; listingDigest: string };

export function validateCartListingLookup(listingDigests: readonly Hex[]): string | undefined {
  if (listingDigests.length === 0 || listingDigests.length > cartMaximumCheckoutItems) {
    return `Look up between 1 and ${cartMaximumCheckoutItems} Cart listings.`;
  }
  if (!listingDigests.every(isHash)) return 'Provide valid Cart listing digests.';
  if (new Set(listingDigests.map(digest => digest.toLowerCase())).size !== listingDigests.length) {
    return 'Cart listing digests must be distinct.';
  }
  return undefined;
}

export function isCartListingLookupConsistent(
  listingDigests: readonly Hex[],
  scope: CartListingLookupScope,
  results: readonly CartListingLookupResult[],
): boolean {
  const requestOrder = new Map(listingDigests.map((digest, index) => [digest.toLowerCase(), index]));
  const positions = results.map(result => requestOrder.get(result.listingDigest.toLowerCase()));
  return results.every(result => String(result.chainId) === scope.chainId
      && result.cartAddress.toLowerCase() === scope.cartAddress.toLowerCase())
    && positions.every((position, index) => position !== undefined
      && (index === 0 || position > (positions[index - 1] ?? -1)));
}
