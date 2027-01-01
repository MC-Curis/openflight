import { useRef } from 'react';
import { useDragScroll } from '../../hooks/useDragScroll';
import { useI18n } from '../../i18n/useI18n';

interface ClubFilterChipsProps {
  clubs: ReadonlyArray<{ id: string; count: number }>;
  /** Null means every club. */
  selected: string | null;
  onSelect: (club: string | null) => void;
}

/** One-line club filter: All stays pinned, the clubs drag sideways. */
export function ClubFilterChips({ clubs, selected, onSelect }: ClubFilterChipsProps) {
  const { t } = useI18n();
  const chipRef = useRef<HTMLDivElement>(null);
  const chipScroll = useDragScroll(chipRef, 'x');
  const total = clubs.reduce((sum, club) => sum + club.count, 0);

  return (
    <div className="stats-panel__chips" role="group" aria-label={t('stats.filterByClub')}>
      <button
        type="button"
        className={`panel-chip${selected === null ? ' panel-chip--active' : ''}`}
        aria-pressed={selected === null}
        onClick={() => onSelect(null)}
      >
        {t('stats.all', { count: total })}
      </button>
      <div className="panel-chips stats-panel__chip-scroll" ref={chipRef} {...chipScroll}>
        {clubs.map((club) => (
          <button
            key={club.id}
            type="button"
            className={`panel-chip${selected === club.id ? ' panel-chip--active' : ''}`}
            aria-pressed={selected === club.id}
            onClick={() => onSelect(club.id)}
          >
            {club.id.toUpperCase()} ({club.count})
          </button>
        ))}
      </div>
    </div>
  );
}
