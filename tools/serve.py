#!/usr/bin/env python3
"""Serve the site locally, answering a player's requests for part of a file as GitHub Pages does."""
import http.server, os, re, sys

class Handler(http.server.SimpleHTTPRequestHandler):
    def send_head(self):
        rng = self.headers.get('Range')
        path = self.translate_path(self.path)
        if not rng or not os.path.isfile(path):
            return super().send_head()
        size = os.path.getsize(path)
        # The same answers sw.js gives from a saved copy, so a test here meets what a listener meets offline:
        # "bytes=-N" is the last N bytes, and a range that cannot be met is refused with 416.
        m = re.match(r'bytes=(\d*)-(\d*)', rng)
        if not m or not (m.group(1) or m.group(2)):
            return self.refuse(size)
        start = int(m.group(1)) if m.group(1) else 0
        end = int(m.group(2)) if m.group(2) else size - 1
        if not m.group(1):
            start, end = max(0, size - int(m.group(2))), size - 1
        end = min(end, size - 1)
        if start >= size or start > end:
            return self.refuse(size)
        f = open(path, 'rb'); f.seek(start)
        self.send_response(206)
        self.send_header('Content-Type', self.guess_type(path))
        self.send_header('Content-Range', 'bytes %d-%d/%d' % (start, end, size))
        self.send_header('Content-Length', str(end - start + 1))
        self.send_header('Accept-Ranges', 'bytes')
        self.end_headers()
        self._left = end - start + 1
        return f

    def refuse(self, size):
        self.send_response(416)
        self.send_header('Content-Range', 'bytes */%d' % size)
        self.send_header('Content-Length', '0')
        self.end_headers()

    def copyfile(self, source, outputfile):
        left = getattr(self, '_left', None)
        if left is None:
            return super().copyfile(source, outputfile)
        while left > 0:
            b = source.read(min(65536, left))
            if not b: break
            outputfile.write(b); left -= len(b)

Handler.extensions_map['.webmanifest'] = 'application/manifest+json'
Handler.extensions_map['.m4a'] = 'audio/mp4'
os.chdir(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
http.server.ThreadingHTTPServer((sys.argv[2] if len(sys.argv) > 2 else '127.0.0.1', int(sys.argv[1]) if len(sys.argv) > 1 else 8765), Handler).serve_forever()
