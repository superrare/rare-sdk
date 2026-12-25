import type { Address, Hex, ContractEventArgsFromTopics, ContractEventName, ContractFunctionName, ContractFunctionReturnType } from 'viem';
import type { packsAbi } from '../../contracts/abis/packs.js';
import type { TransactionResult } from './common.js';

export type PackContractParams = { contract: Address };
export type PackDropParams = PackContractParams & { dropId: bigint };
export type PackOpeningParams = PackContractParams & { openingId: bigint };
export type PackReservationParams = PackContractParams & { reservationId: bigint };

export type PackPlanParams = {
  tierCounts: readonly number[];
  floorPriceRare: string;
  reserved?: number;
  clearingPriceRare?: string;
  depositedRare?: string;
};

export type PackPlan = {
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

export type PackQuoteParams = PackContractParams & {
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

export type PackOrder = {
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

export type PackQuote = PackContractParams & {
  chainId: 11155111;
  order: PackOrder;
  blockNumber: string;
  unitPriceRare: string;
  expectedOut: string;
  change: string;
  priceImpactBps: number;
  windowSeconds: number;
  refundTerms: string;
  odds: { dropId: string; tier: number; copies: string; total: string; original: string; offer: string }[];
};

export type PackPlanningNamespace = {
  plan: (params: PackPlanParams) => PackPlan;
  planViaApi: (params: PackPlanParams) => Promise<PackPlan>;
  quote: (params: PackQuoteParams) => Promise<PackQuote>;
  parseQuote: (params: PackContractParams & { quote: unknown }) => PackQuote;
};

export type PackCreateDropParams = PackContractParams & {
  name: string;
  symbol: string;
  uris: readonly (readonly string[])[];
  floorPrice: bigint;
  startsAt: bigint;
};

export type PackPurchaseParams = PackContractParams & { order: PackOrder };
export type PackApproval = {
  token: Address;
  spender: Address;
  allowance: bigint;
} & Partial<TransactionResult>;

type Account = PackContractParams & { account: Address };
type Funds = PackContractParams & { amount: bigint };
type Batch = PackOpeningParams & { quantity: bigint };
type View<P, N extends ContractFunctionName<typeof packsAbi, 'view'>> =
  (params: P) => Promise<ContractFunctionReturnType<typeof packsAbi, 'view', N>>;
type Write<P, E extends ContractEventName<typeof packsAbi>> =
  (params: P) => Promise<TransactionResult & ContractEventArgsFromTopics<typeof packsAbi, E>>;
type BatchWrite<E extends 'Revealed' | 'SoldBack'> =
  (params: Batch) => Promise<TransactionResult & { events: ContractEventArgsFromTopics<typeof packsAbi, E>[] }>;

export type PacksNamespace = PackPlanningNamespace & {
  getDrop: View<PackDropParams, 'getDrop'>;
  getReservation: View<PackReservationParams, 'getReservation'>;
  waitForReveal: View<PackOpeningParams & { timeoutMs?: number; signal?: AbortSignal }, 'getOpening'>;
  available: View<PackDropParams, 'available'>;
  repackCount: View<PackContractParams, 'repackCount'>;
  waveBlock: View<PackContractParams, 'waveBlock'>;
  nextPending: View<PackOpeningParams, 'nextPending'>;
  getOpening: View<PackOpeningParams, 'getOpening'>;
  works: View<PackDropParams, 'works'>;
  repackQuote: View<PackDropParams, 'quote'>;
  currentPrice: View<PackDropParams, 'currentPrice'>;
  orderDigest: View<PackPurchaseParams, 'orderDigest'>;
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
  createDrop: Write<PackCreateDropParams, 'DropCreated'>;
  approve: (params: PackPurchaseParams) => Promise<PackApproval>;
  approveFunds: (params: Funds) => Promise<PackApproval>;
  fund: Write<Funds, 'Funded'>;
  buy: Write<PackPurchaseParams, 'Purchased'>;
  relay: Write<PackPurchaseParams, 'Purchased'>;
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
