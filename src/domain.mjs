import { recipes } from './economy.mjs';
// V4가 발사를 허용하는 기본 미사일이다. 나머지 미사일은 제작식과 아래 지형 프로필로 채운다.
export const ITEMS = [
  {
    id: 0,
    name: '기본 미사일',
    code: 'STANDARD',
    color: '#e7aa6c',
    size: 0.075,
    description: '흙 파편과 충격파 · 작게 파이는 크레이터',
  },
  {
    id: 1,
    name: '대형 미사일',
    code: 'HEAVY',
    color: '#f47b65',
    size: 0.14,
    description: '화염과 연기 · 넓고 깊게 파이는 크레이터',
  },
];

const profiles = {
  4: ['LIGHT', '#e7c98c', 0.11, 0.019, '얕고 넓은 크레이터'],
  5: ['PRECISION', '#ebae85', 0.06, 0.045, '좁고 깊은 크레이터'],
  6: ['SCATTER', '#e3aa7b', 0.065, 0.024, '작은 크레이터 세 개'],
  7: ['WHITE', '#f1efe0', 0.12, 0.014, '얕게 변색된 표면'],
  9: ['DEEP', '#bb8e78', 0.08, 0.085, '가장 깊은 크레이터'],
  10: ['RING', '#dca88d', 0.13, 0.033, '고리형 지형'],
  11: ['CHAIN', '#de9a91', 0.12, 0.048, '주변 크레이터 가장자리 확장'],
};
for (const recipe of recipes) {
  if (ITEMS[recipe.id]) {
    Object.assign(ITEMS[recipe.id], { name: recipe.name, damage: recipe.damage });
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

export function impactOf(record) {
  const item = ITEMS[record.item];
  return {
    radius: item.size,
    depth: profiles[record.item]?.[3] ?? (record.item === 1 ? 0.065 : 0.028),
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
