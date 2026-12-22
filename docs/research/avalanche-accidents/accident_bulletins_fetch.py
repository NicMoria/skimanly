#!/usr/bin/env python3
"""Download (once) the SLF bulletins that were in force at midday of each Swiss recreational avalanche accident day.

Usage:  python3 -I accident_bulletins_fetch.py <accidents.csv> <cache dir>

Cache layout (nothing is ever requested twice):
    lookup/<date>.json   answer of the archive's date lookup (list of PDF issues, German)
    pdf/<file>.pdf       the issue in force at midday of an accident day
    caaml/<date>.json    structured bulletin (`activeAt` midday), days from 2023-10-31

One process, two workers sharing one clock: request starts are at least 0.6 s apart. Stops on 403/429 or repeated
server errors.
"""
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pandas as pd

LOOKUP = "https://www.slf.ch/de/?type=1686662384&language=de&date={}"
CAAML = "https://aws.slf.ch/api/bulletin/caaml/en/json?activeAt={}T11:00:00Z"
FIRST_DAY, FIRST_CAAML = "2004-10-01", "2023-10-31"
GAP = 0.6
ISSUE = re.compile(r"Bulletin_(\d{4}-\d\d-\d\d)_(\d\d)-(\d\d)_de\.pdf$")
_last = [0.0]
_clock = threading.Lock()
_errors = [0]


def stop(why):
    print("stopped:", why, flush=True)
    os._exit(1)


def get(url, dest):
    """Fetch url to dest unless cached. Returns the bytes, or None after a 404 (which is cached as an empty file)."""
    if dest.exists():
        return dest.read_bytes() or None
    for attempt in range(3):
        with _clock:
            time.sleep(max(0, _last[0] + GAP - time.time()))
            _last[0] = time.time()
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (compatible; research-client)"})
            with urllib.request.urlopen(req, timeout=60) as r:
                body = r.read()
            _errors[0] = 0
            tmp = dest.with_suffix(".part")
            tmp.write_bytes(body)
            tmp.rename(dest)
            return body
        except urllib.error.HTTPError as e:
            if e.code in (403, 429):
                stop(f"HTTP {e.code} for {url}")
            if e.code == 404:
                dest.write_bytes(b"")
                return None
            why = f"HTTP {e.code}"
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            why = str(e)
        _errors[0] += 1
        print("  error", why, url, flush=True)
        if _errors[0] >= 4:
            stop("repeated errors")
        time.sleep(20 * (attempt + 1))
    return None


def issues(lookup_file):
    """[(issue '2015-01-31T17:00', link)] sorted by time."""
    raw = lookup_file.read_bytes()
    out = []
    for f in (json.loads(raw) if raw else {}).get("files", []):
        m = ISSUE.search(f["linkSrc"])
        if m:
            out.append((f"{m[1]}T{m[2]}:{m[3]}", f["linkSrc"]))
    return sorted(out)


def in_force(lookup_file, day):
    """The last issue published up to midday of the day."""
    ok = [i for i in issues(lookup_file) if i[0] <= f"{day}T12:00"]
    return ok[-1] if ok else None


def days(accidents):
    a = pd.read_csv(accidents, skiprows=3)
    a = a[a["activity"].str.contains("tour|offpiste", na=False) & (a["date"] >= FIRST_DAY)]
    return sorted(a["date"].unique())


def main(accidents, cache):
    cache = Path(cache)
    for d in ("lookup", "pdf", "caaml"):
        (cache / d).mkdir(parents=True, exist_ok=True)
    todo = days(accidents)
    for d in [d for d in todo if d >= FIRST_CAAML]:
        get(CAAML.format(d), cache / "caaml" / f"{d}.json")
    print("caaml done", flush=True)
    # late spring and summer days without a structured bulletin may still have a text bulletin in the archive
    old = [d for d in todo if d < FIRST_CAAML or not json.loads((cache / "caaml" / f"{d}.json").read_bytes() or b"{}").get("bulletins")]
    old = [d for k in range(40) for d in old[k::40]]  # spread over the years, so a partial cache covers every era

    def one(n, d):
        f = cache / "lookup" / f"{d}.json"
        get(LOOKUP.format(d), f)
        hit = in_force(f, d) if f.exists() else None
        if hit:
            get("https://www.slf.ch" + hit[1], cache / "pdf" / hit[1].rsplit("/", 1)[1])
        if n % 50 == 0:
            print(n, len(old), d, hit and hit[0], flush=True)

    with ThreadPoolExecutor(2) as pool:
        for r in [pool.submit(one, n, d) for n, d in enumerate(old)]:
            r.result()
    print("done", flush=True)


if __name__ == "__main__":
    main(*sys.argv[1:3])
