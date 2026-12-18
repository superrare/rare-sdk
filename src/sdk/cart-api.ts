import { domainPreparationSchema } from './cart-domain-registration-core.js';
import { cartAccountListingRootsSchema } from './cart-account-listing-roots-core.js';
import { validateCartCheckoutRule, validateCartListingBundle } from './cart-listing-bundle-core.js';
import { runPrintWrite } from './print-write-shell.js';
import type { RareAuthRequestOptions } from './types/account.js';
import { cartCatalogPage } from './cart-pagination-core.js';
import { getAddress, isAddress, isHash, isHex, type Address, type Hex } from 'viem';
import { createCartApiClient } from '../data-access/client.js';
import type { RareApiOptions } from './api.js';
import type {
  CartFulfillmentKind,
  DomainRegistrationInput,
  CartListing,
  CartListingRoot,
  CartListingRootArtifact,
} from './types/cart.js';
import { buildCartVariantSearchQuery, validateCartCheckoutIntent, type CartChainId } from './cart-core.js';
import { generateCartListingSalt } from './cart-listing-shell.js';
import { createPrintsNamespace } from './prints.js';
import type { components as CartComponents } from '../data-access/cart-schema.js';
import { validateCartCheckoutRecovery } from './cart-checkout-recovery-core.js';
import type {
  CartCheckoutIntentItem,
  CartApiListing,
  CartApiListingRoot,
  CartApiListingRoots,
  CartApiListingSearchParams,
  CartApiListingSearchResult,
  CartApiNamespace,
  CartApiPage,
  CartApiPreparedPurchase,
  CartApiPreparedPurchaseWire,
  CartApiProduct,
  CartCheckoutIntent,
  CartCheckoutPreparation,
  CartCheckoutReceipt,
  CartCatalogVariant,
  CartProductSearchParams,
  CartProductsMineParams,
  CartVariantSearchParams,
  CartCheckoutPreviewWire,
  CartListingIntent,
  CartListingIntentItem,
  CartListingBundle,
  CartCheckoutRule,
  CartCheckoutRuleItem,
  CartListingPreviewWire,
  CartListingRootArtifactWire,
  CreateCartProduct,
  AddCartVariants,
  AttachCartSku,
  CartProductSku,
  CartDeliveryCheckout,
  CartQuoteReference,
  CartCheckoutRecovery,
} from './types/cart-api.js';

type CartApiTransport = {
  DELETE:(path:string,options?:unknown)=>Promise<{data?:unknown}>;
  PATCH: (path: string, options?: unknown) => Promise<{ data?: unknown }>;
  GET: (path: string, options?: unknown) => Promise<{ data?: unknown }>;
  POST: (path: string, options?: unknown) => Promise<{ data?: unknown }>;
};

type PrepareCartRequest = (input: string | CartDeliveryCheckout | CartQuoteReference) => Promise<CartApiPreparedPurchaseWire>;

type CartCheckoutRecoveryWire = Omit<CartCheckoutRecovery, 'preparedPurchase'> & {
  preparedPurchase?: CartApiPreparedPurchaseWire;
};

type CartApiOperations = CartApiNamespace & {
  domainRegistration: {
    quote: (input: DomainRegistrationInput) => Promise<unknown>;
    prepare: (input: DomainRegistrationInput & { payer: DomainRegistrationInput['recipient']; generation: string; expiry: string }, expectedPaymentAmount: string, idempotencyKey: string) => Promise<CartApiPreparedPurchase>;
  };
  wire: {
    prepare: PrepareCartRequest;
    recover: (idempotencyKey: string) => Promise<CartCheckoutRecoveryWire>;
    sku: (sku: Hex) => Promise<CartComponents['schemas']['CartSku']>;
  };
};

type CartApiScope = {
  chainId: CartChainId;
  cartAddress?: Address;
};

function listingTerms(item: CartListingIntentItem, artifact: CartListingRootArtifact, index: number) {
  const entry = artifact.entries[index];
  if (entry === undefined) throw new Error('Missing signed listing.');
  return {
    listingSalt: entry.listing.listingSalt,
    sku: entry.listing.sku,
    ...(item.fulfillmentKind === undefined ? {} : { fulfillmentKind: item.fulfillmentKind }),
    settlementCurrency: item.settlementCurrency,
    displayUnitPrice: item.unitPrice.toString(),
    availableQuantity: item.quantity.toString(),
    ...(item.maxQuantityPerCheckout === undefined ? {} : { maxQuantityPerCheckout: item.maxQuantityPerCheckout.toString() }),
    ...(item.paymentRecipient === undefined ? {} : { paymentRecipient: item.paymentRecipient }),
    splits: (item.splits ?? []).map(split => ({...split,recipient:getAddress(split.recipient)})),
  };
}

export function createCartApiNamespace(
  options: RareApiOptions,
  scope: CartApiScope,
  authenticatedFetch?: typeof globalThis.fetch,
): CartApiOperations {
  const apiClient = createCartApiClient(options.baseUrl, options.fetch);
  const authenticatedClient = authenticatedFetch === undefined ? apiClient : createCartApiClient(options.baseUrl, authenticatedFetch);
  const client = apiClient as unknown as CartApiTransport;
  const protectedClient = authenticatedClient as unknown as CartApiTransport;
  const chainId = chainIdString(scope.chainId);
  const cartAddress = (): Address => {
    if (scope.cartAddress === undefined) {
      throw new Error('Cart API methods require a configured Cart address on this chain.');
    }
    return getAddress(scope.cartAddress);
  };

  const getData = async <T>(request: Promise<{ data?: unknown }>, message: string): Promise<T> => {
    const response = await request;
    if (response.data === undefined) throw new Error(message);
    return response.data as T;
  };
  const getWrappedData = async <T>(request: Promise<{ data?: unknown }>, message: string): Promise<T> => {
    const body = await getData<unknown>(request, message);
    if (!isRecord(body) || !('data' in body)) throw new Error(message);
    return body.data as T;
  };

  const saveCheckoutRule = async (
    input: CartCheckoutRule,
    options: RareAuthRequestOptions = {},
  ): Promise<CartCheckoutRule> => {
    const planned = validateCartCheckoutRule(input);
    if (!planned.valid) throw new Error(planned.message);
    const rule = planned.value;
    const query = { chainId, cartAddress: cartAddress() };
    const request = rule.kind === 'ALL_REQUIRED'
      ? authenticatedClient.POST('/v1/cart/bundles', {
        params: { query },
        body: { items: rule.items },
        signal: options.signal,
      })
      : authenticatedClient.PUT('/v1/cart/listings/{listingDigest}/requirements', {
        params: { path: { listingDigest: rule.triggerListingDigest }, query },
        body: { requiredItems: rule.requiredItems },
        signal: options.signal,
      });
    const saved = validateCartCheckoutRule(await getWrappedData<unknown>(
      request,
      'Rare API did not return the Cart checkout rule.',
    ));
    if (!saved.valid || JSON.stringify(saved.value) !== JSON.stringify(rule)) {
      throw new Error('Rare API returned a mismatched Cart checkout rule.');
    }
    return saved.value;
  };

  const catalog = {
    products: {
      create: async (input: CreateCartProduct, options: { idempotencyKey?: string } = {}): Promise<CartApiProduct> => normalizeProduct(await getWrappedData(
        protectedClient.POST('/v1/cart/products', { body: input, ...(options.idempotencyKey === undefined ? {} : { headers: { 'idempotency-key': options.idempotencyKey } }) }), 'Rare API did not return the created Product.',
      )),
      attachSku: async (productId: string, input: AttachCartSku): Promise<CartProductSku> => getWrappedData(
        protectedClient.POST(`/v1/cart/products/${encodeURIComponent(productId)}/skus`, { body: input }), 'Rare API did not return the Product-SKU association.',
      ),
      getMine: async (id: string, options: RareAuthRequestOptions = {}): Promise<CartApiProduct> => normalizeProduct(await getWrappedData(
        protectedClient.GET(`/v1/cart/products/mine/${encodeURIComponent(id)}`, { signal: options.signal }), 'Rare API did not return your Product.',
      )),
      listMine: async (params: CartProductsMineParams = {}, options: RareAuthRequestOptions = {}): Promise<CartApiPage<CartApiProduct>> => {
        const page = await getData<{ data: CartApiProduct[]; hasNextPage: boolean }>(
          protectedClient.GET('/v1/cart/products/mine', { params: { query: params }, signal: options.signal }), 'Rare API did not return your Products.',
        );
        return cartCatalogPage({ ...page, data: page.data.map(normalizeProduct) }, params);
      },
      update: async (id: string, input: CreateCartProduct, options: RareAuthRequestOptions = {}): Promise<CartApiProduct> => normalizeProduct(await getWrappedData(
        protectedClient.PATCH(`/v1/cart/products/${encodeURIComponent(id)}`, { body: input, signal: options.signal }), 'Rare API did not return the updated Product.',
      )),
      publish: async (id: string): Promise<CartApiProduct> => normalizeProduct(await getWrappedData(
        protectedClient.POST(`/v1/cart/products/${encodeURIComponent(id)}/publish`, {}), 'Rare API did not return the published Product.',
      )),
      archive: async (id: string): Promise<CartApiProduct> => normalizeProduct(await getWrappedData(
        protectedClient.POST(`/v1/cart/products/${encodeURIComponent(id)}/archive`, {}), 'Rare API did not return the archived Product.',
      )),
      search: async (params: CartProductSearchParams = {}): Promise<CartApiPage<CartApiProduct>> => {
        const page = await getData<{ data: CartApiProduct[]; hasNextPage: boolean }>(
          client.GET('/v1/cart/products', { params: { query: params } }), 'Rare API did not return Cart Products.',
        );
        return cartCatalogPage({ ...page, data: page.data.map(normalizeProduct) }, params);
      },
      get: async (id: string): Promise<CartApiProduct> => normalizeProduct(await getWrappedData(
        client.GET(`/v1/cart/products/${encodeURIComponent(id)}`, {}), 'Rare API did not return the Cart Product.',
      )),
    },
    variants: {
      add: async (productId: string, input: AddCartVariants): Promise<CartApiProduct> => normalizeProduct(await getWrappedData(
        protectedClient.POST(`/v1/cart/products/${encodeURIComponent(productId)}/variants`, { body: input }), 'Rare API did not return the configured Variants.',
      )),
      setVisibility: async (productId: string, variantId: string, input: { isHidden: boolean }, options: RareAuthRequestOptions = {}): Promise<CartApiProduct> => normalizeProduct(await getWrappedData(
        protectedClient.PATCH(`/v1/cart/products/${encodeURIComponent(productId)}/variants/${encodeURIComponent(variantId)}`, { body: input, signal: options.signal }), 'Rare API did not return the updated Product.',
      )),
      search: async (params: CartVariantSearchParams = {}): Promise<CartApiPage<CartCatalogVariant>> => cartCatalogPage(await getData<{ data: CartCatalogVariant[]; hasNextPage: boolean }>(
        client.GET('/v1/cart/variants', { params: { query: buildCartVariantSearchQuery(params, scope.chainId) } }),
        'Rare API did not return Cart Variants.',
      ), params),
    },
  };

  const listing = {
    preview: async (intent: CartListingIntent): Promise<CartListing[]> => {
      const wire = await getWrappedData<CartListingPreviewWire>(
        protectedClient.POST('/v1/cart/listings/preview', { params: { query: { chainId, cartAddress: cartAddress() } }, body: {
          seller: getAddress(intent.seller),
          deadline: intent.deadline.toString(),
          listings: intent.listings.map((item) => ({
            listingSalt: generateCartListingSalt(),
            ...('sku' in item
              ? { sku: item.sku }
              : {
                  tokenContract: getAddress(item.nft.contract),
                  tokenId: item.nft.tokenId.toString(),
                }),
            ...(item.fulfillmentKind === undefined ? {} : { fulfillmentKind: item.fulfillmentKind }),
            settlementCurrency: getAddress(item.settlementCurrency),
            displayUnitPrice: item.unitPrice.toString(),
            availableQuantity: item.quantity.toString(),
            ...(item.maxQuantityPerCheckout === undefined ? {} : { maxQuantityPerCheckout: item.maxQuantityPerCheckout.toString() }),
            ...(item.paymentRecipient === undefined ? {} : { paymentRecipient: getAddress(item.paymentRecipient) }),
            splits: (item.splits ?? []).map(split => ({ ...split, recipient: getAddress(split.recipient) })),
          })),
        } }),
        'Rare API did not return the Cart Listing preparation.',
      );
      return wire.listings.map(normalizeListing);
    },
    search: async (params: CartApiListingSearchParams = {}): Promise<CartApiListingSearchResult> => {
      const { query, ...filters } = params;
      return getData(
      (params.eligibility === undefined ? client : protectedClient).GET('/v1/cart/listings/search', { params: { query: { ...filters, q: query, chainId, cartAddress: cartAddress() } } }),
      'Rare API did not return Cart Listing search results.',
    );
    },
    get: async (listingDigest: Hex): Promise<CartApiListing> => getWrappedData(
      client.GET(`/v1/cart/listings/${encodeURIComponent(listingDigest)}`, { params: { query: { chainId, cartAddress: cartAddress() } } }),
      'Rare API did not return the Cart Listing.',
    ),
    roots: {
      listMine: async ({ cursor }: { cursor?: string } = {}, { signal }: RareAuthRequestOptions = {}) => {
        const page = await getWrappedData<unknown>(
          authenticatedClient.GET('/v1/cart/listing-roots/mine', { params: { query: { cursor } }, signal }),
          'Rare API did not return the account’s Cart listing roots.',
        );
        return cartAccountListingRootsSchema.parse(page);
      },
    },
    getRoots: async (listingDigest: Hex, options: RareAuthRequestOptions = {}): Promise<CartApiListingRoots> => {
      if (!isHash(listingDigest)) throw new Error('Provide a valid Cart listing digest.');
      const deployment = cartAddress();
      const roots = await getWrappedData<CartComponents['schemas']['CartListingRootsLookup']>(
        authenticatedClient.GET('/v1/cart/listings/{listingDigest}/roots', {
          params: { path: { listingDigest }, query: { chainId, cartAddress: deployment } },
          signal: options.signal,
        }),
        'Rare API did not return the Cart listing roots.',
      );
      const cart = getAddress(roots.cartAddress);
      if (String(roots.chainId) !== chainId || cart !== deployment ||
          !isHash(roots.listingDigest) || roots.listingDigest.toLowerCase() !== listingDigest.toLowerCase() ||
          !roots.rootDigests.every(isHash)) {
        throw new Error('Rare API returned invalid or mismatched Cart listing roots.');
      }
      return {
        chainId,
        cartAddress: cart,
        seller: getAddress(roots.seller),
        listingDigest: roots.listingDigest,
        rootDigests: roots.rootDigests,
      };
    },
    setBundle: async (bundle: CartListingBundle, options: RareAuthRequestOptions = {}): Promise<CartListingBundle> => {
      const validation = validateCartListingBundle(bundle);
      if (!validation.valid) throw new Error(validation.message);
      const { nftListingDigest, printListingDigest, mode } = validation.value;
      const saved = await getWrappedData<CartComponents['schemas']['CartListingBundle']>(
        authenticatedClient.PUT('/v1/cart/listings/{listingDigest}/bundle', {
          params: { path: { listingDigest: nftListingDigest }, query: { chainId, cartAddress: cartAddress() } },
          body: { printListingDigest, mode },
          signal: options.signal,
        }),
        'Rare API did not return the Cart listing bundle.',
      );
      const result = validateCartListingBundle(saved);
      if (!result.valid || result.value.mode !== mode ||
          result.value.nftListingDigest.toLowerCase() !== nftListingDigest.toLowerCase() ||
          result.value.printListingDigest.toLowerCase() !== printListingDigest.toLowerCase()) {
        throw new Error('Rare API returned a mismatched Cart listing bundle.');
      }
      return result.value;
    },
    bundle: async (items: readonly CartCheckoutRuleItem[], options?: RareAuthRequestOptions): Promise<CartCheckoutRule> =>
      await saveCheckoutRule({ kind: 'ALL_REQUIRED', items }, options),
    require: async (listingDigest: Hex, requiredItems: readonly CartCheckoutRuleItem[], options?: RareAuthRequestOptions): Promise<CartCheckoutRule> =>
      await saveCheckoutRule({ kind: 'REQUIRES', triggerListingDigest: listingDigest, requiredItems }, options),
    invalidate: async (listingDigest: Hex, invalidatedAt?: string | null): Promise<CartApiListing> => getWrappedData(
      protectedClient.POST(`/v1/cart/listings/${encodeURIComponent(listingDigest)}/invalidate`, {
        params: { query: { chainId, cartAddress: cartAddress() } },
        ...(invalidatedAt === undefined ? {} : { body: { invalidatedAt } }),
      }),
      'Rare API did not return the invalidated Cart Listing.',
    ),
    publishPrintPreparations: async (preparationIds: string[], artifact: CartListingRootArtifact & { signature: Hex }, bundleWith?: CartListingIntentItem): Promise<CartApiListingRoot> => {
      const result = await runPrintWrite(request => authenticatedClient.POST('/v1/cart/listing-roots', {
        ...request, body: { preparationIds, artifact: toCartListingRootArtifactWire(artifact),
          ...(bundleWith === undefined ? {} : { bundleWith: listingTerms(bundleWith, artifact, 0) }) },
      }));
      const { root, signature } = result;
      if (!isHex(root.listingsRoot) || !isHex(signature)) throw new Error('Rare API returned an invalid signed Cart Listing Root.');
      return { ...result, chainId: String(result.chainId), cart: getAddress(result.cart), seller: getAddress(result.seller),
        root: { ...root, listingsRoot: root.listingsRoot }, signature };
    },
    publish: async (intent: CartListingIntent, artifact: CartListingRootArtifact & { signature: Hex }): Promise<CartApiListingRoot> => getWrappedData(
      protectedClient.POST('/v1/cart/listing-roots', { body: {
        artifact: toCartListingRootArtifactWire(artifact),
        ...(intent.eligibilityRuleId === undefined ? {} : { eligibilityRuleId: intent.eligibilityRuleId }),
        intent: {
          seller: intent.seller,
          deadline: intent.deadline.toString(),
          listings: intent.listings.map((item, index) => listingTerms(item, artifact, index)),
        },
      } }),
      'Rare API did not return the ingested Cart Listing Root.',
    ),
  };

  const prepareRequest: PrepareCartRequest = (input) =>
    getWrappedData<CartApiPreparedPurchaseWire>(
      protectedClient.POST('/v1/cart/checkout/prepare', {
        params: { query: { chainId, cartAddress: cartAddress() } },
        ...(typeof input === 'string' || input.idempotencyKey === undefined ? {} : { headers: { 'idempotency-key': input.idempotencyKey } }),
        body: typeof input === 'string'
          ? { preparationReference: input }
          : 'quoteId' in input ? { quoteId: input.quoteId } : toWireCheckoutIntent(input),
      }),
      'Rare API did not return the signed Cart Purchase.',
    );
  const recoverRequest = (idempotencyKey: string) => getWrappedData<CartCheckoutRecoveryWire>(
    protectedClient.GET('/v1/account/orders/checkout/{idempotencyKey}', {
      params: { path: { idempotencyKey } },
    }), 'Rare API did not return the saved checkout status.',
  );

  const checkout = {
    receipt: async (orderId: Hex): Promise<CartCheckoutReceipt> => getWrappedData(
      client.GET('/v1/cart/orders/{orderId}/receipt', { params: { path: { orderId } } }),
      'Rare API did not return the Cart receipt.',
    ),
    preview: async (intent: CartCheckoutIntent): Promise<CartCheckoutPreparation> => {
      const validation = validateCartCheckoutIntent(intent);
      if (!validation.isValid) throw new Error(`Invalid Cart checkout intent: ${validation.issues.map((issue) => issue.message).join(' ')}`);
      const wire = await getWrappedData<CartCheckoutPreviewWire>(
        (intent.delivery === undefined ? client : protectedClient).POST('/v1/cart/checkout/preview', {
          params: { query: { chainId, cartAddress: cartAddress() } },
          body: toWireCheckoutIntent(intent),
        }),
        'Rare API did not return the Cart checkout preparation.',
      );
      const preparation = checkoutPreparationFromPreparedPurchase(
        normalizePreparedPurchase(wire.preparation),
        intent,
        wire.preparationReference,
      );
      const quote = wire.quote === undefined ? undefined : {
        currency: getAddress(wire.quote.currency),
        total: BigInt(wire.quote.total),
        expiresAt: wire.quote.expiresAt,
        id: wire.quote.id,
        totalKind: wire.quote.totalKind,
        items: wire.quote.items?.map(item => ({ ...item, quantity: BigInt(item.quantity), lineTotal: BigInt(item.lineTotal) })),
        adjustments: wire.quote.adjustments?.map(adjustment => ({ ...adjustment, amount: BigInt(adjustment.amount) })),
        lines: wire.quote.lines.map(line => ({ ...line, amount: BigInt(line.amount) })),
      };
      if (quote !== undefined && (
        quote.currency !== getAddress(intent.paymentCurrency) ||
        quote.total !== preparation.paymentAmount ||
        !Number.isFinite(Date.parse(quote.expiresAt)) ||
        quote.lines.some(line => line.amount < 0n) ||
        quote.lines.reduce((total, line) => total + line.amount, 0n) !== quote.total
      )) throw new Error('Rare API returned an inconsistent Cart quote.');
      if (quote !== undefined && (
        (quote.id !== undefined && quote.id !== wire.preparationReference) ||
        (quote.totalKind !== undefined && quote.totalKind !== 'EXACT' && quote.totalKind !== 'MAXIMUM') ||
        ((quote.items === undefined) !== (quote.adjustments === undefined)) ||
        (quote.items !== undefined && quote.adjustments !== undefined && (
          quote.items.some(item => !isHex(item.sku) || !isHex(item.listingDigest) || item.quantity <= 0n || item.lineTotal < 0n) ||
          quote.adjustments.some(adjustment => adjustment.amount < 0n || (adjustment.effect !== 'CHARGE' && adjustment.effect !== 'DISCOUNT')) ||
          quote.items.reduce((sum, item) => sum + item.lineTotal, 0n) +
            quote.adjustments.reduce((sum, adjustment) => sum + (adjustment.effect === 'CHARGE' ? adjustment.amount : -adjustment.amount), 0n) !== quote.total
        ))
      )) throw new Error('Rare API returned inconsistent Cart quote itemization.');
      return { ...preparation,
        ...(quote === undefined ? {} : { quote, expiresAt: quote.expiresAt }),        ...(intent.delivery === undefined ? {} : { idempotencyKey: globalThis.crypto.randomUUID() }),
        ...(wire.breakdown === undefined ? {} : { breakdown: {
          ...(wire.breakdown.displayPrice === undefined ? {} : { displayPrice: BigInt(wire.breakdown.displayPrice) }),
          ...(wire.breakdown.displayPrices === undefined ? {} : { displayPrices: wire.breakdown.displayPrices.map(({ currency, amount }) => ({
            currency: getAddress(currency), amount: BigInt(amount),
          })) }),
          production: BigInt(wire.breakdown.production), shipping: BigInt(wire.breakdown.shipping),
          ...(wire.breakdown.networkFee === undefined ? {} : { networkFee: BigInt(wire.breakdown.networkFee) }),
          ...(wire.breakdown.total === undefined ? {} : { total: BigInt(wire.breakdown.total) }),
        } }),
      };
    },
    prepare: async (input: string | CartDeliveryCheckout | CartQuoteReference): Promise<CartApiPreparedPurchase> =>
      normalizePreparedPurchase(await prepareRequest(input)),
    recover: async (idempotencyKey: string): Promise<CartCheckoutRecovery> => {
      const wire = await recoverRequest(idempotencyKey);
      const recovery = { ...wire, preparedPurchase: wire.preparedPurchase === undefined
        ? undefined : normalizePreparedPurchase(wire.preparedPurchase) };
      const validation = validateCartCheckoutRecovery(recovery, { chainId: BigInt(chainId), cart: cartAddress() });
      if (!validation.isValid) throw new Error(validation.message);
      return recovery;
    },
  };

  return {
    catalog, listing, checkout,
    domainRegistration: {
      quote: (input) => getWrappedData<unknown>(
        client.POST('/v1/cart/domains/registration/quote', { params: { query: { chainId } }, body: input }),
        'Rare API did not return a domain registration quote.',
      ),
      prepare: async (input, expectedPaymentAmount, idempotencyKey) => normalizePreparedPurchase(
        domainPreparationSchema.parse(await getWrappedData<unknown>(
          client.POST('/v1/cart/domains/registration/prepare', {
            params: { query: { chainId } },
            headers: { 'idempotency-key': idempotencyKey },
            body: { ...input, expectedPaymentAmount },
          }),
          'Rare API did not return a signed domain registration.',
        )),
      ),
    },
    wire: {
      prepare: prepareRequest,
      recover: recoverRequest,
      sku: (sku) => getWrappedData(
        apiClient.GET('/v1/cart/skus/{sku}', { params: { path: { sku } } }),
        'Rare API did not return the Cart SKU.',
      ),
    },
  };
}

export function toCartListingRootArtifactWire(
  artifact: CartListingRootArtifact & { signature: Hex },
): CartListingRootArtifactWire {
  return {
    version: 1,
    type: 'rare-cart-listing-root',
    chainId: chainIdString(artifact.chainId),
    cart: getAddress(artifact.cart),
    seller: getAddress(artifact.seller),
    root: artifact.root,
    entries: artifact.entries.map((entry) => ({
      listing: {
        ...entry.listing,
        seller: getAddress(entry.listing.seller),
        tokenContract: getAddress(entry.listing.tokenContract),
        settlementCurrency: getAddress(entry.listing.settlementCurrency),
        paymentRecipient: getAddress(entry.listing.paymentRecipient),
      },
      listingDigest: entry.listingDigest,
      leaf: entry.leaf,
      proof: entry.proof,
    })),
    signature: artifact.signature,
  };
}

function toWireCheckoutIntent(intent: CartCheckoutIntent) {
  const delivery = intent.delivery;
  return {
    paymentCurrency: intent.paymentCurrency,
    items: intent.items.map(toWireDraftItem),
    ...(intent.delivery === undefined ? {} : { delivery }),
  };
}

function toWireDraftItem(item: CartCheckoutIntentItem) {
  const recipient = item.recipient === undefined ? {} : { recipient: getAddress(item.recipient) };
  if (item.kind === 'swap') return {
    kind: item.kind,
    mode: item.mode,
    outputCurrency: getAddress(item.outputCurrency),
    ...(item.mode === 'exact-input' ? { inputAmount: item.inputAmount.toString() } : { outputAmount: item.outputAmount.toString() }),
    ...recipient,
  };
  return {
    kind: item.kind,
    listingDigest: item.listingDigest,
    quantity: item.quantity.toString(),
    ...recipient,
  };
}

function checkoutPreparationFromPreparedPurchase(
  value: CartApiPreparedPurchase,
  intent: CartCheckoutIntent,
  preparationReference: string,
): CartCheckoutPreparation {
  const settlements = value.executePurchase.lines.reduce((totals, line) => {
    const currency = getAddress(line.settlementCurrency);
    return new Map([...totals, [currency, (totals.get(currency) ?? 0n) + line.amount]]);
  }, new Map<Address, bigint>());
  return {
    schemaVersion: 1,
    chainId: value.chainId,
    cartAddress: value.cartAddress,
    preparedAt: value.preparedAt,
    expiresAt: new Date(Number(value.executePurchase.order.deadline) * 1000).toISOString(),
    preparationReference,
    intent,
    paymentAmount: value.executePurchase.order.paymentAmount,
    fees: value.executePurchase.lines
      .filter((line) => line.fulfillmentKind === 0)
      .map((line) => ({ label: line.sku, currency: line.settlementCurrency, amount: line.amount })),
    settlements: [...settlements].map(([currency, amount]) => ({ currency, amount })),
    lines: value.executePurchase.lines,
    route: value.executePurchase.route,
  };
}

function normalizePreparedPurchase(value: CartApiPreparedPurchaseWire): CartApiPreparedPurchase {
  if (value.schemaVersion !== 1) throw new Error(`Unsupported Cart Prepared Purchase schema version: ${String(value.schemaVersion)}`);
  if (!isAddress(value.cartAddress)) throw new Error('Rare API returned an invalid Cart address.');
  if (!isHex(value.executePurchase.platformSignature)) throw new Error('Rare API returned an invalid platform signature.');
  const execute = value.executePurchase;
  return {
    schemaVersion: 1,
    chainId: BigInt(value.chainId),
    cartAddress: getAddress(value.cartAddress),
    preparedAt: value.preparedAt,
    executePurchase: {
      order: {
        ...execute.order,
        paymentCurrency: getAddress(execute.order.paymentCurrency),
        spreadRecipient: getAddress(execute.order.spreadRecipient),
        deadline: BigInt(execute.order.deadline),
        paymentAmount: BigInt(execute.order.paymentAmount),
      },
      lines: execute.lines.map((line) => ({
        ...line,
        fulfillmentKind: normalizeFulfillmentKind(line.fulfillmentKind),
        quantity: BigInt(line.quantity),
        settlementCurrency: getAddress(line.settlementCurrency),
        amount: BigInt(line.amount),
        paymentRecipient: getAddress(line.paymentRecipient),
      })),
      listings: execute.listings.map((listing) => ({
        ...listing,
        fulfillmentKind: normalizeFulfillmentKind(listing.fulfillmentKind),
        seller: getAddress(listing.seller),
        tokenContract: getAddress(listing.tokenContract),
        tokenId: BigInt(listing.tokenId),
        settlementCurrency: getAddress(listing.settlementCurrency),
        minimumUnitPrice: BigInt(listing.minimumUnitPrice),
        availableQuantity: BigInt(listing.availableQuantity),
        paymentRecipient: getAddress(listing.paymentRecipient),
      })),
      authorization: {
        listingRoots: execute.authorization.listingRoots.map((root): CartListingRoot => ({
          listingsRoot: root.listingsRoot,
          nonce: BigInt(root.nonce),
          deadline: BigInt(root.deadline),
        })),
        listingRootSignatures: execute.authorization.listingRootSignatures,
        listingRootIndexes: execute.authorization.listingRootIndexes.map(BigInt),
        listingProofs: execute.authorization.listingProofs,
      },
      route: { ...execute.route, routerValue: BigInt(execute.route.routerValue) },
      actions: execute.actions.map((action) => ({
        lineIndex: BigInt(action.lineIndex),
        quantity: BigInt(action.quantity),
        recipient: getAddress(action.recipient),
      })),
      platformSignature: execute.platformSignature,
    },
  };
}

function chainIdString(chainId: CartChainId): string {
  if (typeof chainId === 'number') {
    if (!Number.isSafeInteger(chainId) || chainId < 0) throw new Error('Cart chainId must be a safe non-negative integer.');
    return chainId.toString();
  }
  if (chainId < 0n) throw new Error('Cart chainId must be a non-negative integer.');
  return chainId.toString();
}

function normalizeFulfillmentKind(value: number): CartFulfillmentKind {
  if (!Number.isInteger(value) || value < 0 || value > 6) {
    throw new Error(`Rare API returned an invalid Cart fulfillment kind: ${String(value)}`);
  }
  return value as CartFulfillmentKind;
}

function normalizeListing(value: CartListingPreviewWire['listings'][number]): CartListing {
  return {
    ...value,
    seller: getAddress(value.seller),
    fulfillmentKind: normalizeFulfillmentKind(value.fulfillmentKind),
    tokenContract: getAddress(value.tokenContract),
    tokenId: BigInt(value.tokenId),
    settlementCurrency: getAddress(value.settlementCurrency),
    minimumUnitPrice: BigInt(value.minimumUnitPrice),
    availableQuantity: BigInt(value.availableQuantity),
    paymentRecipient: getAddress(value.paymentRecipient),
  };
}

function normalizeProduct(value: CartApiProduct): CartApiProduct {
  return { ...value, variants: value.variants.map((variant) => ({ ...variant })) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Cart and print API calls for server-side checkout adapters using JSON order payloads. */
export function createCartCommerceClient(options: RareApiOptions & { chainId: CartChainId; cartAddress: Address }) {
  const { checkout, listing, wire } = createCartApiNamespace(options, options);
  const prints = createPrintsNamespace({ apiBaseUrl: options.baseUrl, apiFetch: options.fetch });
  return {
    listings: { get: listing.get, search: listing.search },
    skus: { get: wire.sku },
    prints: { drops: { get: prints.drops.get }, products: { get: prints.products.get } },
    checkout: {
      async quote(intent: CartCheckoutIntent) {
        const { quote, preparationReference } = await checkout.preview(intent);
        if (quote === undefined) throw new Error('Rare API did not return a Cart quote.');
        return { ...quote, id: quote.id ?? preparationReference };
      },
      prepare: wire.prepare,
      recover: wire.recover,
    },
  };
}
