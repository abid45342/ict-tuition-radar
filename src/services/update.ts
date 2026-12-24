import type { AppUpdateInfo, AppVersionInfo } from '../types';

export const GITHUB_RELEASES_API =
  'https://api.github.com/repos/abid45342/ict-tuition-radar/releases/latest';
const FALLBACK_DOWNLOAD_URL =
  'https://github.com/abid45342/ict-tuition-radar/releases/latest/download/ICT-Tuition-Radar.apk';

interface GitHubAsset {
  name?: string;
  browser_download_url?: string;
}

interface GitHubReleaseResponse {
  tag_name?: string;
  html_url?: string;
  body?: string;
  published_at?: string;
  assets?: GitHubAsset[];
}

export async function checkForAppUpdate(current: AppVersionInfo): Promise<AppUpdateInfo> {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${GITHUB_RELEASES_API}?_t=${Date.now()}`, {
      method: 'GET',
      cache: 'no-store',
      headers: {
        Accept: 'application/vnd.github+json',
      },
      signal: controller.signal,
    });
    if (res.status === 404) {
      throw new Error('এখনো কোনো রিলিজ প্রকাশিত হয়নি।');
    }
    if (!res.ok) {
      throw new Error(`আপডেট সার্ভার HTTP ${res.status}`);
    }
    const data = (await res.json()) as GitHubReleaseResponse;
    const rawTag = typeof data.tag_name === 'string' ? data.tag_name.trim() : '';
    const latestVersionName = rawTag.replace(/^v/i, '') || current.versionName;
    const rawBody = typeof data.body === 'string' ? data.body : '';

    let latestVersionCode = 0;
    const codeMatch = rawBody.match(/<!--\s*versionCode:(\d+)\s*-->/);
    if (codeMatch && codeMatch[1]) {
      latestVersionCode = Number(codeMatch[1]);
    } else {
      const tagMatch = rawTag.match(/^v?\d+\.\d+\.(\d+)$/i);
      if (tagMatch && tagMatch[1]) {
        latestVersionCode = 100 + Number(tagMatch[1]);
      }
    }

    const apkAsset = Array.isArray(data.assets)
      ? data.assets.find(
          (a) =>
            typeof a.name === 'string' &&
            a.name.toLowerCase().endsWith('.apk') &&
            typeof a.browser_download_url === 'string' &&
            a.browser_download_url.startsWith('https://')
        )
      : undefined;

    const cleanNotes = rawBody
      .replace(/<!--[\s\S]*?-->/g, '')
      .trim()
      .slice(0, 240);

    return {
      latestVersionName,
      latestVersionCode,
      downloadUrl: apkAsset?.browser_download_url || FALLBACK_DOWNLOAD_URL,
      releaseUrl:
        typeof data.html_url === 'string' && data.html_url.startsWith('https://')
          ? data.html_url
          : 'https://github.com/abid45342/ict-tuition-radar/releases/latest',
      releaseNotes: cleanNotes,
      publishedAt: typeof data.published_at === 'string' ? data.published_at : '',
      hasUpdate: latestVersionCode > current.versionCode,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('আপডেট চেক টাইমআউট হয়েছে। ইন্টারনেট সংযোগ পরীক্ষা করুন।');
    }
    throw err instanceof Error ? err : new Error('আপডেট চেক করা যায়নি।');
  } finally {
    window.clearTimeout(timeoutId);
  }
}
