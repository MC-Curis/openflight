import { convertDistanceFromYards, type UnitSystem } from './units';

/** One saved shot, as `/api/shots/history` returns it. */
export interface HistoryShot {
  timestamp: string;
  club: string;
  ball_speed_mph: number | null;
  carry_yards: number;
  /** Start direction in degrees, + is right of target. Null when not measured. */
  direction_deg: number | null;
}

/** A shot placed on the map, in display units (yards or meters). */
export interface DispersionPoint {
  timestamp: string;
  club: string;
  ballSpeedMph: number | null;
  carry: number;
  /** Distance from the target line, + is right. Null when not measured. */
  side: number | null;
  isToday: boolean;
}

export interface ClubDispersion {
  club: string;
  points: DispersionPoint[];
  averageCarry: number;
  shortest: number;
  longest: number;
  /** Farthest left to farthest right. Null below two measured shots. */
  sideSpread: number | null;
  /** Mean of the shots drawn as dots; null when there are none. */
  center: { side: number; carry: number } | null;
}

/** Half the width and half the depth a map must show, in display units. */
export interface MapExtent {
  halfSide: number;
  halfDepth: number;
}

/** Smallest map, so three near-identical shots do not fill the screen. */
const MIN_HALF_SIDE = 12;
const MIN_HALF_DEPTH = 15;
const EDGE_ROOM = 1.15;

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

/** `YYYY-MM-DD` on this device's clock, the format server timestamps start with. */
export function localDateKey(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Place shots on the map. Sideways distance is a straight line from the start
 * direction: curve is not measured well enough to include.
 */
export function toDispersionPoints(shots: HistoryShot[], unitSystem: UnitSystem, now: Date): DispersionPoint[] {
  const today = localDateKey(now);
  return shots.map((shot) => {
    const carry = convertDistanceFromYards(shot.carry_yards, unitSystem);
    return {
      timestamp: shot.timestamp,
      club: shot.club,
      ballSpeedMph: shot.ball_speed_mph,
      carry,
      side: shot.direction_deg === null ? null : carry * Math.sin((shot.direction_deg * Math.PI) / 180),
      isToday: shot.timestamp.startsWith(today),
    };
  });
}

/** Group by club, longest club first. */
export function groupByClub(points: DispersionPoint[]): ClubDispersion[] {
  const byClub = new Map<string, DispersionPoint[]>();
  for (const point of points) {
    const group = byClub.get(point.club);
    if (group) group.push(point);
    else byClub.set(point.club, [point]);
  }

  return Array.from(byClub, ([club, group]) => {
    const carries = group.map((point) => point.carry);
    const placed = group.filter((point): point is DispersionPoint & { side: number } => point.side !== null);
    const sides = placed.map((point) => point.side);
    return {
      club,
      points: group,
      averageCarry: mean(carries),
      shortest: Math.min(...carries),
      longest: Math.max(...carries),
      sideSpread: sides.length > 1 ? Math.max(...sides) - Math.min(...sides) : null,
      center: placed.length > 0 ? { side: mean(sides), carry: mean(placed.map((point) => point.carry)) } : null,
    };
  }).sort((a, b) => b.averageCarry - a.averageCarry);
}

/** One extent that fits every given club, so their maps share a scale. */
export function sharedExtent(clubs: ClubDispersion[]): MapExtent {
  const sides = clubs.flatMap((club) => club.points.map((point) => Math.abs(point.side ?? 0)));
  const depths = clubs.map((club) => (club.longest - club.shortest) / 2);
  return {
    halfSide: Math.max(MIN_HALF_SIDE, Math.max(0, ...sides) * EDGE_ROOM),
    halfDepth: Math.max(MIN_HALF_DEPTH, Math.max(0, ...depths) * EDGE_ROOM),
  };
}

/** Round gridline values inside [low, high], about `count` of them. */
export function gridValues(low: number, high: number, count: number): number[] {
  const span = high - low;
  const step = [5, 10, 20, 25, 50, 100].find((candidate) => span / candidate <= count) ?? 200;
  const values: number[] = [];
  for (let value = Math.ceil(low / step) * step; value <= high; value += step) {
    values.push(value);
  }
  return values;
}
