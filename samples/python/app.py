"""A tiny notes website with pages, forms, cookies and CSRF tokens, instead of a JSON API.

BUGS=1 plants two mistakes: a note page works without signing in, and anyone signed in can
delete any note.
"""
import html
import os
import re
import secrets
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs

BUGS = os.environ.get("BUGS") == "1"
users, sessions, notes = {}, {}, {}


class Site(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def page(self, body, status=200, headers=()):
        data = f"<!doctype html><title>Notes</title>{body}".encode()
        self.send_response(status)
        for name, value in headers:
            self.send_header(name, value)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def go(self, where, headers=()):
        self.page("", 303, [("Location", where), *headers])

    def session(self):
        found = re.search(r"sid=(\w+)", self.headers.get("Cookie", ""))
        return sessions.get(found and found.group(1))

    def do_GET(self):
        me = self.session()
        note = notes.get(self.path.removeprefix("/notes/"))
        if self.path == "/signup":
            sid = secrets.token_hex(8)
            sessions[sid] = {"csrf": secrets.token_hex(8), "user": None}
            form = f'<form method="post"><input name="csrf" value="{sessions[sid]["csrf"]}"><input name="email"></form>'
            self.page(form, headers=[("Set-Cookie", f"sid={sid}; HttpOnly; Path=/")])
        elif note and BUGS:
            self.page(f"<p>{html.escape(note['text'])}</p>")
        elif not me or not me["user"]:
            self.go("/signup")
        elif self.path == "/notes":
            mine = "".join(f"<li>{html.escape(n['text'])}</li>" for n in notes.values() if n["owner"] == me["user"])
            self.page(f'<form method="post"><input name="csrf" value="{me["csrf"]}"></form>{me["user"]}<ul>{mine}</ul>')
        elif note and note["owner"] == me["user"]:
            self.page(f"<p>{html.escape(note['text'])}</p>")
        else:
            self.page("Not found", 404)

    def do_POST(self):
        me = self.session()
        size = int(self.headers.get("Content-Length") or 0)
        form = {k: v[0] for k, v in parse_qs(self.rfile.read(size).decode()).items()}
        if not me or form.get("csrf") != me["csrf"]:
            return self.page("Bad form", 400)
        if self.path == "/signup":
            me["user"] = form["email"]
            return self.go("/notes")
        if not me["user"]:
            return self.go("/signup")
        if self.path == "/notes":
            key = secrets.token_hex(4)
            notes[key] = {"owner": me["user"], "text": form["text"]}
            return self.go(f"/notes/{key}")
        found = re.fullmatch(r"/notes/(\w+)/(edit|delete)", self.path)
        note = found and notes.get(found.group(1))
        if not note or (note["owner"] != me["user"] and not (BUGS and found.group(2) == "delete")):
            return self.page("Not found", 404)
        if found.group(2) == "delete":
            del notes[found.group(1)]
        else:
            note["text"] = form["text"]
        self.go("/notes")


ThreadingHTTPServer(("127.0.0.1", int(os.environ["PORT"])), Site).serve_forever()
