"""Canonical language codes and per-family mappings.

Canonical code (what crosses the API):
  * language: lowercase ISO 639-1 when one exists, else ISO 639-3 (``ast``, ``ceb``),
  * script: Titlecase ISO 15924 subtag, only when it differs from the language's
    default script (``zh`` = Simplified, ``zh-Hant`` = Traditional),
  * region: uppercase, only for model tokens that really distinguish regions
    (OPUS-MT multi-target tokens such as ``>>pt_BR<<`` -> ``pt-BR``).

Adapters map canonical codes to the model's own tokens; nothing outside the adapters
should ever see ``__en__``, ``eng_Latn`` or ``>>fra<<``.
"""

from __future__ import annotations

import re
from collections.abc import Iterable

# ISO 639-3 (and 639-2/T) -> ISO 639-1, for every language that has a 639-1 code.
_ISO639_3_TO_1_RAW = """
aar aa abk ab afr af aka ak amh am ara ar arg an asm as ava av ave ae aym ay aze az
bak ba bam bm bel be ben bn bis bi bod bo bos bs bre br bul bg cat ca ces cs cha ch
che ce chu cu chv cv cor kw cos co cre cr cym cy dan da deu de div dv dzo dz ell el
eng en epo eo est et eus eu ewe ee fao fo fas fa fij fj fin fi fra fr fry fy ful ff
gla gd gle ga glg gl glv gv grn gn guj gu hat ht hau ha hbs sh heb he her hz hin hi
hmo ho hrv hr hun hu hye hy ibo ig ido io iii ii iku iu ile ie ina ia ind id ipk ik
isl is ita it jav jv jpn ja kal kl kan kn kas ks kat ka kau kr kaz kk khm km kik ki
kin rw kir ky kom kv kon kg kor ko kua kj kur ku lao lo lat la lav lv lim li lin ln
lit lt ltz lb lub lu lug lg mah mh mal ml mar mr mkd mk mlg mg mlt mt mon mn mri mi
msa ms mya my nau na nav nv nbl nr nde nd ndo ng nep ne nld nl nno nn nob nb nor no
nya ny oci oc oji oj ori or orm om oss os pan pa pli pi pol pl por pt pus ps que qu
roh rm ron ro run rn rus ru sag sg san sa sin si slk sk slv sl sme se smo sm sna sn
snd sd som so sot st spa es sqi sq srd sc srp sr ssw ss sun su swa sw swe sv tah ty
tam ta tat tt tel te tgk tg tgl tl tha th tir ti ton to tsn tn tso ts tuk tk tur tr
twi tw uig ug ukr uk urd ur uzb uz ven ve vie vi vol vo wln wa wol wo xho xh yid yi
yor yo zha za zho zh zul zu
alb sq arm hy baq eu bur my chi zh cze cs dut nl fre fr geo ka ger de gre el ice is
mac mk mao mi may ms per fa rum ro slo sk tib bo wel cy
"""

# Individual languages that we fold into their macrolanguage's 639-1 code, because
# that is what users mean by the 2-letter code (NLLB and Tatoeba use these 639-3 codes).
_INDIVIDUAL_TO_MACRO_RAW = """
arb ar zsm ms pes fa lvs lv ekk et khk mn uzn uz plt mg gaz om npi ne ory or azj az
als sq swh sw ydd yi pbt ps quy qu kmr ku fuv ff knc kr cmn zh gug gn ayr ay
"""

# Deprecated 639-1 codes still seen in the wild.
_DEPRECATED = {"iw": "he", "in": "id", "ji": "yi", "jw": "jv", "mo": "ro"}


def _pairs(raw: str) -> dict[str, str]:
    items = raw.split()
    return dict(zip(items[0::2], items[1::2], strict=True))


ISO639_3_TO_1: dict[str, str] = _pairs(_ISO639_3_TO_1_RAW)
INDIVIDUAL_TO_MACRO: dict[str, str] = _pairs(_INDIVIDUAL_TO_MACRO_RAW)

# The 100 language codes of M2M100 (as used in its ``__xx__`` tokens).
M2M100_CODES: tuple[str, ...] = tuple(
    """
af am ar ast az ba be bg bn br bs ca ceb cs cy da de el en es et fa ff fi fr fy ga gd gl
gu ha he hi hr ht hu hy id ig ilo is it ja jv ka kk km kn ko lb lg ln lo lt lv mg mk ml
mn mr ms my ne nl no ns oc or pa pl ps pt ro ru sd si sk sl so sq sr ss su sv sw ta th
tl tn tr uk ur uz vi wo xh yi yo zh zu
""".split()
)

# M2M100 uses a few non-standard codes.
M2M100_TO_CANONICAL: dict[str, str] = {"ns": "nso"}

# The 202 FLORES-200 codes of NLLB-200 (as in its tokenizer).
NLLB_CODES: tuple[str, ...] = tuple(
    """
ace_Arab ace_Latn acm_Arab acq_Arab aeb_Arab afr_Latn ajp_Arab aka_Latn als_Latn amh_Ethi
apc_Arab arb_Arab ars_Arab ary_Arab arz_Arab asm_Beng ast_Latn awa_Deva ayr_Latn azb_Arab
azj_Latn bak_Cyrl bam_Latn ban_Latn bel_Cyrl bem_Latn ben_Beng bho_Deva bjn_Arab bjn_Latn
bod_Tibt bos_Latn bug_Latn bul_Cyrl cat_Latn ceb_Latn ces_Latn cjk_Latn ckb_Arab crh_Latn
cym_Latn dan_Latn deu_Latn dik_Latn dyu_Latn dzo_Tibt ell_Grek eng_Latn epo_Latn est_Latn
eus_Latn ewe_Latn fao_Latn fij_Latn fin_Latn fon_Latn fra_Latn fur_Latn fuv_Latn gaz_Latn
gla_Latn gle_Latn glg_Latn grn_Latn guj_Gujr hat_Latn hau_Latn heb_Hebr hin_Deva hne_Deva
hrv_Latn hun_Latn hye_Armn ibo_Latn ilo_Latn ind_Latn isl_Latn ita_Latn jav_Latn jpn_Jpan
kab_Latn kac_Latn kam_Latn kan_Knda kas_Arab kas_Deva kat_Geor kaz_Cyrl kbp_Latn kea_Latn
khk_Cyrl khm_Khmr kik_Latn kin_Latn kir_Cyrl kmb_Latn kmr_Latn knc_Arab knc_Latn kon_Latn
kor_Hang lao_Laoo lij_Latn lim_Latn lin_Latn lit_Latn lmo_Latn ltg_Latn ltz_Latn lua_Latn
lug_Latn luo_Latn lus_Latn lvs_Latn mag_Deva mai_Deva mal_Mlym mar_Deva min_Latn mkd_Cyrl
mlt_Latn mni_Beng mos_Latn mri_Latn mya_Mymr nld_Latn nno_Latn nob_Latn npi_Deva nso_Latn
nus_Latn nya_Latn oci_Latn ory_Orya pag_Latn pan_Guru pap_Latn pbt_Arab pes_Arab plt_Latn
pol_Latn por_Latn prs_Arab quy_Latn ron_Latn run_Latn rus_Cyrl sag_Latn san_Deva sat_Beng
scn_Latn shn_Mymr sin_Sinh slk_Latn slv_Latn smo_Latn sna_Latn snd_Arab som_Latn sot_Latn
spa_Latn srd_Latn srp_Cyrl ssw_Latn sun_Latn swe_Latn swh_Latn szl_Latn tam_Taml taq_Latn
taq_Tfng tat_Cyrl tel_Telu tgk_Cyrl tgl_Latn tha_Thai tir_Ethi tpi_Latn tsn_Latn tso_Latn
tuk_Latn tum_Latn tur_Latn twi_Latn tzm_Tfng uig_Arab ukr_Cyrl umb_Latn urd_Arab uzn_Latn
vec_Latn vie_Latn war_Latn wol_Latn xho_Latn ydd_Hebr yor_Latn yue_Hant zho_Hans zho_Hant
zsm_Latn zul_Latn
""".split()
)

# Default script for languages written in several scripts. A script equal to the
# default is dropped from the canonical code; any other script is kept.
_EXPLICIT_DEFAULT_SCRIPT: dict[str, str] = {
    "zh": "Hans",
    "yue": "Hant",
    "wuu": "Hans",
    "sr": "Cyrl",
    "bs": "Latn",
    "ar": "Arab",
    "ace": "Latn",
    "bjn": "Latn",
    "min": "Latn",
    "ks": "Arab",
    "kr": "Latn",
    "taq": "Latn",
    "uz": "Latn",
    "az": "Latn",
    "pa": "Guru",
    "sd": "Arab",
    "mn": "Cyrl",
    "ms": "Latn",
    "tg": "Cyrl",
    "ku": "Latn",
    "ja": "Jpan",
    "ko": "Hang",
}

_TAG_RE = re.compile(r"^[A-Za-z]{2,8}(?:[_-][A-Za-z0-9]{1,8})*$")


def _lang_subtag(lang: str) -> str:
    lang = lang.lower()
    lang = _DEPRECATED.get(lang, lang)
    if len(lang) == 3:
        lang = ISO639_3_TO_1.get(lang) or INDIVIDUAL_TO_MACRO.get(lang) or lang
    return lang


def _derive_default_scripts() -> dict[str, str]:
    scripts: dict[str, set[str]] = {}
    for code in NLLB_CODES:
        lang, script = code.split("_")
        scripts.setdefault(_lang_subtag(lang), set()).add(script)
    derived = {lang: next(iter(s)) for lang, s in scripts.items() if len(s) == 1}
    derived.update(_EXPLICIT_DEFAULT_SCRIPT)
    return derived


DEFAULT_SCRIPT: dict[str, str] = _derive_default_scripts()


def is_valid_tag(code: str) -> bool:
    return bool(code) and len(code) <= 35 and bool(_TAG_RE.match(code))


def canonical(code: str) -> str:
    """Return the canonical form of a language code or tag.

    Accepts 2/3-letter codes, ``_`` or ``-`` separators and any case:
    ``eng`` -> ``en``, ``zho_Hant`` -> ``zh-Hant``, ``cmn_Hans`` -> ``zh``,
    ``pt_br`` -> ``pt-BR``, ``fra`` -> ``fr``. Group names such as ``ROMANCE`` are
    returned lowercased. Raises ``ValueError`` for strings that are not tags.
    """
    if not isinstance(code, str) or not is_valid_tag(code.strip()):
        raise ValueError(f"invalid language code: {code!r}")
    parts = re.split(r"[_-]", code.strip())
    lang = _lang_subtag(parts[0])
    script: str | None = None
    region: str | None = None
    rest: list[str] = []
    for part in parts[1:]:
        if len(part) == 4 and part.isalpha() and script is None and region is None:
            script = part.title()
        elif region is None and ((len(part) == 2 and part.isalpha()) or (len(part) == 3 and part.isdigit())):
            region = part.upper()
        else:
            rest.append(part.lower())
    if script is not None and DEFAULT_SCRIPT.get(lang) == script:
        script = None
    out = [lang]
    if script:
        out.append(script)
    if region:
        out.append(region)
    out.extend(rest)
    return "-".join(out)


def try_canonical(code: str) -> str | None:
    try:
        return canonical(code)
    except ValueError:
        return None


def base_language(code: str) -> str:
    """Language subtag of a canonical code: ``zh-Hant`` -> ``zh``."""
    return canonical(code).split("-")[0]


def _has_explicit_default_script(token_code: str) -> bool:
    parts = re.split(r"[_-]", token_code)
    lang = _lang_subtag(parts[0])
    return any(len(p) == 4 and p.isalpha() and DEFAULT_SCRIPT.get(lang) == p.title() for p in parts[1:])


# --- M2M100 -----------------------------------------------------------------------


def m2m100_code_to_canonical(code: str) -> str:
    return M2M100_TO_CANONICAL.get(code) or canonical(code)


def m2m100_token_map(codes: Iterable[str] = M2M100_CODES) -> dict[str, str]:
    """canonical code -> M2M100 language token (``__en__``)."""
    return {m2m100_code_to_canonical(c): f"__{c}__" for c in codes}


# --- NLLB-200 ---------------------------------------------------------------------


def nllb_token_map(codes: Iterable[str] = NLLB_CODES) -> dict[str, str]:
    """canonical code -> NLLB code (``eng_Latn``).

    When several NLLB codes share a language (``zho_Hans``/``zho_Hant``), the default
    script keeps the bare code and the others get a ``-Script`` suffix.
    """
    out: dict[str, str] = {}
    for code in codes:
        key = canonical(code)
        if key in out:
            raise ValueError(f"NLLB codes {out[key]} and {code} both map to {key}")
        out[key] = code
    return out


# --- OPUS-MT / Marian ---------------------------------------------------------------

_MARIAN_TOKEN_RE = re.compile(r"^>>(.+)<<$")


def marian_token_to_canonical(token: str) -> str | None:
    """``>>fra<<`` -> ``fr``; returns None for tokens that are not language tags."""
    m = _MARIAN_TOKEN_RE.match(token)
    if not m:
        return None
    return try_canonical(m.group(1))


def marian_token_map(tokens: Iterable[str]) -> dict[str, str]:
    """canonical code -> ``>>xx<<`` token, for a multi-target OPUS-MT model.

    If several tokens map to the same canonical code (``>>cmn<<`` and ``>>cmn_Hans<<``
    both mean ``zh``), the token that names the default script explicitly wins, then
    the first one in vocabulary order.
    """
    best: dict[str, tuple[int, int, str]] = {}
    for order, token in enumerate(tokens):
        key = marian_token_to_canonical(token)
        if key is None:
            continue
        rank = 0 if _has_explicit_default_script(token[2:-2]) else 1
        cand = (rank, order, token)
        if key not in best or cand < best[key]:
            best[key] = cand
    return {key: tok for key, (_, _, tok) in best.items()}


_OPUS_PREFIX_RE = re.compile(r"^opus-mt-(?:tc-(?:bible-)?(?:big|base|small|tiny|transformer)-)?", re.I)


def split_language_group(part: str) -> list[str]:
    """``deu_eng_fra`` -> [``deu``, ``eng``, ``fra``]; anything else -> [part]."""
    if re.fullmatch(r"[a-z]{3}(?:_[a-z]{3})+", part):
        return part.split("_")
    return [part]


def parse_opus_repo(repo_or_name: str) -> tuple[str, str]:
    """Return the raw (source, target) parts of an OPUS-MT repo name.

    ``Helsinki-NLP/opus-mt-en-de`` -> (``en``, ``de``);
    ``Helsinki-NLP/opus-mt-tc-big-en-ar`` -> (``en``, ``ar``);
    ``Helsinki-NLP/opus-mt-en-ROMANCE`` -> (``en``, ``ROMANCE``).
    """
    name = repo_or_name.rsplit("/", 1)[-1]
    if not _OPUS_PREFIX_RE.match(name):
        raise ValueError(f"not an OPUS-MT model name: {repo_or_name}")
    rest = _OPUS_PREFIX_RE.sub("", name, count=1)
    parts = rest.split("-")
    if len(parts) != 2 or not all(parts):
        raise ValueError(f"cannot parse source/target languages from {repo_or_name}")
    return parts[0], parts[1]


def dedupe(codes: Iterable[str]) -> list[str]:
    return list(dict.fromkeys(codes))


def strip_region(code: str) -> str:
    """``fr-BE`` -> ``fr``; scripts are kept (``sr-Latn-RS`` -> ``sr-Latn``)."""
    parts = code.split("-")
    keep = [parts[0]] + [p for p in parts[1:] if len(p) == 4 and p[0].isupper()]
    return "-".join(keep)
