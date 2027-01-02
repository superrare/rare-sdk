import type { ApiClient } from '../data-access/client.js';
import { getPacksAddress } from '../contracts/addresses.js';
import { parseDropPage, parseDropQuery, parseMarket, marketRequest, parseProgressInput, parseProgress, packAddress, parsePlanParams, planPacks, quoteRequest, verifyPlan, verifyQuote } from './packs-core.js';
import type { PackPlanningNamespace } from './types/packs.js';

export function nowSeconds() {
  return BigInt(Math.floor(Date.now() / 1000));
}

export function createPacksApi(client: ApiClient): PackPlanningNamespace {
  return {
    plan: planPacks,
    async listDrops(params = {}) {
      const query = parseDropQuery(params);
      const { data } = await client.GET('/v1/packs/drops', { params: { query } });
      return parseDropPage(data);
    },
    async market(params) {
      const contract = packAddress(params.contract);
      const body = marketRequest(params);
      const { data } = await client.POST('/v1/packs/market', { body });
      const result = parseMarket(data?.data, body);
      if (result.contract !== contract) throw new Error('Unexpected Packs market.');
      return result;
    },
    async progress({ contract, ...params }) {
      if (packAddress(contract) !== packAddress(getPacksAddress('sepolia'))) throw new Error('Unexpected Packs vault.');
      const body = parseProgressInput(params);
      const { data } = await client.POST('/v1/packs/progress', { body });
      const result = parseProgress(data?.data);
      if (result.openingId !== body.openingId) throw new Error('Unexpected Packs opening.');
      return result;
    },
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
}
