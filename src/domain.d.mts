// domain.mjs를 TypeScript에서 쓰기 위한 선언이다. 화면은 V4 공유 방어 컨트랙트의 조회 결과를 이 형식으로 사용한다.
export type RecordEntry = {
  id: string;
  action: 'drop';
  item: number;
  quantity: number;
  time: number;
  season: number;
  player: string;
  lat?: number;
  lon?: number;
  hash?: string;
  damage?: number;
};
export type Season = {
  id: number;
  startedAt: number;
  damage: number;
  drops: number;
  endedAt?: number;
  reason?: string;
};
export type Contest = {
  minimumEntrants: number;
  recruitmentEnds: number;
  active: boolean;
  entrants: number;
  fees: bigint;
  carriedPrize: bigint;
  joined: boolean;
  shots: number;
  previousPhase: number;
};
export type State = {
  contest: Contest;
  season: Season;
  duration: number;
  limit: number;
  history: RecordEntry[];
  seasons: Season[];
};
export const ITEMS: {
  id: number;
  name: string;
  code: string;
  damage: number;
  color: string;
  size: number;
  description: string;
}[];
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

export function impactOf(record: Pick<RecordEntry, 'item'>): {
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
