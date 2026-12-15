"""Built-in list of suggested models.

Licenses and sizes were read from the Hugging Face Hub when this list was written
(2026-12). They are hints for the UI only: the installer always re-reads the license
of the exact revision it installs. Note that OPUS-MT licenses differ per pair
(``opus-mt-en-de`` is CC-BY-4.0, ``opus-mt-de-en`` is Apache-2.0).
"""

from __future__ import annotations

import re
from typing import Any

from . import languages as L

COMMERCIAL_LICENSES = frozenset({"mit", "apache-2.0", "cc-by-4.0", "cc0-1.0"})


def commercial_use_for_license(license_id: str | None) -> bool | None:
    """True for permissive licenses, False for non-commercial ones, None if unknown.

    ``nc`` is matched as a separate component (``cc-by-nc-4.0``), plus the words
    "noncommercial"/"non-commercial", so ids like ``ncsa`` are not misread.
    """
    if not license_id or not isinstance(license_id, str):
        return None
    lic = license_id.strip().lower()
    if lic in COMMERCIAL_LICENSES or lic == "bsd" or lic.startswith("bsd-"):
        return True
    if re.search(r"(^|[-_.\s])nc($|[-_.\s])", lic) or "noncommercial" in lic or "non-commercial" in lic:
        return False
    return None


def _entry(
    repo: str, family: str, name: str, description: str, license_id: str, mb: int, langs: list[str]
) -> dict[str, Any]:
    return {
        "repo": repo,
        "family": family,
        "name": name,
        "description": description,
        "license": license_id,
        "commercial_use": commercial_use_for_license(license_id),
        "approx_download_mb": mb,
        "languages": sorted(langs),
    }


def _opus(src: str, tgt: str, license_id: str, mb: int, langs: list[str], description: str) -> dict[str, Any]:
    return _entry(
        f"Helsinki-NLP/opus-mt-{src}-{tgt}", "marian", f"OPUS-MT {src}-{tgt}", description, license_id, mb, langs
    )


_ROMANCE_TARGETS = [
    "an", "ca", "co", "en", "es", "es-AR", "es-CL", "es-CO", "es-CR", "es-DO", "es-EC", "es-ES", "es-GT",
    "es-HN", "es-MX", "es-NI", "es-PA", "es-PE", "es-PR", "es-SV", "es-UY", "es-VE", "fr", "fr-CA", "fr-FR",
    "frp", "fur", "gl", "it", "it-IT", "la", "lad", "lij", "lld", "lmo", "mwl", "nap", "oc", "pt", "pt-BR",
    "pt-PT", "rm", "ro", "sc", "scn", "vec", "wa",
]  # fmt: skip
_ROMANCE_SOURCES = [
    "an", "ca", "co", "en", "es", "fr", "frp", "fur", "gl", "it", "la", "lad", "lij", "lld", "lmo", "mwl",
    "nap", "oc", "pt", "rm", "ro", "sc", "scn", "vec", "wa",
]  # fmt: skip
_MULTI_TARGET = " Multi-target model: the service adds the target language token."

CATALOG: list[dict[str, Any]] = [
    _entry(
        "facebook/m2m100_418M",
        "m2m100",
        "M2M100 418M",
        "Many-to-many translation between 100 languages (9,900 directions). Default general-purpose engine.",
        "mit",
        1942,
        list(L.m2m100_token_map()),
    ),
    _entry(
        "facebook/m2m100_1.2B",
        "m2m100",
        "M2M100 1.2B",
        "Larger M2M100: better quality, roughly 3x the memory and CPU time of the 418M model.",
        "mit",
        4964,
        list(L.m2m100_token_map()),
    ),
    _entry(
        "facebook/nllb-200-distilled-600M",
        "nllb",
        "NLLB-200 distilled 600M",
        "Many-to-many translation between 202 language variants. Non-commercial license: installation "
        "requires MT_ALLOW_NON_COMMERCIAL=true.",
        "cc-by-nc-4.0",
        2483,
        list(L.nllb_token_map()),
    ),
    _opus("en", "de", "cc-by-4.0", 301, ["de", "en"], "English to German."),
    _opus("de", "en", "apache-2.0", 301, ["de", "en"], "German to English."),
    _opus("en", "fr", "apache-2.0", 304, ["en", "fr"], "English to French."),
    _opus("fr", "en", "apache-2.0", 304, ["en", "fr"], "French to English."),
    _opus("en", "es", "apache-2.0", 315, ["en", "es"], "English to Spanish."),
    _opus("es", "en", "apache-2.0", 315, ["en", "es"], "Spanish to English."),
    _opus("en", "it", "apache-2.0", 347, ["en", "it"], "English to Italian."),
    _opus("it", "en", "apache-2.0", 348, ["en", "it"], "Italian to English."),
    _opus("en", "nl", "apache-2.0", 320, ["en", "nl"], "English to Dutch."),
    _opus("nl", "en", "apache-2.0", 320, ["en", "nl"], "Dutch to English."),
    _opus("en", "ru", "apache-2.0", 311, ["en", "ru"], "English to Russian."),
    _opus("ru", "en", "cc-by-4.0", 311, ["en", "ru"], "Russian to English."),
    _opus(
        "en",
        "zh",
        "apache-2.0",
        315,
        ["en", "nan", "wuu", "yue", "yue-Hans", "zh", "zh-Hant"],
        "English to Chinese (Simplified, Traditional, Cantonese, ...)." + _MULTI_TARGET,
    ),
    _opus("zh", "en", "cc-by-4.0", 315, ["en", "zh"], "Chinese to English."),
    _opus(
        "en",
        "ar",
        "apache-2.0",
        311,
        ["ar", "ar-Latn", "arq", "arq-Latn", "arz", "en"],
        "English to Arabic (MSA, Algerian, Egyptian)." + _MULTI_TARGET,
    ),
    _opus("ar", "en", "apache-2.0", 311, ["ar", "en"], "Arabic to English."),
    _opus(
        "en",
        "ROMANCE",
        "apache-2.0",
        315,
        _ROMANCE_TARGETS,
        "English to French, Spanish, Italian, Portuguese, Romanian, Catalan and other Romance languages."
        + _MULTI_TARGET,
    ),
    _opus(
        "ROMANCE",
        "en",
        "apache-2.0",
        315,
        _ROMANCE_SOURCES,
        "Romance languages (French, Spanish, Italian, Portuguese, Romanian, ...) to English.",
    ),
]


def catalog_entry(repo: str) -> dict[str, Any] | None:
    return next((e for e in CATALOG if e["repo"] == repo), None)
