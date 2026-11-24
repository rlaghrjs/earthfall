import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ganache from 'ganache';
import { BrowserProvider, ContractFactory } from 'ethers';
const a = JSON.parse(fs.readFileSync('src/generated/Earthfall.json'));
const rpc = ganache.provider({
  logging: { quiet: true },
  chain: { hardfork: 'shanghai' },
  wallet: { totalAccounts: 3 },
});
const p = new BrowserProvider(rpc);
p.pollingInterval = 30;
async function setup(duration = 60, limit = 30) {
  const signer = await p.getSigner();
  const c = await new ContractFactory(a.abi, a.bytecode, signer).deploy(
    duration,
    limit,
  );
  await c.waitForDeployment();
  return { c, signer };
}
async function purchased(c, item = 0, qty = 3) {
  return (
    await c.buyItem(item, qty, { value: (await c.priceOf(item)) * BigInt(qty) })
  ).wait();
}
const parsed = (c, r) =>
  r.logs
    .map((l) => {
      try {
        return c.interface.parseLog(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
test('contract validates payment, quantity and item', async () => {
  const { c, signer } = await setup();
  await assert.rejects(c.buyItem(3, 1, { value: 0 }));
  await assert.rejects(c.buyItem(0, 0, { value: 0 }));
  await assert.rejects(c.buyItem(0, 101, { value: 0 }));
  await assert.rejects(c.buyItem(0, 1, { value: 1 }));
  await purchased(c, 0, 3);
  assert.equal(await c.balanceOf(await signer.getAddress(), 0), 3n);
});
test('contract refuses invalid coordinates, missing inventory and stale season', async () => {
  const { c } = await setup();
  await purchased(c);
  for (const args of [
    [0, 900001, 0, 1],
    [0, 0, -1800001, 1],
    [0, 0, 0, 2],
    [2, 0, 0, 1],
    [3, 0, 0, 1],
  ])
    await assert.rejects(c.dropItem(...args));
  assert.equal((await c.seasons(1)).damage, 0n);
});
test('expiry at boundary creates season before recording first new drop', async () => {
  const { c, signer } = await setup();
  await purchased(c);
  await rpc.request({ method: 'evm_increaseTime', params: [60] });
  await rpc.request({ method: 'evm_mine', params: [] });
  const r = await (await c.dropItem(0, 900000, -1800000, 1)).wait();
  assert.equal(await c.currentSeason(), 2n);
  assert.equal((await c.seasons(2)).damage, 10n);
  assert.equal((await c.seasons(1)).reason, 1n);
  assert.equal(await c.balanceOf(await signer.getAddress(), 0), 2n);
  assert.deepEqual(
    parsed(c, r).map((e) => e.name),
    ['SeasonEnded', 'SeasonStarted', 'ItemDropped'],
  );
  assert.equal(parsed(c, r).at(-1).args.seasonId, 2n);
  await assert.rejects(c.dropItem(0, 0, 0, 1));
});
test('threshold drop recorded in old season with no damage carry and items survive', async () => {
  const { c, signer } = await setup();
  await purchased(c, 1, 2);
  const r = await (await c.dropItem(1, 0, 0, 1)).wait();
  assert.equal(await c.currentSeason(), 2n);
  assert.equal((await c.seasons(1)).damage, 30n);
  assert.equal((await c.seasons(1)).reason, 2n);
  assert.equal((await c.seasons(2)).damage, 0n);
  assert.equal(await c.balanceOf(await signer.getAddress(), 1), 1n);
  assert.deepEqual(
    parsed(c, r).map((e) => e.name),
    ['ItemDropped', 'SeasonEnded', 'SeasonStarted'],
  );
  assert.equal(parsed(c, r)[0].args.seasonId, 1n);
});
test('two players share state and cannot spend each others items', async () => {
  const { c } = await setup(3600, 10000);
  const other = await p.getSigner(1);
  await purchased(c, 0, 2);
  const b = c.connect(other);
  await assert.rejects(b.dropItem(0, 0, 0, 1));
  await purchased(b, 2, 2);
  await (await c.dropItem(0, 0, 0, 1)).wait();
  await (await b.dropItem(2, 0, 0, 1)).wait();
  assert.equal((await c.seasons(1)).damage, 25n);
  assert.equal((await c.seasons(1)).drops, 2n);
  assert.equal(await c.balanceOf(await other.getAddress(), 2), 1n);
});
test('custom contract derives power and damage from exact payment', async () => {
  const { c, signer } = await setup(3600, 10000);
  assert.equal(await c.version(), 2n);
  const before = await c.balanceOf(await signer.getAddress(), 0);
  const r = await (
    await c.launchCustom(375665, 1269780, 1, { value: 1000000000000000n })
  ).wait();
  const event = parsed(c, r).find((x) => x.name === 'CustomMissileLaunched');
  assert.equal(event.args.power, 10n);
  assert.equal(event.args.damage, 100n);
  assert.equal(event.args.paid, 1000000000000000n);
  assert.equal(event.args.seasonId, 1n);
  assert.equal((await c.seasons(1)).damage, 100n);
  assert.equal(await c.balanceOf(await signer.getAddress(), 0), before);
});
test('custom contract rejects underpayment, fractional units, excessive power and stale season', async () => {
  const { c } = await setup(3600, 10000);
  for (const value of [0n, 1n, 100000000000001n, 5100000000000000n])
    await assert.rejects(c.launchCustom(0, 0, 1, { value }));
  await assert.rejects(c.launchCustom(0, 0, 2, { value: 100000000000000n }));
  await assert.rejects(
    c.launchCustom(900001, 0, 1, { value: 100000000000000n }),
  );
  assert.equal((await c.seasons(1)).damage, 0n);
});
test('custom threshold and expiry preserve season boundaries', async () => {
  const { c } = await setup(60, 500);
  await rpc.request({ method: 'evm_increaseTime', params: [60] });
  await rpc.request({ method: 'evm_mine', params: [] });
  const r = await (
    await c.launchCustom(0, 0, 1, { value: 5000000000000000n })
  ).wait();
  const events = parsed(c, r);
  assert.deepEqual(
    events.map((x) => x.name),
    [
      'SeasonEnded',
      'SeasonStarted',
      'CustomMissileLaunched',
      'SeasonEnded',
      'SeasonStarted',
    ],
  );
  assert.equal(events[2].args.seasonId, 2n);
  assert.equal(await c.currentSeason(), 3n);
  assert.equal((await c.seasons(2)).damage, 500n);
  assert.equal((await c.seasons(3)).damage, 0n);
});
test.after(async () => {
  await rpc.disconnect();
});
