# Packs and RePacks on Ethereum Sepolia

Use Sepolia test ETH only. This pilot draws with future block hashes. Its
randomness is unsuitable for real value. Pass a trusted deployment as
`contract` on every chain call. The SDK checks the chain and simulates writes.
It cannot establish whether a contract you supply is trustworthy.

## Plan the editions

Both planning methods work without a wallet or RPC. The API method requires
a Rare API instance with `POST /v1/packs/plan`. It rejects a response that
disagrees with the local model.

```ts
import { createRareClient } from '@rareprotocol/rare-sdk';

const { packs } = createRareClient({ apiBaseUrl });
const input = { tierCounts: [3, 2, 5, 2], floorPriceWei: '1000000000000000', reserved: 147 };
const plan = packs.plan(input);
const verified = await packs.planViaApi(input);
```

Supply equals 100 times the Super Rare artwork count. This example escrows
200 editions. The first 100 reservations fill, the next 47 get refunded,
and 100 editions remain unallocated. Each complete 100 contains 80 Common,
15 Uncommon, 4 Rare and 1 Super Rare. Within each tier, the first artworks
receive any remainder. For the three Common artworks above, `editions` is
`[54, 53, 53]` and `allocated` is `[27, 27, 26]`.

Omit `reserved` to model a sellout. Floor and optional sellout
`clearingPriceWei` are positive decimal multiples of 100 wei. The clearing
price ranges from floor to five times floor. Partial sales clear at floor,
with no proceeds or offers below 100 reservations. The plan shows the
initial artist share (10%), fee (5%) and offer reserve (85%).

## Artist

Use a Sepolia client with the artist's wallet. Call
`rare.collection.erc1155.createToken` for each artwork with `maxSupply`
equal to its planned `editions` entry. Mint exactly that quantity to the
artist with `rare.collection.erc1155.mintBatch`. Keep the returned token IDs
in artist order, grouped into the four tiers. Each ID must be unique.

```ts
const { packs } = createRareClient({ publicClient, walletClient });
await packs.approve({ contract, collection, approved: true });
const { dropId } = await packs.createDrop({
  contract, collection, ids, floorPrice: BigInt(input.floorPriceWei), startsAt: 0n,
});
await packs.approve({ contract, collection, approved: false });
```

This approval grants the Packs operator access to **all** the artist's
tokens in the collection. Revoke it after escrow, including if you abandon
a failed creation. Check `isApproved({ contract, collection, account })` if
unsure. An unchanged approval skips the transaction. Set `startsAt` to zero
for an immediate auction or supply a future Unix timestamp in seconds.
Read `duration` and `offerDuration` for deployment-specific timing.

After settlement call `reclaimUnsold` if the drop did not sell out.
Inspect sold-back inventory with `returned({ contract, dropId, tokenId })`.
Use `releaseReturned` with an explicit quantity and recipient to transfer it.

## Collector

```ts
const { packs } = createRareClient({ publicClient, walletClient });
const drop = { contract, dropId };
const maxPrice = await packs.currentPrice(drop);
const { reservationId } = await packs.reserve({ ...drop, quantity: 1n, maxPrice });
```

Reservation deposits equal quantity times the price cap. Anyone can
`settle(drop)` after sellout or the deadline. Check `getDrop(drop)` first.
The payer calls `claim({ contract, reservationId })` for unopened packs
and any refund. Only complete groups of 100 are allocated, in reservation order.

```ts
const { quantity, refund } = await packs.claim({ contract, reservationId });
if (quantity > 0n) {
  const { openingId, drawBlock } = await packs.openPack(drop);
  // Wait for the chain to pass drawBlock and this opening to reach head(drop).
}
```

Call `reveal({ contract, openingId })` after the draw block. A stale block
hash produces a new `drawBlock` in the result. Retry after that block.
Otherwise inspect `tokenId`, zero-based `tier`, `offer` and `expiresAt`.
The collector can `keep` the edition or `sellBack` before expiry. After the
deadline anyone can `expire` the offer to credit the artist. The collector
can still keep the edition. Inspect balances via `credits({ contract, account })`
and call `withdraw({ contract })` for ETH. The SDK waits for a successful
receipt and returns `txHash`, `receipt` and event fields for each write.

## RePacks

RePacks uses a separate contract and credit ledger. The artist can authorize
it for sold-back inventory across their drops. Only authorize a trusted
operator. Check the source deployment via `repacks.packs({ contract: repacker })`.
Revoke with `approved: false` to prevent further allocations.

```ts
const { packs, repacks } = createRareClient({ publicClient, walletClient });
await packs.setRepacker({ contract, repacker, approved: true });
const item = { contract: repacker, dropId, tokenId };
const collateral = await repacks.collateral(item);
const { listingId, poolId } = await repacks.list({ ...item, global: false, collateral });
```

Use `global: true` for the shared pool of editions with the same clearing price. Inspect `getListing` or `delist`
using the RePacks address and listing ID. Collectors can query `stock`,
`pending` and `price` by pool ID before direct checkout. Use `listingAt` with a zero-based
slot to inspect each listing. A pending draw freezes the pool until reveal.

```ts
const pool = { contract: repacker, poolId };
const price = await repacks.price(pool);
const { openingId, drawBlock } = await repacks.buy({ ...pool, price });
```

Use `buyFor` with an additional `collector` address to pay for another wallet's
draw. After the draw block, use the RePacks namespace for `reveal`, `getOpening`,
`keep`, `sellBack`, `expire`, `credits` and `withdraw`. A successful reveal
identifies the underlying listing. Both ABIs are available as `packsAbi`
and `repacksAbi` from `@rareprotocol/rare-sdk/contracts`.
