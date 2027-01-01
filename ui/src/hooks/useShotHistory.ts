import { useEffect, useState } from 'react';
import { fetchShotHistory } from '../services/shotHistory';
import { useShotStore } from '../stores/useShotStore';
import type { HistoryShot } from '../utils/dispersion';

export type ShotHistory = { status: 'loading' | 'error' } | { status: 'ready'; shots: HistoryShot[] };

/**
 * One profile's saved shots, loaded again whenever the server says they
 * changed. Shots already on screen stay there while it reloads.
 */
export function useShotHistory(profileId: string): ShotHistory {
  const historyVersion = useShotStore((state) => state.historyVersion);
  const [loaded, setLoaded] = useState<{ profileId: string; shots: HistoryShot[] | null } | null>(null);

  useEffect(() => {
    if (!profileId) return;
    const controller = new AbortController();
    fetchShotHistory(profileId, controller.signal).then(
      (shots) => setLoaded({ profileId, shots }),
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.error('Could not load shot history:', error);
        setLoaded((previous) => (previous?.profileId === profileId ? previous : { profileId, shots: null }));
      }
    );
    return () => controller.abort();
  }, [profileId, historyVersion]);

  if (loaded?.profileId !== profileId) return { status: 'loading' };
  return loaded.shots === null ? { status: 'error' } : { status: 'ready', shots: loaded.shots };
}
