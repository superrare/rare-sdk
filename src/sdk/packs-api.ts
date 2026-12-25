import type { Hex } from 'viem';
import type { ApiClient } from '../data-access/client.js';
import { parsePlanParams, planPacks, quoteRequest, transactionHash, verifyPlan, verifyQuote } from './packs-core.js';
import type { PackOrder, PackPlanningNamespace } from './types/packs.js';

export function nowSeconds() {
  return BigInt(Math.floor(Date.now() / 1000));
}

export function createPacksApi(client: ApiClient) {
  const planning: PackPlanningNamespace = {
    plan: planPacks,
    async planViaApi(params) {
      const body = parsePlanParams(params);
      const expected = planPacks(body);
      const { data } = await client.POST('/v1/packs/plan', { body });
      return verifyPlan(data?.data, expected);
    },
    async quote(params) {
      const request = quoteRequest(params);
      const { contract, ...body } = request;
      const { data } = await client.POST('/v1/packs/quote', { body });
      return verifyQuote(contract, data?.data, nowSeconds(), request);
    },
    parseQuote: ({ contract, quote }) => verifyQuote(contract, quote, nowSeconds()),
  };
  return {
    planning,
    async relay(order: PackOrder, signature: Hex) {
      const { data } = await client.POST('/v1/packs/relay', { body: { order, signature } });
      return transactionHash(data?.data.hash);
    },
    async reveal(openingId: bigint) {
      const { data } = await client.POST('/v1/packs/reveal', { body: { openingId: String(openingId) } });
      return transactionHash(data?.data.hash);
    },
  };
}
