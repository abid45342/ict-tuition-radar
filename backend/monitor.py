"""24/7 cloud monitor for Public Facebook Groups -> docs/feed.json + optional push.

Pure Python standard library (zero pip dependencies) for fast GitHub Actions runs.
Usage:
  python backend/monitor.py             # Live mode (uses APIFY_TOKEN env var)
  python backend/monitor.py --dry-run   # Local test using sample_apify_response.json
"""

from __future__ import annotations

import argparse
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

# Ensure sibling import works regardless of working directory
SCRIPT_DIR = Path(__file__).resolve().parent
ROOT_DIR = SCRIPT_DIR.parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from filter import (  # noqa: E402
    evaluate_post,
    extract_tuition_items,
    make_code_signature,
    make_item_fingerprint,
    make_item_id,
    make_post_id,
)

CONFIG_PATH = ROOT_DIR / "config" / "groups.json"
SEEN_PATH = ROOT_DIR / "data" / "seen_ids.json"
SEEN_FINGERPRINTS_PATH = ROOT_DIR / "data" / "seen_fingerprints.json"
LAST_RUN_PATH = ROOT_DIR / "data" / "last_run.json"
DATA_FEED_PATH = ROOT_DIR / "data" / "feed.json"
DOCS_FEED_PATH = ROOT_DIR / "docs" / "feed.json"
SAMPLE_PATH = SCRIPT_DIR / "sample_apify_response.json"
DEFAULT_APIFY_ACTOR_ID = "apify~facebook-groups-scraper"
APIFY_ACTOR_URL = (
    f"https://api.apify.com/v2/acts/{DEFAULT_APIFY_ACTOR_ID}/"
    "run-sync-get-dataset-items"
)
DEFAULT_BRIGHTDATA_DATASET_ID = "gd_lz11l67o2cb3r0lkj3"
BRIGHTDATA_API_BASE = "https://api.brightdata.com/datasets/v3"
BRIGHTDATA_POLL_INTERVAL_SEC = 8
BRIGHTDATA_POLL_TIMEOUT_SEC = 240
DEFAULT_PROVIDERS = ["brightdata", "apify"]
MAX_SEEN_IDS = 1000
MAX_SEEN_FINGERPRINTS = 2500
MIN_LOOKBACK_HOURS = 1
MAX_LOOKBACK_HOURS = 24
OVERLAP_MINUTES = 15


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def read_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"[warn] Could not read {path}: {exc}")
        return default


def write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def normalize_group_url(url: str) -> str:
    return url.split("?")[0].rstrip("/").lower()


def extract_post_text(raw: dict[str, Any]) -> str:
    for key in ("text", "content", "Content", "message", "postText"):
        val = raw.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    return ""


def extract_group_url(raw: dict[str, Any]) -> str:
    for key in ("groupUrl", "group_url", "facebookUrl", "inputUrl", "pageUrl"):
        val = raw.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    inp = raw.get("input")
    if isinstance(inp, dict):
        val = inp.get("url")
        if isinstance(val, str) and val.strip():
            return val.strip()
    return ""


def extract_published_at(raw: dict[str, Any]) -> str:
    for key in ("time", "date_posted", "Date posted", "publishedAt", "date", "createdAt"):
        val = raw.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    ts = raw.get("timestamp")
    if isinstance(ts, (int, float)) and ts > 0:
        if ts > 1_000_000_000_000:
            ts = ts / 1000.0
        return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return utc_now_iso()


def parse_iso_utc(iso_str: str) -> datetime | None:
    if not iso_str:
        return None
    s = iso_str.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def compute_since_cutoff(last_run_iso: str, now_dt: datetime | None = None) -> datetime:
    """Compute UTC cutoff timestamp from last run (with 15m overlap, clamped to 1h..24h)."""
    now = now_dt or datetime.now(timezone.utc)
    earliest = now - timedelta(hours=MAX_LOOKBACK_HOURS)
    latest = now - timedelta(hours=MIN_LOOKBACK_HOURS)
    prev = parse_iso_utc(last_run_iso)
    if prev is None:
        return now - timedelta(hours=4)
    candidate = prev - timedelta(minutes=OVERLAP_MINUTES)
    if candidate < earliest:
        return earliest
    if candidate > latest:
        return latest
    return candidate


def build_apify_endpoint(token: str) -> str:
    raw_actor = os.environ.get("APIFY_ACTOR_ID", "").strip() or DEFAULT_APIFY_ACTOR_ID
    actor_id = raw_actor.replace("/", "~")
    return (
        f"https://api.apify.com/v2/acts/{urllib.parse.quote(actor_id, safe='~-')}/"
        f"run-sync-get-dataset-items?token={urllib.parse.quote(token)}"
    )


def fetch_apify_posts(
    enabled_groups: list[dict[str, Any]],
    max_posts_per_group: int,
    token: str,
    only_posts_newer_than: str = "",
) -> list[dict[str, Any]]:
    endpoint = build_apify_endpoint(token)
    payload: dict[str, Any] = {
        "startUrls": [{"url": g["url"]} for g in enabled_groups],
        "resultsLimit": max_posts_per_group,
        "viewOption": "CHRONOLOGICAL",
    }
    if only_posts_newer_than:
        payload["onlyPostsNewerThan"] = only_posts_newer_than
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        endpoint,
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=290) as resp:
        raw = json.loads(resp.read().decode("utf-8"))
        if isinstance(raw, list):
            return raw
        return []


def parse_json_or_ndjson(raw_text: str) -> list[dict[str, Any]]:
    """Parse a JSON array or newline-delimited JSON response and drop error-only rows."""
    s = raw_text.strip()
    if not s:
        return []

    rows: list[Any]
    try:
        parsed = json.loads(s)
        if isinstance(parsed, list):
            rows = parsed
        elif isinstance(parsed, dict):
            rows = [parsed]
        else:
            rows = []
    except json.JSONDecodeError:
        rows = []
        for line in s.splitlines():
            line = line.strip()
            if not line:
                continue
            rows.append(json.loads(line))

    cleaned: list[dict[str, Any]] = []
    for item in rows:
        if not isinstance(item, dict):
            continue
        if item.get("error") and not extract_post_text(item):
            continue
        cleaned.append(item)
    return cleaned


def _brightdata_request(url: str, token: str, payload: Any | None = None, timeout: int = 60) -> str:
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    }
    req = urllib.request.Request(
        url,
        data=data,
        headers=headers,
        method="POST" if data is not None else "GET",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8")


def fetch_brightdata_posts(
    enabled_groups: list[dict[str, Any]],
    max_posts_per_group: int,
    token: str,
    dataset_id: str = "",
    start_date: str = "",
) -> list[dict[str, Any]]:
    ds_id = dataset_id.strip() or os.environ.get("BRIGHTDATA_DATASET_ID", "").strip() or DEFAULT_BRIGHTDATA_DATASET_ID
    trigger_url = (
        f"{BRIGHTDATA_API_BASE}/trigger?"
        f"dataset_id={urllib.parse.quote(ds_id)}&format=json&include_errors=true"
    )
    body: list[dict[str, Any]] = []
    for g in enabled_groups:
        entry: dict[str, Any] = {"url": g["url"], "num_of_posts": max_posts_per_group}
        if start_date:
            entry["start_date"] = start_date
        body.append(entry)
    trigger_resp = json.loads(_brightdata_request(trigger_url, token, payload=body, timeout=60))
    snapshot_id = str(trigger_resp.get("snapshot_id") or "").strip() if isinstance(trigger_resp, dict) else ""
    if not snapshot_id:
        raise RuntimeError(f"Bright Data trigger did not return snapshot_id: {trigger_resp}")

    deadline = time.monotonic() + BRIGHTDATA_POLL_TIMEOUT_SEC
    progress_url = f"{BRIGHTDATA_API_BASE}/progress/{urllib.parse.quote(snapshot_id)}"
    while time.monotonic() < deadline:
        progress = json.loads(_brightdata_request(progress_url, token, timeout=30))
        status = str(progress.get("status") or "").lower() if isinstance(progress, dict) else ""
        if status == "ready":
            break
        if status == "failed":
            raise RuntimeError(f"Bright Data snapshot {snapshot_id} failed: {progress}")
        time.sleep(BRIGHTDATA_POLL_INTERVAL_SEC)
    else:
        raise TimeoutError(f"Bright Data snapshot {snapshot_id} timed out after {BRIGHTDATA_POLL_TIMEOUT_SEC}s")

    snapshot_url = f"{BRIGHTDATA_API_BASE}/snapshot/{urllib.parse.quote(snapshot_id)}?format=json"
    raw_snapshot = _brightdata_request(snapshot_url, token, timeout=120)
    return parse_json_or_ndjson(raw_snapshot)


def _strip_html_to_text(fragment: str) -> str:
    text = re.sub(r"<br\s*/?>", "\n", fragment, flags=re.I)
    text = re.sub(r"</p\s*>", "\n", text, flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    text = html.unescape(text)
    lines = [ln.strip() for ln in text.splitlines()]
    return "\n".join(ln for ln in lines if ln).strip()


def parse_telegram_channel_html(html_text: str, channel_username: str) -> list[dict[str, Any]]:
    """Parse public Telegram channel web preview HTML (https://t.me/s/<username>)."""
    clean_user = channel_username.strip().lstrip("@")
    blocks = re.split(r'(?=<div[^>]+data-post=")', html_text)
    posts: list[dict[str, Any]] = []
    for blk in blocks:
        m_post = re.search(r'data-post="([^"]+)"', blk)
        if not m_post:
            continue
        data_post = m_post.group(1).strip()
        m_text = re.search(
            r'<div[^>]+class="[^"]*tgme_widget_message_text[^"]*"[^>]*>(.*?)</div>',
            blk,
            re.S | re.I,
        )
        if not m_text:
            continue
        msg_text = _strip_html_to_text(m_text.group(1))
        if not msg_text:
            continue
        m_time = re.search(r'<time[^>]+datetime="([^"]+)"', blk, re.I)
        published = m_time.group(1).strip() if m_time else utc_now_iso()
        posts.append(
            {
                "id": f"tg-{data_post.replace('/', '-')}",
                "groupName": f"Telegram @{clean_user}",
                "groupUrl": f"https://t.me/s/{clean_user}",
                "url": f"https://t.me/{data_post}",
                "text": msg_text,
                "publishedAt": published,
                "source": "telegram_channel",
            }
        )
    return posts


def fetch_telegram_channel_posts(
    channels: list[Any],
    max_posts_per_channel: int = 15,
) -> list[dict[str, Any]]:
    """Fetch recent posts from configured public Telegram channels (zero API cost)."""
    collected: list[dict[str, Any]] = []
    for ch in channels:
        if isinstance(ch, dict):
            raw_name = str(ch.get("username") or ch.get("channel") or "").strip()
        else:
            raw_name = str(ch).strip()
        username = raw_name.replace("https://t.me/s/", "").replace("https://t.me/", "").strip("/@ ")
        if not username:
            continue
        url = f"https://t.me/s/{urllib.parse.quote(username)}"
        req = urllib.request.Request(
            url,
            headers={"User-Agent": "Mozilla/5.0 (compatible; ICTTuitionRadar/1.0)"},
            method="GET",
        )
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                html_text = resp.read().decode("utf-8", errors="replace")
            parsed = parse_telegram_channel_html(html_text, username)
            if max_posts_per_channel > 0:
                parsed = parsed[-max_posts_per_channel:]
            collected.extend(parsed)
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            print(f"[warn] Telegram channel @{username} fetch failed: {exc}")
    return collected


def resolve_provider_order(
    config: dict[str, Any],
    available: dict[str, bool],
    now_dt: datetime | None = None,
) -> list[str]:
    """Return ordered list of available Facebook scraper providers.

    In 'failover' mode (default), keeps configured priority order.
    In 'rotate' mode, rotates starting provider daily by UTC day-of-year while
    retaining all remaining providers as immediate same-run fallbacks.
    """
    scraper_cfg = config.get("scraper", {}) if isinstance(config.get("scraper"), dict) else {}
    mode = (
        os.environ.get("SCRAPER_MODE", "").strip().lower()
        or str(scraper_cfg.get("mode") or "failover").strip().lower()
    )
    raw_providers = scraper_cfg.get("providers")
    if isinstance(raw_providers, list) and raw_providers:
        configured = [str(p).strip().lower() for p in raw_providers if str(p).strip()]
    else:
        configured = list(DEFAULT_PROVIDERS)

    active = [p for p in configured if available.get(p, False)]
    if mode == "rotate" and len(active) > 1:
        dt = now_dt or datetime.now(timezone.utc)
        offset = dt.timetuple().tm_yday % len(active)
        active = active[offset:] + active[:offset]
    return active


def send_ntfy_alert(topic: str, post: dict[str, Any]) -> None:
    url = f"https://ntfy.sh/{urllib.parse.quote(topic.strip())}"
    snippet = post["text"][:220] + ("..." if len(post["text"]) > 220 else "")
    title = f"ICT Tuition: {post['groupName']}"[:80]
    headers = {
        "Title": title.encode("utf-8").decode("latin-1", errors="ignore") or "New ICT Tuition",
        "Priority": "high",
        "Tags": "books,bell",
    }
    if post.get("url"):
        headers["Click"] = post["url"]
    req = urllib.request.Request(
        url,
        data=snippet.encode("utf-8"),
        headers=headers,
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=15):
            pass
    except urllib.error.URLError as exc:
        print(f"[warn] ntfy push failed: {exc}")


def send_telegram_alert(bot_token: str, chat_id: str, post: dict[str, Any]) -> None:
    api_url = f"https://api.telegram.org/bot{bot_token}/sendMessage"
    snippet = post["text"][:350] + ("..." if len(post["text"]) > 350 else "")
    kws = ", ".join(post.get("matchedKeywords", [])[:5])
    text_lines = [
        f"নতুন HSC ICT টিউশন!",
        f"গ্রুপ: {post['groupName']}",
    ]
    if kws:
        text_lines.append(f"কিওয়ার্ড: {kws}")
    text_lines.append("")
    text_lines.append(snippet)
    if post.get("url"):
        text_lines.append("")
        text_lines.append(post["url"])

    payload = json.dumps(
        {
            "chat_id": chat_id,
            "text": "\n".join(text_lines),
            "disable_web_page_preview": False,
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        api_url,
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=15):
            pass
    except urllib.error.URLError as exc:
        print(f"[warn] Telegram push failed: {exc}")


def build_default_public_groups(config: dict[str, Any]) -> list[dict[str, str]]:
    result: list[dict[str, str]] = []
    for item in config.get("public_groups", []):
        if not isinstance(item, dict) or not item.get("enabled"):
            continue
        url = str(item.get("url") or "").strip()
        name = str(item.get("name") or "").strip()
        if not url or "REPLACE_WITH_" in url:
            continue
        result.append({"name": name or "Public Group", "url": url})
    return result


def build_default_private_groups(config: dict[str, Any]) -> list[dict[str, str]]:
    result: list[dict[str, str]] = []
    for item in config.get("private_groups", []):
        if not isinstance(item, dict):
            continue
        url = str(item.get("url") or "").strip()
        name = str(item.get("name") or "").strip()
        if not url or "REPLACE_WITH_" in url:
            continue
        result.append({"name": name or "Private Group", "url": url})
    return result


def build_feed_payload(
    posts: list[dict[str, Any]],
    config: dict[str, Any],
) -> dict[str, Any]:
    return {
        "updatedAt": utc_now_iso(),
        "totalPosts": len(posts),
        "posts": posts,
        "defaultPublicGroups": build_default_public_groups(config),
        "defaultPrivateGroups": build_default_private_groups(config),
    }


def run_monitor(dry_run: bool = False) -> int:
    config = read_json(CONFIG_PATH, {})
    max_posts_per_group = int(config.get("max_posts_per_group", 15))
    max_feed_items = int(config.get("max_feed_items", 100))

    seen_list: list[str] = read_json(SEEN_PATH, [])
    if not isinstance(seen_list, list):
        seen_list = []
    seen_set = set(str(x) for x in seen_list)

    rules = config.get("rules", {})
    dedupe_cross = bool(rules.get("dedupe_cross_posts", True))
    split_preferred = bool(rules.get("extract_preferred_lines_only", True))

    seen_fp_list: list[str] = read_json(SEEN_FINGERPRINTS_PATH, [])
    if not isinstance(seen_fp_list, list):
        seen_fp_list = []
    seen_fp_set = set(str(x) for x in seen_fp_list)

    existing_feed = read_json(DATA_FEED_PATH, {"posts": []})
    existing_posts: list[dict[str, Any]] = (
        existing_feed.get("posts", []) if isinstance(existing_feed, dict) else []
    )
    # Seed in-memory cross-post dedupe set from current feed so cross-posts are never repeated
    if dedupe_cross:
        for ep in existing_posts:
            ep_text = str(ep.get("text") or "")
            if ep_text:
                seen_fp_set.add(make_item_fingerprint(ep_text))
                cs = make_code_signature(ep_text)
                if cs:
                    seen_fp_set.add(cs)

    public_groups: list[dict[str, Any]] = [
        g
        for g in config.get("public_groups", [])
        if isinstance(g, dict) and g.get("enabled") and g.get("url")
    ]
    group_lookup = {normalize_group_url(g["url"]): g for g in public_groups}

    last_run_data = read_json(LAST_RUN_PATH, {})
    last_run_iso = (
        str(last_run_data.get("last_run_at") or "").strip()
        if isinstance(last_run_data, dict)
        else ""
    )
    if not last_run_iso and isinstance(existing_feed, dict):
        last_run_iso = str(existing_feed.get("updatedAt") or "").strip()

    run_started_dt = datetime.now(timezone.utc)
    cutoff_dt = compute_since_cutoff(last_run_iso, now_dt=run_started_dt)
    cutoff_apify = cutoff_dt.strftime("%Y-%m-%dT%H:%M:%S")
    cutoff_brightdata = cutoff_dt.strftime("%Y-%m-%dT%H:%M:%S.000Z")
    provider_used = ""
    provider_errors: list[str] = []
    raw_posts: list[dict[str, Any]] = []

    if dry_run:
        print(f"[info] Dry run using {SAMPLE_PATH}")
        raw_posts = read_json(SAMPLE_PATH, [])
        provider_used = "dry_run"
    else:
        brightdata_token = os.environ.get("BRIGHTDATA_API_TOKEN", "").strip()
        apify_token = os.environ.get("APIFY_TOKEN", "").strip()
        telegram_channels = config.get("telegram_channels", [])
        if not isinstance(telegram_channels, list):
            telegram_channels = []
        has_telegram = bool(telegram_channels)

        available_providers = {
            "brightdata": bool(brightdata_token),
            "apify": bool(apify_token),
        }
        provider_order = resolve_provider_order(config, available_providers, now_dt=run_started_dt)

        if not public_groups and not has_telegram:
            print("[info] No enabled public_groups or telegram_channels configured. Keeping existing feed unchanged.")
            feed_payload = build_feed_payload(existing_posts[:max_feed_items], config)
            write_json(DATA_FEED_PATH, feed_payload)
            write_json(DOCS_FEED_PATH, feed_payload)
            return 0

        if not provider_order and not has_telegram:
            print("[info] Neither BRIGHTDATA_API_TOKEN nor APIFY_TOKEN is set. Keeping existing feed unchanged.")
            feed_payload = build_feed_payload(existing_posts[:max_feed_items], config)
            write_json(DATA_FEED_PATH, feed_payload)
            write_json(DOCS_FEED_PATH, feed_payload)
            return 0

        fb_posts: list[dict[str, Any]] = []
        fb_succeeded = False
        if public_groups and provider_order:
            print(
                f"[info] Facebook provider order: {provider_order} "
                f"(newer than {cutoff_apify}Z, limit {max_posts_per_group}/group)..."
            )
            for provider in provider_order:
                try:
                    if provider == "brightdata":
                        fb_posts = fetch_brightdata_posts(
                            public_groups,
                            max_posts_per_group,
                            brightdata_token,
                            start_date=cutoff_brightdata,
                        )
                    elif provider == "apify":
                        fb_posts = fetch_apify_posts(
                            public_groups,
                            max_posts_per_group,
                            apify_token,
                            only_posts_newer_than=cutoff_apify,
                        )
                    else:
                        print(f"[warn] Unknown scraper provider skipped: {provider}")
                        continue
                    provider_used = provider
                    fb_succeeded = True
                    print(f"[info] Provider '{provider}' returned {len(fb_posts)} post(s).")
                    break
                except urllib.error.HTTPError as exc:
                    if exc.code == 402:
                        msg = (
                            f"{provider}: HTTP 402 Payment Required — free credit exhausted "
                            f"(failing over if another provider is available)."
                        )
                    else:
                        msg = f"{provider}: HTTP Error {exc.code}: {exc.reason}"
                    print(f"[warn] {msg}")
                    provider_errors.append(msg)
                except (urllib.error.URLError, json.JSONDecodeError, TimeoutError, RuntimeError) as exc:
                    msg = f"{provider}: {exc}"
                    print(f"[warn] {msg}")
                    provider_errors.append(msg)

        tg_posts: list[dict[str, Any]] = []
        if has_telegram:
            print(f"[info] Fetching {len(telegram_channels)} free public Telegram channel(s)...")
            tg_posts = fetch_telegram_channel_posts(telegram_channels)
            print(f"[info] Telegram returned {len(tg_posts)} post(s).")
            if not provider_used and tg_posts:
                provider_used = "telegram"

        raw_posts = fb_posts + tg_posts
        if public_groups and provider_order and not fb_succeeded and not tg_posts:
            print(
                "[error] All configured Facebook scraper providers failed and no Telegram posts were retrieved: "
                + "; ".join(provider_errors)
            )
            return 1

    print(f"[info] Inspecting {len(raw_posts)} fetched post(s)...")
    new_matches: list[dict[str, Any]] = []
    new_seen_ids: list[str] = []
    new_fingerprints: list[str] = []
    cross_post_dupes = 0

    for raw in raw_posts:
        if not isinstance(raw, dict):
            continue
        group_url = extract_group_url(raw)
        post_id = make_post_id(raw, group_url)
        if post_id in seen_set:
            continue

        group_meta = group_lookup.get(normalize_group_url(group_url), {})
        tuition_only = bool(group_meta.get("tuition_only_group", True))
        raw_text = extract_post_text(raw)

        # Mark raw FB post ID seen so we skip re-fetching/re-parsing it next run
        seen_set.add(post_id)
        new_seen_ids.append(post_id)

        if split_preferred:
            items = extract_tuition_items(raw_text)
        else:
            items = [(raw_text, None)] if raw_text else []

        is_split = len(items) > 1
        group_name = (
            group_meta.get("name")
            or str(raw.get("groupName") or raw.get("group_name") or raw.get("groupTitle") or "").strip()
            or "Facebook Public Group"
        )
        post_url = str(
            raw.get("url")
            or raw.get("postUrl")
            or raw.get("post_url")
            or group_url
            or ""
        ).strip()
        item_source = (
            "dry_run"
            if dry_run
            else str(raw.get("source") or "public_group")
        )
        published_at = extract_published_at(raw)
        if not dry_run:
            pub_dt = parse_iso_utc(published_at)
            if pub_dt is not None and pub_dt < cutoff_dt:
                continue

        for item_text, section_gender in items:
            is_match, matched_keywords = evaluate_post(
                item_text,
                config,
                tuition_only_group=tuition_only,
                section_gender=section_gender,
            )
            if not is_match:
                continue

            clean_text = item_text.replace(" [SECTION_EM]", "").replace("[SECTION_EM]", "").strip()
            fp = make_item_fingerprint(clean_text)
            code_sig = make_code_signature(clean_text)
            if dedupe_cross and (fp in seen_fp_set or (code_sig and code_sig in seen_fp_set)):
                cross_post_dupes += 1
                continue

            seen_fp_set.add(fp)
            new_fingerprints.append(fp)
            if code_sig:
                seen_fp_set.add(code_sig)
                new_fingerprints.append(code_sig)

            new_matches.append(
                {
                    "id": make_item_id(post_id, fp, is_split),
                    "groupName": group_name,
                    "groupUrl": group_url,
                    "text": clean_text,
                    "url": post_url,
                    "publishedAt": published_at,
                    "matchedKeywords": matched_keywords,
                    "source": item_source,
                }
            )

    print(
        f"[info] Matched {len(new_matches)} new unique tuition item(s) "
        f"(cross-post dupes skipped: {cross_post_dupes})."
    )

    # Merge newest first and deduplicate by ID
    merged_posts: list[dict[str, Any]] = []
    used_ids: set[str] = set()
    for p in new_matches + existing_posts:
        pid = str(p.get("id", ""))
        if not pid or pid in used_ids:
            continue
        used_ids.add(pid)
        merged_posts.append(p)
        if len(merged_posts) >= max_feed_items:
            break

    updated_seen = (seen_list + new_seen_ids)[-MAX_SEEN_IDS:]
    updated_fps = (seen_fp_list + new_fingerprints)[-MAX_SEEN_FINGERPRINTS:]
    feed_payload = build_feed_payload(merged_posts, config)

    write_json(SEEN_PATH, updated_seen)
    write_json(SEEN_FINGERPRINTS_PATH, updated_fps)
    write_json(DATA_FEED_PATH, feed_payload)
    write_json(DOCS_FEED_PATH, feed_payload)
    if not dry_run:
        write_json(
            LAST_RUN_PATH,
            {
                "last_run_at": run_started_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
                "only_posts_newer_than": f"{cutoff_apify}Z",
                "provider_used": provider_used,
                "provider_errors": provider_errors,
            },
        )

    if not dry_run and new_matches:
        ntfy_topic = os.environ.get("NTFY_TOPIC", "").strip()
        tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
        tg_chat_id = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
        for post in new_matches[:5]:
            if ntfy_topic:
                send_ntfy_alert(ntfy_topic, post)
            if tg_token and tg_chat_id:
                send_telegram_alert(tg_token, tg_chat_id, post)

    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="ICT Tuition Radar public group monitor")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Run against backend/sample_apify_response.json without calling Apify",
    )
    args = parser.parse_args()
    return run_monitor(dry_run=args.dry_run)


if __name__ == "__main__":
    raise SystemExit(main())
