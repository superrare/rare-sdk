import type { Hex } from 'viem';
import type { ApiClient } from '../data-access/client.js';
import { parsePlanParams, planV2, quoteRequest, transactionHash, verifyPlanV2, verifyQuoteV2 } from './packs-v2-core.js';
import type { PackV2Order, PackV2PlanningNamespace } from './types/packs-v2.js';

export function nowSeconds() {
  return BigInt(Math.floor(Date.now() / 1000));
}

export function createPacksV2Api(client: ApiClient) {
  const planning: PackV2PlanningNamespace = {
    plan: planV2,
    async planViaApi(params) {
      const body = parsePlanParams(params);
      const expected = planV2(body);
      const { data } = await client.POST('/v1/packs/v2/plan', { body });
      return verifyPlanV2(data?.data, expected);
    },
    async quote(params) {
      const request = quoteRequest(params);
      const { contract, ...body } = request;
      const { data } = await client.POST('/v1/packs/v2/quote', { body });
      return verifyQuoteV2(contract, data?.data, nowSeconds(), request);
    },
    parseQuote: ({ contract, quote }) => verifyQuoteV2(contract, quote, nowSeconds()),
  };
  return {
    planning,
    async relay(order: PackV2Order, signature: Hex) {
      const { data } = await client.POST('/v1/packs/v2/relay', { body: { order, signature } });
      return transactionHash(data?.data.hash);
    },
    async reveal(openingId: bigint) {
      const { data } = await client.POST('/v1/packs/v2/reveal', { body: { openingId: String(openingId) } });
      return transactionHash(data?.data.hash);
    },
  };
}
