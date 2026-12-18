#!/usr/bin/env python3
"""Restlos – Was kochen wir nächste Woche?

Schlanker Essensplaner mit Reste-Ketten. Nur Python-Standardbibliothek:
http.server + sqlite3 + urllib. Doku: README.md im Repo-Root.

Umgebungsvariablen:
  RESTLOS_PORT      Port (Standard 8080)
  RESTLOS_DB        Pfad zur SQLite-Datei (Standard /data/restlos.db)
  HA_URL            z. B. http://<ha-ip>:8123 (ohne / am Ende)
  HA_TOKEN          Long-Lived Access Token des HA-Benutzers "restlos"
  HA_TOKEN_FILE     alternativ: Datei, die den Token enthält
  BRING_ENTITY      To-do-Entität der Bring!-Liste, z. B. todo.einkauf
"""

import contextlib
import datetime as dt
import json
import os
import re
import sqlite3
import threading
import urllib.error
import urllib.request
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent
STATIC_DIR = APP_DIR / "static"
DB_PATH = os.environ.get("RESTLOS_DB", "/data/restlos.db")
PORT = int(os.environ.get("RESTLOS_PORT", "8080"))
HA_URL = os.environ.get("HA_URL", "").rstrip("/")
BRING_ENTITY = os.environ.get("BRING_ENTITY", "")
MAX_BODY = 64 * 1024
DAYS = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"]

SEED_DISHES = [
    ("Bolognese", ["Hackfleisch", "Fix Bolognese"], ["Bolognese", "Nudeln"], []),
    ("Lasagne", ["Hackfleisch", "Lasagneplatten"], [], ["Bolognese"]),
    ("KaBroFi", ["Kartoffeln", "Brokkoli", "Fischstäbchen"], ["Kartoffeln", "Brokkoli"], []),
    ("Pizza", ["Pizzateig", "Fix Napoli", "Schinken", "Salami"], [], ["Brokkoli"]),
]


def ha_token():
    token = os.environ.get("HA_TOKEN", "").strip()
    path = os.environ.get("HA_TOKEN_FILE", "")
    if not token and path and os.path.exists(path):
        token = Path(path).read_text(encoding="utf-8").strip()
    return token


# ---------------------------------------------------------------- Datenbank

_lock = threading.Lock()


@contextlib.contextmanager
def db():
    """Verbindung pro Anfrage: commit bei Erfolg, rollback bei Fehler, immer schließen."""
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def next_monday(today=None):
    today = today or dt.date.today()
    return today + dt.timedelta(days=7 - today.weekday())


def init_db():
    Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)
    with _lock, db() as c:
        c.executescript(
            """
            CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
            CREATE TABLE IF NOT EXISTS dishes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE COLLATE NOCASE,
                ingredients TEXT NOT NULL DEFAULT '[]',
                leaves TEXT NOT NULL DEFAULT '[]',
                uses TEXT NOT NULL DEFAULT '[]',
                note TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS plan (
                day INTEGER PRIMARY KEY CHECK (day BETWEEN 0 AND 6),
                dish_id INTEGER REFERENCES dishes(id) ON DELETE SET NULL
            );
            CREATE TABLE IF NOT EXISTS archive_weeks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                week_start TEXT NOT NULL UNIQUE,
                archived_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS archive_days (
                week_id INTEGER NOT NULL REFERENCES archive_weeks(id) ON DELETE CASCADE,
                day INTEGER NOT NULL,
                dish_name TEXT NOT NULL,
                ingredients TEXT NOT NULL,
                leftovers_used TEXT NOT NULL,
                PRIMARY KEY (week_id, day)
            );
            """
        )
        for d in range(7):
            c.execute("INSERT OR IGNORE INTO plan (day, dish_id) VALUES (?, NULL)", (d,))
        if not c.execute("SELECT 1 FROM meta WHERE key='seeded'").fetchone():
            for name, ing, leaves, uses in SEED_DISHES:
                c.execute(
                    "INSERT OR IGNORE INTO dishes (name, ingredients, leaves, uses) VALUES (?,?,?,?)",
                    (name, json.dumps(ing), json.dumps(leaves), json.dumps(uses)),
                )
            c.execute("INSERT INTO meta VALUES ('seeded', '1')")
        if not c.execute("SELECT 1 FROM meta WHERE key='week_start'").fetchone():
            c.execute("INSERT INTO meta VALUES ('week_start', ?)", (next_monday().isoformat(),))


def dish_row(r):
    return {
        "id": r["id"],
        "name": r["name"],
        "ingredients": json.loads(r["ingredients"]),
        "leaves": json.loads(r["leaves"]),
        "uses": json.loads(r["uses"]),
        "note": r["note"],
    }


def clean_list(value):
    if isinstance(value, str):
        value = value.split(",")
    if not isinstance(value, list):
        raise ValueError("Liste erwartet")
    out, seen = [], set()
    for v in value:
        v = re.sub(r"\s+", " ", str(v)).strip()[:60]
        if v and v.lower() not in seen:
            seen.add(v.lower())
            out.append(v)
    return out[:30]


def clean_dish(data):
    name = re.sub(r"\s+", " ", str(data.get("name", ""))).strip()[:60]
    if not name:
        raise ValueError("Name fehlt")
    return {
        "name": name,
        "ingredients": clean_list(data.get("ingredients", [])),
        "leaves": clean_list(data.get("leaves", [])),
        "uses": clean_list(data.get("uses", [])),
        "note": str(data.get("note", "")).strip()[:300],
    }


def matched_leftovers(dish, prev_dish):
    """Reste, die `dish` vom Vortagsgericht `prev_dish` verwertet."""
    if not dish or not prev_dish:
        return []
    have = {x.lower() for x in prev_dish["leaves"]}
    return [u for u in dish["uses"] if u.lower() in have]


def current_plan(c):
    dishes = {r["id"]: dish_row(r) for r in c.execute("SELECT * FROM dishes")}
    days = [dishes.get(r["dish_id"]) for r in c.execute("SELECT * FROM plan ORDER BY day")]
    week_start = c.execute("SELECT value FROM meta WHERE key='week_start'").fetchone()[0]
    return week_start, days


def archive_and_reset(c):
    week_start, days = current_plan(c)
    archived = False
    if any(days):
        c.execute("DELETE FROM archive_weeks WHERE week_start=?", (week_start,))
        cur = c.execute(
            "INSERT INTO archive_weeks (week_start, archived_at) VALUES (?, ?)",
            (week_start, dt.datetime.now().isoformat(timespec="seconds")),
        )
        for i, d in enumerate(days):
            if d:
                prev = days[i - 1] if i > 0 else None
                c.execute(
                    "INSERT INTO archive_days VALUES (?,?,?,?,?)",
                    (cur.lastrowid, i, d["name"], json.dumps(d["ingredients"]),
                     json.dumps(matched_leftovers(d, prev))),
                )
        archived = True
    c.execute("UPDATE plan SET dish_id=NULL")
    start = dt.date.fromisoformat(week_start)
    new_start = max(start + dt.timedelta(days=7), next_monday())
    c.execute("UPDATE meta SET value=? WHERE key='week_start'", (new_start.isoformat(),))
    return {"archived": archived, "week_start": new_start.isoformat()}


def stats(c):
    weeks = c.execute("SELECT id, week_start FROM archive_weeks ORDER BY week_start").fetchall()
    rows = c.execute(
        "SELECT w.week_start, d.day, d.dish_name, d.ingredients, d.leftovers_used "
        "FROM archive_days d JOIN archive_weeks w ON w.id = d.week_id"
    ).fetchall()
    per_dish, ingredients = {}, {}
    chain_days = 0
    for r in rows:
        date = (dt.date.fromisoformat(r["week_start"]) + dt.timedelta(days=r["day"])).isoformat()
        e = per_dish.setdefault(r["dish_name"], {"name": r["dish_name"], "count": 0, "last": None})
        e["count"] += 1
        e["last"] = max(e["last"] or date, date)
        for i in json.loads(r["ingredients"]):
            ingredients[i] = ingredients.get(i, 0) + 1
        if json.loads(r["leftovers_used"]):
            chain_days += 1
    today = dt.date.today()
    for e in per_dish.values():
        e["days_since"] = (today - dt.date.fromisoformat(e["last"])).days
    return {
        "weeks": len(weeks),
        "planned_days": len(rows),
        "chain_days": chain_days,
        "dishes": sorted(per_dish.values(), key=lambda e: (-e["count"], e["name"].lower())),
        "ingredients": sorted(
            ({"name": k, "count": v} for k, v in ingredients.items()),
            key=lambda e: (-e["count"], e["name"].lower()),
        )[:10],
    }


def history(c):
    """Archivierte Wochen, neueste zuerst – für den Verlauf in der Statistik."""
    out = []
    for w in c.execute("SELECT id, week_start FROM archive_weeks ORDER BY week_start DESC"):
        days = [None] * 7
        for d in c.execute("SELECT day, dish_name FROM archive_days WHERE week_id=?", (w["id"],)):
            days[d["day"]] = d["dish_name"]
        out.append({"id": w["id"], "week_start": w["week_start"], "days": days})
    return out


# ---------------------------------------------------------------- Bring! über HA

def ha_call(item, description=None):
    payload = {"entity_id": BRING_ENTITY, "item": item}
    if description:
        payload["description"] = description
    req = urllib.request.Request(
        f"{HA_URL}/api/services/todo/add_item",
        data=json.dumps(payload).encode(),
        headers={"Authorization": f"Bearer {ha_token()}", "Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        resp.read()


def send_to_bring(items):
    sent, failed = [], []
    for it in items:
        name = str(it.get("name", "")).strip()[:60]
        desc = str(it.get("description", "")).strip()[:120] or None
        if not name:
            continue
        try:
            try:
                ha_call(name, desc)
            except urllib.error.HTTPError as e:
                if desc and e.code == 400:  # Beschreibung nicht unterstützt → ohne
                    ha_call(name)
                else:
                    raise
            sent.append(name)
        except Exception as e:  # noqa: BLE001 – Fehler pro Zutat sammeln
            failed.append({"name": name, "error": str(e)[:200]})
    return {"sent": sent, "failed": failed}


# ---------------------------------------------------------------- HTTP

class Handler(SimpleHTTPRequestHandler):
    server_version = "Restlos/1.0"

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(STATIC_DIR), **kw)

    def log_message(self, fmt, *args):
        print(f"{self.address_string()} {fmt % args}", flush=True)

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        if not self.path.startswith("/api/"):
            # Oberfläche bei jedem Aufruf prüfen lassen (sonst bleibt nach Updates die alte Fassung im Browser)
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def send_json(self, data, status=HTTPStatus.OK):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BODY:
            raise ValueError("Anfrage zu groß")
        raw = self.rfile.read(length) if length else b"{}"
        data = json.loads(raw or b"{}")
        if not isinstance(data, dict):
            raise ValueError("JSON-Objekt erwartet")
        return data

    def route(self, method):
        path = self.path.split("?", 1)[0]
        if not path.startswith("/api/"):
            if method == "GET":
                return super().do_GET()
            return self.send_json({"error": "Nicht gefunden"}, HTTPStatus.NOT_FOUND)
        try:
            data = self.read_json() if method in ("POST", "PUT") else {}
            result = self.api(method, path, data)
            if result is None:
                return self.send_json({"error": "Nicht gefunden"}, HTTPStatus.NOT_FOUND)
            self.send_json(result)
        except (ValueError, json.JSONDecodeError) as e:
            self.send_json({"error": str(e)}, HTTPStatus.BAD_REQUEST)
        except sqlite3.IntegrityError:
            self.send_json({"error": "Ein Gericht mit diesem Namen gibt es schon"}, HTTPStatus.CONFLICT)

    def api(self, method, path, data):
        m = re.fullmatch(r"/api/dishes/(\d+)", path)
        with _lock, db() as c:
            if path == "/api/config" and method == "GET":
                return {"bring": bool(HA_URL and BRING_ENTITY and ha_token())}
            if path == "/api/dishes" and method == "GET":
                return [dish_row(r) for r in c.execute("SELECT * FROM dishes ORDER BY name COLLATE NOCASE")]
            if path == "/api/dishes" and method == "POST":
                d = clean_dish(data)
                cur = c.execute(
                    "INSERT INTO dishes (name, ingredients, leaves, uses, note) VALUES (?,?,?,?,?)",
                    (d["name"], json.dumps(d["ingredients"]), json.dumps(d["leaves"]),
                     json.dumps(d["uses"]), d["note"]),
                )
                return {"id": cur.lastrowid}
            if m and method == "PUT":
                d = clean_dish(data)
                cur = c.execute(
                    "UPDATE dishes SET name=?, ingredients=?, leaves=?, uses=?, note=? WHERE id=?",
                    (d["name"], json.dumps(d["ingredients"]), json.dumps(d["leaves"]),
                     json.dumps(d["uses"]), d["note"], int(m.group(1))),
                )
                return {"ok": True} if cur.rowcount else None
            if m and method == "DELETE":
                cur = c.execute("DELETE FROM dishes WHERE id=?", (int(m.group(1)),))
                return {"ok": True} if cur.rowcount else None
            if path == "/api/plan" and method == "GET":
                week_start, days = current_plan(c)
                return {"week_start": week_start, "days": [d["id"] if d else None for d in days]}
            if path == "/api/plan" and method == "PUT":
                days = data.get("days")
                if not isinstance(days, list) or len(days) != 7:
                    raise ValueError("7 Tage erwartet")
                valid = {r["id"] for r in c.execute("SELECT id FROM dishes")}
                for i, v in enumerate(days):
                    if v is not None and v not in valid:
                        raise ValueError(f"Unbekanntes Gericht am {DAYS[i]}")
                    c.execute("UPDATE plan SET dish_id=? WHERE day=?", (v, i))
                if data.get("week_start"):
                    ws = dt.date.fromisoformat(str(data["week_start"]))
                    ws -= dt.timedelta(days=ws.weekday())  # immer Montag
                    c.execute("UPDATE meta SET value=? WHERE key='week_start'", (ws.isoformat(),))
                return {"ok": True}
            if path == "/api/plan/reset" and method == "POST":
                return archive_and_reset(c)
            if path == "/api/stats" and method == "GET":
                return stats(c)
            if path == "/api/history" and method == "GET":
                return history(c)
            mh = re.fullmatch(r"/api/history/(\d+)", path)
            if mh and method == "DELETE":
                cur = c.execute("DELETE FROM archive_weeks WHERE id=?", (int(mh.group(1)),))
                return {"ok": True} if cur.rowcount else None
        if path == "/api/bring" and method == "POST":
            if not (HA_URL and BRING_ENTITY and ha_token()):
                raise ValueError("Bring! ist nicht konfiguriert (HA_URL, HA_TOKEN, BRING_ENTITY)")
            items = data.get("items")
            if not isinstance(items, list) or not items:
                raise ValueError("Keine Zutaten ausgewählt")
            return send_to_bring(items[:50])
        return None

    def do_GET(self):
        self.route("GET")

    def do_POST(self):
        self.route("POST")

    def do_PUT(self):
        self.route("PUT")

    def do_DELETE(self):
        self.route("DELETE")


def main():
    init_db()
    print(f"Restlos läuft auf Port {PORT}, DB: {DB_PATH}, Bring!: "
          f"{'aktiv' if HA_URL and BRING_ENTITY and ha_token() else 'nicht konfiguriert'}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
