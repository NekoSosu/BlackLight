#!/usr/bin/env python3
"""Gera web/i18n/<idioma>.json a partir de web/i18n/source.tsv.
O pt-BR é mantido à mão em web/i18n/pt-BR.json (só as diferenças para pt-PT)."""
import csv
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "web/i18n/source.tsv"

def main():
    rows = list(csv.reader(SRC.open(encoding="utf-8"), delimiter="\t", quoting=csv.QUOTE_NONE))
    head, rows = rows[0], rows[1:]
    langs = head[1:]
    out = {lang: {} for lang in langs}
    for r in rows:
        if not r or not r[0]:
            continue
        key = r[0]
        for i, lang in enumerate(langs, start=1):
            if i < len(r) and r[i] and r[i] != key:
                out[lang][key] = r[i]
    for lang, d in out.items():
        (ROOT / f"web/i18n/{lang}.json").write_text(json.dumps(d, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        print(f"{lang}: {len(d)} textos")


if __name__ == "__main__":
    main()
