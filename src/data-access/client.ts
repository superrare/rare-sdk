import type { PackDropPage, PackDropQuery, PackMarketParams, PackMarket, PackProgressParams, PackProgress, PackPlanParams, PackPlan, PackQuoteParams, PackQuote } from '../sdk/types/packs.js';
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
  '/v1/packs/drops': {
    get: {
      parameters: { query: PackDropQuery };
      responses: { 200: { content: { 'application/json': PackDropPage } } };
    };
  };
  '/v1/packs/market': PackPost<Omit<PackMarketParams, 'contract'>, PackMarket>;
  '/v1/packs/progress': PackPost<PackProgressParams, PackProgress>;
  '/v1/packs/plan': PackPost<PackPlanParams, PackPlan>;
  '/v1/packs/quote': PackPost<Omit<PackQuoteParams, 'contract'>, PackQuote>;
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
