import type { Hex } from 'viem';
import type { ApiClient } from '../data-access/client.js';
import { getPacksAddress } from '../contracts/addresses.js';
import { parseMarket, parseProgressInput, parseProgress, packAddress, packUint, parsePlanParams, planPacks, quoteRequest, transactionHash, verifyPlan, verifyQuote } from './packs-core.js';
import type { PackOrder, PackPlanningNamespace } from './types/packs.js';

export function nowSeconds() {
  return BigInt(Math.floor(Date.now() / 1000));
}

export function createPacksApi(client: ApiClient) {
  const planning: PackPlanningNamespace = {
    plan: planPacks,
    async market({ contract, dropId, input, auction }) {
      const body = { input, auction, dropId: String(packUint(BigInt(dropId), 'dropId', 0n)) };
      const { data } = await client.POST('/v1/packs/market', { body });
      const result = parseMarket(data?.data);
      if (result.contract !== packAddress(contract)) throw new Error('Unexpected Packs market.');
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
  return {
    planning,
    async relay(order: PackOrder, signature: Hex) {
      const { data } = await client.POST('/v1/packs/relay', { body: { order, signature } });
      return transactionHash(data?.data.hash);
    },
  };
}
