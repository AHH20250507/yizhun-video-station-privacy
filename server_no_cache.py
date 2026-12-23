import argparse
import functools
import http.server
from pathlib import Path
import webbrowser

PORT = 8795

class NoCacheHTTPRequestHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache, no-store, must-revalidate')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        super().end_headers()

class ReusableThreadingHTTPServer(http.server.ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True
    block_on_close = False


def main():
    parser = argparse.ArgumentParser(description="Serve the local studio without caching.")
    parser.add_argument("--open", action="store_true", help="Open a browser once the server is listening")
    args = parser.parse_args()
    handler = functools.partial(NoCacheHTTPRequestHandler, directory=str(Path(__file__).resolve().parent))
    try:
        httpd = ReusableThreadingHTTPServer(("127.0.0.1", PORT), handler)
    except OSError as error:
        raise SystemExit(f"Cannot start http://127.0.0.1:{PORT}/. Check whether the studio is already running. {error}") from error
    with httpd:
        url = f"http://127.0.0.1:{httpd.server_port}/"
        print(f"Local studio: {url} (Ctrl+C to stop)", flush=True)
        if args.open:
            webbrowser.open(url)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
