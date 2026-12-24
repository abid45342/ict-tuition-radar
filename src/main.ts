import './styles.css';
import { fetchDemoFeed, fetchFeed } from './services/feed';
import { isNativeAndroid, nativeBridge } from './services/nativeBridge';
import { checkForAppUpdate } from './services/update';
import {
  buildBundledDefaultGroups,
  buildFacebookGroupRecentUrl,
  buildFacebookGroupSearchUrl,
  buildFacebookGroupUrl,
  extractFacebookGroupSlug,
  loadCachedFeed,
  loadGroupChangeLog,
  loadIdSet,
  loadManagedGroups,
  loadSettings,
  saveCachedFeed,
  saveGroupChangeLog,
  saveIdSet,
  saveManagedGroups,
  saveSettings,
} from './services/storage';
import type {
  AppSettings,
  AppTab,
  AppUpdateInfo,
  AppVersionInfo,
  FeedFilter,
  FeedResponse,
  GroupChangeEvent,
  GroupFilter,
  GroupPrivacy,
  ManagedGroup,
  NativeSyncStatus,
  TuitionPost,
} from './types';

interface AppState {
  tab: AppTab;
  filter: FeedFilter;
  groupFilter: GroupFilter;
  groupSearchQuery: string;
  newGroupPrivacy: GroupPrivacy;
  settings: AppSettings;
  feed: FeedResponse | null;
  groups: ManagedGroup[];
  groupChangeLog: GroupChangeEvent[];
  lastGroupChange: GroupChangeEvent | null;
  lastRemovedGroup: ManagedGroup | null;
  readIds: Set<string>;
  bookmarkedIds: Set<string>;
  syncStatus: NativeSyncStatus | null;
  appInfo: AppVersionInfo;
  updateInfo: AppUpdateInfo | null;
  checkingUpdate: boolean;
  updateError: string;
  updateBannerDismissed: boolean;
  loadingFeed: boolean;
  feedError: string;
  toastMessage: string;
  usingDemo: boolean;
}

const state: AppState = {
  tab: 'feed',
  filter: 'all',
  groupFilter: 'all',
  groupSearchQuery: '',
  newGroupPrivacy: 'public',
  settings: loadSettings(),
  feed: loadCachedFeed(),
  groups: loadManagedGroups(),
  groupChangeLog: loadGroupChangeLog(),
  lastGroupChange: null,
  lastRemovedGroup: null,
  readIds: loadIdSet('read'),
  bookmarkedIds: loadIdSet('bookmarked'),
  syncStatus: null,
  appInfo: { versionName: '1.0.0', versionCode: 1 },
  updateInfo: null,
  checkingUpdate: false,
  updateError: '',
  updateBannerDismissed: false,
  loadingFeed: false,
  feedError: '',
  toastMessage: '',
  usingDemo: false,
};

let toastTimer: number | undefined;
let foregroundSyncTimer: number | undefined;
const appRoot = document.getElementById('app')!;

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(msg: string): void {
  state.toastMessage = msg;
  const el = document.getElementById('toast-banner');
  if (el) {
    el.textContent = msg;
    el.classList.add('show');
  }
  if (toastTimer !== undefined) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    const t = document.getElementById('toast-banner');
    if (t) t.classList.remove('show');
  }, 3000);
}

function formatRelativeBn(iso: string): string {
  if (!iso) return 'সময় অজানা';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 60) return 'এইমাত্র';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} মিনিট আগে`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} ঘণ্টা আগে`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) return `${diffDay} দিন আগে`;
  return new Date(ts).toLocaleDateString('bn-BD');
}

function formatTimestamp(iso: string): string {
  if (!iso) return 'কখনো না';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  return new Date(ts).toLocaleString('bn-BD', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getAllPosts(): TuitionPost[] {
  return state.feed?.posts ?? [];
}

function getUnreadCount(): number {
  return getAllPosts().filter((p) => !state.readIds.has(p.id)).length;
}

function getFilteredPosts(): TuitionPost[] {
  const posts = getAllPosts();
  if (state.filter === 'unread') {
    return posts.filter((p) => !state.readIds.has(p.id));
  }
  if (state.filter === 'bookmarked') {
    return posts.filter((p) => state.bookmarkedIds.has(p.id));
  }
  return posts;
}

async function refreshSyncStatus(): Promise<void> {
  try {
    state.syncStatus = await nativeBridge.getSyncStatus();
  } catch {
    state.syncStatus = null;
  }
}

function manageForegroundSyncTimer(): void {
  if (foregroundSyncTimer !== undefined) {
    window.clearInterval(foregroundSyncTimer);
    foregroundSyncTimer = undefined;
  }
  if (
    state.settings.syncEnabled &&
    state.settings.intervalMinutes === 1 &&
    Boolean(state.settings.feedUrl)
  ) {
    foregroundSyncTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !state.loadingFeed) {
        void loadLiveFeed(true);
      }
    }, 60_000);
  }
}

async function pushNativeConfig(): Promise<void> {
  manageForegroundSyncTimer();
  await nativeBridge.configureSync({
    feedUrl: state.settings.feedUrl,
    enabled: state.settings.syncEnabled,
    intervalMinutes: state.settings.intervalMinutes,
    privateReminderEnabled: state.settings.privateReminderEnabled,
    privateReminderHours: state.settings.privateReminderHours,
    privateGroupCount: state.groups.length,
  });
  await refreshSyncStatus();
}

async function loadLiveFeed(silent = false): Promise<void> {
  if (!state.settings.feedUrl) {
    if (!silent) showToast('আগে সেটিংস থেকে আপনার feed.json লিংক দিন অথবা ডেমো দেখুন।');
    return;
  }
  state.loadingFeed = true;
  state.feedError = '';
  render();
  try {
    const prevUpdatedAt = state.feed?.updatedAt ?? '';
    const prevIds = new Set((state.feed?.posts ?? []).map((p) => p.id));
    const feed = await fetchFeed(state.settings.feedUrl);
    const hasNewPosts =
      prevUpdatedAt !== '' &&
      (feed.updatedAt !== prevUpdatedAt || feed.posts.some((p) => !prevIds.has(p.id)));
    state.feed = feed;
    state.usingDemo = false;
    saveCachedFeed(feed);
    if (hasNewPosts && state.settings.syncEnabled && isNativeAndroid()) {
      void nativeBridge.syncNow();
    }
    await refreshSyncStatus();
    if (!silent) showToast(`ফিড আপডেট হয়েছে — মোট ${feed.posts.length}টি পোস্ট।`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'ফিড লোড করা যায়নি।';
    state.feedError = msg;
    if (!silent) showToast(msg);
  } finally {
    state.loadingFeed = false;
    render();
  }
}

async function loadDemo(): Promise<void> {
  state.loadingFeed = true;
  state.feedError = '';
  render();
  try {
    const demo = await fetchDemoFeed();
    state.feed = demo;
    state.usingDemo = true;
    saveCachedFeed(demo);
    showToast('৩টি ডেমো ICT টিউশন পোস্ট লোড করা হয়েছে।');
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'ডেমো লোড করা যায়নি।');
  } finally {
    state.loadingFeed = false;
    render();
  }
}

async function markPostRead(id: string): Promise<void> {
  if (!state.readIds.has(id)) {
    state.readIds.add(id);
    saveIdSet('read', state.readIds);
    await nativeBridge.markSeenIds([id]);
  }
}

async function markAllRead(): Promise<void> {
  const ids = getAllPosts().map((p) => p.id);
  if (!ids.length) return;
  for (const id of ids) state.readIds.add(id);
  saveIdSet('read', state.readIds);
  await nativeBridge.markSeenIds(ids);
  showToast('সব পোস্ট দেখা হয়েছে হিসেবে চিহ্নিত করা হয়েছে।');
  render();
}

function toggleBookmark(id: string): void {
  if (state.bookmarkedIds.has(id)) {
    state.bookmarkedIds.delete(id);
    showToast('বুকমার্ক সরানো হয়েছে।');
  } else {
    state.bookmarkedIds.add(id);
    showToast('পোস্টটি বুকমার্ক করা হয়েছে।');
  }
  saveIdSet('bookmarked', state.bookmarkedIds);
  render();
}

async function openPostOnFacebook(post: TuitionPost): Promise<void> {
  await markPostRead(post.id);
  const target = post.url || post.groupUrl;
  if (!target) {
    showToast('এই পোস্টের লিংক পাওয়া যায়নি।');
    render();
    return;
  }
  await nativeBridge.openExternalUrl(target);
  render();
}

function recordGroupChange(
  action: 'added' | 'removed',
  group: Pick<ManagedGroup, 'name' | 'url' | 'slug' | 'privacy'>
): GroupChangeEvent {
  const event: GroupChangeEvent = {
    id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    action,
    groupName: group.name,
    groupUrl: group.url,
    slug: group.slug,
    privacy: group.privacy,
    timestamp: new Date().toISOString(),
  };
  state.lastGroupChange = event;
  state.groupChangeLog = [event, ...state.groupChangeLog].slice(0, 25);
  saveGroupChangeLog(state.groupChangeLog);
  return event;
}

function addGroup(name: string, rawUrl: string, privacy: GroupPrivacy): boolean {
  const slug = extractFacebookGroupSlug(rawUrl);
  if (!slug) {
    showToast('সঠিক Facebook Group লিংক অথবা Group ID দিন (যেমন facebook.com/groups/...)');
    return false;
  }
  const existing = state.groups.find((g) => g.slug.toLowerCase() === slug.toLowerCase());
  if (existing) {
    showToast(`এই গ্রুপটি আগে থেকেই যুক্ত আছে: "${existing.name}"`);
    return false;
  }
  const cleanName = name.trim() || `Facebook Group (${slug})`;
  const url = buildFacebookGroupUrl(slug);
  const newGroup: ManagedGroup = {
    id: `grp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    slug,
    url,
    privacy,
    addedAt: new Date().toISOString(),
    isDefault: false,
  };
  state.groups.unshift(newGroup);
  state.lastRemovedGroup = null;
  saveManagedGroups(state.groups);
  recordGroupChange('added', newGroup);
  void pushNativeConfig();
  showToast(`✅ নতুন গ্রুপ যুক্ত হয়েছে: "${cleanName}" (${url})`);
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  return true;
}

function removeGroup(id: string): void {
  const target = state.groups.find((g) => g.id === id);
  if (!target) return;
  state.groups = state.groups.filter((g) => g.id !== id);
  state.lastRemovedGroup = target;
  saveManagedGroups(state.groups);
  recordGroupChange('removed', target);
  void pushNativeConfig();
  showToast(`🗑️ গ্রুপ রিমুভ হয়েছে: "${target.name}" (${target.url})`);
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function undoLastRemove(): void {
  const target = state.lastRemovedGroup;
  if (!target) return;
  const exists = state.groups.some((g) => g.slug.toLowerCase() === target.slug.toLowerCase());
  if (exists) {
    state.lastRemovedGroup = null;
    showToast('এই গ্রুপটি আগে থেকেই তালিকায় আছে।');
    render();
    return;
  }
  state.groups.unshift(target);
  state.lastRemovedGroup = null;
  saveManagedGroups(state.groups);
  recordGroupChange('added', target);
  void pushNativeConfig();
  showToast(`↩️ ফিরিয়ে আনা হয়েছে: "${target.name}" (${target.url})`);
  render();
}

function getNewFeedDefaultGroups(): { name: string; url: string; privacy: GroupPrivacy }[] {
  const existingSlugs = new Set(state.groups.map((g) => g.slug.toLowerCase()));
  const out: { name: string; url: string; privacy: GroupPrivacy }[] = [];
  const collect = (
    list: { name: string; url: string }[] | undefined,
    privacy: GroupPrivacy
  ): void => {
    for (const item of list ?? []) {
      const slug = extractFacebookGroupSlug(item.url);
      if (!slug) continue;
      const key = slug.toLowerCase();
      if (existingSlugs.has(key)) continue;
      existingSlugs.add(key);
      out.push({ name: item.name, url: buildFacebookGroupUrl(slug), privacy });
    }
  };
  collect(state.feed?.defaultPublicGroups, 'public');
  collect(state.feed?.defaultPrivateGroups, 'private');
  return out;
}

function syncDefaultGroupsFromFeed(): void {
  const additions = getNewFeedDefaultGroups();
  if (!additions.length) {
    showToast('ফিডের সব ডিফল্ট গ্রুপ আগে থেকেই যুক্ত আছে।');
    return;
  }
  let lastAdded: ManagedGroup | null = null;
  for (const item of additions) {
    const slug = extractFacebookGroupSlug(item.url);
    if (!slug) continue;
    const grp: ManagedGroup = {
      id: `feed-${item.privacy}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: item.name,
      slug,
      url: item.url,
      privacy: item.privacy,
      addedAt: new Date().toISOString(),
      isDefault: true,
    };
    state.groups.unshift(grp);
    lastAdded = grp;
  }
  saveManagedGroups(state.groups);
  if (lastAdded) {
    recordGroupChange('added', {
      name:
        additions.length === 1
          ? lastAdded.name
          : `${additions.length}টি গ্রুপ (ফিড থেকে সিঙ্ক)`,
      url: lastAdded.url,
      slug: lastAdded.slug,
      privacy: lastAdded.privacy,
    });
  }
  void pushNativeConfig();
  showToast(`✅ ফিড থেকে ${additions.length}টি নতুন গ্রুপ যুক্ত হয়েছে।`);
  render();
}

function restoreBundledDefaultGroups(): void {
  const defaults = buildBundledDefaultGroups();
  const existingSlugs = new Set(state.groups.map((g) => g.slug.toLowerCase()));
  const missing = defaults.filter((g) => !existingSlugs.has(g.slug.toLowerCase()));
  if (!missing.length) {
    showToast(`সব ${defaults.length}টি ডিফল্ট গ্রুপ আগে থেকেই যুক্ত আছে।`);
    return;
  }
  state.groups = [...state.groups, ...missing];
  state.lastRemovedGroup = null;
  saveManagedGroups(state.groups);
  recordGroupChange('added', {
    name:
      missing.length === 1
        ? missing[0].name
        : `${missing.length}টি ডিফল্ট টিউশন গ্রুপ রিস্টোর`,
    url: missing[0].url,
    slug: missing[0].slug,
    privacy: missing[0].privacy,
  });
  void pushNativeConfig();
  showToast(`✅ ${missing.length}টি ডিফল্ট গ্রুপ ফিরিয়ে আনা হয়েছে।`);
  render();
}

async function copyPublicGroupsJson(): Promise<void> {
  const payload = {
    public_groups: state.groups
      .filter((g) => g.privacy === 'public')
      .map((g) => ({
        name: g.name,
        url: g.url,
        tuition_only_group: true,
        enabled: true,
      })),
    private_groups: state.groups
      .filter((g) => g.privacy === 'private')
      .map((g) => ({
        name: g.name,
        url: g.url,
      })),
  };
  const jsonText = JSON.stringify(payload, null, 2);
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(jsonText);
      showToast('✅ বর্তমান গ্রুপ লিস্ট (JSON) কপি হয়েছে!');
      return;
    }
  } catch {
    // Fallback below
  }
  const ta = document.createElement('textarea');
  ta.value = jsonText;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
    showToast('✅ বর্তমান গ্রুপ লিস্ট (JSON) কপি হয়েছে!');
  } catch {
    showToast('কপি করা যায়নি।');
  } finally {
    document.body.removeChild(ta);
  }
}

function getFilteredGroups(): ManagedGroup[] {
  const q = state.groupSearchQuery.trim().toLowerCase();
  return state.groups.filter((g) => {
    if (state.groupFilter !== 'all' && g.privacy !== state.groupFilter) {
      return false;
    }
    if (!q) return true;
    return (
      g.name.toLowerCase().includes(q) ||
      g.url.toLowerCase().includes(q) ||
      g.slug.toLowerCase().includes(q)
    );
  });
}

async function openGroupAction(
  group: ManagedGroup,
  mode: 'ict' | 'bn' | 'recent' | 'custom',
  customQuery = ''
): Promise<void> {
  let targetUrl = buildFacebookGroupRecentUrl(group.slug);
  if (mode === 'ict') {
    targetUrl = buildFacebookGroupSearchUrl(group.slug, 'ICT');
  } else if (mode === 'bn') {
    targetUrl = buildFacebookGroupSearchUrl(group.slug, 'আইসিটি');
  } else if (mode === 'custom') {
    const q = customQuery.trim();
    if (!q) {
      showToast('খোঁজার জন্য একটি শব্দ লিখুন (যেমন HTML বা HSC)।');
      return;
    }
    targetUrl = buildFacebookGroupSearchUrl(group.slug, q);
  }
  group.lastCheckedAt = new Date().toISOString();
  saveManagedGroups(state.groups);
  await nativeBridge.openExternalUrl(targetUrl);
  render();
}

async function checkAppUpdate(silent = false): Promise<void> {
  if (state.checkingUpdate) return;
  state.checkingUpdate = true;
  state.updateError = '';
  if (!silent) render();
  try {
    const info = await checkForAppUpdate(state.appInfo);
    state.updateInfo = info;
    if (info.hasUpdate) {
      state.updateBannerDismissed = false;
      if (!silent) {
        showToast(`🚀 নতুন আপডেট পাওয়া গেছে: v${info.latestVersionName}`);
      }
    } else if (!silent) {
      showToast(`✅ আপনার অ্যাপ আপ-টু-ডেট আছে (v${state.appInfo.versionName})।`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'আপডেট চেক করা যায়নি।';
    state.updateError = msg;
    if (!silent) showToast(msg);
  } finally {
    state.checkingUpdate = false;
    render();
  }
}

function renderUpdateBannerHtml(): string {
  const info = state.updateInfo;
  if (!info || !info.hasUpdate || state.updateBannerDismissed) return '';
  return `
    <div class="update-banner" role="status" aria-live="polite">
      <div class="update-banner-head">
        <div class="update-banner-title">🚀 নতুন অ্যাপ আপডেট পাওয়া গেছে! (v${escapeHtml(info.latestVersionName)})</div>
        <button class="dismiss-btn" data-action="dismiss-update-banner" aria-label="বন্ধ করুন">✕</button>
      </div>
      ${
        info.releaseNotes
          ? `<p class="update-banner-notes">${escapeHtml(info.releaseNotes)}</p>`
          : `<p class="update-banner-notes">ডাউনলোড করে ট্যাপ করলেই আগের সব ডেটা ঠিক রেখে আপডেট হয়ে যাবে।</p>`
      }
      <div class="btn-row">
        <button class="btn btn-primary btn-sm" data-action="download-update">⬇️ আপডেট ডাউনলোড করুন</button>
        <button class="btn btn-secondary btn-sm" data-action="go-settings">বিস্তারিত</button>
      </div>
    </div>
  `;
}

function renderFeedTab(): string {
  const posts = getAllPosts();
  const unreadCount = getUnreadCount();
  const bookmarkedCount = posts.filter((p) => state.bookmarkedIds.has(p.id)).length;
  const visible = getFilteredPosts();
  const updateBannerHtml = renderUpdateBannerHtml();

  const onboardingHtml = !state.settings.feedUrl
    ? `
      <div class="banner">
        <h2>স্বাগতম! পাবলিক গ্রুপ অটো-অ্যালার্ট সেট করুন</h2>
        <p>
          পিসি বন্ধ থাকলেও GitHub Actions দিনে ৬ বার পাবলিক গ্রুপ স্ক্যান করে আপনার
          <strong>feed.json</strong> আপডেট করবে। এই অ্যাপ ওয়াইফাই পেলেই ব্যাকগ্রাউন্ডে চেক করে
          নতুন ICT টিউশনের নোটিফিকেশন পাঠাবে।
        </p>
        <div class="btn-row">
          <button class="btn btn-primary btn-sm" data-action="go-settings">সেটিংসে লিংক দিন</button>
          <button class="btn btn-secondary btn-sm" data-action="load-demo">ডেমো পোস্ট দেখুন</button>
        </div>
      </div>
    `
    : '';

  const errorHtml = state.feedError
    ? `<div class="card" style="border-color: rgba(244,63,94,0.45); background: rgba(244,63,94,0.08);">
         <p class="card-sub" style="color:#fda4af;">⚠️ ${escapeHtml(state.feedError)}</p>
       </div>`
    : '';

  const statsHtml = `
    <div class="stats-row">
      <div class="stat-box">
        <div class="stat-value">${posts.length}</div>
        <div class="stat-label">মোট টিউশন</div>
      </div>
      <div class="stat-box">
        <div class="stat-value accent">${unreadCount}</div>
        <div class="stat-label">নতুন (অপঠিত)</div>
      </div>
      <div class="stat-box clickable" data-action="go-groups" role="button" tabindex="0">
        <div class="stat-value success">${state.groups.length}</div>
        <div class="stat-label">যুক্ত গ্রুপ</div>
      </div>
    </div>
  `;

  const toolbarHtml = `
    <div class="toolbar">
      <div class="chip-group">
        <button class="chip ${state.filter === 'all' ? 'active' : ''}" data-filter="all">
          সবগুলো (${posts.length})
        </button>
        <button class="chip ${state.filter === 'unread' ? 'active' : ''}" data-filter="unread">
          নতুন (${unreadCount})
        </button>
        <button class="chip ${state.filter === 'bookmarked' ? 'active' : ''}" data-filter="bookmarked">
          বুকমার্ক (${bookmarkedCount})
        </button>
      </div>
      ${
        unreadCount > 0
          ? `<button class="text-btn" data-action="mark-all-read">সব দেখা হয়েছে</button>`
          : ''
      }
    </div>
  `;

  const listHtml =
    visible.length === 0
      ? `
        <div class="card empty-state">
          <div class="emoji">📡</div>
          <h3>${
            state.filter === 'unread'
              ? 'কোনো নতুন টিউশন বাকি নেই'
              : state.filter === 'bookmarked'
              ? 'কোনো পোস্ট বুকমার্ক করা হয়নি'
              : 'এখনো কোনো টিউশন পোস্ট লোড হয়নি'
          }</h3>
          <p>${
            state.settings.feedUrl
              ? 'উপরের "চেক করুন" বাটনে চাপ দিন অথবা নতুন আপডেটের জন্য অপেক্ষা করুন।'
              : 'শুরু করতে ডেমো পোস্ট দেখুন অথবা সেটিংসে feed.json লিংক যুক্ত করুন।'
          }</p>
        </div>
      `
      : `
        <div class="post-list">
          ${visible
            .map((p) => {
              const isUnread = !state.readIds.has(p.id);
              const isSaved = state.bookmarkedIds.has(p.id);
              const tags = [
                ...(p.source === 'demo' ? ['<span class="tag demo">ডেমো</span>'] : []),
                ...p.matchedKeywords.map((k) => `<span class="tag">${escapeHtml(k)}</span>`),
              ].join('');
              return `
                <article class="post-card ${isUnread ? 'unread' : ''}">
                  <div class="post-header">
                    <div class="post-group">
                      ${isUnread ? '<span class="unread-dot" aria-label="নতুন"></span>' : ''}
                      <span class="group-name">${escapeHtml(p.groupName)}</span>
                    </div>
                    <span class="post-time">${escapeHtml(formatRelativeBn(p.publishedAt))}</span>
                  </div>
                  <p class="post-text">${escapeHtml(p.text)}</p>
                  ${tags ? `<div class="tag-row">${tags}</div>` : ''}
                  <div class="post-actions">
                    <button class="btn btn-primary btn-sm" data-open-post="${escapeHtml(p.id)}">
                      ফেসবুকে দেখুন ↗
                    </button>
                    <button class="btn ${isSaved ? 'btn-success' : 'btn-secondary'} btn-sm" data-bookmark="${escapeHtml(p.id)}">
                      ${isSaved ? '★ সেভড' : '☆ বুকমার্ক'}
                    </button>
                  </div>
                </article>
              `;
            })
            .join('')}
        </div>
      `;

  const updatedNote = state.feed?.updatedAt
    ? `<p class="field-hint" style="text-align:center;">সর্বশেষ ফিড আপডেট: ${escapeHtml(
        formatTimestamp(state.feed.updatedAt)
      )}${state.usingDemo ? ' (ডেমো ডেটা)' : ''}</p>`
    : '';

  return `${updateBannerHtml}${onboardingHtml}${errorHtml}${statsHtml}${toolbarHtml}${listHtml}${updatedNote}`;
}

function renderGroupCardsHtml(): string {
  const visible = getFilteredGroups();
  if (visible.length === 0) {
    return `
      <div class="card empty-state">
        <div class="emoji">🔍</div>
        <h3>${
          state.groups.length === 0
            ? 'কোনো গ্রুপ যুক্ত করা নেই'
            : 'খোঁজা বা ফিল্টার অনুযায়ী কোনো গ্রুপ পাওয়া যায়নি'
        }</h3>
        <p>${
          state.groups.length === 0
            ? 'উপর থেকে নতুন গ্রুপ যুক্ত করুন অথবা "ডিফল্ট রিস্টোর" বাটনে চাপ দিন।'
            : 'অন্য নাম/লিংক দিয়ে খুঁজুন অথবা "সবগুলো" ফিল্টারে চাপ দিন।'
        }</p>
      </div>
    `;
  }

  return visible
    .map((g) => {
      const privacyBadge =
        g.privacy === 'public'
          ? '<span class="privacy-badge public">পাবলিক</span>'
          : '<span class="privacy-badge private">প্রাইভেট</span>';
      return `
        <div class="group-card">
          <div class="group-top">
            <div class="group-meta" style="min-width:0; flex:1;">
              <div class="group-title-row">
                <h3>${escapeHtml(g.name)}</h3>
                ${privacyBadge}
              </div>
              <div class="group-url-line">${escapeHtml(g.url)}</div>
              <p>ID/Slug: ${escapeHtml(g.slug)} • ${
                g.lastCheckedAt
                  ? `সর্বশেষ দেখা: ${escapeHtml(formatRelativeBn(g.lastCheckedAt))}`
                  : 'এখনো দেখা হয়নি'
              }</p>
            </div>
            <button class="btn btn-danger btn-sm" data-del-group="${escapeHtml(g.id)}">
              রিমুভ করুন
            </button>
          </div>
          <div class="quick-grid">
            <button class="btn btn-primary btn-sm" data-pg-action="ict" data-pg-id="${escapeHtml(g.id)}">
              ICT খুঁজুন
            </button>
            <button class="btn btn-success btn-sm" data-pg-action="bn" data-pg-id="${escapeHtml(g.id)}">
              আইসিটি খুঁজুন
            </button>
            <button class="btn btn-secondary btn-sm" data-pg-action="recent" data-pg-id="${escapeHtml(g.id)}">
              সর্বশেষ পোস্ট
            </button>
          </div>
          <form class="quick-custom" data-pg-custom-form="${escapeHtml(g.id)}">
            <input class="input" type="text" placeholder="অন্য শব্দ খুঁজুন (যেমন HTML,hsc)..." />
            <button class="btn btn-secondary btn-sm" type="submit">খুঁজুন</button>
          </form>
        </div>
      `;
    })
    .join('');
}

function renderChangeBannerHtml(): string {
  const evt = state.lastGroupChange;
  if (!evt) return '';
  const isAdded = evt.action === 'added';
  const privacyLabel = evt.privacy === 'public' ? 'পাবলিক' : 'প্রাইভেট';
  const canUndo = !isAdded && state.lastRemovedGroup !== null;
  return `
    <div class="change-banner ${isAdded ? 'added' : 'removed'}" role="status" aria-live="polite">
      <div class="change-banner-head">
        <div class="change-banner-title">
          ${isAdded ? '✅ নতুন গ্রুপ যুক্ত হয়েছে' : '🗑️ গ্রুপ রিমুভ করা হয়েছে'}
        </div>
        <button class="dismiss-btn" data-action="dismiss-change-banner" aria-label="বন্ধ করুন">✕</button>
      </div>
      <div class="change-banner-name">
        <span>${escapeHtml(evt.groupName)}</span>
        <span class="privacy-badge ${evt.privacy}">${privacyLabel}</span>
      </div>
      <div class="change-banner-link">${escapeHtml(evt.groupUrl)}</div>
      <div class="change-banner-foot">
        <span class="change-banner-time">সময়: ${escapeHtml(formatTimestamp(evt.timestamp))}</span>
        ${
          canUndo
            ? `<button class="btn btn-secondary btn-sm" data-action="undo-remove">↩️ ফিরিয়ে আনুন (Undo)</button>`
            : ''
        }
      </div>
    </div>
  `;
}

function renderChangeLogHtml(): string {
  if (state.groupChangeLog.length === 0) return '';
  const recent = state.groupChangeLog.slice(0, 10);
  return `
    <details class="card change-log-card" open>
      <summary>
        <span>🕒 সাম্প্রতিক পরিবর্তন (${state.groupChangeLog.length})</span>
        <button class="text-btn danger" type="button" data-action="clear-group-log">লগ মুছুন</button>
      </summary>
      <div class="change-log-list">
        ${recent
          .map((evt) => {
            const isAdded = evt.action === 'added';
            const privacyLabel = evt.privacy === 'public' ? 'পাবলিক' : 'প্রাইভেট';
            return `
              <div class="change-log-item">
                <div class="change-log-item-top">
                  <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                    <span class="change-pill ${isAdded ? 'added' : 'removed'}">
                      ${isAdded ? '➕ যুক্ত' : '➖ রিমুভ'}
                    </span>
                    <span class="privacy-badge ${evt.privacy}">${privacyLabel}</span>
                  </div>
                  <span class="change-banner-time">${escapeHtml(formatRelativeBn(evt.timestamp))}</span>
                </div>
                <div class="change-log-name">${escapeHtml(evt.groupName)}</div>
                <div class="change-log-url">${escapeHtml(evt.groupUrl)}</div>
              </div>
            `;
          })
          .join('')}
      </div>
    </details>
  `;
}

function renderPrivateTab(): string {
  const pubCount = state.groups.filter((g) => g.privacy === 'public').length;
  const privCount = state.groups.filter((g) => g.privacy === 'private').length;
  const newFromFeed = getNewFeedDefaultGroups().length;
  const bundledCount = buildBundledDefaultGroups().length;

  const formHtml = `
    <div class="card">
      <h2 class="card-title">➕ নতুন গ্রুপ যুক্ত করুন (পাবলিক / প্রাইভেট)</h2>
      <p class="card-sub">
        কোনো ফেসবুক পাসওয়ার্ড বা কুকি লাগে না। নতুন গ্রুপ যুক্ত বা রিমুভ করলে সাথে সাথে উপরে গ্রুপের নাম ও
        লিংকসহ কনফার্মেশন দেখাবে।
      </p>
      <form id="add-group-form" class="form-stack">
        <div class="field">
          <label for="pg-name">গ্রুপের নাম (ঐচ্ছিক)</label>
          <input id="pg-name" class="input" type="text" placeholder="যেমন: Khilgaon HSC ICT Tuition" />
        </div>
        <div class="field">
          <label for="pg-url">Facebook Group লিংক অথবা Group ID</label>
          <input id="pg-url" class="input" type="text" placeholder="https://www.facebook.com/groups/..." required />
        </div>
        <div class="field">
          <label>গ্রুপের ধরন</label>
          <div class="privacy-selector">
            <label class="privacy-option ${state.newGroupPrivacy === 'public' ? 'active-public' : ''}" data-privacy-opt="public">
              <input type="radio" name="pg-privacy" value="public" ${state.newGroupPrivacy === 'public' ? 'checked' : ''} />
              🌐 পাবলিক (Public)
            </label>
            <label class="privacy-option ${state.newGroupPrivacy === 'private' ? 'active-private' : ''}" data-privacy-opt="private">
              <input type="radio" name="pg-privacy" value="private" ${state.newGroupPrivacy === 'private' ? 'checked' : ''} />
              🔒 প্রাইভেট (Private)
            </label>
          </div>
        </div>
        <div class="btn-row">
          <button type="submit" class="btn btn-primary btn-block">+ নতুন গ্রুপ যুক্ত করুন</button>
        </div>
      </form>
      <div class="group-secondary-actions">
        ${
          newFromFeed > 0
            ? `<button class="btn btn-success btn-sm" data-action="import-defaults">
                 ফিড থেকে ${newFromFeed}টি সিঙ্ক
               </button>`
            : ''
        }
        <button class="btn btn-secondary btn-sm" data-action="restore-defaults">
          ${bundledCount}টি ডিফল্ট রিস্টোর
        </button>
        <button class="btn btn-secondary btn-sm" data-action="copy-groups-json">
          groups.json কপি
        </button>
      </div>
    </div>
  `;

  const filterHtml = `
    <div class="card search-bar-box">
      <div class="chip-group">
        <button class="chip ${state.groupFilter === 'all' ? 'active' : ''}" data-group-filter="all">
          সবগুলো (${state.groups.length})
        </button>
        <button class="chip ${state.groupFilter === 'public' ? 'active' : ''}" data-group-filter="public">
          পাবলিক (${pubCount})
        </button>
        <button class="chip ${state.groupFilter === 'private' ? 'active' : ''}" data-group-filter="private">
          প্রাইভেট (${privCount})
        </button>
      </div>
      <input
        id="group-search-input"
        class="input"
        type="search"
        placeholder="গ্রুপের নাম বা লিংক দিয়ে খুঁজুন..."
        value="${escapeHtml(state.groupSearchQuery)}"
      />
    </div>
  `;

  const changeBanner = renderChangeBannerHtml();
  const changeLog = renderChangeLogHtml();

  return `${changeBanner}${formHtml}${changeLog}${filterHtml}<div id="groups-list-container" class="groups-list">${renderGroupCardsHtml()}</div>`;
}

function renderSettingsTab(): string {
  const s = state.settings;
  const st = state.syncStatus;
  const native = isNativeAndroid();

  const statusBadge =
    st?.lastStatus === 'ok'
      ? '<span class="badge-ok">সফল</span>'
      : st?.lastStatus === 'error'
      ? '<span class="badge-err">সমস্যা</span>'
      : st?.lastStatus === 'web-preview'
      ? '<span class="badge-warn">ওয়েব প্রিভিউ</span>'
      : '<span class="badge-warn">অপেক্ষমান</span>';

  return `
    <div class="card">
      <h2 class="card-title">🌐 পাবলিক গ্রুপ ফিড (feed.json)</h2>
      <p class="card-sub">
        GitHub Pages-এ হোস্ট করা আপনার <code>feed.json</code> লিংকটি নিচে দিন। অ্যাপটি ওয়াইফাই সংযোগ থাকলেই
        ব্যাকগ্রাউন্ডে এই লিংক চেক করে নতুন ICT টিউশনের নোটিফিকেশন পাঠাবে।
      </p>
      <div class="form-stack">
        <div class="field">
          <label for="feed-url-input">Feed URL</label>
          <input
            id="feed-url-input"
            class="input"
            type="url"
            placeholder="https://username.github.io/ict-tuition-radar/feed.json"
            value="${escapeHtml(s.feedUrl)}"
          />
          <span class="field-hint">SETUP_GUIDE_BN.md দেখে ২ মিনিটেই ফ্রি GitHub Pages চালু করা যাবে।</span>
        </div>
        <div class="btn-row">
          <button class="btn btn-primary" data-action="save-and-sync">সেভ ও এখনই চেক করুন</button>
          <button class="btn btn-secondary" data-action="load-demo">ডেমো ডেটা লোড</button>
        </div>
      </div>
    </div>

    <div class="card">
      <h2 class="card-title">🔔 ব্যাকগ্রাউন্ড নোটিফিকেশন</h2>
      <div class="toggle-row">
        <div class="toggle-label">
          <strong>অটো চেক ও নোটিফিকেশন</strong>
          <span>নতুন ICT টিউশন পেলে ফোনে সরাসরি অ্যালার্ট দেবে</span>
        </div>
        <label class="switch">
          <input id="toggle-sync" type="checkbox" ${s.syncEnabled ? 'checked' : ''} />
          <span class="slider"></span>
        </label>
      </div>
      <div class="field" style="margin-top:6px;">
        <label for="sync-interval">চেক করার বিরতি</label>
        <select id="sync-interval" class="select">
          <option value="1" ${s.intervalMinutes === 1 ? 'selected' : ''}>প্রতি ১ মিনিটে (ডেমো / অ্যাপ খোলা থাকলে)</option>
          <option value="15" ${s.intervalMinutes === 15 ? 'selected' : ''}>প্রতি ১৫ মিনিটে</option>
          <option value="30" ${s.intervalMinutes === 30 ? 'selected' : ''}>প্রতি ৩০ মিনিটে (প্রস্তাবিত)</option>
          <option value="60" ${s.intervalMinutes === 60 ? 'selected' : ''}>প্রতি ১ ঘণ্টায়</option>
          <option value="180" ${s.intervalMinutes === 180 ? 'selected' : ''}>প্রতি ৩ ঘণ্টায়</option>
        </select>
        ${
          s.intervalMinutes === 1
            ? `<span class="field-hint" style="color:#fcd34d;">
                 ℹ️ ১ মিনিট ডেমো মোড: অ্যাপ খোলা থাকলে প্রতি ৬০ সেকেন্ডে feed.json চেক হবে।
                 অ্যাপ বন্ধ থাকলে Android-এর সীমা অনুযায়ী প্রতি ১৫ মিনিটে ব্যাকগ্রাউন্ডে চেক হবে।
                 (GitHub Actions দিনে ৬ বার ফেসবুক স্ক্যান করে—নতুন পোস্ট তখনই feed.json-এ যোগ হয়।)
               </span>`
            : ''
        }
      </div>

      <div class="divider"></div>

      <div class="toggle-row">
        <div class="toggle-label">
          <strong>প্রাইভেট গ্রুপ রিমাইন্ডার</strong>
          <span>সকাল ৮টা – রাত ১১টার মধ্যে ১-ট্যাপ চেকের রিমাইন্ডার</span>
        </div>
        <label class="switch">
          <input id="toggle-private-rem" type="checkbox" ${s.privateReminderEnabled ? 'checked' : ''} />
          <span class="slider"></span>
        </label>
      </div>
      <div class="field" style="margin-top:6px;">
        <label for="reminder-hours">রিমাইন্ডারের বিরতি</label>
        <select id="reminder-hours" class="select">
          <option value="3" ${s.privateReminderHours === 3 ? 'selected' : ''}>প্রতি ৩ ঘণ্টায়</option>
          <option value="4" ${s.privateReminderHours === 4 ? 'selected' : ''}>প্রতি ৪ ঘণ্টায় (দিনে ~৪ বার)</option>
          <option value="6" ${s.privateReminderHours === 6 ? 'selected' : ''}>প্রতি ৬ ঘণ্টায়</option>
        </select>
      </div>

      <div class="btn-row" style="margin-top:14px;">
        <button class="btn btn-success btn-sm" data-action="test-notif">টেস্ট নোটিফিকেশন পাঠান</button>
        <button class="btn btn-secondary btn-sm" data-action="native-sync-now">ব্যাকগ্রাউন্ড সিঙ্ক চালান</button>
      </div>
    </div>

    <div class="card">
      <h2 class="card-title">⬆️ অ্যাপ আপডেট</h2>
      <div class="status-list">
        <div class="status-item">
          <span class="label">বর্তমান ভার্সন</span>
          <span class="val">v${escapeHtml(state.appInfo.versionName)} (Build ${state.appInfo.versionCode})</span>
        </div>
        <div class="status-item">
          <span class="label">সর্বশেষ রিলিজ</span>
          <span class="val ${
            state.updateInfo?.hasUpdate
              ? 'badge-warn'
              : state.updateInfo
              ? 'badge-ok'
              : ''
          }">
            ${
              state.checkingUpdate
                ? 'চেক হচ্ছে...'
                : state.updateInfo?.hasUpdate
                ? `নতুন আপডেট: v${escapeHtml(state.updateInfo.latestVersionName)}`
                : state.updateInfo
                ? `আপ-টু-ডেট ✅ (v${escapeHtml(state.updateInfo.latestVersionName)})`
                : 'এখনো চেক করা হয়নি'
            }
          </span>
        </div>
        ${
          state.updateError
            ? `<div class="status-item">
                 <span class="label">ত্রুটি</span>
                 <span class="val badge-err">${escapeHtml(state.updateError)}</span>
               </div>`
            : ''
        }
      </div>
      ${
        state.updateInfo?.hasUpdate && state.updateInfo.releaseNotes
          ? `<p class="field-hint" style="margin-top:9px; color:#e2e8f0;">${escapeHtml(state.updateInfo.releaseNotes)}</p>`
          : ''
      }
      <div class="btn-row" style="margin-top:12px;">
        <button class="btn btn-secondary btn-sm" data-action="check-update" ${state.checkingUpdate ? 'disabled' : ''}>
          ${state.checkingUpdate ? 'চেক হচ্ছে...' : '🔄 আপডেট চেক করুন'}
        </button>
        ${
          state.updateInfo?.hasUpdate
            ? `<button class="btn btn-primary btn-sm" data-action="download-update">⬇️ আপডেট ডাউনলোড করুন</button>`
            : ''
        }
      </div>
      <p class="field-hint" style="margin-top:9px;">
        ডাউনলোড শেষ হলে APK ফাইলটি ট্যাপ করে <strong>Update</strong> চাপলেই আগের সব গ্রুপ, বুকমার্ক ও সেটিংস ঠিক রেখে আপডেট হয়ে যাবে।
      </p>
    </div>

    <div class="card">
      <h2 class="card-title">📊 নেটিভ সিঙ্ক স্ট্যাটাস</h2>
      <div class="status-list">
        <div class="status-item">
          <span class="label">মোড</span>
          <span class="val">${native ? 'Android Native (WorkManager)' : 'Browser Preview'}</span>
        </div>
        <div class="status-item">
          <span class="label">নোটিফিকেশন পারমিশন</span>
          <span class="val ${st?.notificationsGranted ? 'badge-ok' : 'badge-warn'}">
            ${st?.notificationsGranted ? 'অনুমতি দেওয়া আছে' : 'অনুমতি নেই'}
          </span>
        </div>
        <div class="status-item">
          <span class="label">সর্বশেষ সিঙ্ক</span>
          <span class="val">${escapeHtml(formatTimestamp(st?.lastSyncAt || ''))}</span>
        </div>
        <div class="status-item">
          <span class="label">অবস্থা</span>
          <span class="val">${statusBadge}</span>
        </div>
        <div class="status-item">
          <span class="label">দেখা পোস্ট (ডুপ্লিকেট বাদ)</span>
          <span class="val">${st?.seenCount ?? state.readIds.size}টি</span>
        </div>
        ${
          st?.lastError
            ? `<div class="status-item">
                 <span class="label">সর্বশেষ ত্রুটি</span>
                 <span class="val badge-err">${escapeHtml(st.lastError)}</span>
               </div>`
            : ''
        }
      </div>
      <div class="safety-note" style="margin-top:12px;">
        ✅ <strong>নিরাপত্তা নিশ্চয়তা:</strong> এই অ্যাপ কখনোই আপনার ফেসবুক পাসওয়ার্ড, কুকি বা সেশন টোকেন সংগ্রহ করে না।
        তাই অ্যাকাউন্ট রেস্ট্রিক্ট বা ব্যান হওয়ার ঝুঁকি ০%।
      </div>
    </div>
  `;
}

function render(): void {
  const unread = getUnreadCount();
  const content =
    state.tab === 'feed'
      ? renderFeedTab()
      : state.tab === 'private'
      ? renderPrivateTab()
      : renderSettingsTab();

  appRoot.innerHTML = `
    <div class="app-shell">
      <header class="app-header">
        <div class="brand">
          <div class="brand-icon" aria-hidden="true">📡</div>
          <div class="brand-text">
            <h1>ICT Tuition Radar <span class="version-pill">v${escapeHtml(state.appInfo.versionName)}</span></h1>
            <p>${isNativeAndroid() ? 'অ্যান্ড্রয়েড ব্যাকগ্রাউন্ড অ্যালার্ট চালু' : 'HSC ICT টিউশন ট্র্যাকার'}</p>
          </div>
        </div>
        <button class="icon-btn ${state.loadingFeed ? 'loading' : ''}" data-action="refresh">
          ${state.loadingFeed ? 'চেক হচ্ছে...' : '↻ চেক করুন'}
        </button>
      </header>

      <main class="app-main">
        ${content}
      </main>

      <nav class="bottom-nav" aria-label="মূল নেভিগেশন">
        <div class="bottom-nav-inner">
          <button class="nav-item ${state.tab === 'feed' ? 'active' : ''}" data-tab="feed">
            <span class="nav-icon">📰</span>
            <span>নতুন পোস্ট</span>
            ${unread > 0 ? `<span class="nav-badge">${unread > 99 ? '99+' : unread}</span>` : ''}
          </button>
          <button class="nav-item ${state.tab === 'private' ? 'active' : ''}" data-tab="private">
            <span class="nav-icon">👥</span>
            <span>গ্রুপ সমূহ (${state.groups.length})</span>
          </button>
          <button class="nav-item ${state.tab === 'settings' ? 'active' : ''}" data-tab="settings">
            <span class="nav-icon">⚙️</span>
            <span>সেটিংস</span>
          </button>
        </div>
      </nav>

      <div id="toast-banner" class="toast" role="status" aria-live="polite"></div>
    </div>
  `;

  bindEvents();
}

function bindGroupCardEvents(root: ParentNode): void {
  // Remove group
  root.querySelectorAll<HTMLButtonElement>('[data-del-group]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.delGroup;
      if (id) removeGroup(id);
    });
  });

  // Group quick buttons
  root.querySelectorAll<HTMLButtonElement>('[data-pg-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.pgId;
      const mode = btn.dataset.pgAction as 'ict' | 'bn' | 'recent' | undefined;
      const group = state.groups.find((g) => g.id === id);
      if (group && mode) void openGroupAction(group, mode);
    });
  });

  // Group custom keyword search
  root.querySelectorAll<HTMLFormElement>('[data-pg-custom-form]').forEach((form) => {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const id = form.dataset.pgCustomForm;
      const input = form.querySelector('input');
      const group = state.groups.find((g) => g.id === id);
      if (group && input) {
        void openGroupAction(group, 'custom', input.value);
      }
    });
  });
}

function bindEvents(): void {
  // Tab navigation
  appRoot.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.tab as AppTab | undefined;
      if (!next) return;
      state.tab = next;
      if (next === 'settings') {
        void refreshSyncStatus().then(render);
      } else {
        render();
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  // Filters
  appRoot.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const f = btn.dataset.filter as FeedFilter | undefined;
      if (f) {
        state.filter = f;
        render();
      }
    });
  });

  // Generic action buttons (buttons and clickable stat boxes)
  appRoot.querySelectorAll<HTMLElement>('[data-action]').forEach((btn) => {
    btn.addEventListener('click', async (ev) => {
      const action = btn.dataset.action;
      if (action === 'clear-group-log') {
        ev.preventDefault();
        ev.stopPropagation();
        state.groupChangeLog = [];
        saveGroupChangeLog([]);
        showToast('পরিবর্তনের লগ পরিষ্কার করা হয়েছে।');
        render();
        return;
      }
      if (action === 'refresh') {
        if (state.settings.feedUrl) {
          await loadLiveFeed(false);
        } else {
          await loadDemo();
        }
      } else if (action === 'go-settings') {
        state.tab = 'settings';
        await refreshSyncStatus();
        render();
      } else if (action === 'go-groups') {
        state.tab = 'private';
        render();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else if (action === 'load-demo') {
        await loadDemo();
        state.tab = 'feed';
        render();
      } else if (action === 'mark-all-read') {
        await markAllRead();
      } else if (action === 'import-defaults') {
        syncDefaultGroupsFromFeed();
      } else if (action === 'restore-defaults') {
        restoreBundledDefaultGroups();
      } else if (action === 'copy-groups-json') {
        await copyPublicGroupsJson();
      } else if (action === 'dismiss-change-banner') {
        state.lastGroupChange = null;
        render();
      } else if (action === 'undo-remove') {
        undoLastRemove();
      } else if (action === 'check-update') {
        await checkAppUpdate(false);
      } else if (action === 'download-update') {
        if (state.updateInfo?.downloadUrl) {
          await nativeBridge.openExternalUrl(state.updateInfo.downloadUrl);
        }
      } else if (action === 'dismiss-update-banner') {
        state.updateBannerDismissed = true;
        render();
      } else if (action === 'save-and-sync') {
        const input = document.getElementById('feed-url-input') as HTMLInputElement | null;
        const url = (input?.value || '').trim();
        if (url && !/^https?:\/\//i.test(url)) {
          showToast('সঠিক https:// লিংক দিন।');
          return;
        }
        state.settings.feedUrl = url;
        saveSettings(state.settings);
        await pushNativeConfig();
        if (url) {
          await loadLiveFeed(false);
        } else {
          showToast('ফিড লিংক খালি করে সেভ করা হয়েছে।');
          render();
        }
      } else if (action === 'test-notif') {
        const perm = await nativeBridge.requestNotificationPermission();
        if (!perm.granted) {
          showToast('নোটিফিকেশন দেখানোর অনুমতি দিন।');
          await refreshSyncStatus();
          render();
          return;
        }
        const res = await nativeBridge.testNotification();
        showToast(
          res.ok
            ? 'টেস্ট নোটিফিকেশন পাঠানো হয়েছে!'
            : 'নোটিফিকেশন পাঠানো যায়নি (পারমিশন চেক করুন)।'
        );
        await refreshSyncStatus();
        render();
      } else if (action === 'native-sync-now') {
        if (!state.settings.feedUrl) {
          showToast('আগে উপরে feed.json লিংক দিয়ে সেভ করুন।');
          return;
        }
        await pushNativeConfig();
        await nativeBridge.syncNow();
        showToast('ব্যাকগ্রাউন্ড সিঙ্ক কিউ করা হয়েছে।');
      }
    });
  });

  // Open post on Facebook
  appRoot.querySelectorAll<HTMLButtonElement>('[data-open-post]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.openPost;
      const post = getAllPosts().find((p) => p.id === id);
      if (post) void openPostOnFacebook(post);
    });
  });

  // Bookmark toggle
  appRoot.querySelectorAll<HTMLButtonElement>('[data-bookmark]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.bookmark;
      if (id) toggleBookmark(id);
    });
  });

  // Group filter chips
  appRoot.querySelectorAll<HTMLButtonElement>('[data-group-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const f = btn.dataset.groupFilter as GroupFilter | undefined;
      if (f) {
        state.groupFilter = f;
        render();
      }
    });
  });

  // Group live search (updates only the list container so typing keeps focus)
  const searchInput = document.getElementById('group-search-input') as HTMLInputElement | null;
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      state.groupSearchQuery = searchInput.value;
      const container = document.getElementById('groups-list-container');
      if (container) {
        container.innerHTML = renderGroupCardsHtml();
        bindGroupCardEvents(container);
      }
    });
  }

  // Privacy toggle selector inside Add Group form
  appRoot.querySelectorAll<HTMLLabelElement>('[data-privacy-opt]').forEach((lbl) => {
    lbl.addEventListener('click', () => {
      const val = lbl.dataset.privacyOpt as GroupPrivacy | undefined;
      if (!val) return;
      state.newGroupPrivacy = val;
      appRoot.querySelectorAll<HTMLLabelElement>('[data-privacy-opt]').forEach((el) => {
        el.classList.remove('active-public', 'active-private');
        const radio = el.querySelector('input') as HTMLInputElement | null;
        if (el.dataset.privacyOpt === val) {
          el.classList.add(val === 'public' ? 'active-public' : 'active-private');
          if (radio) radio.checked = true;
        } else if (radio) {
          radio.checked = false;
        }
      });
    });
  });

  // Add group form
  const addForm = document.getElementById('add-group-form') as HTMLFormElement | null;
  if (addForm) {
    addForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const nameInput = document.getElementById('pg-name') as HTMLInputElement;
      const urlInput = document.getElementById('pg-url') as HTMLInputElement;
      const checkedRadio = addForm.querySelector(
        'input[name="pg-privacy"]:checked'
      ) as HTMLInputElement | null;
      const privacy: GroupPrivacy =
        checkedRadio?.value === 'private' ? 'private' : state.newGroupPrivacy;
      if (addGroup(nameInput.value, urlInput.value, privacy)) {
        nameInput.value = '';
        urlInput.value = '';
      }
    });
  }

  bindGroupCardEvents(appRoot);

  // Settings toggles & selects
  const toggleSync = document.getElementById('toggle-sync') as HTMLInputElement | null;
  if (toggleSync) {
    toggleSync.addEventListener('change', async () => {
      if (toggleSync.checked) {
        const perm = await nativeBridge.requestNotificationPermission();
        if (!perm.granted) {
          toggleSync.checked = false;
          showToast('ব্যাকগ্রাউন্ড অ্যালার্টের জন্য নোটিফিকেশন পারমিশন চালু করুন।');
          await refreshSyncStatus();
          render();
          return;
        }
      }
      state.settings.syncEnabled = toggleSync.checked;
      saveSettings(state.settings);
      await pushNativeConfig();
      showToast(
        state.settings.syncEnabled
          ? `অটো নোটিফিকেশন চালু (প্রতি ${state.settings.intervalMinutes} মিনিটে)।`
          : 'অটো নোটিফিকেশন বন্ধ করা হয়েছে।'
      );
      render();
    });
  }

  const syncInterval = document.getElementById('sync-interval') as HTMLSelectElement | null;
  if (syncInterval) {
    syncInterval.addEventListener('change', async () => {
      state.settings.intervalMinutes = Number(syncInterval.value) || 30;
      saveSettings(state.settings);
      await pushNativeConfig();
      showToast(
        state.settings.intervalMinutes === 1
          ? 'ডেমো মোড: অ্যাপ খোলা থাকলে প্রতি ১ মিনিটে চেক হবে (বন্ধ থাকলে ১৫ মিনিটে)।'
          : `চেক বিরতি ${state.settings.intervalMinutes} মিনিট সেট করা হয়েছে।`
      );
      render();
      if (state.settings.syncEnabled && state.settings.intervalMinutes === 1 && state.settings.feedUrl) {
        void loadLiveFeed(true);
      }
    });
  }

  const togglePrivRem = document.getElementById('toggle-private-rem') as HTMLInputElement | null;
  if (togglePrivRem) {
    togglePrivRem.addEventListener('change', async () => {
      if (togglePrivRem.checked) {
        const perm = await nativeBridge.requestNotificationPermission();
        if (!perm.granted) {
          togglePrivRem.checked = false;
          showToast('রিমাইন্ডারের জন্য নোটিফিকেশন পারমিশন চালু করুন।');
          await refreshSyncStatus();
          render();
          return;
        }
      }
      state.settings.privateReminderEnabled = togglePrivRem.checked;
      saveSettings(state.settings);
      await pushNativeConfig();
      showToast(
        state.settings.privateReminderEnabled
          ? 'প্রাইভেট গ্রুপ রিমাইন্ডার চালু করা হয়েছে (সকাল ৮টা–রাত ১১টা)।'
          : 'প্রাইভেট গ্রুপ রিমাইন্ডার বন্ধ করা হয়েছে।'
      );
      render();
    });
  }

  const remHours = document.getElementById('reminder-hours') as HTMLSelectElement | null;
  if (remHours) {
    remHours.addEventListener('change', async () => {
      state.settings.privateReminderHours = Number(remHours.value) || 4;
      saveSettings(state.settings);
      await pushNativeConfig();
      showToast(`রিমাইন্ডার বিরতি ${state.settings.privateReminderHours} ঘণ্টা সেট করা হয়েছে।`);
    });
  }
}

async function bootstrap(): Promise<void> {
  // Handle deep-link from private-group reminder notification
  const params = new URLSearchParams(window.location.search);
  const hash = window.location.hash.replace('#', '');
  const launchTab = (await nativeBridge.getLaunchTab()) || params.get('tab') || hash;
  if (launchTab === 'private' || launchTab === 'settings' || launchTab === 'feed') {
    state.tab = launchTab;
  }

  state.appInfo = await nativeBridge.getAppInfo();
  await refreshSyncStatus();
  render();

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void nativeBridge.getLaunchTab().then((tab) => {
        if (tab === 'private' || tab === 'settings' || tab === 'feed') {
          state.tab = tab;
          render();
        }
      });
    }
  });

  if (state.settings.feedUrl) {
    await loadLiveFeed(true);
  }
  manageForegroundSyncTimer();
  void checkAppUpdate(true);
}

void bootstrap();
