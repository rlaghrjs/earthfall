import type { Economy } from './economy.mjs';
// domain.mjs를 TypeScript에서 쓰기 위한 선언이다. 데모와 Sepolia 조회는 공통 상태 형식을 사용한다.
export type RecordEntry = {
  id: string;
  action: 'buy' | 'drop';
  item: number;
  quantity: number;
  time: number;
  season: number;
  player: string;
  lat?: number;
  lon?: number;
  hash?: string;
  power?: number;
  damage?: number;
  paid?: string;
};
export type Season = {
  id: number;
  startedAt: number;
  damage: number;
  drops: number;
  endedAt?: number;
  reason?: string;
};
export type State = {
  version: number;
  contractVersion?: number;
  economy?: Economy;
  season: Season;
  duration: number;
  limit: number;
  inventory: number[];
  credit: string;
  history: RecordEntry[];
  seasons: Season[];
};
export const ITEMS: {
  id: number;
  name: string;
  code: string;
  damage: number;
  price?: bigint;
  color: string;
  size: number;
  description: string;
}[];
export function createDemo(now?: number): State;
export function buy(
  state: State,
  id: number,
  quantity: number,
  now?: number,
): State;
export function drop(
  state: State,
  id: number,
  lat: number,
  lon: number,
  expectedSeason: number,
  now?: number,
): State;
export function position(
  lat: number,
  lon: number,
  r?: number,
): [number, number, number];
export function coordinates(
  x: number,
  y: number,
  z: number,
): { lat: number; lon: number };

export function customSpec(power: number): {
  power: number;
  cost: bigint;
  damage: number;
  radius: number;
  depth: number;
};
export function launchCustom(
  state: State,
  power: number,
  lat: number,
  lon: number,
  expectedSeason: number,
  now?: number,
): State;
export function impactOf(record: Pick<RecordEntry, 'item' | 'power'>): {
  radius: number;
  depth: number;
  damage: number;
  color: string;
};
export function craterProfile(
  distance: number,
  radius: number,
  depth: number,
): number;
