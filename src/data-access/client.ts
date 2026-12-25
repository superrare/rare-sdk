import type { Hex } from 'viem';
import type { PackV2PlanParams, PackV2Plan, PackV2QuoteParams, PackV2Quote, PackV2Order } from '../sdk/types/packs-v2.js';
import type { PackPlanParams, PackPlan } from '../sdk/types/packs.js';
import createClient, { type Middleware } from 'openapi-fetch';
import type { paths } from './schema.js';
import type { paths as CartPaths } from './cart-schema.js';
import type { paths as CommercePaths } from './commerce-schema.js';
import { RareApiError, parseApiError } from './errors.js';
import { resolveRareApiBaseUrl } from './base-url.js';

// Sepolia prototype routes, pending inclusion in the published OpenAPI schema.
type PackPost<Input, Output> = {
  post: {
    requestBody: { content: { 'application/json': Input } };
    responses: { 200: { content: { 'application/json': { data: Output } } } };
  };
};
type ApiPaths = paths & CommercePaths & {
  '/v1/packs/v2/plan': PackPost<PackV2PlanParams, PackV2Plan>;
  '/v1/packs/v2/quote': PackPost<Omit<PackV2QuoteParams, 'contract'>, PackV2Quote>;
  '/v1/packs/v2/relay': PackPost<{ order: PackV2Order; signature: Hex }, { hash: Hex }>;
  '/v1/packs/v2/reveal': PackPost<{ openingId: string }, { hash: Hex }>;
  '/v1/packs/plan': {
    post: {
      requestBody: { content: { 'application/json': PackPlanParams } };
      responses: { 200: { content: { 'application/json': { data: PackPlan } } } };
    };
  };
};

const errorMiddleware: Middleware = {
  async onResponse({ response, request }) {
    if (response.ok) return;

    const url = new URL(request.url);
    const path = url.pathname;
    const body = await readErrorBody(response);
    const fallback = response.statusText.length > 0 ? response.statusText : 'Request failed';

    throw new RareApiError(
      body.error ?? fallback,
      response.status,
      path,
      body.code,
      body.details,
    );
  },
};

export function createApiClient(
  baseUrl?: string,
  fetch?: typeof globalThis.fetch,
): ReturnType<typeof createClient<ApiPaths>> {
  const client = createClient<ApiPaths>({
    baseUrl: resolveRareApiBaseUrl(baseUrl),
    ...(fetch === undefined ? {} : { fetch }),
  });

  client.use(errorMiddleware);

  return client;
}

/** Keep Cart request inference separate from unrelated public API paths. */
export function createCartApiClient(
  baseUrl?: string,
  fetch?: typeof globalThis.fetch,
): ReturnType<typeof createClient<CartPaths>> {
  const client = createClient<CartPaths>({
    baseUrl: resolveRareApiBaseUrl(baseUrl),
    ...(fetch === undefined ? {} : { fetch }),
  });
  client.use(errorMiddleware);
  return client;
}

export type ApiClient = ReturnType<typeof createApiClient>;

async function readErrorBody(response: Response): Promise<ReturnType<typeof parseApiError>> {
  try {
    const body: unknown = await response.clone().json();
    return parseApiError(body);
  } catch {
    return {};
  }
}
