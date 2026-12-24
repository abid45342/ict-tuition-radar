import type { FeedResponse, TuitionPost } from '../types';

function normalizePost(raw: unknown): TuitionPost | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : '';
  if (!id) return null;

  return {
    id,
    groupName: typeof obj.groupName === 'string' ? obj.groupName : 'Facebook Group',
    groupUrl: typeof obj.groupUrl === 'string' ? obj.groupUrl : '',
    text: typeof obj.text === 'string' ? obj.text : '',
    url: typeof obj.url === 'string' ? obj.url : '',
    publishedAt: typeof obj.publishedAt === 'string' ? obj.publishedAt : '',
    matchedKeywords: Array.isArray(obj.matchedKeywords)
      ? obj.matchedKeywords.filter((k): k is string => typeof k === 'string')
      : [],
    source: typeof obj.source === 'string' ? obj.source : 'public_group',
  };
}

export function validateFeedResponse(data: unknown): FeedResponse {
  if (!data || typeof data !== 'object') {
    throw new Error('ফিডের JSON ফরম্যাট সঠিক নয়।');
  }
  const obj = data as Record<string, unknown>;
  if (!Array.isArray(obj.posts)) {
    throw new Error('ফিডে posts তালিকা পাওয়া যায়নি।');
  }

  const posts = obj.posts
    .map(normalizePost)
    .filter((p): p is TuitionPost => p !== null);

  const parseGroupList = (raw: unknown): { name: string; url: string }[] | undefined =>
    Array.isArray(raw)
      ? raw.filter(
          (g): g is { name: string; url: string } =>
            Boolean(g) &&
            typeof g === 'object' &&
            typeof (g as Record<string, unknown>).name === 'string' &&
            typeof (g as Record<string, unknown>).url === 'string'
        )
      : undefined;

  const defaultPublicGroups = parseGroupList(obj.defaultPublicGroups);
  const defaultPrivateGroups = parseGroupList(obj.defaultPrivateGroups);

  return {
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : '',
    totalPosts: typeof obj.totalPosts === 'number' ? obj.totalPosts : posts.length,
    posts,
    defaultPublicGroups,
    defaultPrivateGroups,
  };
}

function withCacheBust(url: string): string {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}_t=${Date.now()}`;
}

export async function fetchFeed(feedUrl: string): Promise<FeedResponse> {
  const trimmed = feedUrl.trim();
  if (!trimmed) {
    throw new Error('সেটিংস থেকে আপনার feed.json লিংক দিন অথবা ডেমো লোড করুন।');
  }

  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error('ফিড লিংক অবশ্যই https:// বা http:// দিয়ে শুরু হতে হবে।');
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(withCacheBust(trimmed), {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`সার্ভার রেসপন্স HTTP ${res.status}`);
    }
    const json: unknown = await res.json();
    return validateFeedResponse(json);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('রিকোয়েস্ট টাইমআউট হয়েছে। ইন্টারনেট সংযোগ পরীক্ষা করুন।');
    }
    throw err instanceof Error ? err : new Error('ফিড লোড করা যায়নি।');
  } finally {
    window.clearTimeout(timeoutId);
  }
}

export async function fetchDemoFeed(): Promise<FeedResponse> {
  const res = await fetch('./sample-feed.json', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error('ডেমো ফিড লোড করা যায়নি।');
  }
  const json: unknown = await res.json();
  return validateFeedResponse(json);
}
