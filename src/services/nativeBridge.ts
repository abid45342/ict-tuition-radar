import { Capacitor, registerPlugin } from '@capacitor/core';
import type { AppVersionInfo, NativeSyncStatus } from '../types';

export interface ConfigureSyncOptions {
  feedUrl: string;
  enabled: boolean;
  intervalMinutes: number;
  privateReminderEnabled: boolean;
  privateReminderHours: number;
  privateGroupCount: number;
}

export interface TuitionRadarNativePlugin {
  requestNotificationPermission(): Promise<{ granted: boolean }>;
  configureSync(opts: ConfigureSyncOptions): Promise<{ ok: boolean }>;
  syncNow(): Promise<{ ok: boolean }>;
  testNotification(): Promise<{ ok: boolean }>;
  openExternalUrl(opts: { url: string }): Promise<{ ok: boolean }>;
  markSeenIds(opts: { ids: string[] }): Promise<{ ok: boolean }>;
  getSyncStatus(): Promise<NativeSyncStatus>;
  getLaunchTab(): Promise<{ tab: string }>;
  getAppInfo(): Promise<AppVersionInfo>;
}

const nativePlugin = registerPlugin<TuitionRadarNativePlugin>('TuitionRadarNative');

export const isNativeAndroid = (): boolean =>
  Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

export const nativeBridge = {
  async requestNotificationPermission(): Promise<{ granted: boolean }> {
    if (isNativeAndroid()) {
      return nativePlugin.requestNotificationPermission();
    }
    if (typeof Notification === 'undefined') {
      return { granted: false };
    }
    if (Notification.permission === 'granted') {
      return { granted: true };
    }
    const result = await Notification.requestPermission();
    return { granted: result === 'granted' };
  },

  async configureSync(opts: ConfigureSyncOptions): Promise<{ ok: boolean }> {
    if (isNativeAndroid()) {
      return nativePlugin.configureSync(opts);
    }
    return { ok: true };
  },

  async syncNow(): Promise<{ ok: boolean }> {
    if (isNativeAndroid()) {
      return nativePlugin.syncNow();
    }
    return { ok: true };
  },

  async testNotification(): Promise<{ ok: boolean }> {
    if (isNativeAndroid()) {
      return nativePlugin.testNotification();
    }
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification('নতুন HSC ICT টিউশন (টেস্ট)', {
        body: 'ওয়েব প্রিভিউ টেস্ট: আসল ব্যাকগ্রাউন্ড নোটিফিকেশন Android APK-তে কাজ করবে।',
      });
      return { ok: true };
    }
    return { ok: false };
  },

  async openExternalUrl(url: string): Promise<{ ok: boolean }> {
    const trimmed = url.trim();
    if (!/^https?:\/\//i.test(trimmed)) {
      return { ok: false };
    }
    if (isNativeAndroid()) {
      return nativePlugin.openExternalUrl({ url: trimmed });
    }
    window.open(trimmed, '_blank', 'noopener,noreferrer');
    return { ok: true };
  },

  async markSeenIds(ids: string[]): Promise<{ ok: boolean }> {
    if (!ids.length) {
      return { ok: true };
    }
    if (isNativeAndroid()) {
      return nativePlugin.markSeenIds({ ids });
    }
    return { ok: true };
  },

  async getSyncStatus(): Promise<NativeSyncStatus> {
    if (isNativeAndroid()) {
      return nativePlugin.getSyncStatus();
    }
    const webGranted =
      typeof Notification !== 'undefined' && Notification.permission === 'granted';
    return {
      lastSyncAt: '',
      lastStatus: 'web-preview',
      lastError: '',
      lastNewCount: 0,
      seenCount: 0,
      notificationsGranted: webGranted,
    };
  },

  async getLaunchTab(): Promise<string> {
    if (isNativeAndroid()) {
      try {
        const res = await nativePlugin.getLaunchTab();
        return res.tab || '';
      } catch {
        return '';
      }
    }
    return '';
  },

  async getAppInfo(): Promise<AppVersionInfo> {
    const fallback: AppVersionInfo = {
      versionName: import.meta.env.VITE_APP_VERSION_NAME || '1.0.0',
      versionCode: Number(import.meta.env.VITE_APP_VERSION_CODE || 1),
    };
    if (isNativeAndroid()) {
      try {
        const res = await nativePlugin.getAppInfo();
        return {
          versionName: res.versionName || fallback.versionName,
          versionCode: typeof res.versionCode === 'number' ? res.versionCode : fallback.versionCode,
        };
      } catch {
        return fallback;
      }
    }
    return fallback;
  },
};
