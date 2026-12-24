export interface TuitionPost {
  id: string;
  groupName: string;
  groupUrl: string;
  text: string;
  url: string;
  publishedAt: string;
  matchedKeywords: string[];
  source: string;
}

export interface DefaultPrivateGroup {
  name: string;
  url: string;
}

export interface FeedResponse {
  updatedAt: string;
  totalPosts: number;
  posts: TuitionPost[];
  defaultPrivateGroups?: DefaultPrivateGroup[];
}

export interface PrivateGroup {
  id: string;
  name: string;
  url: string;
  slug: string;
  lastCheckedAt?: string;
}

export interface AppSettings {
  feedUrl: string;
  syncEnabled: boolean;
  intervalMinutes: number;
  privateReminderEnabled: boolean;
  privateReminderHours: number;
  customKeywords: string[];
}

export interface NativeSyncStatus {
  lastSyncAt: string;
  lastStatus: string;
  lastError: string;
  lastNewCount: number;
  seenCount: number;
  notificationsGranted: boolean;
}

export type AppTab = 'feed' | 'private' | 'settings';
export type FeedFilter = 'all' | 'unread' | 'bookmarked';
