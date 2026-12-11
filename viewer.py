"""World viewer: a part of the Skyrim world as the current MO2 load order builds it, coloured by mod.

    python viewer.py --at=110500,102500 --radius 4000
    python viewer.py --ref 14008BF9                 (or WinterholdDestruction.esm:008BF9, or an EditorID)
    python viewer.py --plugin WinterholdDestruction.esm
    python viewer.py --ref 14008BF9 --dump scene.json   (write the scene JSON and exit; no server)
    python viewer.py --report WinterholdDestruction.esm "ClefJ's Winterhold.esp"   (patch effort, console)

Read-only towards the game: it reads the MO2 profile, plugins and the esp toolkit's index. It writes its
cache (F:\\ClaudeTemp\\world-viewer, see wv/env.py) and your own files in the app folder (data/, and
xedit/lists/ for the xEdit script; see wv/userfiles.py). Serves http://localhost:<port> and opens the browser.

Only the viewer's own page may use the API: a request must name this server as its Host (against DNS
rebinding), and a POST must carry the X-WV header, which another site's page can't send here.
"""
import argparse
import json
import mimetypes
import os
import sys
import traceback
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from wv.env import NotFound, check_cache_dir  # noqa: E402
from wv.userfiles import DATA_DIR, LISTS_DIR, app_dir  # noqa: E402
from wv.report import Report, text as report_text  # noqa: E402
from wv import handoff  # noqa: E402
from wv.picklist import PickList  # noqa: E402
from wv.reviewed import Reviewed  # noqa: E402
from wv.scene import World  # noqa: E402

STATIC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
mimetypes.add_type("text/javascript", ".js")


def log(msg):
    print(msg, file=sys.stderr, flush=True)


class Handler(BaseHTTPRequestHandler):
    world = None
    reviewed = None
    picklist = None
    start = {}

    def log_message(self, fmt, *args):   # keep the console for our own messages
        pass

    def _send(self, code, body, ctype="application/json; charset=utf-8"):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        elif isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _host_ok(self):
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0].strip("[]").lower()
        return host in ("localhost", "127.0.0.1")

    def _body(self):
        """The request's JSON body ({} if empty)."""
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}")

    def do_GET(self):
        url = urllib.parse.urlparse(self.path)
        q = {k: v[-1] for k, v in urllib.parse.parse_qs(url.query).items()}
        if not self._host_ok():
            return self._send(403, dict(error="forbidden"))
        try:
            if url.path.startswith("/api/"):
                return self._send(200, self._api(url.path[5:], q))
            return self._static(url.path)
        except (NotFound, KeyError, ValueError) as e:
            return self._send(400, dict(error=str(e.args[0]) if e.args else type(e).__name__))
        except Exception as e:  # noqa: BLE001 - report, keep serving
            traceback.print_exc()
            return self._send(500, dict(error=f"{type(e).__name__}: {e}"))

    def do_POST(self):
        url = urllib.parse.urlparse(self.path)
        if not self._host_ok() or self.headers.get("X-WV") != "1":
            return self._send(403, dict(error="forbidden: only the viewer's own page can change things"))
        try:
            if url.path == "/api/reload":
                q = urllib.parse.parse_qs(url.query)
                self.world.reload(auto=bool(q.get("auto")))
                return self._send(200, dict(ok=True, plugins=len(self.world.ix.plugins)))
            if url.path == "/api/reviewed":
                return self._send(200, self._reviewed().change(self._body()))
            if url.path == "/api/picklist":
                return self._send(200, self._picklist().change(self._body()))
            if url.path == "/api/handoff":
                p = handoff.plan(self.world, self._picklist().state()["items"], self._body().get("patch", ""))
                if not p["files"]:
                    raise ValueError("nothing to write: no ref in the list can go into this patch")
                p.update(handoff.write(app_dir(LISTS_DIR), p))
                log(f"disable list for xEdit: {p['refs']} refs in {len(p['files'])} file(s) -> {p['folder']}")
                return self._send(200, p)
            if url.path == "/api/open-folder":
                # open the xEdit files' folder of a patch in Explorer (only folders in xedit/lists)
                path = os.path.abspath(handoff.folder(LISTS_DIR, self._body().get("patch", "")))
                if os.path.dirname(path) != os.path.abspath(LISTS_DIR):
                    raise ValueError("not a patch folder")
                if not os.path.isdir(path):
                    raise ValueError(f"not written yet: {path}")
                os.startfile(path)
                return self._send(200, dict(ok=True, folder=path))
            if url.path == "/api/profile":
                req = self._body()
                self.world.set_profile(req.get("profile"), follow=bool(req.get("follow")))
                log(f"profile {self.world.ix.profile}" + (" (following MO2)" if self.world.follow else ""))
                return self._send(200, self.world.profiles())
            if url.path == "/api/meshes":
                paths = self._body().get("m", [])
                return self._send(200, self.world.meshes.batch(paths), "application/octet-stream")
            return self._send(404, dict(error="not found"))
        except (NotFound, KeyError, ValueError) as e:
            return self._send(400, dict(error=str(e.args[0]) if e.args else type(e).__name__))
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            return self._send(500, dict(error=f"{type(e).__name__}: {e}"))

    def _api(self, name, q):
        w = self.world
        if name == "start":
            return dict(self.start, profile=w.ix.profile)
        if name == "scene":
            radius = float(q.get("radius") or 3000)
            s = w.scene(at=q.get("at"), ref=q.get("ref"), plugin=q.get("plugin"), radius=radius,
                        world=q.get("world"), cell=q.get("cell"),
                        off=[n for n in (q.get("off") or "").split("|") if n], diff=q.get("diff") or None)
            log(f"scene {s['title']}: {len(s['refs'])} refs, {len(s['cells'])} cells ({s['seconds']}s)")
            return s
        if name == "ref":
            return w.details(q["k"], off=[n for n in (q.get("off") or "").split("|") if n])
        if name == "find":
            return w.find(q["q"])
        if name == "changes":
            return w.changes()
        if name == "reviewed":
            return self._reviewed().marks
        if name == "picklist":
            return self._picklist().state()
        if name == "plugins":
            return [dict(name=p.display, pos=p.pos, light=p.light)
                    for p in sorted(w.ix.plugins.values(), key=lambda p: p.pos)]
        if name == "handoff":
            p = handoff.plan(w, self._picklist().state()["items"], q.get("patch", ""))
            p["folder"] = handoff.folder(LISTS_DIR, p["patch"])
            return p
        if name == "profiles":
            return w.profiles()
        if name == "report":
            r = Report(w, q["a"], q["b"], clip_depth=float(q.get("depth") or 16)).build()
            r["text"] = report_text(r, limit=10 ** 6)
            log(f"report {r['a']['name']} + {r['b']['name']}: {r['summary']['size']} ({r['seconds']}s)")
            return r
        raise NotFound(f"unknown api: {name}")

    def _reviewed(self):
        """Marks of the current profile (the profile can change while the server runs)."""
        if Handler.reviewed is None or Handler.reviewed.profile != self.world.ix.profile:
            Handler.reviewed = Reviewed(app_dir(DATA_DIR), self.world.ix.profile, old_dir=self.world.cache_dir)
        return Handler.reviewed

    def _picklist(self):
        """The disable list of the current profile."""
        if Handler.picklist is None or Handler.picklist.profile != self.world.ix.profile:
            Handler.picklist = PickList(app_dir(DATA_DIR), self.world.ix.profile, old_dir=self.world.cache_dir)
        return Handler.picklist

    def _static(self, path):
        if path in ("", "/"):
            path = "/index.html"
        full = os.path.normpath(os.path.join(STATIC, path.lstrip("/")))
        if not full.startswith(STATIC + os.sep) or not os.path.isfile(full):
            return self._send(404, "not found", "text/plain")
        with open(full, "rb") as f:
            data = f.read()
        return self._send(200, data, mimetypes.guess_type(full)[0] or "application/octet-stream")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    where = ap.add_mutually_exclusive_group()
    where.add_argument("--at", help="x,y in the worldspace (use --at=-4600,-8100 for negative values)")
    where.add_argument("--ref", help="a placed ref: load-order FormID, Plugin.esp:FORMID or EditorID")
    where.add_argument("--plugin", help="the area where a plugin places its references")
    ap.add_argument("--radius", type=float, default=3000, help="horizontal radius in game units (default 3000)")
    ap.add_argument("--world", help="worldspace for --at (default Tamriel)")
    ap.add_argument("--cell", help="interior cell for --at")
    ap.add_argument("--profile", help="MO2 profile (default: the one selected in MO2, followed while it changes)")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-browser", action="store_true")
    ap.add_argument("--dump", metavar="FILE", help="write the scene JSON to FILE and exit")
    ap.add_argument("--report", nargs=2, metavar=("A", "B"), help="print the patch effort report for two plugins and exit")
    ap.add_argument("--json", action="store_true", help="with --report: print JSON")
    a = ap.parse_args()

    world = World(check_cache_dir(), a.profile, log=log)
    if a.report:
        try:
            r = Report(world, *a.report).build()
        except (NotFound, ValueError) as e:
            sys.exit(str(e.args[0]))
        sys.stdout.reconfigure(encoding="utf-8")
        print(json.dumps(r, indent=1, ensure_ascii=False) if a.json else report_text(r))
        return
    start = {k: v for k, v in dict(at=a.at, ref=a.ref, plugin=a.plugin, radius=a.radius,
                                   world=a.world, cell=a.cell).items() if v is not None}
    if not (a.at or a.ref or a.plugin):
        start.update(at="110500,102500", radius=max(a.radius, 4000))   # Winterhold market
    if a.dump:
        try:
            s = world.scene(**start)
        except NotFound as e:
            sys.exit(str(e.args[0]))
        with open(a.dump, "w", encoding="utf-8") as f:
            json.dump(s, f, ensure_ascii=False)
        log(f"wrote {a.dump}: {len(s['refs'])} refs")
        return

    Handler.world, Handler.start = world, start
    server = None
    for port in range(a.port, a.port + 20):
        try:
            server = HTTPServer(("127.0.0.1", port), Handler)
            break
        except OSError:
            continue
    if not server:
        sys.exit(f"no free port from {a.port}")
    url = f"http://localhost:{server.server_port}/?" + urllib.parse.urlencode(start)
    log(f"world viewer at {url}  (Ctrl+C to stop)")
    if not a.no_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        log("stopped")


if __name__ == "__main__":
    main()
