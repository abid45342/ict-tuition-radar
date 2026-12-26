"""Keyword normalization, bulk tuition splitting, filtering, and deduplication."""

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

_BN_DIGITS = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")
_ASCII_WORD_RE = re.compile(r"^[a-z0-9][a-z0-9 \-+.]*$")
_WHITESPACE_RE = re.compile(r"\s+")

_PHONE_RE = re.compile(r"(?:\+?88)?\s*01[3-9]\d{2}[-\s]?\d{6}")
_DIVIDER_LINE_RE = re.compile(r"^[━─═_=.\-⛔🛑⭐*]{5,}$")
_PROMO_FOOTER_RE = re.compile(
    r"(?:টিউটর\s+অথবা\s+টিউশন\s+খুঁজছেন|পেইজ\s+ফলো\s+দি[য়েয়]|visit\s+our\s+website\s+and\s+apply)",
    re.I,
)

# Section-level gender headers for bulk lists (e.g., "20 টা টিউশন Female Tutor জন্য")
_SECTION_FEMALE_HEADER_RE = re.compile(
    r"(?:\bfemale\s*(?:tutors?|teachers?|tuitions?)\s*(?:wanted|needed|জন্য|র\s*জন্য)?|"
    r"মহিলা\s*(?:টিউটর|শিক্ষক|টিচার)(?:দের|ের)?\s*জন্য|"
    r"^\s*\d+\+?\s*(?:em|bm|ev)?\s*female\s+tuitions?\b)",
    re.I,
)
_SECTION_MALE_HEADER_RE = re.compile(
    r"(?:\bmale\s*(?:tutors?|teachers?|tuitions?)\s*(?:wanted|needed|জন্য|র\s*জন্য)?|"
    r"ছেলে\s*(?:টিউটর|শিক্ষক|টিচার)(?:দের|ের)?\s*জন্য|"
    r"^\s*\d+\+?\s*(?:em|bm|ev)?\s*male\s+tuitions?\b)",
    re.I,
)
_SECTION_MIXED_HEADER_RE = re.compile(
    r"(?:male\s*/\s*female|m\s*/\s*f|male\s*&\s*female)",
    re.I,
)

# Bulk-list item starter patterns (evaluated on NFKC-normalized stripped lines)
_ITEM_MARKER_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("code_colon", re.compile(r"^[^\w\n]{0,4}(?:offer\s*)?code\s*[:\-–—]\s*[a-z0-9\-]+", re.I)),
    ("tuition_code", re.compile(r"^[^\w\n]{0,4}tuition\s*(?:code|id)\s*[:\-–—]\s*[a-z0-9\-]+", re.I)),
    ("mt_code", re.compile(r"^[^\w\n]{0,4}mt\s*[-–—]?\s*\d{2,}", re.I)),
    ("tc_code", re.compile(r"^[^\w\n]{0,4}tc\s*[-–—]?\s*\d{1,}\s*[●•|]", re.I)),
    ("bracket_id", re.compile(r"^\[\s*\d{3,8}\s*\]")),
    ("pin_id", re.compile(r"^📌\s*\d{3,8}\s*\|")),
    ("emoji_code_paren", re.compile(r"^[🔴🟢🔵🟡🟣🟠⚪⚫📌]*\s*[a-z]{0,4}\d{3,6}\)", re.I)),
    ("emoji_hash_zone", re.compile(r"^[🔴🟢🔵🟡🟣🟠⚪⚫]\s*#\S+.*\|\s*(?:code\s*[-:]|[a-z]{2,4}[-–—]\d{2,})", re.I)),
    ("circle_em", re.compile(r"^[⭕🔰]\s+(?!\d+\+?\s*em\b)\S+")),
    ("numbered_item", re.compile(r"^\d{1,3}[\.\)]\s*(?:[^\w\s]{1,4}\s*)?(?:location\s*:|\S)", re.I)),
    ("dh_id_line", re.compile(r"^🔹\s*id\s*:", re.I)),
    ("req_line", re.compile(r"^requirement\s*:", re.I)),
    ("ev_expert", re.compile(r"^(?:ev\s+expert\b|\d{1,2}\)\s*(?:male|female|lady)\b)", re.I)),
    ("indexed_tutor", re.compile(r"^\d{1,2}\s+location\s*:", re.I)),
]

# Single-line tuition indicators (to filter out headers/zone titles/footer lines)
_TUITION_CONTENT_CUE_RE = re.compile(
    r"(?:class|cls|std|grade|hsc|ssc|o[\s'\-]?level|a[\s'\-]?level|as\s*level|kg|nursery|শ্রেণি|শ্রেণী|"
    r"sub(?:ject)?|বিষয়|বিষয়|salary|sal|payment|tk|taka|bdt|৳|\d+(?:\.\d+)?k\b|nego|"
    r"code|id\s*[:\-]|tuition|টিউশন|টিউটর|tutor|teacher|male|female)",
    re.I,
)

# Class 8 detection (checked on NFKC + BN->EN digit text)
_CLASS_8_RE = re.compile(
    r"(?<![a-z0-9])(?:"
    r"(?:class|cls|std|grade|standard|শ্রেণি|শ্রেণী|ক্লাস)[\s:.\-–—=*→➜]*?(?:0?8|eight|অষ্টম|8th)(?![0-9a-z:\-])|"
    r"c[\s\-:]+0?8(?![0-9a-z:\-])|"
    r"(?:অষ্টম|8ম)\s*(?:শ্রেণি|শ্রেণী|ক্লাস)"
    r")",
    re.I,
)
_CLASS_8_BAD_SUFFIX_RE = re.compile(
    r"(?:class|cls|std|grade|c)[\s:.\-–—=*→➜]*?0?8\s*(?:pm|am|hr|hrs|h|:\d\d)",
    re.I,
)
_CLASS_RANGE_BEFORE_8_RE = re.compile(
    r"(?:class|cls|std|grade|ক্লাস|শ্রেণি|শ্রেণী)[\s:.\-–—]*\d+\s*[-–—]\s*0?8\b",
    re.I,
)

# Tutor gender cleanup: remove student gender phrases before checking tutor gender
_STUDENT_GENDER_CLEAN_RES = [
    re.compile(
        r"\b(?:female|girl|lady|women|boy|male)\s*(?:students?|kid|child|baby)\b",
        re.I,
    ),
    re.compile(r"(?:মেয়ে|মেয়ে|ছেলে|ছাত্রী|ছাত্র)\s*(?:স্টুডেন্ট|শিক্ষার্থী|বাচ্চা)"),
    re.compile(r"(?:ছাত্রীকে|মেয়েকে|মেয়েকে|ছেলেকে|ছাত্রকে)"),
    re.compile(
        r"(?:student|শিক্ষার্থী)\s*[:\-–—=*→➜]+\s*(?:\d+\s*\(\s*)?(?:female|girl|lady|boy|male|মেয়ে|মেয়ে|ছেলে)\b",
        re.I,
    ),
    re.compile(
        r"(?:class|cls|std|grade)[\s\-:]*\d+\s*\([^)]*(?:female|girl|lady|মেয়ে|মেয়ে|ছাত্রী)[^)]*\)",
        re.I,
    ),
    re.compile(r"\(\s*(?:bm|ev|em)\s*\+\s*(?:মেয়ে|মেয়ে|ছাত্রী|female|girl|lady)\s*\)", re.I),
]

_MALE_TUTOR_RE = re.compile(
    r"(?:\bmale\b|\bm\s*/\s*f\b|\bf\s*/\s*m\b|\bboy\s*(?:tutor|teacher)\b|"
    r"ছেলে\s*(?:টিউটর|শিক্ষক|টিচার)|পুরুষ\s*(?:টিউটর|শিক্ষক|টিচার)|"
    r"ভাইয়া|ভাইয়া|-m\s*(?:whatsapp|\)|\b|$))",
    re.I,
)
_FEMALE_TUTOR_RE = re.compile(
    r"(?:\bfemale\b|\bfamele\b|\bfemal\b|\bfemle\b|\blady\b|\bgirl\s*(?:tutor|teacher)\b|"
    r"মহিলা\s*(?:শিক্ষক|টিউটর|টিচার)|"
    r"(?:শিক্ষক|টিউটর|টিচার)\s*[:\-–—=*→➜]+\s*(?:মহিলা|ফিমেল|female|famele|lady)|"
    r"ফিমেল\s*(?:টিউটর|শিক্ষক|টিচার)|শিক্ষিকা|"
    r"আপু\s*(?:দরকার|প্রয়োজন|প্রয়োজন|চাই|লাগবে)|"
    r"(?:মেয়ে|মেয়ে)\s*(?:টিউটর|শিক্ষক|টিচার)|"
    r"-f\s*(?:whatsapp|\)|\b|$))",
    re.I,
)

# Negated subject removal (stop at delimiter so sibling fields stay intact)
_NEGATED_CLAUSE_RE = re.compile(
    r"\b(?:without|except|excluding|no)\s+[^|\n●;—–]+",
    re.I,
)
_BN_NEGATED_ICT_RE = re.compile(
    r"(?:ict|আইসিটি|math|গণিত|science|বিজ্ঞান)\s*(?:বাদে|ছাড়া|ছাড়া|নয়|নয়)",
    re.I,
)

# Remove non-subject "science"/"math" mentions (tutor university/department/background)
_NON_SUBJECT_NOISE_RES = [
    re.compile(r"\bsocial\s+science\b", re.I),
    re.compile(r"\bhome\s+science\b", re.I),
    re.compile(r"\bpolitical\s+science\b", re.I),
    re.compile(r"সামাজিক\s+বিজ্ঞান"),
    re.compile(r"গার্হস্থ্য\s+বিজ্ঞান"),
    re.compile(r"রাষ্ট্র\s*বিজ্ঞান"),
    re.compile(r"\bscience\s+(?:background|bg|dept|department|dpt|student|group|faculty|stream)\b", re.I),
    re.compile(r"\b(?:math|maths|physics|chemistry|biology|eng|english|ict|cse)\s+(?:honours|hons|dept|department|dpt|background|bg|exp|experienced)\b", re.I),
    re.compile(r"\bfrom\s+[^|\n●,;]{0,45}\b(?:science|math|physics|chemistry|biology|cse|ict|eng|english)\b", re.I),
    re.compile(r"\(\s*(?:female|male|du|buet|ju|jnu|ru|cu|nsu|brac|mist|bup|ev|em|bm|public|exp|experienced)[^)]*\)", re.I),
]

_MATH_KW_RE = re.compile(
    r"(?<![a-z0-9])(?:math|maths|mathematics|g\.?\s*math|h\.?\s*math|general\s*math|higher\s*math|ad\s*math|add\s*math)(?![a-z0-9])|"
    r"(?:গণিত|ম্যাথ|উচ্চতর\s*গণিত|সাধারণ\s*গণিত)",
    re.I,
)
_SCIENCE_KW_RE = re.compile(
    r"(?<![a-z0-9])(?:science|sci|gen\.?\s*sci|general\s*science|physics|phy|chemistry|chem|che|biology|bio)(?![a-z0-9])|"
    r"(?:বিজ্ঞান|পদার্থ|রসায়ন|রসায়ন|জীববিজ্ঞান)",
    re.I,
)
_ALL_SUB_KW_RE = re.compile(
    r"(?<![a-z0-9])(?:all\s*subjects?|all\s*sub)(?![a-z0-9])|"
    r"(?:[-–—→,:]\s*all(?:\s|$|[|,●/]))|"
    r"(?:সব\s*বিষয়|সব\s*বিষয়|সকল\s*বিষয়|সকল\s*বিষয়|অল\s*সাবজেক্ট)",
    re.I,
)

# English Medium / English Version / Cambridge / Edexcel indicators (excluded for Class 8)
_EM_EV_MEDIUM_RE = re.compile(
    r"(?<![a-z0-9])(?:"
    r"e\.?\s*m\.?|e\.?\s*v\.?|"
    r"english\s*medium|english\s*version|eng\.?\s*medium|eng\.?\s*version|"
    r"cambrid?ge|edexc?el+|edex|ib|igcse|o[\s'\-]?level|a[\s'\-]?level|"
    r"math\s*b|pure\s*math"
    r")(?![a-z0-9])|"
    r"(?:ইংলিশ\s*(?:মিডিয়াম|মিডিয়াম|ভার্সন|ভার্শন)|ইংরেজি\s*(?:মাধ্যম|ভার্সন|ভার্শন))",
    re.I,
)

# English subject indicator (excluded for Class 8 when class8_exclude_english_subject is True)
_ENGLISH_SUBJECT_RE = re.compile(
    r"(?<![a-z0-9])(?:english|eng)(?![a-z0-9])|(?:ইংরেজি|ইংলিশ)",
    re.I,
)

# Non-ICT subjects used when rules.ict_only_strict is True
_NON_ICT_SUBJECT_RE = re.compile(
    r"(?<![a-z0-9])(?:"
    r"math|maths|mathematics|g\.?\s*math|h\.?\s*math|general\s*math|higher\s*math|ad\.?\s*math|add\.?\s*math|pure\s*math|"
    r"physics|phy|chemistry|chem|che|biology|bio|science|sci|gen\.?\s*sci|general\s*science|"
    r"english|eng|bangla|ban|bgs|social|religion|islam|religious|somaj|sociology|civics|"
    r"history|geography|geo|logic|economics|eco|accounting|account|acc|finance|fin|"
    r"management|stat|statistics|commerce|business|bs|arts|group\s*subjects?|others?|"
    r"all\s*subjects?|all\s*sub|all"
    r")(?![a-z0-9])|"
    r"(?:গণিত|ম্যাথ|উচ্চতর\s*গণিত|সাধারণ\s*গণিত|পদার্থ|রসায়ন|রসায়ন|জীববিজ্ঞান|বিজ্ঞান|"
    r"ইংরেজি|বাংলা|সমাজ|ধর্ম|ইতিহাস|ভূগোল|যুক্তিবিদ্যা|অর্থনীতি|হিসাববিজ্ঞান|পৌরনীতি|"
    r"সব\s*বিষয়|সব\s*বিষয়|সকল\s*বিষয়|সকল\s*বিষয়|অল\s*সাবজেক্ট|অন্যান্য)",
    re.I,
)

# Salary extraction patterns
_LABELED_SALARY_RE = re.compile(
    r"(?:salary|sal|payment|honorarium|বেতন|সম্মানী|সম্মানি)[\s:.\-–—=*→➜]*([^\n|,;●]+)",
    re.I,
)
_NEGO_RE = re.compile(r"(?:nego|negotiable|আলোচনা|to\s+be\s+discussed|tbd)", re.I)
_K_RANGE_OR_SINGLE_RE = re.compile(
    r"(?<![a-z0-9.])(\d{1,2}(?:\.\d+)?)\s*(?:k)?\s*(?:[-–—/]|to)\s*(\d{1,2}(?:\.\d+)?)\s*k(?![a-z0-9])|"
    r"(?<![a-z0-9.])(\d{1,2}(?:\.\d+)?)\s*k(?![a-z0-9])",
    re.I,
)
_CURRENCY_NUM_RE = re.compile(
    r"(?:৳|tk\.?|taka|bdt)[\s:.\-–—]*(\d{1,2},?\d{3}|\d{1,2}(?:\.\d+)?)(?:\s*(?:[-–—/]|to)\s*(\d{1,2},?\d{3}|\d{1,2}(?:\.\d+)?))?\s*(k)?|"
    r"(\d{1,2},?\d{3}|\d{1,2}(?:\.\d+)?)(?:\s*(?:[-–—/]|to)\s*(\d{1,2},?\d{3}|\d{1,2}(?:\.\d+)?))?\s*(k)?\s*(?:৳|tk\.?|taka|bdt)",
    re.I,
)
_NUM_PER_DAY_RE = re.compile(r"(?<![\d\-])(\d{1,2},?\d{3})\s*/\s*\d\s*d\b", re.I)
_RAW_LABELED_NUM_RE = re.compile(
    r"(\d{1,2},?\d{3}|\d{4,5})(?:\s*(?:[-–—/]|to)\s*(\d{1,2},?\d{3}|\d{4,5}))?",
    re.I,
)

# Unique tuition code extraction for stronger cross-post deduplication
_UNIQUE_CODE_RES = [
    re.compile(r"\b((?:dh|tb|tc|mt|dha|dk)\s*[-–—]?\s*\d{2,6})\b", re.I),
    re.compile(r"\b(s\d{4,6})\b", re.I),
    re.compile(r"\btuition\s*(?:code|id)\s*[:\-–—]\s*([a-z0-9\-]{3,20})\b", re.I),
    re.compile(r"\b(?:code|id)\s*[:\-–—]\s*([a-z0-9\-]{3,20})\b", re.I),
    re.compile(r"^📌\s*(\d{4,8})\s*\|"),
    re.compile(r"^\[\s*(\d{4,8})\s*\]"),
]


def to_nfkc(text: str) -> str:
    """Apply NFKC + Bengali nukta canonicalization while preserving readable case."""
    if not text:
        return ""
    norm = unicodedata.normalize("NFKC", text)
    for src, dst in _NUKTA_REPLACEMENTS:
        norm = norm.replace(src, dst)
    return norm


def normalize_text(text: str) -> str:
    """Normalize Unicode (NFKC), unify Bengali nukta chars, lowercase ASCII."""
    norm = to_nfkc(text)
    if not norm:
        return ""
    norm = _WHITESPACE_RE.sub(" ", norm).strip().lower()
    return norm


def digits_bn_to_en(text: str) -> str:
    return text.translate(_BN_DIGITS)


def match_keyword(norm_text: str, keyword: str) -> bool:
    """Match a keyword against normalized text with ASCII word boundaries."""
    norm_kw = normalize_text(keyword)
    if not norm_kw or not norm_text:
        return False

    if norm_kw.isascii() and _ASCII_WORD_RE.match(norm_kw):
        pattern = rf"(?<![a-z0-9]){re.escape(norm_kw)}(?![a-z0-9])"
        return re.search(pattern, norm_text) is not None

    return norm_kw in norm_text


def _strip_negations(text: str) -> tuple[str, bool, bool]:
    """Remove negated subject clauses like 'without Math, Science, ICT'.

    Returns (cleaned_text, math_negated, science_negated).
    """
    math_negated = False
    science_negated = False

    def _replace_en(m: re.Match[str]) -> str:
        nonlocal math_negated, science_negated
        chunk = m.group(0).lower()
        if "math" in chunk:
            math_negated = True
        if "sci" in chunk or "physics" in chunk or "chemistry" in chunk or "biology" in chunk:
            science_negated = True
        return " "

    cleaned = _NEGATED_CLAUSE_RE.sub(_replace_en, text)
    cleaned = _BN_NEGATED_ICT_RE.sub(" ", cleaned)
    return cleaned, math_negated, science_negated


def is_female_only(text: str, section_gender: str | None = None) -> bool:
    """Return True if a tuition listing requires a female-only tutor."""
    norm = to_nfkc(text)
    cleaned = norm
    # Also remove student-gender typo variant "famele"
    for pat in _STUDENT_GENDER_CLEAN_RES:
        cleaned = pat.sub(" ", cleaned)
    cleaned = re.sub(
        r"(?:student|students|শিক্ষার্থী)\s*[:\-–—=*→➜]+\s*(?:famele|femal|femle)\b",
        " ",
        cleaned,
        flags=re.I,
    )

    has_male = _MALE_TUTOR_RE.search(cleaned) is not None
    has_female = _FEMALE_TUTOR_RE.search(cleaned) is not None

    if has_male:
        return False
    if has_female:
        return True
    return section_gender == "female"


def is_class_8_item(text: str) -> bool:
    """Return True if the listing is for Class 8 / Grade 8 / STD 8 / অষ্টম শ্রেণি."""
    s = digits_bn_to_en(to_nfkc(text))
    if not _CLASS_8_RE.search(s):
        return False
    # Guard against range strings like "Class 6-8" or times like "Class 8:00 PM"
    if _CLASS_RANGE_BEFORE_8_RE.search(s) and not re.search(
        r"(?:class|cls|std|grade|c)[\s:.\-–—]*0?8(?![0-9])",
        _CLASS_RANGE_BEFORE_8_RE.sub(" ", s),
        re.I,
    ):
        return False
    if _CLASS_8_BAD_SUFFIX_RE.search(s) and not re.search(
        r"(?:class|cls|std|grade|c)[\s:.\-–—]*0?8(?![0-9a-z:\-])",
        _CLASS_8_BAD_SUFFIX_RE.sub(" ", s),
        re.I,
    ):
        return False
    return True


def _parse_single_num(raw: str, is_k: bool) -> int | None:
    try:
        cleaned = raw.replace(",", "").strip()
        val = float(cleaned)
        if is_k or (0 < val < 100 and is_k):
            val *= 1000.0
        elif val < 100:
            return None
        amount = int(round(val))
        if 500 <= amount <= 100_000:
            return amount
        return None
    except ValueError:
        return None


def _parse_salary_fragment(fragment: str) -> tuple[int | None, int | None]:
    vals: list[int] = []

    for m in _K_RANGE_OR_SINGLE_RE.finditer(fragment):
        if m.group(1) and m.group(2):
            v1 = _parse_single_num(m.group(1), True)
            v2 = _parse_single_num(m.group(2), True)
            if v1:
                vals.append(v1)
            if v2:
                vals.append(v2)
        elif m.group(3):
            v = _parse_single_num(m.group(3), True)
            if v:
                vals.append(v)

    for m in _CURRENCY_NUM_RE.finditer(fragment):
        if m.group(1):
            is_k = bool(m.group(3))
            v1 = _parse_single_num(m.group(1), is_k)
            if v1:
                vals.append(v1)
            if m.group(2):
                v2 = _parse_single_num(m.group(2), is_k)
                if v2:
                    vals.append(v2)
        elif m.group(4):
            is_k = bool(m.group(6))
            v1 = _parse_single_num(m.group(4), is_k)
            if v1:
                vals.append(v1)
            if m.group(5):
                v2 = _parse_single_num(m.group(5), is_k)
                if v2:
                    vals.append(v2)

    for m in _NUM_PER_DAY_RE.finditer(fragment):
        v = _parse_single_num(m.group(1), False)
        if v:
            vals.append(v)

    if not vals:
        return None, None
    return min(vals), max(vals)


def extract_salary_bdt(text: str) -> tuple[int | None, int | None]:
    """Extract (min_bdt, max_bdt) salary from a tuition item, or (None, None) if missing/negotiable."""
    s = digits_bn_to_en(to_nfkc(text))
    # Strip phone numbers so they never get parsed as salary
    s_clean = _PHONE_RE.sub(" ", s)

    # 1. Prefer explicitly labeled salary field
    m_lbl = _LABELED_SALARY_RE.search(s_clean)
    if m_lbl:
        frag = m_lbl.group(1).strip()
        lo, hi = _parse_salary_fragment(frag)
        if hi is not None:
            return lo, hi
        # Also allow bare 4-5 digit numbers inside a labeled salary field (e.g. "Salary: 6000")
        raw_vals: list[int] = []
        for rm in _RAW_LABELED_NUM_RE.finditer(frag):
            v1 = _parse_single_num(rm.group(1), False)
            if v1:
                raw_vals.append(v1)
            if rm.group(2):
                v2 = _parse_single_num(rm.group(2), False)
                if v2:
                    raw_vals.append(v2)
        if raw_vals:
            return min(raw_vals), max(raw_vals)
        if _NEGO_RE.search(frag):
            return None, None

    # 2. Fallback: inline currency / k-suffix patterns across the item
    return _parse_salary_fragment(s_clean)


def _extract_subject_focus(text: str) -> str:
    """Return subject-focused portion of a listing to avoid matching tutor background."""
    s = to_nfkc(text)

    # Explicit Subject / Sub / বিষয় field(s) (require separator so "All Subjects |" is NOT stripped!)
    explicit = re.findall(
        r"(?:\bsubjects?|\bsub|বিষয়|বিষয়)\s*[:\-–—=*→➜]+\s*([^\n|●;]+)",
        s,
        re.I,
    )
    if explicit:
        return " ; ".join(explicit)

    # Strip known non-subject tutor background tokens before scanning inline text
    cleaned = s
    for pat in _NON_SUBJECT_NOISE_RES:
        cleaned = pat.sub(" ", cleaned)
    return cleaned


def is_english_medium_or_version(text: str, section_is_em: bool = False) -> bool:
    """Return True if a listing is English Medium (EM), English Version (EV), Cambridge, or Edexcel."""
    if section_is_em:
        return True
    s = to_nfkc(text)
    return _EM_EV_MEDIUM_RE.search(s) is not None


def _has_english_subject(no_neg_raw: str) -> bool:
    """Return True if the listing's subject includes English / Eng / ইংরেজি (ignoring EM/EV/BM labels)."""
    subj = _extract_subject_focus(no_neg_raw)
    subj_clean = re.sub(r"\b(?:english|bangla)\s*(?:version|medium)\b", " ", subj, flags=re.I)
    subj_clean = re.sub(r"\b(?:english|eng)\s*(?:dept|department|dpt|honours|hons|bg|background)\b", " ", subj_clean, flags=re.I)
    return _ENGLISH_SUBJECT_RE.search(subj_clean) is not None


def _detect_section_is_em(text: str) -> bool:
    """Detect whether a bulk post header declares an English Medium / Version list."""
    lines = [ln.strip() for ln in to_nfkc(text).splitlines() if ln.strip()]
    for ln in lines[:6]:
        if re.search(
            r"(?:\b\d+\+?\s*em\b|\benglish\s+medium\s*[—–\-]|\bem\s+(?:male|female)\s+tuition|"
            r"\benglish\s+version\s*[—–\-]|\bev\s+(?:male|female)\s+tuition)",
            ln,
            re.I,
        ):
            return True
    return False


def _extract_ict_subject_segment(text: str, ict_list: list[str]) -> str:
    """Extract the subject clause for strict ICT-only verification."""
    s = to_nfkc(text)
    explicit = re.findall(
        r"(?:\bsubjects?|\bsub|বিষয়|বিষয়)\s*[:\-–—=*→➜]+\s*([^\n|●;]+)",
        s,
        re.I,
    )
    if explicit:
        seg = " ; ".join(explicit)
    elif "|" in s or "●" in s:
        parts = [p.strip() for p in re.split(r"[|●]", s) if p.strip()]
        ict_parts = [
            p
            for p in parts
            if any(match_keyword(normalize_text(p), kw) for kw in ict_list)
            and not re.match(r"^(?:✅|📌|🔴|🟢|🔵)?\s*#?\s*(?:area|location|এলাকা)\b", p, re.I)
            and not re.search(r"\b(?:expert|experienced|teacher|tutor)\s+(?:wanted|needed)\b", p, re.I)
        ]
        if ict_parts:
            seg = " ; ".join(ict_parts)
        else:
            seg = _extract_subject_focus(s)
    else:
        seg = _extract_subject_focus(s)

    # Strip medium/group/noise markers so "English Version" or "Bangla Medium" don't fail ICT-only check
    seg = re.sub(r"\b(?:english|bangla)\s*(?:version|medium)\b", " ", seg, flags=re.I)
    seg = re.sub(r"\b(?:nc|bm|ev|em|bv)\b", " ", seg, flags=re.I)
    seg = re.sub(r"\(\s*(?:science|arts|commerce|male|female|bm|ev|em|bv)\s*\)", " ", seg, flags=re.I)
    for pat in _NON_SUBJECT_NOISE_RES:
        seg = pat.sub(" ", seg)
    return seg


def is_strict_ict_only(no_neg_raw: str, ict_list: list[str]) -> bool:
    """Return True if the listing asks for ICT only (no Math/Science/English/other subjects)."""
    seg = _extract_ict_subject_segment(no_neg_raw, ict_list)
    seg_norm = normalize_text(seg)
    if not any(match_keyword(seg_norm, kw) for kw in ict_list):
        return False
    return _NON_ICT_SUBJECT_RE.search(seg) is None


def _is_plural_section_header(line: str) -> bool:
    """Return True for list/section headers (not individual tuition rows)."""
    s = to_nfkc(line).strip()
    if not s:
        return False
    if re.search(
        r"(?:tutors?\s+wanted\s*\(\d|^\s*[\W\d]+(?:english|bangla)\s+medium\s*[—–\-]|"
        r"টা\s*টিউশন|^\s*\d+\+?\s*(?:em|bm|ev)?\s*(?:male|female)\s+tuitions?\b)",
        s,
        re.I,
    ):
        return True
    return False


def _detect_section_gender(line: str) -> str | None:
    """Detect whether a header line declares a male-only or female-only section."""
    s = to_nfkc(line).strip()
    if not s or len(s) > 160:
        return None
    # Skip real single tuition rows that mention salary/code/location dash
    if re.search(r"\b(?:tk|bdt|\d+k|code\s*[:\-]|dh-\d+|tc-\d+|mt-\d+)\b", s, re.I) or "📍" in s:
        if not _is_plural_section_header(s):
            return None
    if _SECTION_MIXED_HEADER_RE.search(s):
        return "mixed"
    has_female = _SECTION_FEMALE_HEADER_RE.search(s) is not None
    has_male = _SECTION_MALE_HEADER_RE.search(s) is not None
    if has_female and not has_male:
        return "female"
    if has_male and not has_female:
        return "male"
    return None


def _extract_contact_phone(text: str) -> str:
    """Extract first phone number from post header/footer lines."""
    lines = [ln.strip() for ln in to_nfkc(text).splitlines() if ln.strip()]
    # Search header (first 8 lines) and footer (last 6 lines) first
    priority = lines[:8] + lines[-6:]
    for ln in priority:
        m = _PHONE_RE.search(ln)
        if m:
            return re.sub(r"\s+", "", m.group(0))
    return ""


def _strip_promo_footer(text: str) -> str:
    lines = to_nfkc(text).replace("\r", "").split("\n")
    kept: list[str] = []
    for ln in lines:
        s = ln.strip()
        if _PROMO_FOOTER_RE.search(s):
            break
        kept.append(ln)
    while kept and (not kept[-1].strip() or _DIVIDER_LINE_RE.match(kept[-1].strip())):
        kept.pop()
    return "\n".join(kept).strip()


def _clean_item_text(raw_block: str, fallback_phone: str) -> str:
    lines: list[str] = []
    for ln in raw_block.replace("\r", "").split("\n"):
        s = ln.strip()
        if not s:
            continue
        if _DIVIDER_LINE_RE.match(s):
            continue
        if _PROMO_FOOTER_RE.search(s):
            break
        # Drop pure trailing zone/hashtag lines
        if re.match(r"^#[a-z0-9_]+$", s, re.I):
            continue
        lines.append(s)
    result = "\n".join(lines).strip()
    if not result:
        return ""
    if fallback_phone and not _PHONE_RE.search(result):
        result = f"{result}\n📞 {fallback_phone}"
    return result


def extract_tuition_items(raw_post_text: str) -> list[tuple[str, str | None]]:
    """Split a Facebook post into clean individual tuition items.

    Returns a list of (item_text, section_gender) tuples. Single-tuition posts
    return a 1-element list with promo footers stripped.
    """
    full_text = to_nfkc(raw_post_text).replace("\r", "").strip()
    if not full_text:
        return []

    # If the whole bulk post declares itself as an EM/EV list, tag items accordingly so Class 8 EM/EV exclusion catches them
    post_is_em_tag = "[SECTION_EM]"
    post_is_em = _detect_section_is_em(full_text)
    fallback_phone = _extract_contact_phone(full_text)
    raw_lines = [ln.strip() for ln in full_text.split("\n")]
    non_empty = [ln for ln in raw_lines if ln]

    # Track divider-based splitting (for posts separated by ⛔⛔⛔ / ..... / ━━━)
    divider_chunks: list[tuple[str, str | None]] = []
    if len(non_empty) >= 6:
        cur_gender: str | None = None
        cur_lines: list[str] = []
        sep_count = 0
        for ln in non_empty:
            if _DIVIDER_LINE_RE.match(ln):
                sep_count += 1
                if cur_lines:
                    chunk = "\n".join(cur_lines)
                    if len(chunk) >= 35 and _TUITION_CONTENT_CUE_RE.search(chunk):
                        divider_chunks.append((chunk, cur_gender))
                    cur_lines = []
                continue
            hdr_g = _detect_section_gender(ln)
            if hdr_g in ("male", "female"):
                cur_gender = hdr_g
            cur_lines.append(ln)
        if cur_lines:
            chunk = "\n".join(cur_lines)
            if len(chunk) >= 35 and _TUITION_CONTENT_CUE_RE.search(chunk):
                divider_chunks.append((chunk, cur_gender))
        # Use divider chunks only if chunks themselves aren't huge multi-item blobs
        if (
            sep_count >= 2
            and len(divider_chunks) >= 3
            and max(len(c[0]) for c in divider_chunks) < 900
        ):
            return [
                (cleaned, g)
                for raw, g in divider_chunks
                if (cleaned := _clean_item_text(raw, fallback_phone))
            ]

    # Detect the best line-start marker pattern that yields >= 2 items
    best_pattern_hits: list[int] = []
    best_name = ""
    for name, pat in _ITEM_MARKER_PATTERNS:
        hits = [
            idx
            for idx, ln in enumerate(non_empty)
            if pat.search(ln)
            and (
                name != "numbered_item"
                or (
                    len(ln) >= 20
                    and _TUITION_CONTENT_CUE_RE.search(ln)
                    and not _is_plural_section_header(ln)
                )
            )
            and (
                name != "numbered_item"
                or not re.match(r"^\d{1,3}[\.\)]\s*[\u0980-\u09ff]+\s*[:\-]", ln)
            )
        ]
        # Avoid numbered_item grabbing single-post bullets like "25. Female Tutor Needed"
        if name == "numbered_item" and hits:
            # Accept numbered_item only when at least 2 hit lines look like real tuition headers
            strong = [
                h
                for h in hits
                if re.search(
                    r"(?:tutor\s*wanted|tutor\s*needed|location\s*:|\((?:male|female)\)|std[\-\s]*\d|class[\-\s]*\d)",
                    non_empty[h],
                    re.I,
                )
            ]
            if len(strong) < 2:
                continue
        if len(hits) >= 2 and len(hits) > len(best_pattern_hits):
            best_pattern_hits = hits
            best_name = name

    if best_pattern_hits:
        items: list[tuple[str, str | None]] = []
        # Walk lines before first marker to pick up initial section gender
        section_gender: str | None = None
        for idx in range(best_pattern_hits[0]):
            g = _detect_section_gender(non_empty[idx])
            if g == "mixed":
                section_gender = None
            elif g in ("male", "female"):
                section_gender = g

        # Special case: for `🔹 ID:` blocks, pull the preceding bold location line into the item
        pull_prev_line = best_name == "dh_id_line"

        for pos, start_idx in enumerate(best_pattern_hits):
            end_idx = (
                best_pattern_hits[pos + 1]
                if pos + 1 < len(best_pattern_hits)
                else len(non_empty)
            )
            block_lines: list[str] = []
            if pull_prev_line and start_idx > 0:
                prev_ln = non_empty[start_idx - 1]
                if not _DIVIDER_LINE_RE.match(prev_ln) and len(prev_ln) < 120:
                    block_lines.append(prev_ln)

            next_gender = section_gender
            for j in range(start_idx, end_idx):
                ln = non_empty[j]
                if _DIVIDER_LINE_RE.match(ln):
                    continue
                if _PROMO_FOOTER_RE.search(ln):
                    break
                # Stop before a section header belonging to the *next* block
                if j > start_idx:
                    hdr_g = _detect_section_gender(ln)
                    if hdr_g == "mixed":
                        next_gender = None
                        continue
                    if hdr_g in ("male", "female") and (
                        "tutors wanted" in ln.lower()
                        or "টা টিউশন" in ln
                        or "female tuition" in ln.lower()
                        or "male tuition" in ln.lower()
                    ):
                        next_gender = hdr_g
                        continue
                    if ln.startswith(("📌 Zone", "📍 জোন", "Zone ")):
                        continue
                    # Drop orphan trailing section headers (e.g. "🟢 Bangla Medium — Female Tutors Wanted (69-81):")
                    if re.search(r"tutors?\s+wanted\s*\(\d", ln, re.I):
                        continue
                    # Skip orphan next-item location line when pull_prev_line is active
                    if (
                        pull_prev_line
                        and pos + 1 < len(best_pattern_hits)
                        and j == end_idx - 1
                        and ln.startswith("**")
                    ):
                        continue
                block_lines.append(ln)

            raw_chunk = "\n".join(block_lines).strip()
            cleaned = _clean_item_text(raw_chunk, fallback_phone)
            if cleaned and _TUITION_CONTENT_CUE_RE.search(cleaned):
                items.append((cleaned, section_gender))
            section_gender = next_gender

        if len(items) >= 2:
            if post_is_em:
                return [(f"{txt} {post_is_em_tag}", sg) for txt, sg in items]
            return items

    # Single-tuition post fallback
    cleaned_single = _strip_promo_footer(full_text)
    if not cleaned_single:
        return []
    return [(cleaned_single, None)]


def _strip_internal_tags(text: str) -> str:
    return text.replace(" [SECTION_EM]", "").replace("[SECTION_EM]", "").strip()


def evaluate_post(
    text: str,
    config: dict[str, Any],
    tuition_only_group: bool = True,
    section_gender: str | None = None,
) -> tuple[bool, list[str]]:
    """Evaluate a single tuition item against the user's configured rules.

    Rules (from config['rules']):
    - Exclude tutor self-promo phrases from keywords.exclude.
    - Exclude female-only listings if rules.exclude_female_only is True.
    - Track A (ICT): non-negated ICT (strict ICT-only if rules.ict_only_strict is True).
    - Track B (Class 8): Math/Science/ICT/All, excluding EM/EV/Cambridge/Edexcel if
      rules.class8_exclude_em_ev is True, excluding English/Eng subject if
      rules.class8_exclude_english_subject is True, with salary >= class8_min_salary
      or missing/negotiable.
    """
    section_is_em = "[SECTION_EM]" in text
    text = _strip_internal_tags(text)

    rules = config.get("rules", {})
    allow_ict = bool(rules.get("allow_ict_any_class", True))
    ict_only_strict = bool(rules.get("ict_only_strict", False))
    allow_class8 = bool(rules.get("allow_class8_math_science", True))
    class8_min_salary = int(rules.get("class8_min_salary", 5000))
    include_missing_sal = bool(rules.get("class8_include_if_salary_missing", True))
    class8_exclude_em_ev = bool(rules.get("class8_exclude_em_ev", False))
    class8_exclude_eng = bool(rules.get("class8_exclude_english_subject", False))
    exclude_female = bool(rules.get("exclude_female_only", True))

    norm_text = normalize_text(text)
    if not norm_text:
        return False, []

    keywords_cfg = config.get("keywords", {})
    exclude_list: list[str] = keywords_cfg.get("exclude", [])
    ict_list: list[str] = keywords_cfg.get("ict", [])
    tuition_list: list[str] = keywords_cfg.get("tuition", [])

    # 1. Exclude tutor self-promo / seeking-tuition posts
    for phrase in exclude_list:
        if match_keyword(norm_text, phrase):
            return False, []

    # 2. Exclude female-only tutor posts
    if exclude_female and is_female_only(text, section_gender=section_gender):
        return False, []

    # 3. For non-tuition-only groups, require a tuition cue
    matched_tuition = [kw for kw in tuition_list if match_keyword(norm_text, kw)]
    if not tuition_only_group and not matched_tuition:
        return False, []

    # 4. Strip negations (e.g., "All without Math, Science, ICT")
    no_neg_raw, math_negated, science_negated = _strip_negations(to_nfkc(text))
    no_neg_norm = normalize_text(no_neg_raw)

    # 5. ICT match (optionally strict ICT-only for non-Class-8 posts)
    matched_ict = [kw for kw in ict_list if match_keyword(no_neg_norm, kw)]
    has_ict = bool(matched_ict)
    ict_track_ok = (
        allow_ict
        and has_ict
        and (not ict_only_strict or is_strict_ict_only(no_neg_raw, ict_list))
    )

    # 6. Class 8 Math/Science match
    is_c8 = is_class_8_item(text)
    has_c8_math_sci = False
    c8_tags: list[str] = []
    if allow_class8 and is_c8:
        em_ev_blocked = class8_exclude_em_ev and is_english_medium_or_version(text, section_is_em=section_is_em)
        eng_sub_blocked = class8_exclude_eng and _has_english_subject(no_neg_raw)
        if not em_ev_blocked and not eng_sub_blocked:
            subj_raw = _extract_subject_focus(no_neg_raw)
            has_math = (not math_negated) and (_MATH_KW_RE.search(subj_raw) is not None)
            has_sci = (not science_negated) and (_SCIENCE_KW_RE.search(subj_raw) is not None)
            has_all = _ALL_SUB_KW_RE.search(subj_raw) is not None
            if has_all and math_negated and science_negated:
                has_all = False

            if has_math or has_sci or has_all or has_ict:
                has_c8_math_sci = True
                c8_tags.append("Class 8")
                if has_math:
                    c8_tags.append("Math")
                if has_sci:
                    c8_tags.append("Science")
                if has_all and not (has_math or has_sci):
                    c8_tags.append("All Sub")

    # 7. Apply track decision + Class 8 salary gate
    qualifies = ict_track_ok or has_c8_math_sci
    if not qualifies:
        return False, []

    lo_sal, hi_sal = extract_salary_bdt(text)
    if is_c8:
        if hi_sal is None:
            if not include_missing_sal:
                return False, []
        elif hi_sal < class8_min_salary:
            return False, []

    # 8. Build concise matched tag list (deduplicated)
    tags: list[str] = []
    seen_tag: set[str] = set()
    extras: list[str] = []
    if ict_track_ok and not is_c8:
        extras.append("ICT Only")
    if is_c8 and hi_sal is not None:
        extras.append(f"Salary {hi_sal // 1000}k" if hi_sal % 1000 == 0 else f"৳{hi_sal}")
    elif is_c8 and hi_sal is None:
        extras.append("Salary Nego/Unlisted")

    for kw in c8_tags + matched_ict + extras:
        key = normalize_text(kw)
        if key not in seen_tag:
            seen_tag.add(key)
            tags.append(kw)
    return True, tags


def extract_unique_code(text: str) -> str:
    """Extract agency/tuition code if present (used to detect cross-posts)."""
    s = digits_bn_to_en(to_nfkc(text)).strip()
    for pat in _UNIQUE_CODE_RES:
        m = pat.search(s)
        if m:
            return re.sub(r"[\s\-–—]+", "", m.group(1)).lower()
    return ""


def make_item_fingerprint(item_text: str) -> str:
    """Create a cross-post-resistant content fingerprint for deduplication."""
    # Remove appended contact helper line
    lines = [ln for ln in item_text.splitlines() if not ln.strip().startswith("📞 ")]
    s = digits_bn_to_en(to_nfkc("\n".join(lines))).lower()
    # Remove phone numbers, urls, whatsapp/inbox boilerplate, and punctuation/emojis
    s = _PHONE_RE.sub(" ", s)
    s = re.sub(r"https?://\S+", " ", s)
    s = re.sub(
        r"\b(?:whatsapp|w\.?app|no\s*call|sms\s*code|inbox|knock|short\s*cv|please|"
        r"urgent|needed|wanted|required|tuition|code|id|contact|us|now)\b",
        " ",
        s,
    )
    # Keep only letters, digits, and Bengali characters
    compact = re.sub(r"[^a-z0-9\u0980-\u09ff]+", "", s)
    if not compact:
        compact = normalize_text(item_text)
    return hashlib.sha256(compact.encode("utf-8")).hexdigest()[:20]


def make_post_id(raw_post: dict[str, Any], group_url: str) -> str:
    """Create a deterministic, collision-resistant ID for deduplication."""
    for field in ("id", "postId", "post_id", "legacyId"):
        val = raw_post.get(field)
        if val is not None and str(val).strip():
            return f"fb-{str(val).strip()}"

    url = str(
        raw_post.get("url")
        or raw_post.get("postUrl")
        or raw_post.get("post_url")
        or ""
    ).strip()
    if url:
        clean_url = url.split("?")[0].rstrip("/")
        digest = hashlib.sha256(clean_url.encode("utf-8")).hexdigest()[:16]
        return f"url-{digest}"

    text = str(raw_post.get("text") or "").strip()[:300]
    seed = f"{group_url}|{raw_post.get('time', '')}|{text}"
    digest = hashlib.sha256(seed.encode("utf-8")).hexdigest()[:16]
    return f"hash-{digest}"


def make_code_signature(item_text: str) -> str:
    """Secondary cross-post signature based on strong tuition code + class + salary."""
    code = extract_unique_code(item_text)
    if not code or len(code) < 4:
        return ""
    # Skip overly generic short numeric IDs without an alpha prefix
    if code.isdigit() and len(code) < 4:
        return ""
    is_c8 = int(is_class_8_item(item_text))
    _, hi_sal = extract_salary_bdt(item_text)
    return f"code:{code}|c8:{is_c8}|sal:{hi_sal}"


def make_item_id(base_post_id: str, item_fingerprint: str, is_split: bool) -> str:
    """Keep single-item IDs clean; suffix split bulk items deterministically."""
    if not is_split:
        return base_post_id
    return f"{base_post_id}-{item_fingerprint[:8]}"
