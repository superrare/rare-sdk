# RARE-backed Packs on Sepolia

Use Sepolia test assets only. Import `getPacksAddress` and `packsAbi` from
`@rareprotocol/rare-sdk/contracts` for independent contract access.

## Discover drops

Call `rare.packs.listDrops({ page: 1, perPage: 20 })` for confirmed Sepolia launches, newest first. Each record is an auction ID. Reusing an empty collection after a refund produces a new ID. An `auction` has no indexed settlement yet. A `funded` drop issued artwork and a `refunded` drop issued none. Check `market` for current availability and prices.

## Artist setup

A full hundred has 80 Common, 15 Uncommon, four Rare and one unique Super
Rare. Supply equals 100 times the Super Rare URI count. Commit one or more
distinct URIs per tier, with at most 64 works total. The artist creates an
empty ERC-1155 collection with fixed artwork, creator and royalties, then
launches one auction against it. Token IDs start at one in tier and URI
order. Record chain ID, collection and token ID together.

```ts
import { createRareClient } from '@rareprotocol/rare-sdk';
import { getPacksAddress } from '@rareprotocol/rare-sdk/contracts';
import { parseUnits } from 'viem';

const contract = getPacksAddress('sepolia');
const artist = createRareClient({ publicClient, walletClient: artistWallet, apiBaseUrl }).packs;
const floorPrice = parseUnits('100', 18);
const preview = artist.plan({
  tierCounts: [1, 1, 1, 2], floorPriceRare: String(floorPrice),
  reserved: 147, depositedRare: String(147n * floorPrice * 2n),
});
const { collection } = await artist.createCollection({
  contract, name: 'Field Notes', symbol: 'FIELD',
  uris: [[common], [uncommon], [rare], [superRareA, superRareB]],
});
const { dropId } = await artist.createDrop({ contract, collection, floorPrice, startsAt: 0n });
```

Save the collection address before launching. Inspect `artist.getCollection({ collection })`
for owner, name, symbol, maximum supply and state. Only the creator can
launch a Ready (0) collection. A launch locks it (1). Settlement with
at least 100 filled packs mints only the full hundreds to the vault and
seals the collection (2) permanently. A fully refunded auction leaves the
collection empty and Ready for another launch. Refunds remain claimable by
the old reservation ID. A start of `0n` starts immediately.

Any artist can sell on Ethereum Sepolia. The mainnet policy requires
SuperRare approval for the registered artist. Packs is available on
Ethereum Sepolia only. Primary and repack sales each credit the original artist
10% and the platform 5%. The 10% external royalty does not stack on Packs
sales. There is no separate sellback fee.

`plan` works offline. `planViaApi` also checks the response from
`POST /v1/packs/plan`. Use decimal strings in RARE base units for all
planning amounts. The floor and clearing price must be positive multiples
of 100 base units. `reserved` defaults to full supply. `depositedRare`
defaults to the total for all reservations at the assumed clearing price.

## Review a quote

```ts
const packs = createRareClient({ publicClient, walletClient: collectorWallet, apiBaseUrl }).packs;
const quote = await packs.quote({
  contract, payer, recipient: payer, route: 0, dropId: String(dropId),
  quantity: '1', input: 'ETH', slippageBps: 100,
});
```

`quote` also works on an API-only client. Use the matching Rare API
instance. The caller supplies the trusted vault address independently. Show
the following before requesting any wallet action.

- `order.payer`, `recipient`, `route`, `dropId` and `quantity`.
- `order.input` and exact `amountIn`. ETH uses the zero address and wei,
  USDC uses six decimals and RARE uses 18. Pass `amountIn` explicitly or
  review the API estimate. Direct RARE skips the swap.
- `unitPriceRare`, `order.maxRare` (total RARE credited), `order.minOut`,
  `expectedOut`, `change`, `priceImpactBps`, Unix `order.deadline` and
  `refundTerms`. A swap returns any excess $RARE immediately to the recipient.
  There is no reverse swap. A 90% fall in RARE's USD price reduces the
  indicative dollar value by 90% even when every liability is funded.
- `odds` by drop and tier, including copies, total, original and current
  offers, plus `windowSeconds`. Primary offers are indicative until clearing.
  Repack offers apply to this purchase only.

For a credit preview call `packs.market({ contract, auction: true, dropId:
String(dropId), payer, quantity: '2', input: 'RARE', credit: '1000000000000' })`.
Pass the same credit in the signed quote request and use the preview's
`maxRare` as the total reservation amount to hold the deposit steady as
prices descend. Only self-purchases can apply credit. Show `order.credit`
separately from the wallet remainder `order.amountIn`. For full credit
select RARE and skip approval. The wallet input is zero. Any unspent
credit remains withdrawable.

Route 0 reserves a primary drop. An optional `maxRare` deposit must divide
evenly across units. Route 1 selects returned inventory by drop. Route 2
uses `dropId: '0'` for the global pool. Both repack routes use quantity
`'1'` and share the same stock. For a saved quote, validate the parsed JSON
with `packs.parseQuote({ contract, quote })` and review the values again.
The parser validates structure, arithmetic and expiry. It cannot prove
the provenance of a file, current liquidity or a fair exchange rate.

## Commit once

```ts
const checkout = { contract, order: quote.order };
const purchase = await packs.buy(checkout); // ETH travels with the wallet transaction
```

For RARE or USDC first call `packs.approve(checkout)` if necessary. This
checks nonce, digest, sale terms, token, balance and allowance. It skips an
already sufficient approval and otherwise approves the exact input to the
vault. An approval persists independently if a later purchase fails. Inspect
the returned spender and allowance before retrying. Use `buy` once per purchase.

The payer submits the purchase from their wallet and pays Sepolia gas,
including when credit covers the entire price. The SDK checks the operator
signature and vault digest, simulates the payment, then verifies the
receipt and purchase event. Pipelines sponsors the subsequent allocation.
If the result is uncertain, check the payer's
`nonces` and look up `Purchased` by payer and original nonce before retrying.
Do not request a fresh order until the original is accounted for.

## Reveal and choose

Pipelines settles funded auctions at sellout or expiry. Anyone can call
`settle({ contract, dropId })` as a fallback. Show **Claim packs** to the
recipient. The claim starts every draw in the returned range and credits
the entire refund to the recipient once. Only the recipient may claim,
including for an entirely unfilled reservation that starts no draw.

Under 100 reservations the auction refunds everyone. With 647 deposits
of 200 $RARE and 600 fills at 100 $RARE, the vault protects 69,400 $RARE
for refunds before distributions.

```ts
const reservation = { contract, reservationId: purchase.id };
const { openingId, quantity, refund, txHash } = await packs.claim(reservation);
// Save the hash for each claim. Recover its full range after a refresh.
const range = await packs.recoverClaim({ ...reservation, txHash });
const { claimed, requested } = await packs.getReservation(reservation);
if (quantity > 0n) {
  const first = await packs.waitForReveal({ contract, openingId });
}
```

The SDK verifies a contiguous range of `quantity` commitments starting
at `openingId`. A refund-only claim reports both as zero. A transaction
requests up to 600 draws. If `claimed` is false, repeat `claim` with the
same reservation ID to continue after `requested` units. Track each
transaction's range separately because other claims can interleave.
Pipelines sponsors allocation automatically. No need to wait for earlier
results to claim another range.

For repacks, use `purchase.id` as the opening ID. No second wallet prompt
is needed. A timeout stops polling only. On reload, call `waitForReveal` with
the same ID and check the returned status before showing actions. The wait
can be aborted with a signal.

SuperRare runs the quote signer and the allocator. It can bias price, selection
or timing. An outage delays pending reveals. Only the operator can resume
the same assignment. Wallet preflight checks the quote signature separately
from any payer signature. Odds reflect live inventory and may change before allocation.
New returns and competing orders may change the eligible pool before
assignment. The accepted charge and payout rule stay fixed. A repack pays
the lesser of the original offer and order.maximum.

Primary entitlements are fully covered at settlement and can all open together.
Each paid repack locks its own maximum. Check repackCount, pendingLocal and
available for live capacity. Payments can overlap allocations and decisions.

Only the recipient can submit decisions. To keep the first and sell the
third opening of a confirmed range in a single wallet confirmation, use

```ts
const { kept, sold } = await packs.decide({
  contract, keepIds: [openingId], sellIds: [openingId + 2n],
});
```

Supply 1–50 distinct IDs across both arrays. Use an empty array for either
side of a single decision. Unselected openings stay untouched. Duplicate
IDs, unauthorized decisions and expired sales revert the entire action.
Each sale credits the agreed $RARE and returns the copy to inventory.
Pipelines releases expired locks automatically. Anyone can call `expire`
as a fallback. Expired keeps remain claimable. Use `credits({ contract,
account })` and `withdraw({ contract })` for earnings, refunds and sellbacks.

## Inventory and reconciliation

Call `packs.market({ contract, dropId: '0' })` for current global odds and price
or pass the collection ID. Both routes remove a pick at assignment and add
it back on a confirmed sellback. On-chain works are physical balances.
Use `quote` for signed pricing. Refresh the market while the page is open.

Persist the repack purchase or primary claim hash and call
`packs.progress({ contract, openingId: String(openingId), payment: txHash })`.
Only a `confirmed` result carries the artwork and decision fields. Earlier
states are `confirming`, `allocating` and `settling`. Public transaction data
can disclose a pick earlier. Both API reveal and the direct RPC read
(`getOpening` or `waitForReveal`) require inclusion plus one successor.
The direct fallback works independently of indexing.
The original artist earns on each draw of their work.

At a common block, absent unsolicited transfers, the vault's RARE balance
equals `freeCash + escrow + refunds + totalCredits + locked + pendingArtist`.
The artist and platform earn 10% and 5%. The 55%, 100%, 275% and 1,000%
primary offers lock 80% per full hundred. The remaining 5% adds free cash.
The optional `approveFunds` and `fund` calls donate RARE to this common
reserve. Funding creates no draw or withdrawal entitlement.

## Paid capacity

Use `packs.market({ contract, dropId: '1', input: 'ETH' })` for browsing. Add
`auction: true` to preview one primary reservation. This call includes the
estimated input, minimum, change, impact and decision window. Request a
short-lived signed quote on Buy and compare the estimate and offers again.

The Sepolia vault checks a signed upper bound on the number of paid draws.
The first two eight-byte words of quoteSignature carry the checkpoint block
and exclusive limit. The remaining 65 bytes authenticate the order digest,
canonical block hash and limit. No signature reserves inventory. A new global
payment counts against a scarce collection until a fresh quote incorporates
its allocation. An expired or exhausted quote must be reviewed again.

## Reproduce the local lifecycle check

Build `pack-protocol` with `forge build` including its test contracts, then
run the following from `rare-sdk` with Anvil installed. Adjust the artifact
directory for your checkout.

```sh
npm run build
PACKS_CONTRACTS_OUT=../pack-protocol/out npx vitest run test/e2e-live/sdk/packs.test.ts
```

The test starts an isolated local chain, deploys the vault and exercises
a failed auction, relaunch and 747 reservations gifted to another wallet.
It checks recipient refunds, recovery across two claim ranges covering all
700 filled units, a mixed decision and a fully credit-funded reservation.
It uses no remote RPC or wallet credentials.
