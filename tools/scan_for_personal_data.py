#!/usr/bin/env python3
"""Scan the repository for personal data before every commit.

Usage:  python3 tools/scan_for_personal_data.py
Exit code 1 if anything suspicious is found.

Flags: email addresses that are not example.com, Ghana phone numbers that are not
placeholders, long Google file IDs, and any word listed in tools/PRIVATE_terms.txt
(one real name, number or ID per line). PRIVATE_terms.txt is git-ignored: never commit it.
"""
import os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SKIP_DIRS = {'.git', 'node_modules'}
PATTERNS = {
    'email': re.compile(r'[A-Za-z0-9._%+-]+@(?!example\.com)[A-Za-z0-9.-]+\.[a-z]{2,}'),
    'gh_phone': re.compile(r'(?<!\d)(?:\+?233|0)[2-5]\d{8}(?!\d)'),
    'google_id': re.compile(r"['\"][A-Za-z0-9_-]{28,60}['\"]"),
}
PLACEHOLDER_PHONES = {'0241234567', '233241234567', '+233241234567', '0200000000', '0200000001'}

terms = []
for name in ('PRIVATE_terms.txt',):
    p = os.path.join(ROOT, 'tools', name)
    if os.path.exists(p):
        terms = [t.strip() for t in open(p, encoding='utf-8') if t.strip()]

hits = 0
for d, dirs, files in os.walk(ROOT):
    dirs[:] = [x for x in dirs if x not in SKIP_DIRS]
    for f in files:
        if f.startswith('PRIVATE') or f == os.path.basename(__file__):
            continue
        path = os.path.join(d, f)
        try:
            text = open(path, encoding='utf-8').read()
        except (UnicodeDecodeError, OSError):
            continue
        for n, line in enumerate(text.splitlines(), 1):
            for kind, rx in PATTERNS.items():
                for m in rx.findall(line):
                    if kind == 'gh_phone' and (m in PLACEHOLDER_PHONES or re.fullmatch(r'\+?2332000000\d\d|0?2000000\d\d', m)):
                        continue
                    print(f'{os.path.relpath(path, ROOT)}:{n}: {kind}: {m}')
                    hits += 1
            for t in terms:
                if re.search(r'(?i)(?<![a-z])' + re.escape(t) + r'(?![a-z])', line):
                    print(f'{os.path.relpath(path, ROOT)}:{n}: private term: {t}')
                    hits += 1

print(f'{hits} possible item(s) found.' if hits else 'Clean: nothing found.')
sys.exit(1 if hits else 0)
