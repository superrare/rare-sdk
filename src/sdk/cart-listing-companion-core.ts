import { isHash } from 'viem';
import type { CartListingCompanion } from './types/cart-api.js';

export function validateCartListingCompanion(
  value: { nftListingDigest: string; printListingDigest: string; mode: string },
): { valid: true; value: CartListingCompanion } | { valid: false; message: string } {
  const { nftListingDigest, printListingDigest, mode } = value;
  if (!isHash(nftListingDigest) || !isHash(printListingDigest) ||
      nftListingDigest.toLowerCase() === printListingDigest.toLowerCase()) {
    return { valid: false, message: 'Provide two distinct Cart listing digests.' };
  }
  if (mode !== 'PRINT_REQUIRES_NFT' && mode !== 'BOTH_REQUIRED') {
    return { valid: false, message: 'Choose PRINT_REQUIRES_NFT or BOTH_REQUIRED.' };
  }
  return { valid: true, value: { nftListingDigest, printListingDigest, mode } };
}
