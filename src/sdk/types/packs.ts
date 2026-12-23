import type { Address, ContractEventArgsFromTopics, ContractEventName, ContractFunctionName, ContractFunctionReturnType } from 'viem';
import type { packsAbi } from '../../contracts/abis/packs.js';
import type { repacksAbi } from '../../contracts/abis/repacks.js';
import type { TransactionResult } from './common.js';

export type PackPlanParams = {
  /** Common, Uncommon, Rare and Super Rare artwork counts, in that order. */
  tierCounts: readonly number[];
  /** Decimal wei, a positive multiple of 100. */
  floorPriceWei: string;
  /** Defaults to a sellout. */
  reserved?: number;
  /** Optional sellout price in wei. Defaults to floor price. */
  clearingPriceWei?: string;
};

export type PackTierPlan = {
  name: string;
  /** Max supplies to mint before creating the drop, in artist order. */
  editions: number[];
  /** Editions used in this sale scenario. */
  allocated: number[];
  buybackWei: string;
};

export type PackPlan = {
  maxSupply: number;
  sold: number;
  refunded: number;
  tiers: PackTierPlan[];
  clearingPriceWei: string;
  grossWei: string;
  reserveWei: string;
  artistWei: string;
  feeWei: string;
};

export type PackPlanningNamespace = {
  /** Preview allocation and proceeds without any network calls. */
  plan: (params: PackPlanParams) => PackPlan;
  /** Request the preview from the Rare API and verify it against the local model. */
  planViaApi: (params: PackPlanParams) => Promise<PackPlan>;
};

export type PackContractParams = { contract: Address };
export type PackDropParams = PackContractParams & { dropId: bigint };
export type PackOpeningParams = PackContractParams & { openingId: bigint };
export type PackReservationParams = PackContractParams & { reservationId: bigint };
export type PackCreateDropParams = PackContractParams & {
  collection: Address;
  ids: readonly (readonly bigint[])[];
  floorPrice: bigint;
  /** Unix seconds or 0n for immediate start. */
  startsAt: bigint;
};
export type PackReserveParams = PackDropParams & { quantity: bigint; maxPrice: bigint };
export type PackReleaseParams = PackDropParams & { tokenId: bigint; quantity: bigint; recipient: Address };
export type PackApprovalParams = PackContractParams & { collection: Address; approved: boolean };
export type PackApprovalResult = PackApprovalParams & Partial<TransactionResult>;

type PackView<Params, Name extends ContractFunctionName<typeof packsAbi, 'view'>> =
  (params: Params) => Promise<ContractFunctionReturnType<typeof packsAbi, 'view', Name>>;
type PackWrite<Params, Event extends ContractEventName<typeof packsAbi>> =
  (params: Params) => Promise<TransactionResult & ContractEventArgsFromTopics<typeof packsAbi, Event>>;

/** Artist-led Packs prototype. Each operation targets an explicit Sepolia contract. */
export type PacksNamespace = PackPlanningNamespace & {
  repackers: PackView<PackContractParams & { artist: Address; repacker: Address }, 'repackers'>;
  setRepacker: (params: PackContractParams & { repacker: Address; approved: boolean }) =>
    Promise<ContractEventArgsFromTopics<typeof packsAbi, 'RepackerSet'> & Partial<TransactionResult>>;
  tokenTier: PackView<PackDropParams & { tokenId: bigint }, 'tokenTier'>;
  expired: PackView<PackOpeningParams, 'expired'>;
  remaining: PackView<PackDropParams, 'remaining'>;
  head: PackView<PackDropParams, 'head'>;
  reserveBalance: PackView<PackDropParams, 'reserveBalance'>;
  copies: PackView<PackDropParams & { tokenId: bigint }, 'copies'>;
  duration: PackView<PackContractParams, 'duration'>;
  offerDuration: PackView<PackContractParams, 'offerDuration'>;
  getDrop: PackView<PackDropParams, 'getDrop'>;
  getOpening: PackView<PackOpeningParams, 'getOpening'>;
  getReservation: PackView<PackReservationParams, 'getReservation'>;
  currentPrice: PackView<PackDropParams, 'currentPrice'>;
  credits: PackView<PackContractParams & { account: Address }, 'credits'>;
  unopened: PackView<PackDropParams & { account: Address }, 'unopened'>;
  returned: PackView<PackDropParams & { tokenId: bigint }, 'returned'>;
  tierIds: PackView<PackDropParams & { tier: bigint }, 'tierIds'>;
  isApproved: (params: PackContractParams & { collection: Address; account: Address }) => Promise<boolean>;
  /** Set or revoke ERC-1155 operator approval across the entire collection. */
  approve: (params: PackApprovalParams) => Promise<PackApprovalResult>;
  createDrop: PackWrite<PackCreateDropParams, 'DropCreated'>;
  /** Deposit quantity * maxPrice wei. */
  reserve: PackWrite<PackReserveParams, 'Reserved'>;
  settle: PackWrite<PackDropParams, 'Settled'>;
  claim: PackWrite<PackReservationParams, 'Claimed'>;
  openPack: PackWrite<PackDropParams, 'OpenRequested'>;
  expire: PackWrite<PackOpeningParams, 'OfferExpired'>;
  reveal: (params: PackOpeningParams) => Promise<TransactionResult & (
    ContractEventArgsFromTopics<typeof packsAbi, 'Revealed'> |
    ContractEventArgsFromTopics<typeof packsAbi, 'DrawRescheduled'>
  )>;
  keep: PackWrite<PackOpeningParams, 'Kept'>;
  sellBack: PackWrite<PackOpeningParams, 'SoldBack'>;
  withdraw: PackWrite<PackContractParams, 'Withdrawn'>;
  reclaimUnsold: PackWrite<PackDropParams, 'UnsoldReclaimed'>;
  releaseReturned: PackWrite<PackReleaseParams, 'ReturnedReleased'>;
};

export type RepackListingParams = PackContractParams & { listingId: bigint };
export type RepackPoolParams = PackContractParams & { poolId: bigint };
export type RepackListParams = PackDropParams & { tokenId: bigint; global: boolean; collateral: bigint };
export type RepackBuyParams = RepackPoolParams & { price: bigint };

type RepackView<Params, Name extends ContractFunctionName<typeof repacksAbi, 'view'>> =
  (params: Params) => Promise<ContractFunctionReturnType<typeof repacksAbi, 'view', Name>>;
type RepackWrite<Params, Event extends ContractEventName<typeof repacksAbi>> =
  (params: Params) => Promise<TransactionResult & ContractEventArgsFromTopics<typeof repacksAbi, Event>>;

/** Direct Sepolia RePacks purchases and listings of editions sold back to the vault. */
export type RepacksNamespace = {
  packs: RepackView<PackContractParams, 'packs'>;
  listingAt: RepackView<RepackPoolParams & { slot: bigint }, 'listingAt'>;
  getListing: RepackView<RepackListingParams, 'getListing'>;
  getOpening: RepackView<PackOpeningParams, 'getOpening'>;
  collateral: RepackView<PackDropParams & { tokenId: bigint }, 'collateral'>;
  poolId: RepackView<PackDropParams & { global: boolean }, 'poolId'>;
  price: RepackView<RepackPoolParams, 'price'>;
  stock: RepackView<RepackPoolParams, 'stock'>;
  pending: RepackView<RepackPoolParams, 'pending'>;
  credits: RepackView<PackContractParams & { account: Address }, 'credits'>;
  list: RepackWrite<RepackListParams, 'Listed'>;
  delist: RepackWrite<RepackListingParams, 'Delisted'>;
  buyFor: RepackWrite<RepackBuyParams & { collector: Address }, 'Purchased'>;
  buy: RepackWrite<RepackBuyParams, 'Purchased'>;
  reveal: (params: PackOpeningParams) => Promise<TransactionResult & (
    ContractEventArgsFromTopics<typeof repacksAbi, 'Revealed'> |
    ContractEventArgsFromTopics<typeof repacksAbi, 'DrawRescheduled'>
  )>;
  expire: RepackWrite<PackOpeningParams, 'OfferExpired'>;
  keep: RepackWrite<PackOpeningParams, 'Kept'>;
  sellBack: RepackWrite<PackOpeningParams, 'SoldBack'>;
  withdraw: RepackWrite<PackContractParams, 'Withdrawn'>;
};
