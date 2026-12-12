import { isAddressEqual, type Address, type Hex } from 'viem';
import { buildCartListingRootArtifact, parseCartArtifactListing, validateCartListingRootArtifact } from './cart-core.js';
import type { CartListing, CartListingPreparation, CartListingRootArtifact } from './types/cart.js';

/** Bind recovery to the original order of listings, seller and deployment. */
export function validateCartListingPublication(
  preparation: { artifact: CartListingRootArtifact; intent: Pick<CartListingPreparation['intent'], 'seller' | 'deadline'> },
  retained: (CartListingRootArtifact & { signature: Hex }) | undefined,
  scope: { chainId: number; cart: Address; seller: Address },
): void {
  const artifact = preparation.artifact;
  validateCartListingRootArtifact(artifact);
  if (artifact.chainId !== scope.chainId || !isAddressEqual(artifact.cart, scope.cart) ||
    !isAddressEqual(artifact.seller, scope.seller) || !isAddressEqual(preparation.intent.seller, scope.seller) ||
    BigInt(artifact.root.deadline) !== preparation.intent.deadline) {
    throw new Error('Listing preparation does not match the connected seller, deployment or terms.');
  }
  if (retained === undefined) return;
  validateCartListingRootArtifact(retained);
  if (retained.signature === '0x' || retained.chainId !== artifact.chainId ||
    !isAddressEqual(retained.cart, artifact.cart) || !isAddressEqual(retained.seller, artifact.seller) ||
    retained.root.listingsRoot !== artifact.root.listingsRoot || retained.root.nonce !== artifact.root.nonce ||
    retained.root.deadline !== artifact.root.deadline || retained.entries.length !== artifact.entries.length ||
    retained.entries.some((entry, index) => entry.listingDigest !== artifact.entries[index]?.listingDigest)) {
    throw new Error('Retained Listing authorization does not match its preparation.');
  }
}

/** Preserve NFT-first order so both the wire terms and recovery refer to the same entries. */
export function buildPrintBundleRoot(
  nft: CartListingPreparation,
  prints: readonly { listing: CartListing; deadline: bigint }[],
  scope: { chainId: number; cart: Address; seller: Address },
  retained?: CartListingRootArtifact & { signature: Hex },
): CartListingRootArtifact {
  validateCartListingPublication(nft, undefined, scope);
  const entry = nft.artifact.entries[0];
  const print = prints[0];
  const replay = retained !== undefined && nft.artifact.entries.length === 2;
  if (!entry || (!replay && nft.artifact.entries.length !== 1) || !print || prints.length !== 1 ||
      nft.intent.listings.length !== 1 || nft.intent.eligibilityRuleId !== undefined ||
      entry.listing.fulfillmentKind < 2 || entry.listing.fulfillmentKind > 5) {
    throw new Error('A print bundle requires one NFT and one print.');
  }
  return buildCartListingRootArtifact({
    listings: [parseCartArtifactListing(entry), print.listing],
    chainId: scope.chainId, cart: scope.cart, nonce: BigInt(nft.artifact.root.nonce),
    deadline: print.deadline < nft.intent.deadline ? print.deadline : nft.intent.deadline,
  });
}
