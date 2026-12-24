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
  defaultPublicGroups?: DefaultPrivateGroup[];
  defaultPrivateGroups?: DefaultPrivateGroup[];
}

export type GroupPrivacy = 'public' | 'private';
export type GroupFilter = 'all' | 'public' | 'private';

export interface ManagedGroup {
  id: string;
  name: string;
  url: string;
  slug: string;
  privacy: GroupPrivacy;
  lastCheckedAt?: string;
  addedAt?: string;
  isDefault?: boolean;
}

export type PrivateGroup = ManagedGroup;

export interface GroupChangeEvent {
  id: string;
  action: 'added' | 'removed';
  groupName: string;
  groupUrl: string;
  slug: string;
  privacy: GroupPrivacy;
  timestamp: string;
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

export interface AppVersionInfo {
  versionName: string;
  versionCode: number;
}

export interface AppUpdateInfo {
  latestVersionName: string;
  latestVersionCode: number;
  downloadUrl: string;
  releaseUrl: string;
  releaseNotes: string;
  publishedAt: string;
  hasUpdate: boolean;
}

export type AppTab = 'feed' | 'private' | 'settings';
export type FeedFilter = 'all' | 'unread' | 'bookmarked';
