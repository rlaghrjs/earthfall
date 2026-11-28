import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import ganache from 'ganache';
import { BrowserProvider, ContractFactory, Wallet, parseEther } from 'ethers';
import { economyState } from '../src/economy.mjs';
import { marketFeeBps } from '../src/market.mjs';
import { createMarket } from '../server/market.mjs';

const chainId = 11155111;
const artifact = JSON.parse(
  readFileSync(
    new URL('../src/generated/EarthfallMarket.json', import.meta.url),
  ),
);

test('market settles a listing once and restricts withdrawal to the credited wallet', async () => {
  const rpc = ganache.provider({
    chain: { chainId },
    logging: { quiet: true },
    wallet: { totalAccounts: 5 },
  });
  const provider = new BrowserProvider(rpc, undefined, { cacheTimeout: -1 });
  provider.pollingInterval = 25;
  const db = new DatabaseSync(':memory:');
  db.exec(
    'CREATE TABLE inventory (wallet TEXT PRIMARY KEY, state TEXT NOT NULL)',
  );
  const readState = (wallet) => {
    const row = db
      .prepare('SELECT state FROM inventory WHERE wallet = ?')
      .get(wallet);
    return row ? JSON.parse(row.state) : economyState();
  };
  const save = (wallet, state) =>
    db
      .prepare('INSERT OR REPLACE INTO inventory VALUES (?, ?)')
      .run(wallet, JSON.stringify(state));
  const transaction = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };

  let service;
  try {
    const [seller, first, second, treasury] = await Promise.all(
      [0, 1, 2, 3].map((index) => provider.getSigner(index)),
    );
    const issuer = Wallet.createRandom();
    const market = await new ContractFactory(
      artifact.abi,
      artifact.bytecode,
      seller,
    ).deploy(issuer.address, treasury.address);
    await market.waitForDeployment();
    const address = await market.getAddress();
    process.env.EARTHFALL_MARKET = address;
    service = createMarket({
      db,
      provider,
      issuer,
      readState,
      save,
      transaction,
      requireGame: (condition, message) => assert.ok(condition, message),
    });
    await service.sync();
    const price = parseEther('0.01');
    const stock = economyState();
    stock.items[0] = 2;
    save(seller.address, stock);
    const input = {
      item: 0,
      price: price.toString(),
      requestId: crypto.randomUUID(),
    };
    const listing = await service.list(seller.address, input);
    assert.deepEqual(await service.list(seller.address, input), listing);
    assert.equal(readState(seller.address).items[0], 1);
    const offer = service.board().active.find(({ id }) => id === listing.id);
    assert.ok(offer);
    await assert.rejects(
      market.connect(second).cancel.staticCall(offer, offer.signature),
    );
    await assert.rejects(
      market.buy.staticCall(offer, offer.signature, { value: price }),
    );

    // Queue both purchases before mining so canonical execution order selects the winner.
    await rpc.request({ method: 'miner_stop', params: [] });
    let receipts;
    try {
      const transactions = await Promise.all(
        [first, second].map((buyer) =>
          market
            .connect(buyer)
            .buy(offer, offer.signature, { value: price, gasLimit: 400000 }),
        ),
      );
      await rpc.request({ method: 'evm_mine', params: [] });
      receipts = await Promise.all(
        transactions.map(({ hash }) => provider.getTransactionReceipt(hash)),
      );
    } finally {
      await rpc.request({ method: 'miner_start', params: [1] });
    }
    assert.equal(receipts[0].blockNumber, receipts[1].blockNumber);
    receipts.sort((a, b) => a.index - b.index);
    assert.deepEqual(
      receipts.map(({ status }) => status),
      [1, 0],
    );
    const winner = receipts[0].from;
    const loser = receipts[1].from;
    assert.equal((await market.settlements(offer.id)).buyer, winner);
    assert.equal(await provider.getBalance(address), price);
    const fee = (price * BigInt(marketFeeBps)) / 10000n;
    assert.equal(await market.proceeds(seller.address), price - fee);
    assert.equal(await market.proceeds(treasury.address), fee);
    await assert.rejects(market.connect(second).withdraw.staticCall());

    await service.sync();
    await service.sync();
    assert.equal(readState(winner).items[0], 1);
    assert.equal(readState(loser).items[0], 0);
    assert.equal(service.board().recent[0].buyer, winner);
    await (await market.withdraw()).wait();
    assert.equal(await market.proceeds(seller.address), 0n);
    assert.equal(await provider.getBalance(address), fee);

    const cancelled = await service.list(seller.address, {
      ...input,
      requestId: crypto.randomUUID(),
    });
    const pending = service
      .board()
      .active.find(({ id }) => id === cancelled.id);
    assert.ok(pending);
    await (await market.cancel(pending, pending.signature)).wait();
    await assert.rejects(
      market
        .connect(first)
        .buy.staticCall(pending, pending.signature, { value: price }),
    );
    await service.sync();
    await service.sync();
    assert.equal(readState(seller.address).items[0], 1);

    const expiry = await service.list(seller.address, {
      ...input,
      requestId: crypto.randomUUID(),
    });
    const expiring = service.board().active.find(({ id }) => id === expiry.id);
    assert.ok(expiring);
    await rpc.request({ method: 'evm_increaseTime', params: [7 * 86400 + 1] });
    await rpc.request({ method: 'evm_mine', params: [] });
    await service.sync();
    assert.equal(readState(seller.address).items[0], 1);
    assert.equal(service.board().active.length, 0);
  } finally {
    service?.stop();
    delete process.env.EARTHFALL_MARKET;
    db.close();
    await rpc.disconnect();
  }
});
