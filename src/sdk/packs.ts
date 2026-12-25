import { isAddressEqual } from 'viem';
import type { Abi, Address, ContractEventName, ContractFunctionArgs, ContractFunctionName } from 'viem';
import { sepolia } from 'viem/chains';
import { packsAbi } from '../contracts/abis/packs.js';
import { repacksAbi } from '../contracts/abis/repacks.js';
import { rareErc1155Abi } from '../contracts/abis/rare-erc1155.js';
import { packAddress, packFlag, packUint, parsePackEvent, planPackCreation, planPackReservation, planPacks } from './packs-core.js';
import { waitForSuccessfulTransactionReceipt } from './transaction-receipt.js';
import { requireWallet } from './wallet-shell.js';
import type { RareClientConfig } from './types/client.js';
import type { PacksNamespace, RepacksNamespace } from './types/packs.js';

type PackCall<A extends Abi> = {
  [K in ContractFunctionName<A, 'nonpayable' | 'payable'>]: {
    functionName: K;
    args: ContractFunctionArgs<A, 'nonpayable' | 'payable', K> & readonly unknown[];
  } & (K extends ContractFunctionName<A, 'payable'> ? { value: bigint } : { value?: never })
}[ContractFunctionName<A, 'nonpayable' | 'payable'>];

export function createPackContract<A extends Abi>(config: RareClientConfig, abi: A) {
  const { publicClient } = config;

  function target(contract: Address) {
    if (publicClient.chain?.id !== sepolia.id) throw new Error('Packs requires Ethereum Sepolia.');
    return { address: packAddress(contract), abi };
  }

  async function wallet() {
    const context = requireWallet(config);
    const { walletClient } = context;
    if ((walletClient.chain && walletClient.chain.id !== sepolia.id) ||
        await publicClient.getChainId() !== sepolia.id || await walletClient.getChainId() !== sepolia.id) {
      throw new Error('Both RPC and wallet must be on Ethereum Sepolia for Packs.');
    }
    return context;
  }

  async function send(contract: Address, call: PackCall<A>) {
    const { address, abi } = target(contract);
    const { walletClient, account } = await wallet();
    // Solidity methods with no return value can simulate successfully at an empty address.
    if (!await publicClient.getCode({ address })) throw new Error(`No Packs contract at ${address}.`);
    const { request } = await publicClient.simulateContract({ address, abi: abi as Abi, ...call, account, chain: sepolia });
    const txHash = await walletClient.writeContract(request);
    const receipt = await waitForSuccessfulTransactionReceipt(publicClient, {
      txHash, operation: call.functionName, marketplace: address,
    });
    return { txHash, receipt };
  }

  async function write<E extends ContractEventName<A>>(contract: Address, call: PackCall<A>, ...events: E[]) {
    return parsePackEvent(abi, contract, await send(contract, call), events);
  }

  return { target, send, write, wallet };
}

export function createPacksNamespace(config: RareClientConfig, planViaApi: PacksNamespace['planViaApi']): PacksNamespace {
  const { publicClient } = config;
  const { target, write, wallet } = createPackContract(config, packsAbi);
  const isApproved: PacksNamespace['isApproved'] = async ({ account, contract, collection }) =>
    publicClient.readContract({
      address: packAddress(collection), abi: rareErc1155Abi, functionName: 'isApprovedForAll',
      args: [packAddress(account), target(contract).address],
    });

  const repackers: PacksNamespace['repackers'] = async ({ contract, artist, repacker }) =>
    publicClient.readContract({
      ...target(contract), functionName: 'repackers', args: [packAddress(artist), packAddress(repacker)],
    });

  return {
    plan: planPacks,
    planViaApi,
    isApproved,
    async approve({ collection, contract, approved }) {
      packFlag(approved, 'approved');
      const operator = target(contract);
      const address = packAddress(collection);
      const { walletClient, account, accountAddress } = await wallet();
      const params = { collection: address, contract: operator.address, approved };
      const owner = { ...params, account: accountAddress };
      if (await isApproved(owner) === approved) return params;
      // Check the expected interface only when granting. Revocation should always be possible.
      if (approved) await publicClient.readContract({ ...operator, functionName: 'duration' });
      const { request } = await publicClient.simulateContract({
        address, abi: rareErc1155Abi, functionName: 'setApprovalForAll', args: [operator.address, approved],
        account, chain: sepolia,
      });
      const txHash = await walletClient.writeContract(request);
      const receipt = await waitForSuccessfulTransactionReceipt(publicClient, {
        txHash, operation: 'setApprovalForAll', marketplace: operator.address, contract: address,
      });
      if (await isApproved(owner) !== approved) {
        throw new Error(`Approval of ${operator.address} on ${address} does not match ${approved} after ${txHash}.`);
      }
      return { ...params, txHash, receipt };
    },
    repackers,
    async setRepacker({ contract, repacker, approved }) {
      const { accountAddress: artist } = requireWallet(config);
      const operator = packAddress(repacker);
      packFlag(approved, 'approved');
      if (await repackers({ contract, artist, repacker: operator }) === approved) {
        return { artist, repacker: operator, approved };
      }
      if (approved) {
        const source = await publicClient.readContract({ address: operator, abi: repacksAbi, functionName: 'packs' });
        if (!isAddressEqual(source, contract)) throw new Error(`RePacks ${operator} targets ${source}, expected ${contract}.`);
      }
      return write(contract, { functionName: 'setRepacker', args: [operator, approved] }, 'RepackerSet');
    },
    tokenTier: async ({ contract, dropId, tokenId }) => publicClient.readContract({
      ...target(contract), functionName: 'tokenTier', args: [packUint(dropId, 'dropId'), packUint(tokenId, 'tokenId', 0n)],
    }),
    duration: async ({ contract }) => publicClient.readContract({ ...target(contract), functionName: 'duration' }),
    offerDuration: async ({ contract }) => publicClient.readContract({ ...target(contract), functionName: 'offerDuration' }),
    getDrop: async ({ contract, dropId }) => publicClient.readContract({
      ...target(contract), functionName: 'getDrop', args: [packUint(dropId, 'dropId')],
    }),
    getReservation: async ({ contract, reservationId }) => publicClient.readContract({
      ...target(contract), functionName: 'getReservation', args: [packUint(reservationId, 'reservationId')],
    }),
    getOpening: async ({ contract, openingId }) => publicClient.readContract({
      ...target(contract), functionName: 'getOpening', args: [packUint(openingId, 'openingId')],
    }),
    currentPrice: async ({ contract, dropId }) => publicClient.readContract({
      ...target(contract), functionName: 'currentPrice', args: [packUint(dropId, 'dropId')],
    }),
    credits: async ({ contract, account }) => publicClient.readContract({
      ...target(contract), functionName: 'credits', args: [packAddress(account)],
    }),
    unopened: async ({ contract, dropId, account }) => publicClient.readContract({
      ...target(contract), functionName: 'unopened', args: [packUint(dropId, 'dropId'), packAddress(account)],
    }),
    tierIds: async ({ contract, dropId, tier }) => publicClient.readContract({
      ...target(contract), functionName: 'tierIds', args: [packUint(dropId, 'dropId'), packUint(tier, 'tier', 0n, 3n)],
    }),
    copies: async ({ contract, dropId, tokenId }) => publicClient.readContract({
      ...target(contract), functionName: 'copies', args: [packUint(dropId, 'dropId'), packUint(tokenId, 'tokenId', 0n)],
    }),
    returned: async ({ contract, dropId, tokenId }) => publicClient.readContract({
      ...target(contract), functionName: 'returned', args: [packUint(dropId, 'dropId'), packUint(tokenId, 'tokenId', 0n)],
    }),
    remaining: async ({ contract, dropId }) => publicClient.readContract({
      ...target(contract), functionName: 'remaining', args: [packUint(dropId, 'dropId')],
    }),
    reserveBalance: async ({ contract, dropId }) => publicClient.readContract({
      ...target(contract), functionName: 'reserveBalance', args: [packUint(dropId, 'dropId')],
    }),
    head: async ({ contract, dropId }) => publicClient.readContract({
      ...target(contract), functionName: 'head', args: [packUint(dropId, 'dropId')],
    }),
    expired: async ({ contract, openingId }) => publicClient.readContract({
      ...target(contract), functionName: 'expired', args: [packUint(openingId, 'openingId')],
    }),
    createDrop: async params => write(params.contract, { functionName: 'createDrop', args: planPackCreation(params) }, 'DropCreated'),
    reserve: async params => write(params.contract, { functionName: 'reserve', ...planPackReservation(params) }, 'Reserved'),
    settle: async ({ contract, dropId }) => write(contract, { functionName: 'settle', args: [packUint(dropId, 'dropId')] }, 'Settled'),
    claim: async ({ contract, reservationId }) => write(contract, { functionName: 'claim', args: [packUint(reservationId, 'reservationId')] }, 'Claimed'),
    openPack: async ({ contract, dropId }) => write(contract, { functionName: 'openPack', args: [packUint(dropId, 'dropId')] }, 'OpenRequested'),
    reveal: async ({ contract, openingId }) => write(contract, { functionName: 'reveal', args: [packUint(openingId, 'openingId')] }, 'Revealed', 'DrawRescheduled'),
    expire: async ({ contract, openingId }) => write(contract, { functionName: 'expire', args: [packUint(openingId, 'openingId')] }, 'OfferExpired'),
    keep: async ({ contract, openingId }) => write(contract, { functionName: 'keep', args: [packUint(openingId, 'openingId')] }, 'Kept'),
    sellBack: async ({ contract, openingId }) => write(contract, { functionName: 'sellBack', args: [packUint(openingId, 'openingId')] }, 'SoldBack'),
    withdraw: async ({ contract }) => write(contract, { functionName: 'withdraw', args: [] }, 'Withdrawn'),
    reclaimUnsold: async ({ contract, dropId }) => write(contract, { functionName: 'reclaimUnsold', args: [packUint(dropId, 'dropId')] }, 'UnsoldReclaimed'),
    releaseReturned: async ({ contract, dropId, tokenId, quantity, recipient }) => write(contract, {
      functionName: 'releaseReturned',
      args: [packUint(dropId, 'dropId'), packUint(tokenId, 'tokenId', 0n), packUint(quantity, 'quantity'), packAddress(recipient)],
    }, 'ReturnedReleased'),
  };
}

export function createRepacksNamespace(config: RareClientConfig): RepacksNamespace {
  const { publicClient } = config;
  const { target, write } = createPackContract(config, repacksAbi);
  return {
    packs: async ({ contract }) => publicClient.readContract({ ...target(contract), functionName: 'packs' }),
    listingAt: async ({ contract, poolId, slot }) => publicClient.readContract({
      ...target(contract), functionName: 'listingAt', args: [packUint(poolId, 'poolId', 0n), packUint(slot, 'slot', 0n)],
    }),
    getListing: async ({ contract, listingId }) => publicClient.readContract({
      ...target(contract), functionName: 'getListing', args: [packUint(listingId, 'listingId')],
    }),
    getOpening: async ({ contract, openingId }) => publicClient.readContract({
      ...target(contract), functionName: 'getOpening', args: [packUint(openingId, 'openingId')],
    }),
    collateral: async ({ contract, dropId, tokenId }) => publicClient.readContract({
      ...target(contract), functionName: 'collateral', args: [packUint(dropId, 'dropId'), packUint(tokenId, 'tokenId', 0n)],
    }),
    poolId: async ({ contract, dropId, global }) => publicClient.readContract({
      ...target(contract), functionName: 'poolId', args: [packUint(dropId, 'dropId'), packFlag(global, 'global')],
    }),
    price: async ({ contract, poolId }) => publicClient.readContract({
      ...target(contract), functionName: 'price', args: [packUint(poolId, 'poolId', 0n)],
    }),
    stock: async ({ contract, poolId }) => publicClient.readContract({
      ...target(contract), functionName: 'stock', args: [packUint(poolId, 'poolId', 0n)],
    }),
    pending: async ({ contract, poolId }) => publicClient.readContract({
      ...target(contract), functionName: 'pending', args: [packUint(poolId, 'poolId', 0n)],
    }),
    credits: async ({ contract, account }) => publicClient.readContract({
      ...target(contract), functionName: 'credits', args: [packAddress(account)],
    }),
    list: async ({ contract, dropId, tokenId, global, collateral }) => write(contract, {
      functionName: 'list', args: [packUint(dropId, 'dropId'), packUint(tokenId, 'tokenId', 0n), packFlag(global, 'global')],
      value: packUint(collateral, 'collateral', 0n),
    }, 'Listed'),
    delist: async ({ contract, listingId }) => write(contract, {
      functionName: 'delist', args: [packUint(listingId, 'listingId')],
    }, 'Delisted'),
    buyFor: async ({ contract, poolId, price, collector }) => write(contract, {
      functionName: 'buyFor', args: [packUint(poolId, 'poolId', 0n), packAddress(collector)], value: packUint(price, 'price'),
    }, 'Purchased'),
    buy: async ({ contract, poolId, price }) => write(contract, {
      functionName: 'buy', args: [packUint(poolId, 'poolId', 0n)], value: packUint(price, 'price'),
    }, 'Purchased'),
    reveal: async ({ contract, openingId }) => write(contract, { functionName: 'reveal', args: [packUint(openingId, 'openingId')] }, 'Revealed', 'DrawRescheduled'),
    expire: async ({ contract, openingId }) => write(contract, { functionName: 'expire', args: [packUint(openingId, 'openingId')] }, 'OfferExpired'),
    keep: async ({ contract, openingId }) => write(contract, { functionName: 'keep', args: [packUint(openingId, 'openingId')] }, 'Kept'),
    sellBack: async ({ contract, openingId }) => write(contract, { functionName: 'sellBack', args: [packUint(openingId, 'openingId')] }, 'SoldBack'),
    withdraw: async ({ contract }) => write(contract, { functionName: 'withdraw', args: [] }, 'Withdrawn'),
  };
}
