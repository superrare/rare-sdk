import type { Address, Hex, ContractEventArgsFromTopics, ContractEventName, ContractFunctionName, ContractFunctionReturnType } from 'viem';
import type { packsV2Abi } from '../../contracts/abis/packs-v2.js';
import type { TransactionResult } from './common.js';
import type { PackContractParams, PackDropParams, PackOpeningParams, PackReservationParams } from './packs.js';

export type PackV2PlanParams = {
  tierCounts: readonly number[];
  floorPriceRare: string;
  reserved?: number;
  clearingPriceRare?: string;
  depositedRare?: string;
};

export type PackV2Plan = {
  maxSupply: number;
  sold: number;
  refunded: number;
  tiers: { name: string; editions: number[]; allocated: number[]; buybackRare: string }[];
  clearingPriceRare: string;
  grossRare: string;
  reserveRare: string;
  artistRare: string;
  feeRare: string;
  lockedRare: string;
  freeRare: string;
  refundRare: string;
};

export type PackV2QuoteParams = PackContractParams & {
  payer: Address;
  recipient?: Address;
  /** 0 reserves primary packs, 1 draws a collection repack, 2 draws globally. */
  route: 0 | 1 | 2;
  dropId: string;
  quantity: string;
  input: 'ETH' | 'USDC' | 'RARE';
  /** Exact amount in input token base units, omit to request an estimate. */
  amountIn?: string;
  /** Total deposit cap for all units in RARE base units. */
  maxRare?: string;
  slippageBps?: number;
};

export type PackV2Order = {
  payer: Address;
  recipient: Address;
  route: string;
  dropId: string;
  quantity: string;
  input: Address;
  amountIn: string;
  minOut: string;
  maxRare: string;
  terms: Hex;
  nonce: string;
  deadline: string;
};

export type PackV2Quote = PackContractParams & {
  chainId: 11155111;
  order: PackV2Order;
  blockNumber: string;
  unitPriceRare: string;
  expectedOut: string;
  change: string;
  priceImpactBps: number;
  windowSeconds: number;
  refundTerms: string;
  odds: { dropId: string; tier: number; copies: string; total: string; original: string; offer: string }[];
};

export type PackV2PlanningNamespace = {
  plan: (params: PackV2PlanParams) => PackV2Plan;
  planViaApi: (params: PackV2PlanParams) => Promise<PackV2Plan>;
  quote: (params: PackV2QuoteParams) => Promise<PackV2Quote>;
  parseQuote: (params: PackContractParams & { quote: unknown }) => PackV2Quote;
};

export type PackV2CreateDropParams = PackContractParams & {
  name: string;
  symbol: string;
  uris: readonly (readonly string[])[];
  floorPrice: bigint;
  startsAt: bigint;
};

export type PackV2PurchaseParams = PackContractParams & { order: PackV2Order };
export type PackV2Approval = {
  token: Address;
  spender: Address;
  allowance: bigint;
} & Partial<TransactionResult>;

type Account = PackContractParams & { account: Address };
type Funds = PackContractParams & { amount: bigint };
type Batch = PackOpeningParams & { quantity: bigint };
type View<P, N extends ContractFunctionName<typeof packsV2Abi, 'view'>> =
  (params: P) => Promise<ContractFunctionReturnType<typeof packsV2Abi, 'view', N>>;
type Write<P, E extends ContractEventName<typeof packsV2Abi>> =
  (params: P) => Promise<TransactionResult & ContractEventArgsFromTopics<typeof packsV2Abi, E>>;
type BatchWrite<E extends 'Revealed' | 'SoldBack'> =
  (params: Batch) => Promise<TransactionResult & { events: ContractEventArgsFromTopics<typeof packsV2Abi, E>[] }>;

export type PacksV2Namespace = PackV2PlanningNamespace & {
  getDrop: View<PackDropParams, 'getDrop'>;
  getReservation: View<PackReservationParams, 'getReservation'>;
  getOpening: View<PackOpeningParams, 'getOpening'>;
  works: View<PackDropParams, 'works'>;
  repackQuote: View<PackDropParams, 'quote'>;
  currentPrice: View<PackDropParams, 'currentPrice'>;
  orderDigest: View<PackV2PurchaseParams, 'orderDigest'>;
  nonces: View<Account, 'nonces'>;
  credits: View<Account, 'credits'>;
  unopened: View<PackDropParams & Account, 'unopened'>;
  pendingPrimary: View<PackDropParams, 'pendingPrimary'>;
  pendingRepack: View<PackContractParams, 'pendingRepack'>;
  dropCount: View<PackContractParams, 'dropCount'>;
  duration: View<PackContractParams, 'duration'>;
  offerDuration: View<PackContractParams, 'offerDuration'>;
  cashFloor: View<PackContractParams, 'cashFloor'>;
  freeCash: View<PackContractParams, 'freeCash'>;
  escrow: View<PackContractParams, 'escrow'>;
  refunds: View<PackContractParams, 'refunds'>;
  locked: View<PackContractParams, 'locked'>;
  totalCredits: View<PackContractParams, 'totalCredits'>;
  pendingArtist: View<PackContractParams, 'pendingArtist'>;
  rare: View<PackContractParams, 'rare'>;
  usdc: View<PackContractParams, 'usdc'>;
  adapter: View<PackContractParams, 'adapter'>;
  treasury: View<PackContractParams, 'treasury'>;
  createDrop: Write<PackV2CreateDropParams, 'DropCreated'>;
  approve: (params: PackV2PurchaseParams) => Promise<PackV2Approval>;
  approveFunds: (params: Funds) => Promise<PackV2Approval>;
  fund: Write<Funds, 'Funded'>;
  buy: Write<PackV2PurchaseParams, 'Purchased'>;
  relay: Write<PackV2PurchaseParams, 'Purchased'>;
  settle: Write<PackDropParams, 'Settled'>;
  claim: Write<PackReservationParams, 'Claimed'>;
  openPack: Write<PackDropParams, 'OpenRequested'>;
  openBatch: Write<PackDropParams & { quantity: bigint }, 'OpenRequested'>;
  reveal: Write<PackOpeningParams, 'Revealed'>;
  revealViaApi: Write<PackOpeningParams, 'Revealed'>;
  revealBatch: BatchWrite<'Revealed'>;
  keep: Write<PackOpeningParams, 'Kept'>;
  sellBack: Write<PackOpeningParams, 'SoldBack'>;
  sellBackBatch: BatchWrite<'SoldBack'>;
  expire: Write<PackOpeningParams, 'Expired'>;
  activate: Write<PackDropParams & { tokenId: bigint }, 'Activated'>;
  withdraw: Write<PackContractParams, 'Withdrawn'>;
};
