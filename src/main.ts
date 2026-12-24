import './styles.css';
import { fetchDemoFeed, fetchFeed } from './services/feed';
import { isNativeAndroid, nativeBridge } from './services/nativeBridge';
import {
  buildFacebookGroupRecentUrl,
  buildFacebookGroupSearchUrl,
  buildFacebookGroupUrl,
  extractFacebookGroupSlug,
  loadCachedFeed,
  loadIdSet,
  loadPrivateGroups,
  loadSettings,
  saveCachedFeed,
  saveIdSet,
  savePrivateGroups,
  saveSettings,
} from './services/storage';
import type {
  AppSettings,
  AppTab,
  FeedFilter,
  FeedResponse,
  NativeSyncStatus,
  PrivateGroup,
  TuitionPost,
} from './types';

interface AppState {
  tab: AppTab;
  filter: FeedFilter;
  settings: AppSettings;
  feed: FeedResponse | null;
  privateGroups: PrivateGroup[];
  readIds: Set<string>;
  bookmarkedIds: Set<string>;
  syncStatus: NativeSyncStatus | null;
  loadingFeed: boolean;
  feedError: string;
  toastMessage: string;
  usingDemo: boolean;
}

const state: AppState = {
  tab: 'feed',
  filter: 'all',
  settings: loadSettings(),
  feed: loadCachedFeed(),
  privateGroups: loadPrivateGroups(),
  readIds: loadIdSet('read'),
  bookmarkedIds: loadIdSet('bookmarked'),
  syncStatus: null,
  loadingFeed: false,
  feedError: '',
  toastMessage: '',
  usingDemo: false,
};

let toastTimer: number | undefined;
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

async function pushNativeConfig(): Promise<void> {
  await nativeBridge.configureSync({
    feedUrl: state.settings.feedUrl,
    enabled: state.settings.syncEnabled,
    intervalMinutes: state.settings.intervalMinutes,
    privateReminderEnabled: state.settings.privateReminderEnabled,
    privateReminderHours: state.settings.privateReminderHours,
    privateGroupCount: state.privateGroups.length,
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
    const feed = await fetchFeed(state.settings.feedUrl);
    state.feed = feed;
    state.usingDemo = false;
    saveCachedFeed(feed);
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

function addPrivateGroup(name: string, rawUrl: string): boolean {
  const cleanName = name.trim();
  const slug = extractFacebookGroupSlug(rawUrl);
  if (!cleanName) {
    showToast('গ্রুপের একটি নাম লিখুন।');
    return false;
  }
  if (!slug) {
    showToast('সঠিক Facebook Group লিংক বা Group ID দিন (যেমন facebook.com/groups/...)');
    return false;
  }
  const exists = state.privateGroups.some(
    (g) => g.slug.toLowerCase() === slug.toLowerCase()
  );
  if (exists) {
    showToast('এই গ্রুপটি আগে থেকেই যুক্ত করা আছে।');
    return false;
  }
  const newGroup: PrivateGroup = {
    id: `pg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    slug,
    url: buildFacebookGroupUrl(slug),
  };
  state.privateGroups.unshift(newGroup);
  savePrivateGroups(state.privateGroups);
  void pushNativeConfig();
  showToast(`"${cleanName}" প্রাইভেট গ্রুপ লিস্টে যুক্ত হয়েছে।`);
  render();
  return true;
}

function deletePrivateGroup(id: string): void {
  state.privateGroups = state.privateGroups.filter((g) => g.id !== id);
  savePrivateGroups(state.privateGroups);
  void pushNativeConfig();
  showToast('গ্রুপটি মুছে ফেলা হয়েছে।');
  render();
}

function importDefaultPrivateGroups(): void {
  const defaults = state.feed?.defaultPrivateGroups ?? [];
  if (!defaults.length) {
    showToast('ফিডে কোনো ডিফল্ট প্রাইভেট গ্রুপ পাওয়া যায়নি।');
    return;
  }
  let added = 0;
  for (const item of defaults) {
    const slug = extractFacebookGroupSlug(item.url);
    if (!slug) continue;
    if (state.privateGroups.some((g) => g.slug.toLowerCase() === slug.toLowerCase())) {
      continue;
    }
    state.privateGroups.push({
      id: `pg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: item.name,
      slug,
      url: buildFacebookGroupUrl(slug),
    });
    added++;
  }
  savePrivateGroups(state.privateGroups);
  void pushNativeConfig();
  showToast(
    added > 0
      ? `${added}টি প্রাইভেট গ্রুপ ইমপোর্ট হয়েছে।`
      : 'সব ডিফল্ট গ্রুপ আগে থেকেই যুক্ত আছে।'
  );
  render();
}

async function openPrivateGroupAction(
  group: PrivateGroup,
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
  savePrivateGroups(state.privateGroups);
  await nativeBridge.openExternalUrl(targetUrl);
  render();
}

function renderFeedTab(): string {
  const posts = getAllPosts();
  const unreadCount = getUnreadCount();
  const bookmarkedCount = posts.filter((p) => state.bookmarkedIds.has(p.id)).length;
  const visible = getFilteredPosts();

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
      <div class="stat-box">
        <div class="stat-value success">${state.privateGroups.length}</div>
        <div class="stat-label">প্রাইভেট গ্রুপ</div>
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

  return `${onboardingHtml}${errorHtml}${statsHtml}${toolbarHtml}${listHtml}${updatedNote}`;
}

function renderPrivateTab(): string {
  const defaultGroups = state.feed?.defaultPrivateGroups ?? [];
  const importBtn =
    defaultGroups.length > 0
      ? `<button class="btn btn-secondary btn-sm" data-action="import-defaults">
           ফিড থেকে ${defaultGroups.length}টি গ্রুপ ইমপোর্ট করুন
         </button>`
      : '';

  const formHtml = `
    <div class="card">
      <h2 class="card-title">🔒 প্রাইভেট গ্রুপ যুক্ত করুন (০% ব্যান রিস্ক)</h2>
      <p class="card-sub">
        কোনো ফেসবুক পাসওয়ার্ড বা কুকি এখানে দিতে হয় না। নিচের বাটনে ট্যাপ করলে সরাসরি আপনার ফোনের
        ফেসবুক অ্যাপে ওই গ্রুপের <strong>ICT / আইসিটি</strong> সার্চ রেজাল্ট খুলে যাবে।
      </p>
      <form id="add-group-form" class="form-stack">
        <div class="field">
          <label for="pg-name">গ্রুপের নাম</label>
          <input id="pg-name" class="input" type="text" placeholder="যেমন: Dhaka HSC Tuition Private" required />
        </div>
        <div class="field">
          <label for="pg-url">Facebook Group লিংক অথবা Group ID</label>
          <input id="pg-url" class="input" type="text" placeholder="https://www.facebook.com/groups/..." required />
        </div>
        <div class="btn-row">
          <button type="submit" class="btn btn-primary btn-block">+ গ্রুপ যুক্ত করুন</button>
        </div>
      </form>
      ${importBtn ? `<div style="margin-top:10px;">${importBtn}</div>` : ''}
    </div>
  `;

  const groupsHtml =
    state.privateGroups.length === 0
      ? `
        <div class="card empty-state">
          <div class="emoji">🔐</div>
          <h3>এখনো কোনো প্রাইভেট গ্রুপ যুক্ত করা হয়নি</h3>
          <p>আপনার জয়েন করা প্রাইভেট টিউশন গ্রুপের লিংক উপরে পেস্ট করলেই ১-ট্যাপ সার্চ বাটন তৈরি হয়ে যাবে।</p>
        </div>
      `
      : state.privateGroups
          .map(
            (g) => `
          <div class="group-card">
            <div class="group-top">
              <div class="group-meta">
                <h3>${escapeHtml(g.name)}</h3>
                <p>ID/Slug: ${escapeHtml(g.slug)} • ${
                  g.lastCheckedAt
                    ? `সর্বশেষ দেখা: ${escapeHtml(formatRelativeBn(g.lastCheckedAt))}`
                    : 'এখনো দেখা হয়নি'
                }</p>
              </div>
              <button class="text-btn danger" data-del-group="${escapeHtml(g.id)}">মুছুন</button>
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
        `
          )
          .join('');

  return `${formHtml}${groupsHtml}`;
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
          <option value="15" ${s.intervalMinutes === 15 ? 'selected' : ''}>প্রতি ১৫ মিনিটে</option>
          <option value="30" ${s.intervalMinutes === 30 ? 'selected' : ''}>প্রতি ৩০ মিনিটে (প্রস্তাবিত)</option>
          <option value="60" ${s.intervalMinutes === 60 ? 'selected' : ''}>প্রতি ১ ঘণ্টায়</option>
          <option value="180" ${s.intervalMinutes === 180 ? 'selected' : ''}>প্রতি ৩ ঘণ্টায়</option>
        </select>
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
            <h1>ICT Tuition Radar</h1>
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
            <span class="nav-icon">🔒</span>
            <span>প্রাইভেট গ্রুপ</span>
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

  // Generic action buttons
  appRoot.querySelectorAll<HTMLButtonElement>('[data-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const action = btn.dataset.action;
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
      } else if (action === 'load-demo') {
        await loadDemo();
        state.tab = 'feed';
        render();
      } else if (action === 'mark-all-read') {
        await markAllRead();
      } else if (action === 'import-defaults') {
        importDefaultPrivateGroups();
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

  // Add private group form
  const addForm = document.getElementById('add-group-form') as HTMLFormElement | null;
  if (addForm) {
    addForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const nameInput = document.getElementById('pg-name') as HTMLInputElement;
      const urlInput = document.getElementById('pg-url') as HTMLInputElement;
      if (addPrivateGroup(nameInput.value, urlInput.value)) {
        nameInput.value = '';
        urlInput.value = '';
      }
    });
  }

  // Delete private group
  appRoot.querySelectorAll<HTMLButtonElement>('[data-del-group]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.delGroup;
      if (id) deletePrivateGroup(id);
    });
  });

  // Private group quick buttons
  appRoot.querySelectorAll<HTMLButtonElement>('[data-pg-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.pgId;
      const mode = btn.dataset.pgAction as 'ict' | 'bn' | 'recent' | undefined;
      const group = state.privateGroups.find((g) => g.id === id);
      if (group && mode) void openPrivateGroupAction(group, mode);
    });
  });

  // Private group custom keyword search
  appRoot.querySelectorAll<HTMLFormElement>('[data-pg-custom-form]').forEach((form) => {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const id = form.dataset.pgCustomForm;
      const input = form.querySelector('input');
      const group = state.privateGroups.find((g) => g.id === id);
      if (group && input) {
        void openPrivateGroupAction(group, 'custom', input.value);
      }
    });
  });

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
      showToast(`চেক বিরতি ${state.settings.intervalMinutes} মিনিট সেট করা হয়েছে।`);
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
}

void bootstrap();
