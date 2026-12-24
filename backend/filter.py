"""Keyword normalization, matching, and stable post-ID utilities."""

from __future__ import annotations

import hashlib
import re
import unicodedata
from typing import Any


# Canonicalize Bengali nukta precomposed/decomposed variants so matching works
# regardless of keyboard input method (Avro, Bijoy, Gboard, Ridmik).
_NUKTA_REPLACEMENTS = (
    ("\u09dc", "\u09a1\u09bc"),  # ড় -> ড়
    ("\u09dd", "\u09a2\u09bc"),  # ঢ় -> ঢ়
    ("\u09df", "\u09af\u09bc"),  # য় -> য়
)

_ASCII_WORD_RE = re.compile(r"^[a-z0-9][a-z0-9 \-+]*$")
_WHITESPACE_RE = re.compile(r"\s+")


def normalize_text(text: str) -> str:
    """Normalize Unicode, unify Bengali nukta characters, lowercase ASCII."""
    if not text:
        return ""
    norm = unicodedata.normalize("NFC", text)
    for src, dst in _NUKTA_REPLACEMENTS:
        norm = norm.replace(src, dst)
    norm = _WHITESPACE_RE.sub(" ", norm).strip().lower()
    return norm


def match_keyword(norm_text: str, keyword: str) -> bool:
    """Match a keyword against normalized text.

    Uses ASCII word boundaries for ASCII-only keywords so 'ict' never matches
    'district', 'picture', 'strict', or 'prediction'. Uses normalized substring
    matching for Bengali/non-ASCII phrases.
    """
    norm_kw = normalize_text(keyword)
    if not norm_kw or not norm_text:
        return False

    if norm_kw.isascii() and _ASCII_WORD_RE.match(norm_kw):
        pattern = rf"(?<![a-z0-9]){re.escape(norm_kw)}(?![a-z0-9])"
        return re.search(pattern, norm_text) is not None

    return norm_kw in norm_text


def evaluate_post(
    text: str,
    config: dict[str, Any],
    tuition_only_group: bool = True,
) -> tuple[bool, list[str]]:
    """Return (is_match, matched_keywords) for a single group post."""
    norm_text = normalize_text(text)
    if not norm_text:
        return False, []

    keywords_cfg = config.get("keywords", {})
    exclude_list: list[str] = keywords_cfg.get("exclude", [])
    ict_list: list[str] = keywords_cfg.get("ict", [])
    tuition_list: list[str] = keywords_cfg.get("tuition", [])

    for phrase in exclude_list:
        if match_keyword(norm_text, phrase):
            return False, []

    matched_ict = [kw for kw in ict_list if match_keyword(norm_text, kw)]
    if not matched_ict:
        return False, []

    matched_tuition = [kw for kw in tuition_list if match_keyword(norm_text, kw)]
    if not tuition_only_group and not matched_tuition:
        return False, []

    # Preserve order and deduplicate matched keyword labels
    combined: list[str] = []
    seen_kw: set[str] = set()
    for kw in matched_ict + matched_tuition:
        key = normalize_text(kw)
        if key not in seen_kw:
            seen_kw.add(key)
            combined.append(kw)
    return True, combined


def make_post_id(raw_post: dict[str, Any], group_url: str) -> str:
    """Create a deterministic, collision-resistant ID for deduplication."""
    for field in ("id", "postId", "legacyId"):
        val = raw_post.get(field)
        if val is not None and str(val).strip():
            return f"fb-{str(val).strip()}"

    url = str(raw_post.get("url") or raw_post.get("postUrl") or "").strip()
    if url:
        clean_url = url.split("?")[0].rstrip("/")
        digest = hashlib.sha256(clean_url.encode("utf-8")).hexdigest()[:16]
        return f"url-{digest}"

    text = str(raw_post.get("text") or "").strip()[:300]
    seed = f"{group_url}|{raw_post.get('time', '')}|{text}"
    digest = hashlib.sha256(seed.encode("utf-8")).hexdigest()[:16]
    return f"hash-{digest}"
