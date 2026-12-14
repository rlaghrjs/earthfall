import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ITEMS,
  position,
  coordinates,
  impactOf,
  craterProfile,
} from '../src/domain.mjs';
import { economyState, mineRock, mines, recipes } from '../src/economy.mjs';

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

// 제작 가능한 미사일은 모두 V4가 발사를 허용하는 번호이며 화면 정보와 지형 효과를 가진다.
test('every craftable missile has display data and a crater profile', () => {
  for (const recipe of recipes) {
    assert.ok(![2, 3].includes(recipe.id));
    const item = ITEMS[recipe.id];
    assert.equal(item.damage, recipe.damage);
    const impact = impactOf({ item: recipe.id });
    assert.ok(impact.radius > 0 && impact.depth >= 0);
  }
});

test('crater carves a bowl below surface and raises an outer rim', () => {
  assert.ok(craterProfile(0, 0.1, 0.05) < -0.049);
  assert.ok(craterProfile(0.103, 0.1, 0.05) > 0);
  assert.equal(craterProfile(0.2, 0.1, 0.05), 0);
  assert.ok(craterProfile(0, 0.1, 0.1) < craterProfile(0, 0.1, 0.05));
});

test('each mine yields one mineral after its own click count', () => {
  assert.deepEqual(mines.map(({ clicks }) => clicks), [10, 15, 20]);
  for (const [mine, { clicks }] of mines.entries()) {
    const state = economyState();
    for (let click = 1; click < clicks; click++) assert.equal(mineRock(state, mine, 0, 0), null);
    assert.ok(mineRock(state, mine, 0, 0));
    assert.equal(state.rocks[mine][0], 0);
  }
});

// 남은 재료를 모두 모을 때까지 필요한 평균 클릭 수. 매번 가장 유리한 광산을 고른다고 본다.
function expectedClicks(need, memo = new Map()) {
  const key = JSON.stringify(need);
  if (Object.values(need).every((count) => count === 0)) return 0;
  if (memo.has(key)) return memo.get(key);
  let best = Infinity;
  for (const { clicks, odds } of mines) {
    let useful = 0;
    let after = 0;
    for (const [mineral, percent] of Object.entries(odds)) {
      if (!need[mineral]) continue;
      useful += percent / 100;
      after += (percent / 100) * expectedClicks({ ...need, [mineral]: need[mineral] - 1 }, memo);
    }
    if (useful) best = Math.min(best, (clicks + after) / useful);
  }
  memo.set(key, best);
  return best;
}

test('missile damage is proportional to the expected clicks needed to gather its materials', () => {
  const basic = expectedClicks(recipes[0].materials);
  assert.ok(Math.abs(basic - 40) < 1e-9);
  for (const { name, damage, materials } of recipes)
    assert.equal(damage, Math.round((expectedClicks(materials) / basic) * 10), name);
});
