import type { AppSettings, FeedResponse, PrivateGroup } from '../types';

const KEYS = {
  settings: 'ict_radar_settings_v1',
  privateGroups: 'ict_radar_private_groups_v1',
  readIds: 'ict_radar_read_ids_v1',
  bookmarkedIds: 'ict_radar_bookmarked_ids_v1',
  cachedFeed: 'ict_radar_cached_feed_v1',
} as const;

export const DEFAULT_SETTINGS: AppSettings = {
  feedUrl: '',
  syncEnabled: false,
  intervalMinutes: 30,
  privateReminderEnabled: false,
  privateReminderHours: 4,
  customKeywords: ['ICT', 'আইসিটি', 'HSC ICT'],
};

function safeReadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWriteJson<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors in restricted webviews.
  }
}

export function loadSettings(): AppSettings {
  const saved = safeReadJson<Partial<AppSettings>>(KEYS.settings, {});
  const interval = Number(saved.intervalMinutes);
  const reminderHours = Number(saved.privateReminderHours);
  return {
    feedUrl: typeof saved.feedUrl === 'string' ? saved.feedUrl.trim() : '',
    syncEnabled: Boolean(saved.syncEnabled),
    intervalMinutes: [15, 30, 60, 180].includes(interval) ? interval : 30,
    privateReminderEnabled: Boolean(saved.privateReminderEnabled),
    privateReminderHours: [3, 4, 6].includes(reminderHours) ? reminderHours : 4,
    customKeywords:
      Array.isArray(saved.customKeywords) && saved.customKeywords.length > 0
        ? saved.customKeywords.filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
        : [...DEFAULT_SETTINGS.customKeywords],
  };
}

export function saveSettings(settings: AppSettings): void {
  safeWriteJson(KEYS.settings, settings);
}

export function loadPrivateGroups(): PrivateGroup[] {
  const list = safeReadJson<PrivateGroup[]>(KEYS.privateGroups, []);
  if (!Array.isArray(list)) return [];
  return list.filter((g) => g && typeof g.id === 'string' && typeof g.slug === 'string');
}

export function savePrivateGroups(groups: PrivateGroup[]): void {
  safeWriteJson(KEYS.privateGroups, groups);
}

export function loadIdSet(kind: 'read' | 'bookmarked'): Set<string> {
  const key = kind === 'read' ? KEYS.readIds : KEYS.bookmarkedIds;
  const arr = safeReadJson<string[]>(key, []);
  return new Set(Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : []);
}

export function saveIdSet(kind: 'read' | 'bookmarked', set: Set<string>): void {
  const key = kind === 'read' ? KEYS.readIds : KEYS.bookmarkedIds;
  const arr = Array.from(set).slice(-600);
  safeWriteJson(key, arr);
}

export function loadCachedFeed(): FeedResponse | null {
  const cached = safeReadJson<FeedResponse | null>(KEYS.cachedFeed, null);
  if (!cached || !Array.isArray(cached.posts)) return null;
  return cached;
}

export function saveCachedFeed(feed: FeedResponse): void {
  safeWriteJson(KEYS.cachedFeed, feed);
}

/**
 * Extracts a Facebook group slug or numeric ID from URLs like:
 * - https://www.facebook.com/groups/dhakatuition/
 * - https://m.facebook.com/groups/123456789012345?ref=share
 * - https://fb.com/groups/hscictbd/posts/99999/
 * - 123456789012345 (bare numeric ID)
 */
export function extractFacebookGroupSlug(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;

  if (/^\d{5,}$/.test(raw)) {
    return raw;
  }

  let candidate = raw;
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  try {
    const parsed = new URL(candidate);
    const host = parsed.hostname.toLowerCase();
    const isFacebookHost =
      host === 'facebook.com' ||
      host.endsWith('.facebook.com') ||
      host === 'fb.com' ||
      host.endsWith('.fb.com');
    if (!isFacebookHost) return null;

    const parts = parsed.pathname.split('/').filter(Boolean);
    const groupsIndex = parts.findIndex((p) => p.toLowerCase() === 'groups');
    if (groupsIndex >= 0 && parts[groupsIndex + 1]) {
      const slug = parts[groupsIndex + 1].trim();
      if (slug && slug.toLowerCase() !== 'feed' && slug.toLowerCase() !== 'discover') {
        return slug;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function buildFacebookGroupSearchUrl(slug: string, query: string): string {
  return `https://www.facebook.com/groups/${encodeURIComponent(slug)}/search/?q=${encodeURIComponent(
    query.trim()
  )}`;
}

export function buildFacebookGroupRecentUrl(slug: string): string {
  return `https://www.facebook.com/groups/${encodeURIComponent(slug)}/?sorting_setting=CHRONOLOGICAL`;
}

export function buildFacebookGroupUrl(slug: string): string {
  return `https://www.facebook.com/groups/${encodeURIComponent(slug)}/`;
}
