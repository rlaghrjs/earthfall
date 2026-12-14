import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ganache from 'ganache';
import {
  BrowserProvider,
  ContractFactory,
  Transaction,
  Wallet,
  parseEther,
} from 'ethers';
import { createKeeper } from '../server/keeper.mjs';
import { economyState } from '../src/economy.mjs';
import { installMulticall } from './multicall.mjs';

const chainId = 11155111;
const artifact = (name) =>
  JSON.parse(
    readFileSync(new URL(`../src/generated/${name}.json`, import.meta.url)),
  );
const game = artifact('EarthfallV4');
const market = artifact('EarthfallMarket');

function localChain() {
  const wallets = Array.from({ length: 4 }, () => Wallet.createRandom());
  const rpc = ganache.provider({
    chain: { chainId },
    logging: { quiet: true },
    wallet: {
      accounts: wallets.map(({ privateKey }) => ({
        secretKey: privateKey,
        balance: '0x56BC75E2D63100000',
      })),
    },
  });
  const provider = new BrowserProvider(rpc, undefined, { cacheTimeout: -1 });
  provider.pollingInterval = 25;
  const pass = async (seconds) => {
    await rpc.request({ method: 'evm_increaseTime', params: [seconds] });
    await rpc.request({ method: 'evm_mine', params: [] });
  };
  return { wallets, rpc, provider, pass };
}

test('keeper replaces a stuck transition with a higher fee instead of waiting forever', async () => {
  const { wallets, rpc, provider, pass } = localChain();
  try {
    const contract = await new ContractFactory(
      game.abi,
      game.bytecode,
      await provider.getSigner(0),
    ).deploy(43200, 10000, wallets[0].address, 120, 0);
    await contract.waitForDeployment();
    const wallet = wallets[1].connect(provider);
    const sent = [];
    const broadcast = provider.broadcastTransaction.bind(provider);
    provider.broadcastTransaction = (raw) => {
      sent.push(Transaction.from(raw));
      return broadcast(raw);
    };
    const advance = createKeeper({
      contract,
      wallet,
      provider,
      chainId,
      timeoutMs: 300,
    });
    await advance();
    assert.equal(sent.length, 0);

    // 참가자가 없으면 휴식이 끝나도 거래를 보내지 않는다.
    await pass(301);
    await advance();
    assert.equal(sent.length, 0);
    await (await contract.join(1, { value: parseEther('0.001') })).wait();
    await advance();
    assert.equal(sent.length, 0);

    await pass(301);
    await rpc.request({ method: 'miner_stop', params: [] });
    await advance();
    await advance();
    // ganache는 같은 nonce의 거래를 모두 처리하므로 결과 대신 보낸 거래를 확인한다.
    assert.deepEqual(sent.map(({ nonce }) => nonce), [0, 0]);
    for (const fee of ['maxFeePerGas', 'maxPriorityFeePerGas'])
      assert.ok(sent[1][fee] * 10n >= sent[0][fee] * 11n);
    await rpc.request({ method: 'miner_start', params: [1] });
    await rpc.request({ method: 'evm_mine', params: [] });
    for (let i = 0; i < 100 && (await contract.contests(1)).phase !== 1n; i++)
      await sleep(50);
    assert.equal((await contract.contests(1)).phase, 1n);

    // 막혔던 거래가 처리된 뒤에는 다음 전환도 정상으로 보낸다.
    await pass(43201);
    for (let i = 0; i < 5 && (await contract.currentSeason()) !== 2n; i++)
      await advance();
    assert.equal(await contract.currentSeason(), 2n);
  } finally {
    await rpc.disconnect();
  }
});

test('API limits RPC use, isolates logins, and reissues a canceled shot without duplicating it', async () => {
  const { wallets, rpc, provider, pass } = localChain();
  const issuer = Wallet.createRandom();
  const folder = mkdtempSync(join(tmpdir(), 'earthfall-test-'));
  let rpcCalls = 0;
  const gateway = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    const requests = Array.isArray(body) ? body : [body];
    rpcCalls += requests.length;
    const replies = await Promise.all(
      requests.map(async ({ id, method, params = [] }) => {
        try {
          return { jsonrpc: '2.0', id, result: await rpc.request({ method, params }) };
        } catch (error) {
          return { jsonrpc: '2.0', id, error: { code: -32000, message: error.message, data: error.data } };
        }
      }),
    );
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(Array.isArray(body) ? replies : replies[0]));
  });
  await new Promise((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  const spare = createServer();
  await new Promise((resolve) => spare.listen(0, '127.0.0.1', resolve));
  const port = spare.address().port;
  await new Promise((resolve) => spare.close(resolve));
  let api;
  let db;
  try {
    const deployer = await provider.getSigner(0);
    const contract = await new ContractFactory(game.abi, game.bytecode, deployer)
      .deploy(43200, 10000, issuer.address, 300, 0);
    await contract.waitForDeployment();
    const shop = await new ContractFactory(market.abi, market.bytecode, deployer)
      .deploy(issuer.address, issuer.address);
    await shop.waitForDeployment();
    await installMulticall(rpc);
    const address = await contract.getAddress();
    const file = join(folder, 'test.db');

    // 이전 버전 DB를 먼저 만들어 이전과 정리를 함께 확인한다.
    db = new DatabaseSync(file);
    db.exec(`CREATE TABLE action_receipt (
      wallet TEXT NOT NULL, action TEXT NOT NULL, id TEXT NOT NULL, reward TEXT,
      PRIMARY KEY(wallet, action, id)
    )`);
    db.prepare('INSERT INTO action_receipt VALUES (?, ?, ?, ?)').run('w', '/api/economy/mine', 'old', null);
    const start = async () => {
      api = spawn(
        process.execPath,
        [fileURLToPath(new URL('../server/index.mjs', import.meta.url))],
        {
          cwd: folder,
          stdio: ['ignore', 'pipe', 'inherit'],
          env: {
            SystemRoot: process.env.SystemRoot,
            PATH: process.env.PATH,
            SEPOLIA_RPC_URL: 'http://127.0.0.1:' + gateway.address().port,
            EARTHFALL_SIGNER_KEY: issuer.privateKey,
            EARTHFALL_CONTRACT: address,
            EARTHFALL_MARKET: await shop.getAddress(),
            EARTHFALL_DB: file,
            EARTHFALL_API_PORT: String(port),
          },
        },
      );
      await new Promise((resolve, reject) => {
        api.stdout.once('data', resolve);
        api.once('exit', () => reject(new Error('API exited')));
      });
    };
    const stop = async () => {
      api.removeAllListeners('exit');
      const closed = new Promise((resolve) => api.once('exit', resolve));
      api.kill();
      await closed;
    };
    await start();
    db.exec('PRAGMA busy_timeout = 5000');
    const call = async (path, body, token) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/economy/${path}`, {
        method: body ? 'POST' : 'GET',
        headers: {
          origin: 'http://localhost:5174',
          ...(token ? { authorization: 'Bearer ' + token } : {}),
        },
        body: body && JSON.stringify(body),
      });
      return { status: response.status, ...(await response.json()) };
    };
    const login = async (wallet) => {
      const { message } = await call('challenge', { wallet: wallet.address });
      return {
        wallet: wallet.address,
        message,
        signature: await wallet.signMessage(message),
      };
    };
    const give = (wallet, item, count, round = 1) => {
      const state = { ...economyState(), round: address + ':' + round };
      state.items[item] = count;
      db.prepare('INSERT OR REPLACE INTO inventory VALUES (?, ?, 0)')
        .run(wallet.address, JSON.stringify(state));
    };

    // 다른 사람이 같은 주소로 요청해도 먼저 받은 문구로 로그인할 수 있고, 문구는 한 번만 쓸 수 있다.
    const player = wallets[1];
    const credentials = await login(player);
    await call('challenge', { wallet: player.address });
    const { token } = await call('login', credentials);
    assert.match(token, /^[a-f0-9]{64}$/);
    assert.equal((await call('login', credentials)).status, 401);
    const other = await login(wallets[2]);
    assert.equal((await call('login', { ...other, wallet: player.address })).status, 401);
    assert.equal(
      (await call('login', { ...other, message: other.message.replace(/\d$/, (d) => (Number(d) + 1) % 10) })).status,
      401,
    );

    // 게임 규칙 오류는 이유를 알려준다.
    const craft = await call('craft', { id: randomUUID(), item: 11 }, token);
    assert.equal(craft.status, 400);
    assert.match(craft.error, /광물이 부족/);

    // 재고가 없으면 RPC를 쓰지 않고, 재고와 관계없는 조회도 횟수가 제한된다.
    rpcCalls = 0;
    for (let i = 0; i < 100; i++)
      assert.equal((await call('market/list', { item: 0, price: '1', requestId: randomUUID() }, token)).status, 409);
    const limited = await Promise.all(
      Array.from({ length: 100 }, () => call('defense-fragment', { round: 1, contract: address }, token)),
    );
    assert.ok(limited.filter(({ status }) => status === 429).length >= 85);
    assert.ok(rpcCalls < 80, 'RPC calls: ' + rpcCalls);

    await (await contract.connect(await provider.getSigner(1)).join(1, { value: parseEther('0.001') })).wait();
    await pass(301);
    await (await contract.advance(1)).wait();
    // 수량은 1~10개이고 보유량을 넘을 수 없다.
    give(player, 5, 2);
    for (const quantity of [0, 11, 1.5, undefined])
      assert.equal((await call('approval', { contract: address, item: 5, quantity, latitude: 1, longitude: 2, season: 1 }, token)).status, 400);
    assert.equal((await call('approval', { contract: address, item: 5, quantity: 3, latitude: 1, longitude: 2, season: 1 }, token)).status, 409);
    give(player, 5, 1);
    const shot = { contract: address, item: 5, quantity: 1, latitude: 1, longitude: 2, season: 1 };
    const first = await call('approval', shot, token);
    assert.equal(first.status, 200);
    assert.equal(first.state.items[5], 0);
    await sleep(1100);
    assert.equal((await call('approval', shot, token)).status, 409);
    const changed = { ...shot, latitude: 3, retry: first.approval.id };
    assert.equal((await call('approval', { ...changed, item: 0 }, token)).status, 410);
    assert.equal((await call('approval', { ...changed, quantity: 2 }, token)).status, 410);
    // 동시에 여러 번 다시 요청해도 한 번만 발급된다.
    const retries = await Promise.all(Array.from({ length: 5 }, () => call('approval', changed, token)));
    const reissued = retries.filter(({ status }) => status === 200);
    assert.equal(reissued.length, 1);
    const second = reissued[0];
    assert.equal(second.approval.id, first.approval.id);
    assert.ok(second.approval.deadline >= first.approval.deadline);
    assert.equal(second.state.items[5], 0);
    assert.equal(second.pending, 1);

    // 두 서명을 모두 가지고 있어도 체인에서는 한 번만 발사된다.
    const fire = ({ approval: a, signature }) =>
      contract.connect(player.connect(provider))
        .dropApproved(a, signature);
    await (await fire(second)).wait();
    await assert.rejects(fire(first));
    assert.equal(await contract.shots(1, player.address), 1n);
    await sleep(1100);
    assert.equal((await call('approval', changed, token)).status, 410);
    await sleep(5000);
    const settled = await call('state', undefined, token);
    assert.equal(settled.pending, 0);
    assert.equal(settled.state.items[5], 0);

    // 채굴 기록만 하루 뒤 지우고 파편 수령 기록은 남긴다. 이전 DB의 기록도 바로 지우지 않는다.
    const ids = () => db.prepare('SELECT id FROM action_receipt ORDER BY id').all().map(({ id }) => id);
    assert.deepEqual(ids(), ['old']);
    db.prepare("INSERT INTO action_receipt VALUES ('w', '/api/economy/defense-fragment', 'kept', 'hematite', 0)").run();
    db.prepare("UPDATE action_receipt SET created = created - 90000 WHERE id = 'old'").run();
    await stop();
    await start();
    assert.deepEqual(ids(), ['kept']);
    assert.equal((await call('state', undefined, token)).status, 200);

    // 현재 라운드 참가자만 채굴할 수 있고, 참가자의 채굴은 클릭마다 RPC를 쓰지 않는다.
    const mine = (session) => call('mine', { id: randomUUID(), mine: 0, rock: 0 }, session);
    const outsider = (await call('login', await login(wallets[2]))).token;
    const refused = await mine(outsider);
    assert.equal(refused.status, 409);
    assert.match(refused.error, /참가한 지갑만/);
    const before = rpcCalls;
    for (let hit = 1; hit <= 10; hit++) {
      await sleep(110);
      const reply = await mine(token);
      assert.equal(reply.status, 200);
      assert.equal(reply.state.rocks[0][0], hit % 10);
      assert.equal(!!reply.reward, hit === 10);
    }
    assert.ok(rpcCalls - before <= 4, 'mining RPC calls: ' + (rpcCalls - before));

    // 매물은 라운드 종료 20분 전까지만 유효하다.
    give(player, 5, 6);
    const sale = await call('market/list', { item: 5, price: '1', requestId: randomUUID() }, token);
    assert.equal(sale.status, 200);
    const season = await contract.seasons(1);
    const offer = (await call('market')).active[0];
    assert.equal(offer.deadline, Number(season.startedAt) + 43200 - 1200);
    // 여러 개를 예약하고 취소하면 같은 수량으로만 되살릴 수 있고, 기한이 지나면 모두 돌아온다.
    const several = await call('approval', { ...shot, quantity: 4 }, token);
    assert.equal(several.status, 200);
    assert.equal(several.state.items[5], 1);
    assert.equal(several.pending, 4);
    await pass(301);
    for (let i = 0; i < 70; i++) await rpc.request({ method: 'evm_mine', params: [] });
    await sleep(5100);
    const returned = await call('state', undefined, token);
    assert.equal(returned.pending, 0);
    assert.equal(returned.state.items[5], 5);
    const canceled = await call('approval', shot, token);
    assert.equal(canceled.status, 200);
    assert.equal(canceled.state.items[5], 4);

    // 라운드가 넘어가면 다시 참가해야 하고, 새로 참가한 지갑은 바로 채굴할 수 있다.
    await pass(43201);
    await (await contract.advance(1)).wait();
    await sleep(5100);
    assert.equal((await mine(token)).status, 409);
    await (await contract.connect(await provider.getSigner(2)).join(2, { value: parseEther('0.001') })).wait();
    assert.equal((await mine(outsider)).status, 200);

    // 지난 라운드의 미사일, 광물, 바위 진행도, 매물은 모두 초기화된다.
    const cleared = await call('state', undefined, token);
    assert.equal(cleared.pending, 0);
    assert.deepEqual({ ...economyState(), ...cleared.state, round: 0 }, { ...economyState(), round: 0 });
    assert.deepEqual((await call('market')).active, []);

    // 취소한 지난 라운드의 발사를 새 라운드에서 되살릴 수 없고, 만료된 예약도 재고로 돌아오지 않는다.
    await (await contract.connect(await provider.getSigner(1)).join(2, { value: parseEther('0.001') })).wait();
    await pass(301);
    await (await contract.advance(2)).wait();
    const revived = await call('approval', { ...shot, season: 2, retry: canceled.approval.id }, token);
    assert.equal(revived.status, 410);
    await sleep(5100);
    const expired = await call('state', undefined, token);
    assert.equal(db.prepare('SELECT count(*) AS count FROM reservation').get().count, 0);
    assert.deepEqual(expired.state.items, economyState().items);

    // 이번 라운드에서 얻은 재고는 서버를 다시 켜도 유지된다.
    give(player, 5, 2, 2);
    await stop();
    await start();
    assert.equal((await call('state', undefined, token)).state.items[5], 2);
    await stop();
  } finally {
    api?.kill();
    db?.close();
    gateway.closeAllConnections();
    gateway.close();
    await rpc.disconnect();
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
