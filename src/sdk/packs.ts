import { erc20Abi, hashTypedData, isAddressEqual, parseEventLogs, verifyTypedData, type Abi, type Address, type ContractEventName, type ContractFunctionArgs, type ContractFunctionName, type Hex } from 'viem';
import { sepolia } from 'viem/chains';
import { packsAbi as abi } from '../contracts/abis/packs.js';
import { waitForAllocation } from './packs-wait-shell.js';
import { requireWallet } from './wallet-shell.js';
import { packAddress, packUint, parsePackEvent, buildOrder, planDrop, rare, usdc } from './packs-core.js';
import { nowSeconds, type createPacksApi } from './packs-api.js';
import { waitForSuccessfulTransactionReceipt } from './transaction-receipt.js';
import type { RareClientConfig } from './types/client.js';
import type { PackPurchaseParams, PacksNamespace } from './types/packs.js';

const drop = (id: bigint) => packUint(id, 'dropId');
const pool = (id: bigint) => packUint(id, 'dropId', 0n);
const opening = (id: bigint) => packUint(id, 'openingId');
const reservation = (id: bigint) => packUint(id, 'reservationId');
const batch = (n: bigint) => packUint(n, 'quantity', 1n, 50n);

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

export function createPacksNamespace(config: RareClientConfig, api: ReturnType<typeof createPacksApi>): PacksNamespace {
  const { publicClient: rpc } = config;
  const { target, send, write, wallet } = createPackContract(config, abi);

  async function confirmed(contract: Address, txHash: Hex, operation: string) {
    const receipt = await waitForSuccessfulTransactionReceipt(rpc, { txHash, operation, marketplace: contract });
    return { txHash, receipt };
  }

  async function approve(contract: Address, token: Address, amount: bigint) {
    const vault = target(contract);
    const { account, accountAddress, walletClient } = await wallet();
    const asset = { address: token, abi: erc20Abi };
    const allowance = () => rpc.readContract({ ...asset, functionName: 'allowance', args: [accountAddress, contract] });
    // A purchase cannot simulate before the token allowance exists.
    const [currency, balance, prior] = await Promise.all([
      rpc.readContract({ ...vault, functionName: isAddressEqual(token, rare) ? 'rare' : 'usdc' }),
      rpc.readContract({ ...asset, functionName: 'balanceOf', args: [accountAddress] }), allowance(),
    ]);
    if (!isAddressEqual(currency, token) || balance < amount) throw new Error('Unexpected currency or insufficient token balance.');
    const params = { token, spender: contract };
    if (prior >= amount) return { ...params, allowance: prior };
    const { request, result } = await rpc.simulateContract({
      ...asset, functionName: 'approve', args: [contract, amount], account, chain: sepolia,
    });
    if (!result) throw new Error('Packs token approval rejected.');
    const tx = await confirmed(contract, await walletClient.writeContract(request), 'approve');
    const observed = await allowance();
    if (observed < amount) throw new Error(`Missing allowance of ${token} for ${contract} after ${tx.txHash}.`);
    return { ...params, ...tx, allowance: observed };
  }

  async function preflight({ contract, order }: PackPurchaseParams, direct = false) {
    const vault = target(contract);
    const plan = buildOrder(contract, order, nowSeconds());
    if (!direct && plan.value) throw new Error('Use buy for native ETH. Only ERC20 inputs can be approved or relayed.');
    const { message } = plan.typedData;
    const signer = await wallet();
    if (!isAddressEqual(message.payer, signer.accountAddress)) throw new Error('Packs order payer must be the selected wallet.');
    const [nonce, digest, token] = await Promise.all([
      rpc.readContract({ ...vault, functionName: 'nonces', args: [message.payer] }),
      rpc.readContract({ ...vault, functionName: 'orderDigest', args: [message] }),
      rpc.readContract({ ...vault, functionName: 'rare' }),
    ]);
    if (nonce !== message.nonce || hashTypedData(plan.typedData) !== digest || !isAddressEqual(token, rare)) {
      throw new Error('Packs order nonce, digest or vault currency mismatch.');
    }
    if (isAddressEqual(message.input, usdc) && !isAddressEqual(await rpc.readContract({ ...vault, functionName: 'usdc' }), usdc)) {
      throw new Error('Unexpected USDC deployment.');
    }
    if (message.route === 0n) {
      const args = [message.dropId] as const;
      const [d, price, duration, block] = await Promise.all([
        rpc.readContract({ ...vault, functionName: 'getDrop', args }),
        rpc.readContract({ ...vault, functionName: 'currentPrice', args }),
        rpc.readContract({ ...vault, functionName: 'duration' }),
        rpc.getBlock(),
      ]);
      if (d.terms !== message.terms || d.settled || block.timestamp < d.startsAt || block.timestamp >= d.startsAt + duration ||
          message.quantity + d.reserved > d.maxSupply || message.maxRare < price * message.quantity ||
          message.maxRare > 5n * d.floorPrice * message.quantity) throw new Error('Invalid or stale auction terms.');
    } else {
      const q = await rpc.readContract({ ...vault, functionName: 'quote', args: [message.dropId] });
      if (q.reason || q.terms !== message.terms || q.price !== message.maxRare) throw new Error('Stale or paused repack.');
    }
    return { ...plan, signer, vault };
  }

  async function purchase(params: PackPurchaseParams, relay: boolean) {
    const { contract } = params;
    const { order, typedData, value, signer, vault } = await preflight(params, !relay);
    const { message } = typedData;
    const submit = async () => {
      if (!relay) return send(contract, { functionName: 'buy', args: [message, '0x'], value });
      const { account, walletClient } = signer;
      await rpc.simulateContract({ ...vault, functionName: 'buy', args: [message, '0x'], value, account, chain: sepolia });
      const signature = await walletClient.signTypedData({ ...typedData, account });
      if (!await verifyTypedData({ ...typedData, signature, address: message.payer })) throw new Error('Invalid order signature.');
      return confirmed(contract, await api.relay(order, signature), 'relay');
    };
    const tx = await submit();
    const result = parsePackEvent(abi, contract, tx, ['Purchased']);
    if (!isAddressEqual(result.payer, message.payer) || result.nonce !== message.nonce || result.route !== message.route ||
        result.due !== message.maxRare || result.due + result.change < message.minOut) {
      throw new Error(`Unexpected purchase in ${tx.txHash}.`);
    }
    return result;
  }

  return {
    ...api.planning,
    async quote(params) {
      target(params.contract);
      return api.planning.quote(params);
    },
    async approve(params) {
      const { typedData: { message } } = await preflight(params);
      return approve(params.contract, message.input, message.amountIn);
    },
    approveFunds: ({ contract, amount }) => approve(contract, rare, packUint(amount, 'amount')),
    buy: params => purchase(params, false),
    relay: params => purchase(params, true),
    async revealViaApi({ contract, openingId }) {
      const vault = target(contract);
      const args = [opening(openingId)] as const;
      if (await rpc.getChainId() !== sepolia.id) throw new Error('Packs requires Sepolia.');
      await rpc.simulateContract({ ...vault, functionName: 'reveal', args });
      const tx = await confirmed(contract, await api.reveal(openingId), 'reveal');
      const result = parsePackEvent(abi, contract, tx, ['Revealed']);
      if (result.openingId !== openingId) throw new Error(`Unexpected reveal in ${tx.txHash}.`);
      return result;
    },
    createDrop: params => write(params.contract, { functionName: 'createDrop', args: planDrop(params) }, 'DropCreated'),
    settle: ({ contract, dropId }) => write(contract, { functionName: 'settle', args: [drop(dropId)] }, 'Settled'),
    claim: ({ contract, reservationId }) => write(contract, { functionName: 'claim', args: [reservation(reservationId)] }, 'Claimed'),
    openPack: ({ contract, dropId }) => write(contract, { functionName: 'openPack', args: [drop(dropId)] }, 'OpenRequested'),
    openBatch: ({ contract, dropId, quantity }) => write(contract, {
      functionName: 'openBatch', args: [drop(dropId), batch(quantity)],
    }, 'OpenRequested'),
    reveal: ({ contract, openingId }) => write(contract, { functionName: 'reveal', args: [opening(openingId)] }, 'Revealed'),
    keep: ({ contract, openingId }) => write(contract, { functionName: 'keep', args: [opening(openingId)] }, 'Kept'),
    expire: ({ contract, openingId }) => write(contract, { functionName: 'expire', args: [opening(openingId)] }, 'Expired'),
    sellBack: ({ contract, openingId }) => write(contract, { functionName: 'sellBack', args: [opening(openingId)] }, 'SoldBack'),
    withdraw: ({ contract }) => write(contract, { functionName: 'withdraw', args: [] }, 'Withdrawn'),
    fund: ({ contract, amount }) => write(contract, { functionName: 'fund', args: [packUint(amount, 'amount')] }, 'Funded'),
    activate: ({ contract, dropId, tokenId }) => write(contract, {
      functionName: 'activate', args: [drop(dropId), packUint(tokenId, 'tokenId')],
    }, 'Activated'),
    async revealBatch({ contract, openingId, quantity }) {
      const tx = await send(contract, { functionName: 'revealBatch', args: [opening(openingId), batch(quantity)] });
      const logs = tx.receipt.logs.filter(log => isAddressEqual(log.address, contract));
      const events = parseEventLogs({ abi, logs, eventName: 'Revealed' }).map(log => log.args);
      if (BigInt(events.length) !== quantity || events.some((e, i) => e.openingId !== openingId + BigInt(i))) {
        throw new Error(`Unexpected Revealed events in ${tx.txHash}.`);
      }
      return { ...tx, events };
    },
    async sellBackBatch({ contract, openingId, quantity }) {
      const tx = await send(contract, { functionName: 'sellBackBatch', args: [opening(openingId), batch(quantity)] });
      const logs = tx.receipt.logs.filter(log => isAddressEqual(log.address, contract));
      const events = parseEventLogs({ abi, logs, eventName: 'SoldBack' }).map(log => log.args);
      if (BigInt(events.length) !== quantity || events.some((e, i) => e.openingId !== openingId + BigInt(i))) {
        throw new Error(`Unexpected SoldBack events in ${tx.txHash}.`);
      }
      return { ...tx, events };
    },
    getDrop: ({ contract, dropId }) => rpc.readContract({
      ...target(contract), functionName: 'getDrop', args: [drop(dropId)],
    }),
    getReservation: ({ contract, reservationId }) => rpc.readContract({
      ...target(contract), functionName: 'getReservation', args: [reservation(reservationId)],
    }),
    repackCount: ({ contract }) => rpc.readContract({ ...target(contract), functionName: 'repackCount' }),
    waveBlock: ({ contract }) => rpc.readContract({ ...target(contract), functionName: 'waveBlock' }),
    available: ({ contract, dropId }) => rpc.readContract({
      ...target(contract), functionName: 'available', args: [pool(dropId)],
    }),
    nextPending: ({ contract, openingId }) => rpc.readContract({
      ...target(contract), functionName: 'nextPending', args: [opening(openingId)],
    }),
    async waitForReveal({ contract, openingId, timeoutMs = 180000, signal }) {
      const address = target(contract);
      const id = opening(openingId);
      return waitForAllocation(() => rpc.readContract({
        ...address, functionName: 'getOpening', args: [id],
      }), timeoutMs, signal);
    },
    getOpening: ({ contract, openingId }) => rpc.readContract({
      ...target(contract), functionName: 'getOpening', args: [opening(openingId)],
    }),
    works: ({ contract, dropId }) => rpc.readContract({
      ...target(contract), functionName: 'works', args: [pool(dropId)],
    }),
    repackQuote: ({ contract, dropId }) => rpc.readContract({
      ...target(contract), functionName: 'quote', args: [pool(dropId)],
    }),
    currentPrice: ({ contract, dropId }) => rpc.readContract({
      ...target(contract), functionName: 'currentPrice', args: [drop(dropId)],
    }),
    orderDigest: ({ contract, order }) => rpc.readContract({
      ...target(contract), functionName: 'orderDigest', args: [buildOrder(contract, order, nowSeconds()).typedData.message],
    }),
    nonces: ({ contract, account }) => rpc.readContract({
      ...target(contract), functionName: 'nonces', args: [packAddress(account)],
    }),
    credits: ({ contract, account }) => rpc.readContract({
      ...target(contract), functionName: 'credits', args: [packAddress(account)],
    }),
    unopened: ({ contract, dropId, account }) => rpc.readContract({
      ...target(contract), functionName: 'unopened', args: [drop(dropId), packAddress(account)],
    }),
    pendingPrimary: ({ contract, dropId }) => rpc.readContract({
      ...target(contract), functionName: 'pendingPrimary', args: [drop(dropId)],
    }),
    pendingRepack: ({ contract }) => rpc.readContract({ ...target(contract), functionName: 'pendingRepack' }),
    dropCount: ({ contract }) => rpc.readContract({ ...target(contract), functionName: 'dropCount' }),
    duration: ({ contract }) => rpc.readContract({ ...target(contract), functionName: 'duration' }),
    offerDuration: ({ contract }) => rpc.readContract({ ...target(contract), functionName: 'offerDuration' }),
    cashFloor: ({ contract }) => rpc.readContract({ ...target(contract), functionName: 'cashFloor' }),
    freeCash: ({ contract }) => rpc.readContract({ ...target(contract), functionName: 'freeCash' }),
    escrow: ({ contract }) => rpc.readContract({ ...target(contract), functionName: 'escrow' }),
    refunds: ({ contract }) => rpc.readContract({ ...target(contract), functionName: 'refunds' }),
    locked: ({ contract }) => rpc.readContract({ ...target(contract), functionName: 'locked' }),
    totalCredits: ({ contract }) => rpc.readContract({ ...target(contract), functionName: 'totalCredits' }),
    pendingArtist: ({ contract }) => rpc.readContract({ ...target(contract), functionName: 'pendingArtist' }),
    rare: ({ contract }) => rpc.readContract({ ...target(contract), functionName: 'rare' }),
    usdc: ({ contract }) => rpc.readContract({ ...target(contract), functionName: 'usdc' }),
    adapter: ({ contract }) => rpc.readContract({ ...target(contract), functionName: 'adapter' }),
    treasury: ({ contract }) => rpc.readContract({ ...target(contract), functionName: 'treasury' }),
  };
}
