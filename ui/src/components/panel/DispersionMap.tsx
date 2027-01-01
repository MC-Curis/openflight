import { useRef, type MouseEvent } from 'react';
import { useElementSize, type ElementSize } from '../../hooks/useElementSize';
import { useI18n } from '../../i18n/useI18n';
import { gridValues, type ClubDispersion, type DispersionPoint, type MapExtent } from '../../utils/dispersion';

/** A finger lands this close to the dot it meant. */
const TAP_RADIUS_REM = 1.6;

interface DispersionMapProps {
  club: ClubDispersion;
  extent: MapExtent;
  /** Describes the map to a screen reader. */
  label: string;
  selectedTimestamp?: string | null;
  /** Called with the nearest shot, or null for a tap on empty ground. Omit for a picture only. */
  onSelect?: (timestamp: string | null) => void;
}

/** Landing spots of one club seen from above, target at the top, same scale both ways. */
export function DispersionMap(props: DispersionMapProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const size = useElementSize(boxRef);

  return (
    <div className="dispersion-map" ref={boxRef}>
      {size && size.width > 0 && size.height > 0 ? <DispersionSvg {...props} size={size} /> : null}
    </div>
  );
}

export function DispersionSvg({
  club,
  extent,
  label,
  selectedTimestamp = null,
  onSelect,
  size,
}: DispersionMapProps & { size: ElementSize }) {
  const { t } = useI18n();
  const { width, height, rem } = size;
  const plot = { left: 1.9 * rem, right: width - 0.9 * rem, top: 0.4 * rem, bottom: height - 1.3 * rem };
  const plotWidth = Math.max(1, plot.right - plot.left);
  const plotHeight = Math.max(1, plot.bottom - plot.top);
  // One scale for both directions, or a tight group would look wide.
  const scale = Math.min(plotWidth / (2 * extent.halfSide), plotHeight / (2 * extent.halfDepth));
  const middleCarry = (club.shortest + club.longest) / 2;
  const x = (side: number) => (plot.left + plot.right) / 2 + side * scale;
  const y = (carry: number) => (plot.top + plot.bottom) / 2 - (carry - middleCarry) * scale;

  const halfSide = plotWidth / 2 / scale;
  const halfDepth = plotHeight / 2 / scale;
  const carryLines = gridValues(
    Math.max(0, middleCarry - halfDepth),
    middleCarry + halfDepth,
    plotHeight / (2.2 * rem)
  );
  const sideLabels = gridValues(-halfSide, halfSide, Math.min(8, plotWidth / (1.6 * rem)));

  const unmeasuredX = plot.left + 0.45 * rem;
  const centerOf = (point: DispersionPoint) => ({
    cx: point.side === null ? unmeasuredX : x(point.side),
    cy: y(point.carry),
  });
  const dots = club.points.filter((point) => point.side !== null);
  const unmeasured = club.points.filter((point) => point.side === null);
  const selected = club.points.find((point) => point.timestamp === selectedTimestamp);
  const radius = 0.3 * rem;

  const handleClick = (event: MouseEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const tap = { x: event.clientX - box.left, y: event.clientY - box.top };
    let nearest: string | null = null;
    let nearestDistance = TAP_RADIUS_REM * rem;
    for (const point of club.points) {
      const { cx, cy } = centerOf(point);
      const distance = Math.hypot(cx - tap.x, cy - tap.y);
      if (distance < nearestDistance) {
        nearest = point.timestamp;
        nearestDistance = distance;
      }
    }
    onSelect?.(nearest);
  };

  return (
    <svg
      className="dispersion-map__svg"
      width={width}
      height={height}
      role="img"
      aria-label={label}
      onClick={onSelect ? handleClick : undefined}
    >
      {carryLines.map((value) => (
        <g key={value}>
          <line className="dispersion-map__grid" x1={plot.left} x2={plot.right} y1={y(value)} y2={y(value)} />
          <text className="dispersion-map__tick" x={plot.left - 0.35 * rem} y={y(value)} dy="0.35em" textAnchor="end">
            {value}
          </text>
        </g>
      ))}
      {sideLabels.map((value) => (
        <text key={value} className="dispersion-map__tick" x={x(value)} y={height - 0.3 * rem} textAnchor="middle">
          {value === 0 ? '0' : t(value < 0 ? 'spread.tickLeft' : 'spread.tickRight', { n: Math.abs(value) })}
        </text>
      ))}
      <line className="dispersion-map__target" x1={x(0)} x2={x(0)} y1={plot.top} y2={plot.bottom} />
      {unmeasured.map((point) => (
        <line
          key={point.timestamp}
          className={`dispersion-map__unmeasured${point.isToday ? ' dispersion-map__unmeasured--today' : ''}`}
          x1={plot.left}
          x2={plot.left + 0.9 * rem}
          y1={y(point.carry)}
          y2={y(point.carry)}
        />
      ))}
      {dots.map((point) => (
        <circle
          key={point.timestamp}
          className={`dispersion-map__dot${point.isToday ? ' dispersion-map__dot--today' : ''}`}
          {...centerOf(point)}
          r={radius}
        />
      ))}
      {club.center && dots.length > 1 ? (
        <path
          className="dispersion-map__center"
          d={`M${x(club.center.side)} ${y(club.center.carry) - 0.5 * rem}v${rem}M${x(club.center.side) - 0.5 * rem} ${y(club.center.carry)}h${rem}`}
        />
      ) : null}
      {selected ? (
        <circle className="dispersion-map__selected" {...centerOf(selected)} r={radius + 0.25 * rem} />
      ) : null}
    </svg>
  );
}
