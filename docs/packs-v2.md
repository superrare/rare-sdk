# RARE-backed Packs V2 on Sepolia

Use a trusted V2 vault address and test assets only. V1 ETH claims and
balances stay with [packs and repacks](packs.md). The SDK never migrates
them or grants approvals automatically. Import `packsV2Abi` from
`@rareprotocol/rare-sdk/contracts` for independent contract access.

## Artist setup

A full hundred has 80 Common, 15 Uncommon, four Rare and one unique Super
Rare. Supply equals 100 times the Super Rare URI count. Commit one or more
distinct URIs per tier, with at most 64 works total. A successful settlement
creates a new sealed ERC-1155 collection. Record chain ID, collection and
token ID together. A fully refunded auction creates no collection.

```ts
import { createRareClient } from '@rareprotocol/rare-sdk';
import { parseUnits } from 'viem';

const artist = createRareClient({ publicClient, walletClient: artistWallet, apiBaseUrl }).packsV2;
const floorPrice = parseUnits('100', 18);
const preview = artist.plan({
  tierCounts: [1, 1, 1, 2], floorPriceRare: String(floorPrice),
  reserved: 147, depositedRare: String(147n * floorPrice * 2n),
});
const { dropId } = await artist.createDrop({
  contract, name: 'Field Notes', symbol: 'FIELD', floorPrice, startsAt: 0n,
  uris: [[common], [uncommon], [rare], [superRareA, superRareB]],
});
```

`plan` works offline. `planViaApi` also checks the response from
`POST /v1/packs/v2/plan`. Use decimal strings in RARE base units for all
planning amounts. The floor and clearing price must be positive multiples
of 100 base units. `reserved` defaults to full supply. `depositedRare`
defaults to the total for all reservations at the assumed clearing price.

## Review a quote

```ts
const packs = createRareClient({ publicClient, walletClient: collectorWallet, apiBaseUrl }).packsV2;
const quote = await packs.quote({
  contract, payer, recipient: payer, route: 0, dropId: String(dropId),
  quantity: '1', input: 'ETH', slippageBps: 100,
});
```

`quote` also works on an API-only client. Use the matching Rare API V2
instance. The caller supplies the trusted vault address independently. Show
the following before requesting any wallet action.

- `order.payer`, `recipient`, `route`, `dropId` and `quantity`.
- `order.input` and exact `amountIn`. ETH uses the zero address and wei,
  USDC uses six decimals and RARE uses 18. Pass `amountIn` explicitly or
  review the API estimate. Direct RARE skips the swap.
- `unitPriceRare`, `order.maxRare` (total RARE credited), `order.minOut`,
  `expectedOut`, `change`, `priceImpactBps`, Unix `order.deadline` and
  `refundTerms`. A swap returns any excess RARE immediately to the payer.
  There is no reverse swap. A 90% fall in RARE's USD price reduces the
  indicative dollar value by 90% even when every liability is funded.
- `odds` by drop and tier, including copies, total, original and current
  offers, plus `windowSeconds`. Primary offers are indicative until clearing.
  Repack offers apply to this purchase only.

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
the returned spender and allowance before retrying. Use `buy` for direct
checkout or `relay` for a signed ERC-20 order, once per purchase.

The SDK constructs EIP-712 data locally, checks the Sepolia vault digest,
simulates payment and verifies the signature before sending it to
`POST /v1/packs/v2/relay`. It checks the receipt and the vault's purchase
event. The relayer supports EOA signatures. A quote or allowance alone
cannot authorize a purchase. If the result is uncertain, check the payer's
`nonces` and look up `Purchased` by payer and original nonce before retrying.
Do not request a fresh order until the original is accounted for.

## Reveal and choose

For reservations, anyone can `settle({ contract, dropId })` after sellout or
expiry. The payer claims. Filled units go to the recipient and refunds go
to the payer's RARE credits. Under 100 units everything is refunded.
647 deposits at 200 RARE with 600 fills at 100 RARE leave 69,400 RARE in
refunds before distributions.

```ts
const claimed = await packs.claim({ contract, reservationId: purchase.id });
if (claimed.quantity > 0n) {
  const { openingId, drawBlock } = await packs.openPack({ contract, dropId });
  // Persist openingId and wait until the chain passes drawBlock.
}
```

For a repack, `purchase.id` is already the opening ID. Read `getOpening`
for its draw block. After that block, call `revealViaApi({ contract, openingId })`
or directly call `reveal` with the same arguments. Both resolve the same
draw. The future-block hash, validator influence and deterministic fallback
after hash expiry make this experimental and unsuitable for real value.
A stalled operator can be bypassed by any caller. Check opening status before
retrying. One pending repack blocks both routes until resolved.

Only the recipient may `keep` or `sellBack` with that opening ID. The latter
credits the displayed RARE once and returns the copy to inventory. After
the deadline anyone may `expire` the offer. The collector retains the right
to keep the art. Use `credits({ contract, account })` and `withdraw({ contract })`
for RARE earnings, refunds and sellbacks. No API or Cart is needed for these
actions. Primary batches of 1–50 use `openBatch` with a drop ID and quantity.
Use the first opening ID and quantity for `revealBatch` or `sellBackBatch`.
Check every returned event before taking a batch of offers.

## Inventory and reconciliation

Call `works` and `repackQuote` with `{ contract, dropId }` (zero for global).
Reason codes are 0 available, 1 empty, 2 busy, 3 insufficient coverage and
4 no offer above price. Activate staged returns with `activate` using the
original drop and token IDs after the pending repack resolves. A purchase
reserves its maximum offer at commitment. Future sales reprice. Credit goes
to the registered artist of the actual drawn work.

At a common block, absent unsolicited transfers, the vault's RARE balance
equals `freeCash + escrow + refunds + totalCredits + locked + pendingArtist`.
The artist and platform earn 10% and 5%. The 55%, 100%, 275% and 1,000%
primary offers lock 80% per full hundred. The remaining 5% adds free cash.
The optional `approveFunds` and `fund` calls donate RARE to this common
reserve. Funding creates no draw or withdrawal entitlement.
