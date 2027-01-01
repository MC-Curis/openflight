import { useMemo, useRef, useState } from 'react';
import { getClubName } from '../../data/clubs';
import { useDragScroll } from '../../hooks/useDragScroll';
import { useShotHistory } from '../../hooks/useShotHistory';
import { useI18n } from '../../i18n/useI18n';
import { getHtmlLang } from '../../i18n';
import { useUnitPreference } from '../../state/useUnitPreference';
import {
  groupByClub,
  sharedExtent,
  toDispersionPoints,
  type ClubDispersion,
  type DispersionPoint,
  type HistoryShot,
} from '../../utils/dispersion';
import { formatSpeed, getDistanceUnit, getSpeedUnit } from '../../utils/units';
import { MetricCard } from '../ui/MetricCard';
import { SegmentedControl } from '../ui/SegmentedControl';
import { ClubFilterChips } from './ClubFilterChips';
import { DispersionMap } from './DispersionMap';
import { PanelHeader } from './PanelHeader';

type Period = 'today' | 'all';

interface SpreadPanelProps {
  activeClub: string;
  profileId: string;
  profileName: string;
}

/** Where the shots land, by club, from every saved session. */
export function SpreadPanel({ activeClub, profileId, profileName }: SpreadPanelProps) {
  const { t } = useI18n();
  const history = useShotHistory(profileId);
  const [period, setPeriod] = useState<Period>('all');

  return (
    <div className="panel">
      <PanelHeader
        title={t('nav.spread')}
        subtitle={profileName}
        actions={
          <div className="spread-panel__period">
            <SegmentedControl
              ariaLabel={t('spread.period')}
              value={period}
              options={[
                { id: 'today', label: t('spread.today') },
                { id: 'all', label: t('spread.allTime') },
              ]}
              onChange={setPeriod}
            />
          </div>
        }
      />
      <div className="panel__body spread-panel">
        {history.status === 'ready' ? (
          // Keyed so a profile or club change starts from that club again.
          <SpreadContent
            key={`${profileId}:${activeClub}`}
            shots={history.shots}
            activeClub={activeClub}
            period={period}
          />
        ) : (
          <EmptyState
            title={t(history.status === 'error' ? 'spread.loadError' : 'spread.loading')}
            detail={history.status === 'error' ? t('spread.loadErrorDetail') : ''}
          />
        )}
      </div>
    </div>
  );
}

function EmptyState({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="panel__body--empty spread-panel__empty">
      <span className="panel__empty-title">{title}</span>
      {detail ? <span className="panel__empty-detail">{detail}</span> : null}
    </div>
  );
}

interface SpreadContentProps {
  shots: HistoryShot[];
  activeClub: string;
  period: Period;
}

/** Everything below the header, once the history is loaded. */
export function SpreadContent({ shots, activeClub, period }: SpreadContentProps) {
  const { t } = useI18n();
  const { unitSystem } = useUnitPreference();
  const [chosenClub, setChosenClub] = useState<string | null>(activeClub);
  const [selectedTimestamp, setSelectedTimestamp] = useState<string | null>(null);

  const clubs = useMemo(() => {
    const points = toDispersionPoints(shots, unitSystem, new Date());
    return groupByClub(period === 'today' ? points.filter((point) => point.isToday) : points);
  }, [shots, unitSystem, period]);

  if (clubs.length === 0) {
    return (
      <EmptyState
        title={t(period === 'today' && shots.length > 0 ? 'spread.noneToday' : 'stats.noShots')}
        detail={t('spread.noShotsDetail')}
      />
    );
  }

  // The chosen club can have no shots in this period; show every club then.
  const club = clubs.find((candidate) => candidate.club === chosenClub) ?? null;
  const selectedShot = club?.points.find((point) => point.timestamp === selectedTimestamp) ?? null;

  const chooseClub = (next: string | null) => {
    setChosenClub(next);
    setSelectedTimestamp(null);
  };

  return (
    <>
      <ClubFilterChips
        clubs={clubs.map(({ club: id, points }) => ({ id, count: points.length }))}
        selected={club?.club ?? null}
        onSelect={chooseClub}
      />
      {club ? (
        <ClubDetail club={club} selectedTimestamp={selectedTimestamp} onSelectShot={setSelectedTimestamp} />
      ) : (
        <ClubOverview clubs={clubs} onSelectClub={chooseClub} />
      )}
      {selectedShot ? <ShotDetail shot={selectedShot} /> : <Legend showPeriod={period === 'all'} />}
    </>
  );
}

function useClubLabel() {
  const { t } = useI18n();
  const { unitSystem } = useUnitPreference();
  const unit = getDistanceUnit(unitSystem);
  return ({ club, points, shortest, longest, sideSpread }: ClubDispersion) =>
    t('spread.mapAria', {
      club: getClubName(club),
      count: points.length,
      shortest: Math.round(shortest),
      longest: Math.round(longest),
      spread: sideSpread === null ? '—' : Math.round(sideSpread),
      unit,
    });
}

/** All clubs side by side at one scale, longest first. Tap one to open it. */
function ClubOverview({ clubs, onSelectClub }: { clubs: ClubDispersion[]; onSelectClub: (club: string) => void }) {
  const { unitSystem } = useUnitPreference();
  const scrollRef = useRef<HTMLDivElement>(null);
  const dragScroll = useDragScroll(scrollRef, 'x');
  const clubLabel = useClubLabel();
  const extent = sharedExtent(clubs);

  return (
    <div className="spread-panel__overview" ref={scrollRef} {...dragScroll}>
      {clubs.map((club) => (
        <button key={club.club} type="button" className="spread-panel__club" onClick={() => onSelectClub(club.club)}>
          <span className="spread-panel__club-name">{getClubName(club.club)}</span>
          <span className="spread-panel__club-carry">
            {Math.round(club.averageCarry)} {getDistanceUnit(unitSystem)}
          </span>
          <DispersionMap club={club} extent={extent} label={clubLabel(club)} />
        </button>
      ))}
    </div>
  );
}

/** One club: a large map that answers taps, and its numbers. */
function ClubDetail({
  club,
  selectedTimestamp,
  onSelectShot,
}: {
  club: ClubDispersion;
  selectedTimestamp: string | null;
  onSelectShot: (timestamp: string | null) => void;
}) {
  const { t } = useI18n();
  const { unitSystem } = useUnitPreference();
  const clubLabel = useClubLabel();
  const unit = getDistanceUnit(unitSystem);

  return (
    <div className="spread-panel__detail">
      <DispersionMap
        club={club}
        extent={sharedExtent([club])}
        label={clubLabel(club)}
        selectedTimestamp={selectedTimestamp}
        onSelect={onSelectShot}
      />
      <div className="spread-panel__numbers">
        <MetricCard
          label={t('stats.avgCarry')}
          value={Math.round(club.averageCarry)}
          unit={unit}
          labelPosition="above"
        />
        <MetricCard
          label={t('spread.carryRange')}
          value={`${Math.round(club.shortest)}–${Math.round(club.longest)}`}
          unit={unit}
          labelPosition="above"
        />
        <MetricCard
          label={t('spread.sideToSide')}
          value={club.sideSpread === null ? '—' : Math.round(club.sideSpread)}
          unit={club.sideSpread === null ? undefined : unit}
          labelPosition="above"
        />
      </div>
    </div>
  );
}

function Legend({ showPeriod }: { showPeriod: boolean }) {
  const { t } = useI18n();
  return (
    <div className="spread-panel__strip">
      {showPeriod ? (
        <>
          <span className="spread-panel__key spread-panel__key--today">{t('spread.today')}</span>
          <span className="spread-panel__key">{t('spread.earlier')}</span>
        </>
      ) : null}
      <span className="spread-panel__key spread-panel__key--unmeasured">{t('spread.noDirection')}</span>
      <span className="spread-panel__note">{t('spread.note')}</span>
    </div>
  );
}

function ShotDetail({ shot }: { shot: DispersionPoint }) {
  const { t } = useI18n();
  const { unitSystem } = useUnitPreference();
  const unit = getDistanceUnit(unitSystem);
  const when = new Date(shot.timestamp).toLocaleString(getHtmlLang(), {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

  let direction = t('spread.noDirection');
  if (shot.side !== null) {
    const distance = Math.round(Math.abs(shot.side));
    direction =
      distance === 0
        ? t('spread.onLine')
        : t(shot.side < 0 ? 'spread.leftBy' : 'spread.rightBy', { distance: `${distance} ${unit}` });
  }

  return (
    <div className="spread-panel__strip spread-panel__strip--shot" role="status">
      <strong>{t('spread.carryOf', { distance: `${Math.round(shot.carry)} ${unit}` })}</strong>
      <strong>{direction}</strong>
      {shot.ballSpeedMph === null ? null : (
        <span>
          {t('spread.ballOf', { speed: `${formatSpeed(shot.ballSpeedMph, unitSystem)} ${getSpeedUnit(unitSystem)}` })}
        </span>
      )}
      <span>{when}</span>
    </div>
  );
}
