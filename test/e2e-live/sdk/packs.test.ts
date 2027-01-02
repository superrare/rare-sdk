import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { expect, it } from 'vitest';
import {
  concatHex, createPublicClient, createTestClient, createWalletClient, encodePacked,
  http, parseEther, type Abi, type Hex,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { createRareClient, type PackOrder } from '../../../dist/sdk/index.js';
import { packsAbi, resolveCurrency } from '../../../dist/sdk/contracts.js';

const out = process.env.PACKS_CONTRACTS_OUT;

function artifact(file: string, name: string) {
  const path = join(out!, file + '.sol', name + '.json');
  return JSON.parse(readFileSync(path, 'utf8')) as { abi: Abi; bytecode: { object: Hex } };
}

// Disposable local chain. Never point test-only balance or code writes at a supplied RPC.
it.skipIf(!out)('creates, relaunches and claims a gifted collection in resumable ranges', async () => {
  const node = spawn('anvil', ['--host', '127.0.0.1', '--port', '0', '--chain-id', String(sepolia.id), '--hardfork', 'prague']);
  try {
    const rpc = await new Promise<string>((resolve, reject) => {
      node.once('error', reject);
      node.once('exit', () => reject(new Error('Anvil exited during startup')));
      createInterface({ input: node.stdout }).on('line', (line: string) => {
        const port = line.match(/Listening on 127\.0\.0\.1:(\d+)/)?.[1];
        if (port) resolve('http://127.0.0.1:' + port);
      });
    });
    const settings = { chain: sepolia, transport: http(rpc), pollingInterval: 25, cacheTime: 0 };
    const publicClient = createPublicClient(settings);
    const local = createTestClient({ ...settings, mode: 'anvil' });
    const collector = privateKeyToAccount(generatePrivateKey());
    const artist = privateKeyToAccount(generatePrivateKey());
    const operator = privateKeyToAccount(generatePrivateKey());
    for (const account of [collector, artist, operator]) {
      await local.setBalance({ address: account.address, value: parseEther('10') });
    }
    const wallet = createWalletClient({ ...settings, account: artist });
    const seller = createRareClient({ publicClient, walletClient: wallet }).packs;
    const recipient = createRareClient({
      publicClient, walletClient: createWalletClient({ ...settings, account: collector }),
    }).packs;
    const deploy = async (file: string, name: string, args: unknown[]) => {
      const { abi, bytecode } = artifact(file, name);
      const hash = await wallet.deployContract({ abi, bytecode: bytecode.object, args });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      expect(receipt.status).toBe('success');
      return receipt.contractAddress!;
    };
    const input = resolveCurrency('rare', 'sepolia');
    const usdc = resolveCurrency('usdc', 'sepolia');
    const token = await deploy('Packs.t', 'Token', [18]);
    const bytecode = (await publicClient.getCode({ address: token }))!;
    for (const address of [input, usdc]) await local.setCode({ address, bytecode });
    const router = await deploy('Packs.t', 'SwapFixture', []);
    const contract = await deploy('Packs', 'Packs', [input, usdc, router, operator.address, 60n, 3600n, 0n, operator.address]);
    await wallet.writeContract({
      address: input, abi: artifact('Packs.t', 'Token').abi, functionName: 'mint', args: [artist.address, parseEther('10000')],
    });

    const uris = [['c'], ['u'], ['r'], Array.from({ length: 8 }, (_, i) => 's' + i)];
    const { collection, maxSupply } = await seller.createCollection({ contract, name: 'Art', symbol: 'ART', uris });
    expect(maxSupply).toBe(800n);
    const inspect = () => seller.getCollection({ collection });
    expect(await inspect()).toMatchObject({ state: 0, maxSupply, owner: artist.address });
    const floorPrice = parseEther('1');
    const launch = { contract, collection, floorPrice, startsAt: 0n };
    await expect(recipient.createDrop(launch)).rejects.toThrow();
    const reserve = async (quantity: bigint, target = collection, credit = 0n) => {
      const { dropId } = await seller.createDrop({ ...launch, collection: target });
      expect((await seller.getCollection({ collection: target })).state).toBe(1);
      const { terms } = await seller.getDrop({ contract, dropId });
      const total = quantity * floorPrice * 5n;
      const message = {
        payer: artist.address, recipient: credit ? artist.address : collector.address, input, terms, dropId, quantity, route: 0n,
        credit, amountIn: total - credit, minOut: total - credit, maxRare: total, maximum: 0n,
        nonce: await seller.nonces({ contract, account: artist.address }),
        deadline: (await publicClient.getBlock()).timestamp + 120n,
      };
      const at = await publicClient.getBlockNumber() - 1n;
      const hash = await publicClient.readContract({ address: contract, abi: packsAbi, functionName: 'quoteDigest', args: [message, at, 0n] });
      const quoteSignature = concatHex([encodePacked(['uint64','uint64'], [at, 0n]), await operator.sign({ hash })]);
      const order = JSON.parse(JSON.stringify({ ...message, quoteSignature }, (_, v) => typeof v === 'bigint' ? String(v) : v)) as PackOrder;
      const approval = await seller.approve({ contract, order });
      if (credit === total) expect(approval).not.toHaveProperty('txHash');
      const { id } = await seller.buy({ contract, order });
      await local.increaseTime({ seconds: 60 });
      await local.mine({ blocks: 1 });
      await recipient.settle({ contract, dropId });
      return { contract, reservationId: id };
    };

    const failed = await reserve(1n);
    expect((await inspect()).state).toBe(0);
    const partial = await reserve(747n);
    expect((await inspect()).state).toBe(2);
    await expect(seller.createDrop(launch)).rejects.toThrow();
    await expect(seller.claim(failed)).rejects.toThrow();
    expect(await recipient.claim(failed)).toMatchObject({ quantity: 0n, openingId: 0n, refund: floorPrice * 5n });
    await expect(seller.claim(partial)).rejects.toThrow();
    const refund = floorPrice * (747n * 5n - 700n);
    const first = await recipient.claim(partial);
    expect(first).toMatchObject({ quantity: 600n, openingId: 1n, refund });
    expect(await seller.getReservation(partial)).toMatchObject({ claimed: false, requested: 600n });
    expect(await recipient.claim(partial)).toMatchObject({ quantity: 100n, openingId: 601n, refund: 0n });
    expect(await seller.getReservation(partial)).toMatchObject({ claimed: true, requested: 700n });
    expect(await seller.pendingPrimary({ contract, dropId: 2n })).toBe(700n);
    expect(await seller.refunds({ contract })).toBe(0n);
    expect(await seller.credits({ contract, account: artist.address })).toBe(floorPrice * 70n);
    expect(await recipient.credits({ contract, account: collector.address })).toBe(refund + floorPrice * 5n);
    expect(await recipient.recoverClaim({ ...partial, txHash: first.txHash })).toMatchObject({
      quantity: 600n, recipient: collector.address, openingId: 1n, refund,
    });
    const picks = await Promise.all([1n, 2n].map(async id => {
      const { commitment } = await publicClient.readContract({ address: contract, abi: packsAbi, functionName: 'getOpening', args: [id] });
      return { id, commitment, dropId: 2n, tokenId: 1n };
    }));
    const hash = await wallet.writeContract({ account: operator, address: contract, abi: packsAbi, functionName: 'allocate', args: [picks] });
    expect((await publicClient.waitForTransactionReceipt({ hash })).status).toBe('success');
    const decisions = { contract, keepIds: [1n], sellIds: [2n] };
    await expect(seller.decide(decisions)).rejects.toThrow();
    expect(await recipient.decide(decisions)).toMatchObject({
      kept: [{ openingId: 1n }], sold: [{ openingId: 2n, offer: floorPrice * 55n / 100n }],
    });
    await expect(recipient.decide(decisions)).rejects.toThrow();
    await expect(recipient.claim(partial)).rejects.toThrow();

    const next = await seller.createCollection({ contract, name: 'Next', symbol: 'NXT', uris });
    const funded = await reserve(1n, next.collection, floorPrice * 5n);
    expect(await seller.credits({ contract, account: artist.address })).toBe(floorPrice * 65n);
    expect(await seller.claim(funded)).toMatchObject({ quantity: 0n, refund: floorPrice * 5n });
    expect(await seller.credits({ contract, account: artist.address })).toBe(floorPrice * 70n);
  } finally {
    node.kill();
  }
});
