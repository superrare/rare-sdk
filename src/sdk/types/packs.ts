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
  /** Sole beneficiary of artwork, change, refunds and sellbacks. Defaults to payer. */
  recipient?: Address;
  /** Spend this much available $RARE credit from the payer, only for self-purchases. */
  credit?: string;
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
  maximum: string;
  quoteSignature: Hex;
  terms: Hex;
  nonce: string;
  deadline: string;
  credit: string;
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

export type PackMarketParams = PackContractParams & {
  dropId: string; input?: PackQuoteParams['input']; auction?: boolean; quantity?: string; payer?: Address; credit?: string;
};
export type PackMarket = PackContractParams & Pick<PackQuote, 'unitPriceRare' | 'odds' | 'windowSeconds' | 'priceImpactBps' | 'change'>
  & { revision: string; amountIn: string; minOut: string; quantity: string; credit: string; maxRare: string };
export type PackProgressParams = { openingId: string; payment?: Hex };
export type PackProgress = { openingId: string } & (
  | { state: 'confirming' | 'allocating' | 'settling' }
  | { state: 'confirmed'; commitment: Hex; settlement: Hex; dropId: string; tokenId: string;
      collector: Address; offer: string; price: string; expiresAt: string; status: number }
);
export type PackDropPage = {
  data: { dropId: string; artist: Address; maxSupply: string; startsAt: string; status: 'auction' | 'funded' | 'refunded' }[];
  pagination: { page: number; perPage: number; totalCount: number; totalPages: number };
};
export type PackDropQuery = { page?: number; perPage?: number };
export type PackPlanningNamespace = {
  listDrops: (params?: PackDropQuery) => Promise<PackDropPage>;
  market: (params: PackMarketParams) => Promise<PackMarket>;
  progress: (params: PackContractParams & PackProgressParams) => Promise<PackProgress>;
  plan: (params: PackPlanParams) => PackPlan;
  planViaApi: (params: PackPlanParams) => Promise<PackPlan>;
  quote: (params: PackQuoteParams) => Promise<PackQuote>;
  parseQuote: (params: PackContractParams & { quote: unknown }) => PackQuote;
};

export type PackCreateCollectionParams = PackContractParams & {
  name: string;
  symbol: string;
  uris: readonly (readonly string[])[];
};

export type PackCollection = {
  owner: Address;
  /** 0 Ready, 1 Locked, 2 Sealed. */
  state: number;
  maxSupply: bigint;
  name: string;
  symbol: string;
};

export type PackCreateDropParams = PackContractParams & {
  collection: Address;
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
export type PackDecideParams = PackContractParams & { keepIds: readonly bigint[]; sellIds: readonly bigint[] };
export type PackDecision = TransactionResult & {
  kept: ContractEventArgsFromTopics<typeof packsAbi, 'Kept'>[];
  sold: ContractEventArgsFromTopics<typeof packsAbi, 'SoldBack'>[];
};
type View<P, N extends ContractFunctionName<typeof packsAbi, 'view'>> =
  (params: P) => Promise<ContractFunctionReturnType<typeof packsAbi, 'view', N>>;
type Write<P, E extends ContractEventName<typeof packsAbi>> =
  (params: P) => Promise<TransactionResult & ContractEventArgsFromTopics<typeof packsAbi, E>>;
export type PackClaim = TransactionResult & ContractEventArgsFromTopics<typeof packsAbi, 'Claimed'> & {
  /** First ID in this contiguous range. Zero for a refund-only claim. */
  openingId: bigint;
};

export type PacksNamespace = PackPlanningNamespace & {
  getCollection: (params: { collection: Address }) => Promise<PackCollection>;
  getDrop: View<PackDropParams, 'getDrop'>;
  getReservation: View<PackReservationParams, 'getReservation'>;
  waitForReveal: View<PackOpeningParams & { timeoutMs?: number; signal?: AbortSignal }, 'getOpening'>;
  available: View<PackDropParams, 'available'>;
  operator: View<PackContractParams, 'operator'>;
  openingCount: View<PackContractParams, 'openingCount'>;
  pendingLocal: View<PackDropParams, 'pendingLocal'>;
  repackCount: View<PackContractParams, 'repackCount'>;
  getOpening: View<PackOpeningParams, 'getOpening'>;
  works: View<PackDropParams, 'works'>;
  currentPrice: View<PackDropParams, 'currentPrice'>;
  orderDigest: View<PackPurchaseParams, 'orderDigest'>;
  nonces: View<Account, 'nonces'>;
  credits: View<Account, 'credits'>;
  pendingPrimary: View<PackDropParams, 'pendingPrimary'>;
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
  createCollection: Write<PackCreateCollectionParams, 'CollectionCreated'>;
  createDrop: Write<PackCreateDropParams, 'DropCreated'>;
  approve: (params: PackPurchaseParams) => Promise<PackApproval>;
  approveFunds: (params: Funds) => Promise<PackApproval>;
  fund: Write<Funds, 'Funded'>;
  buy: Write<PackPurchaseParams, 'Purchased'>;
  settle: Write<PackDropParams, 'Settled'>;
  claim: (params: PackReservationParams) => Promise<PackClaim>;
  recoverClaim: (params: PackReservationParams & { txHash: Hex }) => Promise<PackClaim>;
  decide: (params: PackDecideParams) => Promise<PackDecision>;
  expire: Write<PackOpeningParams, 'Expired'>;
  withdraw: Write<PackContractParams, 'Withdrawn'>;
};
