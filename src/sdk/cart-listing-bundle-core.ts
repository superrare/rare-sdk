import { isHash, maxUint256, type Hex } from 'viem';
import { z } from 'zod';
import { cartMaximumCheckoutItems } from './cart-core.js';
import type { CartCheckoutRuleItem, CartListingBundle } from './types/cart-api.js';

export function validateCartListingBundle(
  value: { nftListingDigest: string; printListingDigest: string; mode: string },
): { valid: true; value: CartListingBundle } | { valid: false; message: string } {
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


const listingDigestSchema = z.string().toLowerCase().pipe(z.custom<Hex>(value => typeof value === 'string' && isHash(value)));
const ruleItemSchema = z.strictObject({
  listingDigest: listingDigestSchema,
  quantity: z.string().refine(value => /^[1-9][0-9]{0,77}$/.test(value) && BigInt(value) <= maxUint256),
});
const ruleSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('ALL_REQUIRED'),
    items: z.array(ruleItemSchema).min(2).max(cartMaximumCheckoutItems),
  }),
  z.strictObject({
    kind: z.literal('REQUIRES'),
    triggerListingDigest: listingDigestSchema,
    requiredItems: z.array(ruleItemSchema).min(1).max(cartMaximumCheckoutItems - 1),
  }),
]);

const sortItems = (items: readonly CartCheckoutRuleItem[]): CartCheckoutRuleItem[] =>
  [...items].sort((left, right) => left.listingDigest.localeCompare(right.listingDigest));

export function validateCartCheckoutRule(input: unknown):
  { valid: true; value: z.infer<typeof ruleSchema>; listingDigest: Hex } | { valid: false; message: string } {
  const result = ruleSchema.safeParse(input);
  if (!result.success) {
    return { valid: false, message: 'Provide an ALL_REQUIRED or REQUIRES rule with listing digests and positive integer quantities.' };
  }
  const rule = result.data;
  const digests = rule.kind === 'ALL_REQUIRED'
    ? rule.items.map(item => item.listingDigest)
    : [rule.triggerListingDigest, ...rule.requiredItems.map(item => item.listingDigest)];
  if (new Set(digests).size !== digests.length) {
    return { valid: false, message: 'Checkout rule listings must be distinct.' };
  }
  if (rule.kind === 'REQUIRES') {
    return {
      valid: true,
      listingDigest: rule.triggerListingDigest,
      value: { ...rule, requiredItems: sortItems(rule.requiredItems) },
    };
  }
  const items = sortItems(rule.items);
  const first = items[0];
  if (first === undefined) return { valid: false, message: 'Provide at least two bundle items.' };
  return { valid: true, listingDigest: first.listingDigest, value: { ...rule, items } };
}
