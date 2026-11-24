export const minerals = {
  hematite: '적철석',
  bauxite: '보크사이트',
  chalcopyrite: '황동석',
  quartz: '석영',
  fluorite: '형석',
  calcite: '방해석',
  graphite: '흑연',
  magnetite: '자철석',
  crystal: '충격결정',
};

export const mines = [
  {
    name: '초급 광산',
    odds: { hematite: 50, bauxite: 28, chalcopyrite: 15, quartz: 7 },
  },
  {
    name: '표층 광산',
    odds: {
      bauxite: 19,
      chalcopyrite: 16,
      quartz: 22,
      fluorite: 21,
      calcite: 22,
    },
  },
  {
    name: '심층 광산',
    odds: {
      hematite: 38,
      graphite: 26,
      magnetite: 23,
      fluorite: 5,
      crystal: 8,
    },
  },
];

export const recipes = [
  { id: 0, name: '기본형', damage: 10, materials: { hematite: 2 } },
  { id: 4, name: '경량형', damage: 12, materials: { bauxite: 2, hematite: 1 } },
  {
    id: 5,
    name: '정밀형',
    damage: 18,
    materials: { quartz: 2, chalcopyrite: 1, bauxite: 1 },
  },
  {
    id: 6,
    name: '분산형',
    damage: 18,
    materials: { bauxite: 2, chalcopyrite: 2 },
  },
  { id: 7, name: '백화형', damage: 14, materials: { fluorite: 2, calcite: 2 } },
  {
    id: 8,
    name: '관측형',
    damage: 0,
    materials: { quartz: 2, chalcopyrite: 2 },
  },
  {
    id: 9,
    name: '심층형',
    damage: 24,
    materials: { graphite: 2, magnetite: 2, hematite: 1 },
  },
  { id: 1, name: '대형', damage: 30, materials: { hematite: 3, crystal: 2 } },
  {
    id: 10,
    name: '환형',
    damage: 22,
    materials: { fluorite: 2, calcite: 2, crystal: 1 },
  },
  {
    id: 11,
    name: '연쇄형',
    damage: 26,
    materials: { magnetite: 2, graphite: 1, chalcopyrite: 1, crystal: 2 },
  },
];

export const rockCount = 7;
export const clicksPerReward = 10;
export const approvalTypes = {
  Launch: [
    { name: 'player', type: 'address' },
    { name: 'item', type: 'uint8' },
    { name: 'latitude', type: 'int32' },
    { name: 'longitude', type: 'int32' },
    { name: 'season', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
    { name: 'id', type: 'bytes32' },
  ],
};

export function economyState(items = []) {
  return {
    minerals: Object.fromEntries(Object.keys(minerals).map((key) => [key, 0])),
    items: Array.from({ length: 12 }, (_, id) => items[id] ?? 0),
    rocks: mines.map(() => Array(rockCount).fill(0)),
  };
}

export function mineRock(state, mine, rock, roll) {
  if (
    !Number.isInteger(mine) ||
    !mines[mine] ||
    !Number.isInteger(rock) ||
    rock < 0 ||
    rock >= rockCount
  )
    throw new Error('광산 또는 바위가 올바르지 않습니다.');
  if (++state.rocks[mine][rock] < clicksPerReward) return null;
  state.rocks[mine][rock] = 0;
  for (const [mineral, weight] of Object.entries(mines[mine].odds)) {
    if (roll < weight) {
      state.minerals[mineral]++;
      return mineral;
    }
    roll -= weight;
  }
  throw new Error('광산의 보상 확률을 확인해주세요.');
}

export function craftItem(state, item) {
  const recipe = recipes.find(({ id }) => id === item);
  if (!recipe) throw new Error('제작식을 찾을 수 없습니다.');
  const materials = Object.entries(recipe.materials);
  if (
    materials.some(([mineral, quantity]) => state.minerals[mineral] < quantity)
  )
    throw new Error('제작에 필요한 광물이 부족합니다.');
  for (const [mineral, quantity] of materials)
    state.minerals[mineral] -= quantity;
  state.items[item]++;
}
