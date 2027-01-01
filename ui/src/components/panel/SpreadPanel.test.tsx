import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryShot } from '../../utils/dispersion';
import { groupByClub, sharedExtent, toDispersionPoints } from '../../utils/dispersion';
import { DispersionSvg } from './DispersionMap';
import { SpreadContent } from './SpreadPanel';

const NOW = new Date(2027, 0, 2, 9, 0);

function shot(overrides: Partial<HistoryShot> = {}): HistoryShot {
  return {
    timestamp: '2027-01-02T08:00:00',
    club: '7-iron',
    ball_speed_mph: 100,
    carry_yards: 150,
    direction_deg: 2,
    ...overrides,
  };
}

const EARLIER = '2026-12-30T08:00:00';

function renderContent(props: Partial<Parameters<typeof SpreadContent>[0]> = {}) {
  const html = renderToString(<SpreadContent shots={[shot()]} activeClub="7-iron" period="all" {...props} />);
  return html.replace(/<!-- -->/g, '');
}

const count = (html: string, pattern: RegExp) => html.match(pattern)?.length ?? 0;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('SpreadContent', () => {
  it('opens on the club in hand, with its numbers', () => {
    const html = renderContent({
      shots: [shot({ carry_yards: 140 }), shot({ carry_yards: 160 }), shot({ club: 'pw', carry_yards: 110 })],
    });
    expect(html).toContain('spread-panel__detail');
    expect(html).toContain('140–160');
    expect(html).toContain('7-IRON (2)');
    expect(html).toContain('All (3)');
  });

  it('shows every club when the club in hand has no shots', () => {
    const html = renderContent({ shots: [shot(), shot({ club: 'pw', carry_yards: 110 })], activeClub: 'driver' });
    expect(count(html, /class="spread-panel__club"/g)).toBe(2);
    expect(html.indexOf('7 Iron')).toBeLessThan(html.indexOf('Pitching Wedge'));
  });

  it('leaves earlier days out of Today', () => {
    const html = renderContent({ shots: [shot(), shot({ timestamp: EARLIER })], period: 'today' });
    expect(html).toContain('7-IRON (1)');
  });

  it('says when there are only shots of earlier days', () => {
    expect(renderContent({ shots: [shot({ timestamp: EARLIER })], period: 'today' })).toContain('No shots today');
    expect(renderContent({ shots: [] })).toContain('No shots yet');
  });

  it('says that the map is an estimate', () => {
    expect(renderContent()).toContain('Curve is not shown');
  });
});

describe('DispersionSvg', () => {
  const size = { width: 600, height: 300, rem: 16 };

  function renderMap(shots: HistoryShot[]) {
    const [club] = groupByClub(toDispersionPoints(shots, 'imperial', NOW));
    return renderToString(<DispersionSvg club={club} extent={sharedExtent([club])} label="7 Iron" size={size} />);
  }

  it('fills shots of today and leaves earlier ones hollow', () => {
    const html = renderMap([shot(), shot({ timestamp: EARLIER })]);
    expect(count(html, /class="dispersion-map__dot dispersion-map__dot--today"/g)).toBe(1);
    expect(count(html, /class="dispersion-map__dot"/g)).toBe(1);
  });

  it('draws a shot with no direction at the edge, not on the target line', () => {
    const html = renderMap([shot({ direction_deg: null })]);
    expect(count(html, /dispersion-map__unmeasured/g)).toBeGreaterThan(0);
    expect(html).not.toContain('dispersion-map__dot');
    expect(html).not.toContain('dispersion-map__center');
  });

  it('puts right of target on the right', () => {
    const xOf = (direction: number) =>
      Number(/cx="([\d.]+)"/.exec(renderMap([shot({ direction_deg: direction })]))![1]);
    expect(xOf(3)).toBeGreaterThan(xOf(0));
    expect(xOf(-3)).toBeLessThan(xOf(0));
  });
});
