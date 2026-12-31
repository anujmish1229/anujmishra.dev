"""Preview the site locally: python3 scripts/preview.py, then open http://localhost:8000

Serves the files as they are and passes /api/spotify through to the live
site, so the listening line and top tracks show without any Spotify keys.
"""
import http.server
import os
import subprocess
import sys

LIVE = 'https://anujmishra.dev/api/spotify'
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def do_GET(self):
        if self.path.split('?')[0] != '/api/spotify':
            return super().do_GET()
        try:
            # curl, because python.org builds of Python often lack root certificates.
            body = subprocess.run(['curl', '-fsS', '-m', '10', LIVE], capture_output=True, check=True).stdout
        except (OSError, subprocess.CalledProcessError) as e:
            self.log_error('spotify: %s', e)
            return self.send_error(502)
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(body)


port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
print(f'http://localhost:{port}')
http.server.ThreadingHTTPServer(('127.0.0.1', port), Handler).serve_forever()
