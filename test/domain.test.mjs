import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDemo,
  buy,
  drop,
  position,
  coordinates,
} from '../src/domain.mjs';
test('purchase is exact and leaves prior state untouched', () => {
  const s = createDemo(100);
  const n = buy(s, 0, 2, 101);
  assert.equal(n.inventory[0], 5);
  assert.equal(s.inventory[0], 3);
  assert.equal(BigInt(s.credit) - BigInt(n.credit), 200000000000000n);
});
test('failed purchase/drop never mutates inventory or damage', () => {
  const s = createDemo(100);
  const before = JSON.stringify(s);
  assert.throws(() => buy(s, 0, 101));
  assert.throws(() => buy({ ...s, credit: '0' }, 0, 1));
  assert.throws(() => drop(s, 0, 91, 0, 1, 101));
  assert.throws(() => drop(s, 5, 0, 0, 1, 101));
  assert.throws(() => drop(s, 0, 0, 0, 2, 101));
  assert.equal(JSON.stringify(s), before);
});
test('expiry transfers first impact to new season and retains inventory', () => {
  const s = createDemo(100);
  const n = drop(s, 0, 37, 127, 1, 100 + s.duration);
  assert.equal(n.season.id, 2);
  assert.equal(n.season.damage, 10);
  assert.equal(n.history[0].season, 2);
  assert.equal(n.seasons[0].reason, 'time');
  assert.deepEqual(n.inventory, [2, 1, 2]);
});
test('threshold impact remains in old season and excess does not carry', () => {
  const s = createDemo(100);
  s.limit = 30;
  s.season.damage = 25;
  const n = drop(s, 0, 0, 0, 1, 101);
  assert.equal(n.season.id, 2);
  assert.equal(n.season.damage, 0);
  assert.equal(n.seasons[0].damage, 35);
  assert.equal(n.history[0].season, 1);
  assert.equal(n.seasons[0].reason, 'damage');
});
test('repeat location adds damage; depleted item fails', () => {
  let s = createDemo(100);
  s = drop(s, 1, 0, 0, 1, 101);
  assert.equal(s.season.damage, 30);
  assert.throws(() => drop(s, 1, 0, 0, 1, 102));
  s = drop(s, 0, 0, 0, 1, 102);
  assert.equal(s.season.damage, 40);
});
test('coordinate projection roundtrips including antimeridian and poles', () => {
  for (const [lat, lon] of [
    [37.5665, 126.978],
    [0, -180],
    [0, 180],
    [-90, 0],
    [90, 0],
    [-33.8688, 151.2093],
  ]) {
    const c = coordinates(...position(lat, lon));
    assert.ok(Math.abs(c.lat - lat) < 1e-6);
    if (Math.abs(lat) < 90) assert.ok(Math.abs(c.lon - lon) < 1e-6);
  }
});

import {
  customSpec,
  launchCustom,
  impactOf,
  craterProfile,
} from '../src/domain.mjs';
test('custom payment increases damage, crater radius and depth monotonically', () => {
  let prev = { damage: 0, radius: 0, depth: 0 };
  for (let power = 1; power <= 50; power++) {
    const next = customSpec(power);
    assert.equal(next.cost, 100000000000000n * BigInt(power));
    assert.ok(
      next.damage > prev.damage &&
        next.radius > prev.radius &&
        next.depth > prev.depth,
    );
    prev = next;
  }
  for (const power of [0, 51, 1.5, NaN]) assert.throws(() => customSpec(power));
});
test('custom launch charges once and preserves standard inventory with replayable effect', () => {
  const s = createDemo(100);
  const n = launchCustom(s, 10, 37, 127, 1, 101);
  assert.equal(BigInt(s.credit) - BigInt(n.credit), 1000000000000000n);
  assert.deepEqual(n.inventory, s.inventory);
  assert.equal(n.season.damage, 100);
  assert.equal(n.history[0].power, 10);
  assert.equal(impactOf(n.history[0]).damage, 100);
  assert.equal(s.history.length, 0);
});
test('custom launch respects expiry, threshold, stale season and insufficient funds', () => {
  const s = createDemo(100);
  const expired = launchCustom(s, 5, 0, 0, 1, 100 + s.duration);
  assert.equal(expired.history[0].season, 2);
  assert.equal(expired.season.damage, 50);
  const threshold = launchCustom({ ...s, limit: 30 }, 5, 0, 0, 1, 101);
  assert.equal(threshold.history[0].season, 1);
  assert.equal(threshold.season.id, 2);
  assert.equal(threshold.season.damage, 0);
  assert.throws(() => launchCustom(s, 1, 0, 0, 2, 101));
  assert.throws(() => launchCustom({ ...s, credit: '0' }, 1, 0, 0, 1, 101));
  assert.throws(() => launchCustom(s, 1, 91, 0, 1, 101));
});
test('crater carves a bowl below surface and raises an outer rim', () => {
  assert.ok(craterProfile(0, 0.1, 0.05) < -0.049);
  assert.ok(craterProfile(0.103, 0.1, 0.05) > 0);
  assert.equal(craterProfile(0.2, 0.1, 0.05), 0);
  assert.ok(craterProfile(0, 0.1, 0.1) < craterProfile(0, 0.1, 0.05));
});
