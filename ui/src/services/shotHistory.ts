import type { HistoryShot } from '../utils/dispersion';

/** Every saved shot of one profile, from all sessions, oldest first. */
export async function fetchShotHistory(profileId: string, signal?: AbortSignal): Promise<HistoryShot[]> {
  const response = await fetch(`/api/shots/history?profile_id=${encodeURIComponent(profileId)}`, {
    signal,
  });
  if (!response.ok) {
    throw new Error(`Shot history request failed (${response.status})`);
  }
  const payload = (await response.json()) as { shots?: HistoryShot[] };
  if (!Array.isArray(payload.shots)) {
    throw new Error('Shot history response was incomplete');
  }
  return payload.shots;
}
