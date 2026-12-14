export type Economy = {
  minerals: Record<string, number>;
  items: number[];
  rocks: number[][];
};
export const minerals: Record<string, string>;
export const mines: { name: string; odds: Record<string, number> }[];
export const recipes: {
  id: number;
  name: string;
  damage: number;
  materials: Record<string, number>;
}[];
export const rockCount: number;
export const clicksPerReward: number;
export function economyState(items?: number[]): Economy;
export function mineRock(
  state: Economy,
  mine: number,
  rock: number,
  roll: number,
): string | null;
export function craftItem(state: Economy, item: number): void;
