import groupsConfig from '../../config/groups.json';
import type {
  AppSettings,
  FeedResponse,
  GroupChangeEvent,
  GroupPrivacy,
  ManagedGroup,
  PrivateGroup,
} from '../types';

const KEYS = {
  settings: 'ict_radar_settings_v1',
  privateGroups: 'ict_radar_private_groups_v1',
  managedGroups: 'ict_radar_managed_groups_v2',
  groupsSeeded: 'ict_radar_groups_seeded_v2',
  groupChangeLog: 'ict_radar_group_log_v1',
  readIds: 'ict_radar_read_ids_v1',
  bookmarkedIds: 'ict_radar_bookmarked_ids_v1',
  cachedFeed: 'ict_radar_cached_feed_v1',
} as const;

export const DEFAULT_FEED_URL = 'https://abid45342.github.io/ict-tuition-radar/feed.json';
const MAX_GROUP_LOG = 25;

export const DEFAULT_SETTINGS: AppSettings = {
  feedUrl: DEFAULT_FEED_URL,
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
    feedUrl:
      typeof saved.feedUrl === 'string' && saved.feedUrl.trim().length > 0
        ? saved.feedUrl.trim()
        : typeof saved.feedUrl === 'string'
        ? ''
        : DEFAULT_SETTINGS.feedUrl,
    syncEnabled: Boolean(saved.syncEnabled),
    intervalMinutes: [1, 15, 30, 60, 180].includes(interval) ? interval : 30,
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

interface RawConfigGroup {
  name?: string;
  url?: string;
  enabled?: boolean;
}

export function buildBundledDefaultGroups(): ManagedGroup[] {
  const result: ManagedGroup[] = [];
  const seen = new Set<string>();
  const nowIso = new Date().toISOString();

  const pushGroup = (item: RawConfigGroup, privacy: GroupPrivacy, idx: number): void => {
    const rawUrl = typeof item?.url === 'string' ? item.url.trim() : '';
    if (!rawUrl || rawUrl.includes('REPLACE_WITH_')) return;
    if (privacy === 'public' && item.enabled === false) return;
    const slug = extractFacebookGroupSlug(rawUrl);
    if (!slug) return;
    const key = slug.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const name =
      typeof item?.name === 'string' && item.name.trim()
        ? item.name.trim()
        : `Facebook Group (${slug})`;
    result.push({
      id: `def-${privacy}-${idx}-${key}`,
      name,
      slug,
      url: buildFacebookGroupUrl(slug),
      privacy,
      addedAt: nowIso,
      isDefault: true,
    });
  };

  const pubList = Array.isArray(groupsConfig.public_groups)
    ? (groupsConfig.public_groups as RawConfigGroup[])
    : [];
  const privList = Array.isArray(groupsConfig.private_groups)
    ? (groupsConfig.private_groups as RawConfigGroup[])
    : [];

  pubList.forEach((g, idx) => pushGroup(g, 'public', idx));
  privList.forEach((g, idx) => pushGroup(g, 'private', idx));
  return result;
}

function normalizeStoredGroup(raw: Partial<ManagedGroup>): ManagedGroup | null {
  if (!raw || typeof raw.id !== 'string' || typeof raw.slug !== 'string') return null;
  const slug = raw.slug.trim();
  if (!slug) return null;
  const privacy: GroupPrivacy = raw.privacy === 'private' ? 'private' : 'public';
  return {
    id: raw.id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : `Facebook Group (${slug})`,
    slug,
    url: buildFacebookGroupUrl(slug),
    privacy,
    lastCheckedAt: typeof raw.lastCheckedAt === 'string' ? raw.lastCheckedAt : undefined,
    addedAt: typeof raw.addedAt === 'string' ? raw.addedAt : undefined,
    isDefault: Boolean(raw.isDefault),
  };
}

export function loadManagedGroups(): ManagedGroup[] {
  let isSeeded = false;
  try {
    isSeeded = localStorage.getItem(KEYS.groupsSeeded) === '1';
  } catch {
    isSeeded = false;
  }

  if (isSeeded) {
    const list = safeReadJson<Partial<ManagedGroup>[]>(KEYS.managedGroups, []);
    if (!Array.isArray(list)) return [];
    return list
      .map(normalizeStoredGroup)
      .filter((g): g is ManagedGroup => g !== null);
  }

  // First load: seed with bundled 46 public tuition groups + migrate legacy v1 private groups
  const defaults = buildBundledDefaultGroups();
  const seen = new Set(defaults.map((g) => g.slug.toLowerCase()));
  const legacy = safeReadJson<Partial<PrivateGroup>[]>(KEYS.privateGroups, []);
  const migrated: ManagedGroup[] = [];

  if (Array.isArray(legacy)) {
    for (const item of legacy) {
      if (!item || typeof item.slug !== 'string') continue;
      const slug = item.slug.trim();
      if (!slug || seen.has(slug.toLowerCase())) continue;
      seen.add(slug.toLowerCase());
      migrated.push({
        id: typeof item.id === 'string' ? item.id : `mig-${Date.now()}-${slug}`,
        name:
          typeof item.name === 'string' && item.name.trim()
            ? item.name.trim()
            : `Facebook Group (${slug})`,
        slug,
        url: buildFacebookGroupUrl(slug),
        privacy: 'private',
        lastCheckedAt: typeof item.lastCheckedAt === 'string' ? item.lastCheckedAt : undefined,
        addedAt: new Date().toISOString(),
        isDefault: false,
      });
    }
  }

  const combined = [...migrated, ...defaults];
  saveManagedGroups(combined);
  try {
    localStorage.setItem(KEYS.groupsSeeded, '1');
  } catch {
    // Ignore restricted webview storage errors.
  }
  return combined;
}

export function saveManagedGroups(groups: ManagedGroup[]): void {
  safeWriteJson(KEYS.managedGroups, groups);
  try {
    localStorage.setItem(KEYS.groupsSeeded, '1');
  } catch {
    // Ignore restricted webview storage errors.
  }
}

export function loadPrivateGroups(): PrivateGroup[] {
  return loadManagedGroups();
}

export function savePrivateGroups(groups: PrivateGroup[]): void {
  saveManagedGroups(groups);
}

export function loadGroupChangeLog(): GroupChangeEvent[] {
  const arr = safeReadJson<GroupChangeEvent[]>(KEYS.groupChangeLog, []);
  if (!Array.isArray(arr)) return [];
  return arr
    .filter(
      (e): e is GroupChangeEvent =>
        Boolean(e) &&
        typeof e.id === 'string' &&
        (e.action === 'added' || e.action === 'removed') &&
        typeof e.groupName === 'string' &&
        typeof e.groupUrl === 'string'
    )
    .slice(0, MAX_GROUP_LOG);
}

export function saveGroupChangeLog(events: GroupChangeEvent[]): void {
  safeWriteJson(KEYS.groupChangeLog, events.slice(0, MAX_GROUP_LOG));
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
