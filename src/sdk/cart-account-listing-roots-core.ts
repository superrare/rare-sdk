import { isAddress, isHash, type Address, type Hex } from 'viem';
import { z } from 'zod';

const address = z.custom<Address>(value => typeof value === 'string' && isAddress(value));
const digest = z.custom<Hex>(value => typeof value === 'string' && isHash(value));
const integer = z.string().regex(/^(0|[1-9][0-9]*)$/u);
const cartAccountListingRootCursorSchema = z.string()
  .regex(/^[1-9][0-9]{0,18}$/u)
  .refine(value => BigInt(value) <= 9223372036854775807n);

export const cartAccountListingRootsSchema = z.object({
  roots: z.array(z.object({
    rootDigest: digest,
    seller: address,
    chainId: integer,
    cartAddress: address,
    deadline: z.iso.datetime(),
    cancelled: z.boolean(),
    listings: z.array(z.object({
      listingDigest: digest,
      sku: digest,
      fulfillmentKind: integer,
      title: z.string().nullable(),
      specificationId: z.string().nullable(),
      imageUri: z.string().nullable().optional(),
      tokenContract: address.nullable(),
      tokenId: integer.nullable(),
      displayUnitPrice: integer.nullable(),
      settlementCurrency: address.nullable(),
      settlementCurrencySymbol: z.string().nullable(),
      settlementCurrencyDecimals: z.number().int().min(0).max(255).nullable(),
    })),
  })),
  nextCursor: cartAccountListingRootCursorSchema.nullable(),
});

export type CartAccountListingRootsPage = z.infer<typeof cartAccountListingRootsSchema>;
