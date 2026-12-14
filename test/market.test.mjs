import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import ganache from 'ganache';
import { BrowserProvider, ContractFactory, Wallet, parseEther } from 'ethers';
import { economyState } from '../src/economy.mjs';
import { marketFeeBps } from '../src/market.mjs';
import { createMarket } from '../server/market.mjs';
import { installMulticall } from './multicall.mjs';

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

  // 게임 컨트랙트 대신 테스트가 라운드를 바꾼다.
  let round = 'game:1';
  const lifetime = 3600;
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
    await installMulticall(rpc);
    const address = await market.getAddress();
    process.env.EARTHFALL_MARKET = address;
    service = createMarket({
      db,
      provider,
      issuer,
      readState,
      save,
      transaction,
      rounds: { refresh: async () => {}, tag: () => round },
      saleDeadline: async (head) => head.timestamp + lifetime,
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
    await rpc.request({ method: 'evm_increaseTime', params: [lifetime + 1] });
    await rpc.request({ method: 'evm_mine', params: [] });
    await service.sync();
    assert.equal(readState(seller.address).items[0], 1);
    assert.equal(service.board().active.length, 0);

    // 매물이 많아도 정산 조회는 늘지 않고, 묶음 안의 판매와 취소가 각각 맞는 매물에 반영된다.
    const many = readState(seller.address);
    many.items[0] = 30;
    save(seller.address, many);
    const ids = [];
    for (let i = 0; i < 30; i++)
      ids.push((await service.list(seller.address, { ...input, requestId: crypto.randomUUID() })).id);
    const offers = service.board().active;
    const bought = offers.find(({ id }) => id === ids[7]);
    const dropped = offers.find(({ id }) => id === ids[19]);
    await (await market.connect(second).buy(bought, bought.signature, { value: price })).wait();
    await (await market.cancel(dropped, dropped.signature)).wait();
    const before = readState(second.address).items[0];
    let reads = 0;
    const call = provider.call.bind(provider);
    provider.call = (...args) => (reads++, call(...args));
    await service.sync();
    assert.equal(reads, 2);
    assert.equal(readState(second.address).items[0], before + 1);
    assert.equal(readState(seller.address).items[0], 1);
    const left = service.board().active.map(({ id }) => id);
    assert.equal(left.length, 28);
    assert.ok(!left.includes(ids[7]) && !left.includes(ids[19]));

    // 라운드가 끝나면 남은 매물은 사라진다. 그 뒤에 팔리거나 만료되어도 미사일을 주거나 돌려주지 않는다.
    const late = service.board().active[0];
    const stocks = () => [seller, second].map((wallet) => readState(wallet.address).items[0]);
    const kept = stocks();
    round = 'game:2';
    assert.equal(service.board().active.length, 0);
    await (await market.connect(second).buy(late, late.signature, { value: price })).wait();
    await rpc.request({ method: 'evm_increaseTime', params: [lifetime + 1] });
    await rpc.request({ method: 'evm_mine', params: [] });
    await service.sync();
    assert.deepEqual(stocks(), kept);
    assert.equal(db.prepare("SELECT count(*) AS count FROM market_listing WHERE status = 'active'").get().count, 0);
    assert.equal(service.board().recent.some(({ id }) => id === late.id), true);
  } finally {
    service?.stop();
    delete process.env.EARTHFALL_MARKET;
    db.close();
    await rpc.disconnect();
  }
});
