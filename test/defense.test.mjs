import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ganache from 'ganache';
import { BrowserProvider, ContractFactory, Wallet, parseEther } from 'ethers';
import { approvalTypes, recipes } from '../src/economy.mjs';

const artifact = JSON.parse(readFileSync(new URL('../src/generated/EarthfallV4.json', import.meta.url)));
const fee = parseEther('0.001');
const chainId = 11155111;

test('production cadence waits for the first entrant and then gives others five minutes to join', async () => {
  const rpc = ganache.provider({ chain: { chainId }, logging: { quiet: true } });
  const provider = new BrowserProvider(rpc, undefined, { cacheTimeout: -1 });
  try {
    const keeper = await provider.getSigner();
    const other = await provider.getSigner(1);
    const game = await new ContractFactory(artifact.abi, artifact.bytecode, keeper)
      .deploy(43200, 10000, keeper.address, 300, 0);
    await game.waitForDeployment();
    const jump = async (seconds) => {
      await provider.send('evm_increaseTime', [seconds]);
      await provider.send('evm_mine', []);
    };

    const deployment = await game.deploymentTransaction().getBlock();
    assert.equal((await game.contests(1)).recruitmentEnds, BigInt(deployment.timestamp + 300));
    await assert.rejects(game.advance.staticCall(1));
    // 하루가 지나도 참가자가 없으면 시작하지 않고 같은 라운드의 모집을 계속한다.
    await jump(86400);
    await assert.rejects(game.advance.staticCall(1));
    const first = await (await game.join(1, { value: fee })).wait();
    const joinedAt = (await first.getBlock()).timestamp;
    assert.equal((await game.contests(1)).recruitmentEnds, BigInt(joinedAt + 300));
    await assert.rejects(game.advance.staticCall(1));
    await jump(200);
    // 두 번째 참가자는 마감 시각을 바꾸지 않는다.
    await (await game.connect(other).join(1, { value: fee })).wait();
    assert.equal((await game.contests(1)).recruitmentEnds, BigInt(joinedAt + 300));
    await jump(100);
    await assert.rejects(game.connect(await provider.getSigner(2)).join.staticCall(1, { value: fee }));
    const begin = await (await game.advance(1)).wait();
    assert.equal((await game.contests(1)).phase, 1n);
    assert.equal(await game.activeBlock(1), BigInt(begin.blockNumber));
    await assert.rejects(game.connect(await provider.getSigner(2)).join.staticCall(1, { value: fee }));
    await jump(43190);
    await assert.rejects(game.advance.staticCall(1));
    await jump(10);
    const finish = await (await game.advance(1)).wait();
    const finishBlock = await finish.getBlock();
    assert.equal(await game.currentSeason(), 2n);
    assert.equal((await game.contests(2)).recruitmentEnds, BigInt(finishBlock.timestamp + 300));
    // 휴식 안에 참가하면 마감 시각은 그대로이고 정해진 때에 시작한다.
    await (await game.join(2, { value: fee })).wait();
    assert.equal((await game.contests(2)).recruitmentEnds, BigInt(finishBlock.timestamp + 300));
    await jump(300);
    await (await game.advance(2)).wait();
    assert.equal((await game.contests(2)).phase, 1n);
    assert.equal((await game.contests(2)).carriedPrize, fee * 2n);
  } finally {
    await rpc.disconnect();
  }
});

test('defense contest refunds canceled entry, carries failed pools, and pays clamped damage rankings', async () => {
  const rpc = ganache.provider({ chain: { chainId }, logging: { quiet: true }, wallet: { totalAccounts: 6 } });
  const provider = new BrowserProvider(rpc, undefined, { cacheTimeout: -1 });
  try {
    const players = await Promise.all(Array.from({ length: 6 }, (_, i) => provider.getSigner(i)));
    const issuer = Wallet.createRandom();
    const game = await new ContractFactory(artifact.abi, artifact.bytecode, players[0]).deploy(60, 67, issuer.address, 60, 5);
    await game.waitForDeployment();
    const domain = { name: 'EARTHFALL', version: '4', chainId, verifyingContract: await game.getAddress() };
    const jump = async () => {
      await provider.send('evm_increaseTime', [61]);
      await provider.send('evm_mine', []);
    };
    const join = async (round, player) => (await game.connect(player).join(round, { value: fee })).wait();
    const advance = async (round) => (await game.advance(round)).wait();
    const fire = async (round, player, item, quantity = 1) => {
      const latest = await provider.getBlock('latest');
      const data = {
        player: player.address, item, quantity, latitude: 0, longitude: 0, season: round,
        deadline: latest.timestamp + 300, id: '0x' + crypto.randomUUID().replaceAll('-', '').padEnd(64, '0'),
      };
      const signature = await issuer.signTypedData(domain, approvalTypes, data);
      return (await game.connect(player).dropApproved(data, signature)).wait();
    };

    await join(1, players[0]);
    await assert.rejects(join(1, players[0]));
    await jump();
    await advance(1);
    assert.equal(await game.claimable(1, players[0].address), fee);
    await (await game.claim(1)).wait();
    assert.equal(await game.claimable(1, players[0].address), 0n);

    for (const player of players.slice(0, 5)) await join(2, player);
    await jump();
    await advance(2);
    await assert.rejects(fire(2, players[5], 4));
    // 발사 횟수 제한이 없으므로 네 번째 발사도 반영된다.
    for (let shot = 0; shot < 4; shot++) await fire(2, players[0], 0);
    assert.equal(await game.shots(2, players[0].address), 4n);
    assert.equal(await game.scores(2, players[0].address), 40n);
    await jump();
    await assert.rejects(fire(2, players[1], 4));
    await advance(2);
    assert.equal((await game.contests(3)).carriedPrize, fee * 5n);
    assert.equal(await game.claimable(2, players[0].address), 0n);

    for (const player of players.slice(0, 5)) await join(3, player);
    await jump();
    await advance(3);
    await fire(3, players[0], 4);
    await fire(3, players[0], 0);
    await fire(3, players[1], 4);
    await fire(3, players[2], 4);
    assert.equal(await game.currentSeason(), 4n);
    assert.equal(await game.claimable(3, players[0].address), parseEther('0.005'));
    assert.equal(await game.claimable(3, players[1].address), parseEther('0.0025'));
    assert.equal(await game.claimable(3, players[2].address), parseEther('0.0025'));
    assert.equal(await game.claimable(3, players[3].address), 0n);
    await (await game.claim(3)).wait();
    await assert.rejects(game.claim(3));

    for (const player of players.slice(0, 5)) await join(4, player);
    await jump();
    await advance(4);
    for (const player of players.slice(0, 3)) await fire(4, player, 4);
    // 남은 내구도 10보다 큰 19 피해는 10만 반영된다.
    await fire(4, players[3], 4);
    assert.equal(await game.scores(4, players[3].address), 10n);
    assert.equal(await game.claimable(4, players[3].address), 0n);
  } finally {
    await rpc.disconnect();
  }
});

test('contract damage matches every recipe and rejects retired missiles', async () => {
  const { rpc, game } = await setup(100, 1);
  try {
    for (const { id, damage } of recipes) assert.equal(await game.damageOf(id), BigInt(damage));
    for (const id of [2, 3, 8, 12]) await assert.rejects(game.damageOf(id));
  } finally {
    await rpc.disconnect();
  }
});

// 라운드를 시작하고 서버 대신 테스트가 승인에 서명하는 공용 준비 단계다.
async function setup(limit, accounts) {
  const rpc = ganache.provider({ chain: { chainId }, logging: { quiet: true }, wallet: { totalAccounts: accounts } });
  const provider = new BrowserProvider(rpc, undefined, { cacheTimeout: -1 });
  const players = await Promise.all(Array.from({ length: accounts }, (_, i) => provider.getSigner(i)));
  const issuer = Wallet.createRandom();
  const game = await new ContractFactory(artifact.abi, artifact.bytecode, players[0]).deploy(86400, limit, issuer.address, 60, 0);
  await game.waitForDeployment();
  const domain = { name: 'EARTHFALL', version: '4', chainId, verifyingContract: await game.getAddress() };
  let nonce = 0;
  const fire = async (round, player, item, quantity = 1) => {
    const latest = await provider.getBlock('latest');
    const data = {
      player: player.address, item, quantity, latitude: 0, longitude: 0, season: round,
      deadline: latest.timestamp + 300, id: '0x' + (++nonce).toString(16).padStart(64, '0'),
    };
    const signature = await issuer.signTypedData(domain, approvalTypes, data);
    return (await game.connect(player).dropApproved(data, signature)).wait();
  };
  const start = async (round, entrants) => {
    for (const player of entrants) await (await game.connect(player).join(round, { value: fee })).wait();
    await provider.send('evm_increaseTime', [61]);
    await provider.send('evm_mine', []);
    await (await game.advance(round)).wait();
  };
  return { rpc, players, game, fire, start };
}

// 컨트랙트와 같은 규칙(50/30/20, 동점자는 차지한 순위 몫을 균등 분할)을 점수 목록에서 직접 계산한다.
function expectedPrizes(scores, pool) {
  const first = pool / 2n;
  const second = (pool * 3n) / 10n;
  const prizes = [first, second, pool - first - second];
  const counts = new Map();
  for (const score of scores) if (score > 0n) counts.set(score, (counts.get(score) ?? 0n) + 1n);
  const byScore = new Map();
  let rank = 0;
  for (const score of [...counts.keys()].sort((a, b) => (a > b ? -1 : 1))) {
    if (rank >= prizes.length) break;
    const count = counts.get(score);
    let group = 0n;
    for (let i = 0n; i < count && rank < prizes.length; i++) group += prizes[rank++];
    byScore.set(score, group / count);
  }
  return byScore;
}

test('a single wallet can keep firing past 90 damage and still takes first prize', async () => {
  const { rpc, players, game, fire, start } = await setup(100, 2);
  try {
    await start(1, [players[0]]);
    for (let shot = 0; shot < 9; shot++) await fire(1, players[0], 0);
    assert.equal(await game.scores(1, players[0].address), 90n);
    await fire(1, players[0], 5);
    // 열 번째 41 피해는 남은 내구도 10만큼만 반영되고 요격 성공으로 라운드가 끝난다.
    assert.equal(await game.scores(1, players[0].address), 100n);
    assert.equal(await game.shots(1, players[0].address), 10n);
    assert.equal((await game.contests(1)).phase, 4n);
    assert.equal(await game.claimable(1, players[0].address), fee / 2n);
    // 2·3위 몫은 받을 지갑이 없어 다음 라운드로 넘어간다.
    assert.equal((await game.contests(2)).carriedPrize, fee - fee / 2n);
  } finally {
    await rpc.disconnect();
  }
});

test('top score tracking follows overtakes and ties exactly like a full recount', async () => {
  const { rpc, players, game, fire, start } = await setup(10000, 6);
  try {
    await start(1, players);
    // 고정된 순서로 섞어 쏘아 추월, 동점, 동점 해소, 상위권 이탈이 모두 생기게 한다.
    let seed = 7;
    const random = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648) % n);
    const items = [0, 1, 4, 5, 6, 7, 9, 10, 11];
    for (let shot = 0; shot < 120; shot++) {
      await fire(1, players[random(players.length)], items[random(items.length)]);
      if (shot % 10 !== 9) continue;
      const scores = await Promise.all(players.map((p) => game.scores(1, p.address)));
      const distinct = [...new Set(scores.filter((x) => x > 0n))].sort((a, b) => (a > b ? -1 : 1));
      const top = (await game.topScoresOf(1)).map(BigInt);
      // 동점으로 합쳐진 자리는 비어 있을 수 있다. 1~3위를 채우는 점수까지만 정확하면 상금이 맞다.
      let ranked = 0;
      for (let i = 0; i < distinct.length && ranked < 3; i++) {
        assert.equal(top[i], distinct[i]);
        ranked += scores.filter((x) => x === distinct[i]).length;
      }
    }
    assert.equal((await game.contests(1)).phase, 1n);
    // 남은 내구도를 한 지갑이 채워 라운드를 끝낸 뒤 모든 지갑의 수령액을 직접 계산한 값과 비교한다.
    while ((await game.currentSeason()) === 1n) await fire(1, players[0], 5);
    const scores = await Promise.all(players.map((p) => game.scores(1, p.address)));
    const pool = fee * BigInt(players.length);
    const expected = expectedPrizes(scores, pool);
    let paid = 0n;
    for (const [i, player] of players.entries()) {
      const amount = await game.claimable(1, player.address);
      assert.equal(amount, expected.get(scores[i]) ?? 0n);
      paid += amount;
    }
    assert.equal((await game.contests(2)).carriedPrize, pool - paid);
  } finally {
    await rpc.disconnect();
  }
});

test('durability 10000 finishes with bounded gas and more than 255 shots per wallet', async () => {
  const { rpc, players, game, fire, start } = await setup(10000, 3);
  try {
    await start(1, players);
    // 한 지갑이 260발을 쏘아 발사 횟수가 uint8 범위를 넘어도 기록되는지 확인한다.
    for (let shot = 0; shot < 260; shot++) await fire(1, players[0], 0);
    assert.equal(await game.shots(1, players[0].address), 260n);
    let last;
    for (let shot = 0; (await game.currentSeason()) === 1n; shot++)
      last = await fire(1, players[1 + (shot % 2)], 5);
    assert.equal((await game.contests(1)).phase, 4n);
    // 마지막 발사자가 상금 배정과 다음 라운드 시작 비용을 함께 낸다. 내구도와 무관하게 작아야 한다.
    assert.ok(last.gasUsed < 400000n, `finishing shot used ${last.gasUsed} gas`);
    console.log('finishing shot gas:', last.gasUsed.toString());
  } finally {
    await rpc.disconnect();
  }
});

test('one transaction fires up to ten missiles for far less gas than ten transactions', async () => {
  const { rpc, players, game, fire, start } = await setup(1000, 2);
  try {
    await start(1, players);
    let single = 0n;
    for (let shot = 0; shot < 11; shot++) {
      const receipt = await fire(1, players[0], 0);
      // 첫 발사는 저장 공간을 새로 만들어 더 비싸므로 비교에서 뺀다.
      if (shot > 0) single += receipt.gasUsed;
    }
    await fire(1, players[1], 0);
    const batch = await fire(1, players[1], 0, 10);
    assert.equal(await game.scores(1, players[1].address), 110n);
    assert.equal(await game.shots(1, players[1].address), 11n);
    assert.equal((await game.seasons(1)).drops, 22n);
    assert.ok(batch.gasUsed * 8n < single, `${batch.gasUsed} vs ${single}`);
    console.log('gas for 10 missiles:', batch.gasUsed.toString(), 'in one transaction,', single.toString(), 'in ten');
    for (const quantity of [0, 11]) await assert.rejects(fire(1, players[0], 0, quantity));

    // 남은 내구도보다 큰 피해는 잘리고 라운드가 끝난다. 서명한 수량은 바꿀 수 없다.
    const event = game.interface.parseLog((await fire(1, players[0], 11, 10)).logs[0]);
    assert.equal(event.args.quantity, 10n);
    assert.equal(event.args.damage, 780n);
    assert.equal((await game.contests(1)).phase, 4n);
  } finally {
    await rpc.disconnect();
  }
});

test('a signed launch cannot be changed to a different quantity', async () => {
  const rpc = ganache.provider({ chain: { chainId }, logging: { quiet: true } });
  const provider = new BrowserProvider(rpc, undefined, { cacheTimeout: -1 });
  try {
    const player = await provider.getSigner();
    const issuer = Wallet.createRandom();
    const game = await new ContractFactory(artifact.abi, artifact.bytecode, player).deploy(86400, 1000, issuer.address, 60, 0);
    await game.waitForDeployment();
    await (await game.join(1, { value: fee })).wait();
    await provider.send('evm_increaseTime', [61]);
    await provider.send('evm_mine', []);
    await (await game.advance(1)).wait();
    const launch = {
      player: player.address, item: 0, quantity: 1, latitude: 0, longitude: 0, season: 1,
      deadline: (await provider.getBlock('latest')).timestamp + 300, id: '0x' + '1'.padStart(64, '0'),
    };
    const domain = { name: 'EARTHFALL', version: '4', chainId, verifyingContract: await game.getAddress() };
    const signature = await issuer.signTypedData(domain, approvalTypes, launch);
    await assert.rejects(game.dropApproved.staticCall({ ...launch, quantity: 10 }, signature));
    await game.dropApproved.staticCall(launch, signature);
  } finally {
    await rpc.disconnect();
  }
});
