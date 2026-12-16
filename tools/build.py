#!/usr/bin/env python3
"""Fetch the chosen recordings, make the site's audio files and its catalogue and credits.

    python3 -I tools/build.py tools/catalogue-input.json

tools/catalogue-input.json is the whole catalogue in its order: for every piece, where its recording comes from
(file_url, source), how it is treated (invert_r, prefilter, tp) and the text the site shows.
Each recording is fetched once into .cache/src (kept out of the site), one at a time and a second
apart, from the source the catalogue names; archive.org's own MP3 copy of a FLAC is taken where
there is one, to fetch a fifth as much. Each becomes audio/<id>.m4a, AAC at 96 kb/s, its loudness
brought to one level so no piece is suddenly louder than the one before. tools/built.json keeps a fingerprint of
what each audio file was made from, and a piece is fetched and converted again only when that has changed or its
file is missing or unreadable. Entries marked "excluded" (looked at and not taken) are passed over.
Each piece's short introduction, intro_zh, is taken from the catalogue given, or else kept from the site's own.
The encoder is Apple's aac_at where ffmpeg has it and ffmpeg's own aac elsewhere; the "tp" values were set by
measuring aac_at's output, so a piece made with aac is worth checking for peaks.
"""
import functools, hashlib, html, json, os, re, shutil, subprocess, sys, time, urllib.parse, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, '.cache', 'src')
BUILT = os.path.join(ROOT, 'tools', 'built.json')
UA = {'User-Agent': 'JingTingCatalogueBuilder/1.0 (https://yingwang.github.io/jingting/; https://github.com/yingwang/jingting)'}
FFMPEG = os.environ.get('FFMPEG') or shutil.which('ffmpeg') or 'ffmpeg'
FFPROBE = os.environ.get('FFPROBE') or shutil.which('ffprobe') or 'ffprobe'
# How every piece is encoded, apart from the encoder itself, which encoder() chooses.
ENCODE = ['-vn', '-ac', '2', '-ar', '44100', '-b:a', '96k', '-movflags', '+faststart']

COMPOSERS_ZH = {
    'Bach': '巴赫', 'Johann Sebastian Bach': '巴赫', 'Satie': '萨蒂', 'Erik Satie': '萨蒂',
    'Debussy': '德彪西', 'Claude Debussy': '德彪西', 'Chopin': '肖邦', 'Frédéric Chopin': '肖邦',
    'Frederic Chopin': '肖邦', 'Schubert': '舒伯特', 'Franz Schubert': '舒伯特',
    'Beethoven': '贝多芬', 'Ludwig van Beethoven': '贝多芬', 'Mozart': '莫扎特',
    'Wolfgang Amadeus Mozart': '莫扎特', 'Pachelbel': '帕赫贝尔', 'Johann Pachelbel': '帕赫贝尔',
    'Grieg': '格里格', 'Edvard Grieg': '格里格', 'Fauré': '福雷', 'Gabriel Fauré': '福雷',
    'Elgar': '埃尔加', 'Edward Elgar': '埃尔加', 'Massenet': '马斯奈', 'Jules Massenet': '马斯奈',
    'Saint-Saëns': '圣桑', 'Camille Saint-Saëns': '圣桑', 'Mendelssohn': '门德尔松',
    'Felix Mendelssohn': '门德尔松', 'Schumann': '舒曼', 'Robert Schumann': '舒曼',
    'Brahms': '勃拉姆斯', 'Johannes Brahms': '勃拉姆斯', 'Field': '菲尔德', 'John Field': '菲尔德',
    'Ravel': '拉威尔', 'Maurice Ravel': '拉威尔', 'Handel': '亨德尔', 'George Frideric Handel': '亨德尔',
    'Vivaldi': '维瓦尔第', 'Antonio Vivaldi': '维瓦尔第', 'Haydn': '海顿', 'Joseph Haydn': '海顿',
    'Tchaikovsky': '柴可夫斯基', 'Pyotr Ilyich Tchaikovsky': '柴可夫斯基', 'Liszt': '李斯特',
    'Franz Liszt': '李斯特', 'Dvořák': '德沃夏克', 'Antonín Dvořák': '德沃夏克', 'Scarlatti': '斯卡拉蒂',
    'Domenico Scarlatti': '斯卡拉蒂', 'Couperin': '库普兰', 'François Couperin': '库普兰',
    'Rameau': '拉莫', 'Jean-Philippe Rameau': '拉莫', 'Albinoni': '阿尔比诺尼', 'Corelli': '科雷利',
    'Arcangelo Corelli': '科雷利', 'Gluck': '格鲁克', 'Christoph Willibald Gluck': '格鲁克',
    'Alexander Borodin': '鲍罗丁', 'Anonymous (attr. Antonio Rubira)': '佚名', 'Josef Suk': '苏克',
    'Johann Sebastian Bach, arr. Alexander Siloti': '巴赫（西洛季改编）', 'Muzio Clementi': '克莱门蒂',
    'Tomaso Albinoni': '阿尔比诺尼',
    'Tárrega': '塔雷加', 'Francisco Tárrega': '塔雷加', 'Sor': '索尔', 'Fernando Sor': '索尔',
    'Danzi': '丹齐', 'Franz Danzi': '丹齐', 'Mussorgsky': '穆索尔斯基', 'Modest Mussorgsky': '穆索尔斯基',
    'Modest Mussorgsky, orch. Maurice Ravel': '穆索尔斯基（拉威尔配器）',
    'Rachmaninoff': '拉赫玛尼诺夫', 'Sergei Rachmaninoff': '拉赫玛尼诺夫',
    'Purcell': '普赛尔', 'Henry Purcell': '普赛尔',
    'Luys de Narváez': '纳尔瓦埃斯', 'Luis de Narváez': '纳尔瓦埃斯',
    'Respighi': '雷斯庇基', 'Ottorino Respighi': '雷斯庇基',
    'Alessandro Marcello': '马尔切洛',
    'Johann Sebastian Bach (after Alessandro Marcello)': '巴赫（改编自马尔切洛）',
    'John Dowland': '道兰德', 'Ferdinando Carulli': '卡鲁利', 'Max Bruch': '布鲁赫',
    'Traditional': '古曲', 'Field recording': '实地录音',
}

def licence_url(licence):
    """The Creative Commons deed for an attribution licence ("CC BY 3.0", "CC BY-SA 4.0", or a national port
    such as "CC BY-SA 3.0 NL"), which the credit must link to; None for anything else."""
    m = re.fullmatch(r'CC (BY|BY-SA) (\d\.\d)(?: ([A-Z]{2}))?', licence.strip())
    return m and 'https://creativecommons.org/licenses/%s/%s/%s' % (
        m.group(1).lower(), m.group(2), (m.group(3).lower() + '/') if m.group(3) else '')

def get(url, path):
    try:
        for attempt in range(4):
            req = urllib.request.Request(url, headers=UA)
            try:
                with urllib.request.urlopen(req, timeout=120) as r, open(path + '.part', 'wb') as f:
                    size, got = r.headers.get('Content-Length'), 0
                    while True:
                        b = r.read(1 << 16)
                        if not b: break
                        f.write(b); got += len(b)
                # A connection the server closes early ends the read quietly, just as the end of the file does,
                # so only the count against Content-Length tells a cut-off download from a whole one.
                if size and got != int(size):
                    if attempt < 3:
                        print('  only %d of %s bytes arrived, trying again...' % (got, size))
                        time.sleep(15 * (attempt + 1))
                        continue
                    raise IOError('only %d of %s bytes arrived' % (got, size))
                os.replace(path + '.part', path)
                return
            except urllib.error.HTTPError as e:
                if e.code == 429 and attempt < 3:
                    wait = int(e.headers.get('Retry-After') or (15 * (attempt + 1)))
                    print('  rate-limited (429), waiting', wait, 's...')
                    time.sleep(wait)
                    continue
                raise
    finally:
        if os.path.exists(path + '.part'): os.remove(path + '.part')

def smaller_copy(item):
    """archive.org keeps an MP3 made from each FLAC; take it rather than the FLAC where it is there."""
    url = item['file_url']
    if item.get('source') != 'archive.org' or not url.lower().endswith('.flac'): return url
    try:
        parts = urllib.parse.urlparse(url).path.split('/')
        ident, name = parts[2], urllib.parse.unquote('/'.join(parts[3:]))
        meta = json.load(urllib.request.urlopen(urllib.request.Request('https://archive.org/metadata/' + ident, headers=UA), timeout=60))
        time.sleep(1)
        stem = name.rsplit('.', 1)[0]
        for f in meta.get('files', []):
            if f.get('name', '').rsplit('.', 1)[0] == stem and f.get('format') in ('VBR MP3', '320Kbps MP3', 'Ogg Vorbis'):
                return 'https://archive.org/download/%s/%s' % (ident, urllib.parse.quote(f['name']))
    except Exception as e:
        print('  no smaller copy:', e)
    return url

def filters(item):
    # "prefilter" is an ffmpeg filter chain a source needs before the loudness step, for example taking
    # out a DC offset that loudnorm would otherwise turn into a click at the start and end.
    return (('pan=stereo|c0=c0|c1=-1*c1,' if item.get('invert_r') else '')
            + (item['prefilter'] + ',' if item.get('prefilter') else '')
            # "tp" lowers the true-peak ceiling for a source of sharp clicks and crackles, whose peaks the
            # AAC encoder otherwise pushes past full scale.
            + 'loudnorm=I=-22:TP=%g:LRA=15' % item.get('tp', -2))

def mark(item):
    """A fingerprint of everything that shapes a piece's audio file: where it comes from, its filters and how it is
    encoded. The encoder is left out, so files made with aac_at do not look out of date where there is only aac."""
    key = json.dumps([item.get('source', ''), item.get('file_url', ''), filters(item), ENCODE])
    return hashlib.sha256(key.encode()).hexdigest()[:16]

@functools.lru_cache(None)
def encoder():
    """aac_at, which only ffmpeg builds for Apple systems have, or else ffmpeg's own aac."""
    out = subprocess.run([FFMPEG, '-hide_banner', '-encoders'], capture_output=True, text=True).stdout
    name = 'aac_at' if re.search(r'\baac_at\b', out) else 'aac'
    print('encoder:', name)
    return name

def duration(path):
    """How long an audio file plays, in seconds, or None when ffprobe cannot tell."""
    if not os.path.exists(path): return None
    r = subprocess.run([FFPROBE, '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
                       capture_output=True, text=True)
    try:
        return float(r.stdout.strip()) or None
    except ValueError:
        return None

def make(item, dest):
    """Fetch a piece's recording and encode it into dest, which is only ever replaced by a whole, checked file."""
    tid = item['id']
    if not item.get('file_url'):
        raise ValueError('the input gives no file_url to make it from')
    url = smaller_copy(item)
    ext = urllib.parse.urlparse(url).path.rsplit('.', 1)[-1].lower()[:5]
    # The kept copy is named after its address as well, so a piece given a new address is fetched again.
    src = os.path.join(SRC, '%s-%s.%s' % (tid, hashlib.sha256(url.encode()).hexdigest()[:8], ext))
    if not os.path.exists(src):
        print('fetch', tid, url)
        try:
            get(url, src)
        finally:
            time.sleep(float(os.environ.get("FETCH_GAP", "1")))
    tmp = dest[:-len('.m4a')] + '.part.m4a'
    try:
        subprocess.run([FFMPEG, '-hide_banner', '-loglevel', 'error', '-y', '-i', src, '-af', filters(item)]
                       + ENCODE + ['-c:a', encoder(), tmp], check=True)
        # A source damaged part way can still end in a playable but shorter file, so the length is checked too.
        want, got = duration(src), duration(tmp)
        if not got or (want and abs(got - want) > max(2, want * 0.02)):
            raise RuntimeError('the new file lasts %s s and its source %s s' % (got, want))
        os.replace(tmp, dest)
    finally:
        if os.path.exists(tmp): os.remove(tmp)

def save(built):
    with open(BUILT + '.part', 'w') as f:
        json.dump(built, f, ensure_ascii=False, indent=1, sort_keys=True)
        f.write('\n')
    os.replace(BUILT + '.part', BUILT)

def main(chosen):
    items = [t for t in json.load(open(chosen)) if not t.get('excluded')]
    try:
        before = {t['id']: t for t in json.load(open(os.path.join(ROOT, 'data', 'catalog.json')))}
    except (OSError, ValueError):
        before = {}
    try:
        built = json.load(open(BUILT))
    except OSError:
        built = {}
    os.makedirs(SRC, exist_ok=True)
    os.makedirs(os.path.join(ROOT, 'audio'), exist_ok=True)
    out, failed = [], []
    for item in items:
        tid = item['id']
        dest = os.path.join(ROOT, 'audio', tid + '.m4a')
        dur = duration(dest) if built.get(tid) == mark(item) else None
        if not dur:
            print('make', tid)
            try:
                make(item, dest)
                built[tid] = mark(item)
                save(built)
            except Exception as e:
                print('  not made:', tid + ':', e)
                failed.append(tid)
            # Where a piece could not be made again, the file it had before, if there is a readable one, stays.
            dur = duration(dest)
            if not dur:
                print('  left out of the catalogue:', tid)
                continue
        out.append({
            'id': tid, 'mood': item['mood'],
            'composer': item['composer'], 'composer_zh': COMPOSERS_ZH.get(item['composer'], item['composer']),
            'title': item['title'], 'title_zh': item.get('title_zh') or item['title'],
            'performer': item.get('performer', ''), 'duration_s': round(dur),
            'file': 'audio/%s.m4a' % tid, 'bytes': os.path.getsize(dest),
            'licence': item.get('licence', ''), 'attribution': item.get('attribution', ''),
            'page_url': item.get('page_url', ''),
            'intro_zh': item.get('intro_zh') or before.get(tid, {}).get('intro_zh', ''),
        })
        print('  ok', tid, round(dur), 's')
    json.dump(out, open(os.path.join(ROOT, 'data', 'catalog.json'), 'w'), ensure_ascii=False, indent=1)
    credits(out)
    named = {os.path.basename(t['file']) for t in out}
    extra = sorted(n for n in os.listdir(os.path.join(ROOT, 'audio')) if n not in named and not n.startswith('.'))
    if extra:
        print('in audio/ but not in the catalogue (left in place):', ' '.join(extra))
    if failed:
        print('not made this time:', ' '.join(failed))
    return 1 if failed else 0

def credits(out):
    def licence(t):
        url = licence_url(t['licence'])
        return ('<a href="%s">%s</a>' % (html.escape(url), html.escape(t['licence']))) if url else html.escape(t['licence'])
    rows = '\n'.join(
        '<li><b>%s</b> · %s<br><span>%s · %s · <a href="%s">出处</a>%s</span></li>' % (
            html.escape(t['title_zh']), html.escape(t['composer_zh']), html.escape(t['performer'] or '演奏者不详'),
            licence(t), html.escape(t['page_url']),
            (' · ' + html.escape(t['attribution'])) if t['attribution'] else '')
        for t in out)
    page = '''<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>出处与授权 · 静听</title><link rel="stylesheet" href="styles.css">
<style>.credits{list-style:none;padding:0}.credits li{background:var(--card);border-radius:14px;padding:12px;margin:0 0 8px}.credits span{color:var(--soft);font-size:13px}</style>
</head><body><header class="top"><h1 class="name">出处与授权</h1>
<p class="line">这里的每一段录音都属于公有领域或者可以自由使用，下面一一列出演奏者、授权与原始出处。<a href="./">回到静听</a></p></header>
<ol class="credits">
%s
</ol></body></html>
''' % rows
    open(os.path.join(ROOT, 'credits.html'), 'w').write(page)

if __name__ == '__main__':
    sys.exit(main(sys.argv[1]))
