import { describe, expect, it } from 'vitest';
import { gridValues, groupByClub, sharedExtent, toDispersionPoints, type HistoryShot } from './dispersion';

const NOW = new Date(2027, 0, 2, 9, 0);

function shot(overrides: Partial<HistoryShot> = {}): HistoryShot {
  return {
    timestamp: '2027-01-02T08:00:00',
    club: '7-iron',
    ball_speed_mph: 100,
    carry_yards: 150,
    direction_deg: 0,
    ...overrides,
  };
}

const points = (shots: HistoryShot[]) => toDispersionPoints(shots, 'imperial', NOW);

describe('toDispersionPoints', () => {
  it('turns a start direction into a distance from the target line', () => {
    const [right, left] = points([shot({ direction_deg: 30 }), shot({ direction_deg: -30 })]);
    expect(right.side).toBeCloseTo(75);
    expect(left.side).toBeCloseTo(-75);
  });

  it('keeps a shot with no measured direction, without a side', () => {
    expect(points([shot({ direction_deg: null })])[0]).toMatchObject({ carry: 150, side: null });
  });

  it('marks only shots of the current local day as today', () => {
    const marks = points([shot(), shot({ timestamp: '2027-01-01T23:59:59' })]).map((point) => point.isToday);
    expect(marks).toEqual([true, false]);
  });

  it('converts both directions to meters', () => {
    const [point] = toDispersionPoints([shot({ direction_deg: 30 })], 'metric', NOW);
    expect(point.carry).toBeCloseTo(137.16);
    expect(point.side).toBeCloseTo(68.58);
  });
});

describe('groupByClub', () => {
  it('sorts the longest club first and sums up each one', () => {
    const clubs = groupByClub(
      points([
        shot({ club: 'pw', carry_yards: 120 }),
        shot({ carry_yards: 140, direction_deg: -30 }),
        shot({ carry_yards: 160, direction_deg: 30 }),
      ])
    );
    expect(clubs.map((club) => club.club)).toEqual(['7-iron', 'pw']);
    expect(clubs[0]).toMatchObject({ averageCarry: 150, shortest: 140, longest: 160 });
    expect(clubs[0].sideSpread).toBeCloseTo(150);
    expect(clubs[0].center?.side).toBeCloseTo(5);
  });

  it('counts an unmeasured direction in the carry but not in the spread or center', () => {
    const [club] = groupByClub(points([shot(), shot({ carry_yards: 110, direction_deg: null })]));
    expect(club.averageCarry).toBe(130);
    expect(club.sideSpread).toBeNull();
    expect(club.center).toEqual({ side: 0, carry: 150 });
  });

  it('has no center when no direction was measured', () => {
    expect(groupByClub(points([shot({ direction_deg: null })]))[0].center).toBeNull();
  });
});

describe('sharedExtent', () => {
  it('fits the widest and the deepest club', () => {
    const clubs = groupByClub(
      points([
        shot({ direction_deg: -30 }),
        shot({ club: 'pw', carry_yards: 60 }),
        shot({ club: 'pw', carry_yards: 120 }),
      ])
    );
    const extent = sharedExtent(clubs);
    expect(extent.halfSide).toBeGreaterThan(75);
    expect(extent.halfDepth).toBeGreaterThan(30);
  });

  it('does not zoom in on identical shots', () => {
    const extent = sharedExtent(groupByClub(points([shot(), shot()])));
    expect(extent.halfSide).toBeGreaterThan(10);
    expect(extent.halfDepth).toBeGreaterThan(10);
  });
});

describe('gridValues', () => {
  it('returns round values inside the range', () => {
    expect(gridValues(118, 181, 4)).toEqual([120, 140, 160, 180]);
  });

  it('is symmetric around the target line', () => {
    expect(gridValues(-27, 27, 3)).toEqual([-20, 0, 20]);
  });

  it('spreads the values out when there is room for only a few', () => {
    expect(gridValues(0, 900, 2)).toEqual([0, 200, 400, 600, 800]);
  });
});
