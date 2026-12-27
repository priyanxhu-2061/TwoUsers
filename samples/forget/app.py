"""A tiny shop with SQLite, uploaded files and a log, where people can delete their account.

BUGS=1 plants what is often forgotten: orders, an uploaded file, the search log, a hashed
e-mail on the newsletter list, and the session.
BUGS=2 deletes too much: everybody's orders.
"""
import hashlib
import json
import os
import secrets
import sqlite3
from http.server import BaseHTTPRequestHandler, HTTPServer

BUGS = os.environ.get("BUGS", "0")
db = sqlite3.connect("shop.sqlite", isolation_level=None)
db.executescript("""
create table if not exists users(id integer primary key, email text, password text);
create table if not exists sessions(token text, user integer, email text);
create table if not exists orders(id integer primary key, user integer, address text);
create table if not exists newsletter(hash text);
create table if not exists invoices(id integer primary key, name text);
create table if not exists stats(user integer, visits integer);
create table if not exists coupons(code text);
""")
os.makedirs("uploads", exist_ok=True)


class Shop(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, status, body=None):
        data = json.dumps(body or {}).encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def me(self):
        token = (self.headers.get("Authorization") or "").removeprefix("Bearer ")
        return db.execute("select user, email from sessions where token = ?", (token,)).fetchone()

    def do_GET(self):
        me = self.me()
        self.send(200, {"email": me[1]}) if me else self.send(401)

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        me = self.me()
        if self.path == "/photo" and me:
            with open(f"uploads/{me[0]}.bin", "wb") as f:
                f.write(raw)
            return self.send(201)
        body = json.loads(raw or b"{}")
        if self.path == "/signup":
            user = db.execute("insert into users(email, password) values (?, ?)", (body["email"], secrets.token_hex(8))).lastrowid
            db.execute("insert into newsletter values (?)", (hashlib.sha256(body["email"].encode()).hexdigest(),))
            db.execute("insert into stats values (?, 1)", (user,))
        if self.path in ("/signup", "/login"):
            row = db.execute("select id, email from users where email = ?", (body["email"],)).fetchone()
            if not row:
                return self.send(403)
            token = secrets.token_hex(16)
            db.execute("insert into sessions values (?, ?, ?)", (token, *row))
            return self.send(201, {"token": token})
        if not me:
            return self.send(401)
        if self.path == "/orders":
            db.execute("insert into orders(user, address) values (?, ?)", (me[0], body["address"]))
            db.execute("insert into invoices(name) values (?)", (body["address"],))
            return self.send(201)
        if self.path == "/search":
            with open("search.log", "a") as f:
                f.write(f"{me[1] if BUGS == '1' else me[0]} searched\n")
            return self.send(200)
        self.send(404)

    def do_DELETE(self):
        me = self.me()
        if not me:
            return self.send(401)
        db.execute("delete from users where id = ?", (me[0],))
        if BUGS != "1":
            for table in ("sessions", "orders", "stats"):
                db.execute(f"delete from {table} where user = ?", (me[0],))
            db.execute("delete from newsletter where hash = ?", (hashlib.sha256(me[1].encode()).hexdigest(),))
            os.remove(f"uploads/{me[0]}.bin")
        if BUGS == "2":
            db.execute("delete from orders")
        self.send(204)


HTTPServer(("127.0.0.1", int(os.environ["PORT"])), Shop).serve_forever()
