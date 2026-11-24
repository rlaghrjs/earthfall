import { recipes } from './economy.mjs';
// 가격은 wei 단위의 bigint다. 커스텀 항목의 가격은 한 단계당 단가다.
export const ITEMS = [
  {
    id: 0,
    name: '기본 미사일',
    code: 'STANDARD',
    damage: 10,
    price: 100000000000000n,
    color: '#e7aa6c',
    size: 0.075,
    description: '흙 파편과 충격파 · 작게 파이는 크레이터',
  },
  {
    id: 1,
    name: '대형 미사일',
    code: 'HEAVY',
    damage: 30,
    price: 300000000000000n,
    color: '#f47b65',
    size: 0.14,
    description: '화염과 연기 · 넓고 깊게 파이는 크레이터',
  },
  {
    id: 2,
    name: '얼음 미사일',
    code: 'CRYO',
    damage: 15,
    price: 150000000000000n,
    color: '#85d6ec',
    size: 0.105,
    description: '빙결 파동과 얼음 조각 · 얼어붙은 분화구',
  },
  {
    id: 3,
    name: '커스텀 미사일',
    code: 'CUSTOM',
    damage: 10,
    price: 100000000000000n,
    color: '#c3a5ff',
    size: 0.075,
    description: '투입 금액에 비례하는 피해 · 더 넓고 깊은 크레이터',
  },
];

const profiles = {
  4: ['LIGHT', '#e7c98c', 0.11, 0.019, '얕고 넓은 크레이터'],
  5: ['PRECISION', '#ebae85', 0.06, 0.045, '좁고 깊은 크레이터'],
  6: ['SCATTER', '#e3aa7b', 0.065, 0.024, '작은 크레이터 세 개'],
  7: ['WHITE', '#f1efe0', 0.12, 0.014, '얕게 변색된 표면'],
  8: ['SURVEY', '#91d9ca', 0.04, 0, '시즌 좌표 표식'],
  9: ['DEEP', '#bb8e78', 0.08, 0.085, '가장 깊은 크레이터'],
  10: ['RING', '#dca88d', 0.13, 0.033, '고리형 지형'],
  11: ['CHAIN', '#de9a91', 0.12, 0.048, '주변 크레이터 가장자리 확장'],
};
for (const recipe of recipes) {
  if (ITEMS[recipe.id]) {
    ITEMS[recipe.id].name = recipe.name;
  } else {
    const [code, color, size, , description] = profiles[recipe.id];
    ITEMS[recipe.id] = {
      id: recipe.id,
      name: recipe.name,
      damage: recipe.damage,
      code,
      color,
      size,
      description,
    };
  }
}
// 브라우저가 JSON으로 저장할 수 있도록 데모 잔액을 wei 단위의 문자열로 보관한다.
export function createDemo(now = Date.now()) {
  return {
    version: 1,
    season: { id: 1, startedAt: now, damage: 0, drops: 0 },
    duration: 86400000,
    limit: 10000,
    inventory: [3, 1, 2],
    credit: '10000000000000000',
    history: [],
    seasons: [],
  };
}
function checkItem(id) {
  if (!Number.isInteger(id) || !ITEMS[id])
    throw new Error('유효하지 않은 아이템입니다.');
  return ITEMS[id];
}
export function buy(state, id, quantity, now = Date.now()) {
  const item = checkItem(id);
  if (id === 3) throw new Error('커스텀 미사일은 발사할 때 결제합니다.');
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100)
    throw new Error('구매 수량은 1~100개입니다.');
  if (item.price === undefined) throw new Error('제작 탭에서 획득할 수 있습니다.');
  const cost = item.price * BigInt(quantity);
  if (BigInt(state.credit) < cost) throw new Error('데모 잔액이 부족합니다.');
  const s = structuredClone(state);
  s.credit = (BigInt(s.credit) - cost).toString();
  s.inventory[id] += quantity;
  s.history.unshift({
    id: crypto.randomUUID(),
    action: 'buy',
    item: id,
    quantity,
    time: now,
    season: s.season.id,
    player: 'DEMO',
  });
  return s;
}
// 완료된 시즌을 기록으로 옮기고 새 시즌의 피해량과 투하 횟수를 초기화한다.
function finish(s, reason, now) {
  s.seasons.unshift({ ...s.season, endedAt: now, reason });
  s.season = { id: s.season.id + 1, startedAt: now, damage: 0, drops: 0 };
}
// 컨트랙트와 같은 순서로 처리한다. 시간 만료는 기록 전에, 피해 한도는 기록 후에 적용한다.
export function drop(state, id, lat, lon, expectedSeason, now = Date.now()) {
  const item = checkItem(id);
  if (id === 3) throw new Error('커스텀 미사일 발사 기능을 사용해주세요.');
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  )
    throw new Error('좌표 범위를 확인해주세요.');
  if (expectedSeason !== state.season.id)
    throw new Error('시즌이 변경되었습니다. 다시 확인해주세요.');
  if ((state.inventory[id] ?? 0) < 1) throw new Error('보유한 미사일이 없습니다.');
  const s = structuredClone(state);
  if (now >= s.season.startedAt + s.duration) finish(s, 'time', now);
  s.inventory[id]--;
  s.season.damage += item.damage;
  s.season.drops++;
  const record = {
    id: crypto.randomUUID(),
    action: 'drop',
    item: id,
    quantity: 1,
    lat: Math.round(lat * 10000) / 10000,
    lon: Math.round(lon * 10000) / 10000,
    season: s.season.id,
    time: now,
    player: 'DEMO',
  };
  s.history.unshift(record);
  if (s.season.damage >= s.limit) finish(s, 'damage', now);
  return s;
}
// 위경도와 렌더러의 구면 좌표를 변환한다. 북쪽은 +Y, 동경은 -Z 방향으로 진행한다.
export function position(lat, lon, r = 1) {
  const a = (lat * Math.PI) / 180,
    b = (lon * Math.PI) / 180;
  return [
    r * Math.cos(a) * Math.cos(b),
    r * Math.sin(a),
    -r * Math.cos(a) * Math.sin(b),
  ];
}
export function coordinates(x, y, z) {
  const r = Math.hypot(x, y, z);
  return {
    lat: (Math.asin(Math.max(-1, Math.min(1, y / r))) * 180) / Math.PI,
    lon: (Math.atan2(-z, x) * 180) / Math.PI,
  };
}

// 피해와 결제액은 출력에 비례하며, 시각 효과의 반경과 깊이는 출력의 제곱근에 비례한다.
export function customSpec(power) {
  if (!Number.isInteger(power) || power < 1 || power > 50)
    throw new Error('커스텀 출력은 1~50단계입니다.');
  return {
    power,
    cost: ITEMS[3].price * BigInt(power),
    damage: power * 10,
    radius: 0.075 * Math.sqrt(power),
    depth: 0.025 * Math.sqrt(power),
  };
}
// 커스텀 발사는 데모 잔액에서 바로 결제하고 보유 수량은 그대로 둔다.
export function launchCustom(
  state,
  power,
  lat,
  lon,
  expectedSeason,
  now = Date.now(),
) {
  const spec = customSpec(power);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  )
    throw new Error('좌표 범위를 확인해주세요.');
  if (expectedSeason !== state.season.id)
    throw new Error('시즌이 변경되었습니다. 다시 확인해주세요.');
  if (BigInt(state.credit) < spec.cost)
    throw new Error('데모 잔액이 부족합니다.');
  const s = structuredClone(state);
  if (now >= s.season.startedAt + s.duration) finish(s, 'time', now);
  s.credit = (BigInt(s.credit) - spec.cost).toString();
  s.season.damage += spec.damage;
  s.season.drops++;
  s.history.unshift({
    id: crypto.randomUUID(),
    action: 'drop',
    item: 3,
    quantity: 1,
    power,
    damage: spec.damage,
    paid: spec.cost.toString(),
    lat: Math.round(lat * 10000) / 10000,
    lon: Math.round(lon * 10000) / 10000,
    season: s.season.id,
    time: now,
    player: 'DEMO',
  });
  if (s.season.damage >= s.limit) finish(s, 'damage', now);
  return s;
}
export function impactOf(record) {
  const item = ITEMS[record.item];
  if (record.item === 3) {
    const s = customSpec(record.power ?? 1);
    return {
      radius: s.radius,
      depth: s.depth,
      damage: s.damage,
      color: item.color,
    };
  }
  return {
    radius: item.size,
    depth:
      profiles[record.item]?.[3] ??
      (record.item === 1 ? 0.065 : record.item === 2 ? 0.035 : 0.028),
    damage: item.damage,
    color: item.color,
  };
}
// Signed height profile: carved bowl below the original surface, raised rim outside it.
export function craterProfile(distance, radius, depth) {
  const t = distance / radius;
  if (t >= 1.35) return 0;
  const bowl = t < 1 ? -depth * Math.pow(1 - t * t, 1.4) : 0;
  const rim = depth * 0.32 * Math.exp(-Math.pow((t - 1.03) / 0.13, 2));
  return bowl + rim;
}
