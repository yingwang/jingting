#!/usr/bin/env python3
"""Ask jsDelivr to refresh the recordings and catalogue that changed between two revisions.

    python3 -I tools/purge_cdn.py [--dry-run] <old-rev> <new-rev>

Speakers fetch the music from jsDelivr's mirror of the main branch, which goes on serving its old copy of a file
for hours after a push, so run this by hand after pushing new or replaced recordings. It asks for a refresh of
every file under audio/ and data/ that differs between the two revisions; --dry-run prints the addresses only.
"""
import argparse, json, os, subprocess, sys, time, urllib.error, urllib.parse, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PURGE = 'https://purge.jsdelivr.net/gh/yingwang/jingting@main/'
UA = {'User-Agent': 'curl/8.4'}

def changed(old, new):
    # -z gives a name with unusual characters as it is, rather than quoted the way git shows it.
    r = subprocess.run(['git', '-C', ROOT, 'diff', '--name-only', '-z', old, new, '--', 'audio', 'data'],
                       capture_output=True)
    if r.returncode:
        sys.exit(r.stderr.decode().strip())
    return [p for p in r.stdout.decode().split('\0') if p]

def purge(url):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
            body = r.read()
    except urllib.error.HTTPError as e:
        return False, 'HTTP %d' % e.code
    except OSError as e:
        return False, str(getattr(e, 'reason', e))
    try:
        d = json.loads(body)
    except ValueError:
        return True, 'answered'
    # A refresh asked for too soon after the last one is throttled: jsDelivr answers but keeps its old copy.
    if any(p.get('throttled') for p in (d.get('paths') or {}).values()):
        return False, 'throttled'
    return True, d.get('status') or 'answered'

def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('old')
    ap.add_argument('new')
    ap.add_argument('--dry-run', action='store_true', help='print the addresses and request nothing')
    args = ap.parse_args()
    paths = changed(args.old, args.new)
    if not paths:
        print('nothing under audio/ or data/ changed')
    failed = []
    for i, p in enumerate(paths):
        url = PURGE + urllib.parse.quote(p)
        if args.dry_run:
            print(url)
            continue
        if i: time.sleep(1)
        ok, outcome = purge(url)
        if not ok: failed.append(p)
        print('%-10s %s' % (outcome, p))
    return 1 if failed else 0

if __name__ == '__main__':
    sys.exit(main())
