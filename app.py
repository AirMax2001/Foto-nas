import os, sqlite3, hashlib, subprocess, threading, time
from datetime import datetime
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel
from PIL import Image, ImageOps
from pillow_heif import register_heif_opener
register_heif_opener()

MEDIA = os.path.realpath(os.getenv("MEDIA_ROOT", "/media"))
DATA = os.getenv("DATA_DIR", "/data")
IMG = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".heic", ".heif", ".tif", ".tiff"}
VID = {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".3gp", ".mts"}
os.makedirs(f"{DATA}/cache", exist_ok=True)

def db():
    c = sqlite3.connect(f"{DATA}/foto.db", timeout=30)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA foreign_keys=ON")
    return c

with db() as c:
    c.executescript("""
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS account(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, path TEXT);
    CREATE TABLE IF NOT EXISTS media(id INTEGER PRIMARY KEY AUTOINCREMENT,
      account INTEGER REFERENCES account(id) ON DELETE CASCADE, path TEXT, video INT,
      mtime INT, date TEXT, done INT DEFAULT 0, UNIQUE(account,path));
    CREATE INDEX IF NOT EXISTS i_date ON media(account,date);
    """)

def inside(p):
    p = os.path.realpath(p)
    if p != MEDIA and not p.startswith(MEDIA + os.sep):
        raise HTTPException(400, f"Il percorso deve stare dentro {MEDIA}")
    return p

def cached(row, kind):
    key = hashlib.sha1(f"{row['path']}|{row['mtime']}".encode()).hexdigest()
    return f"{DATA}/cache/{key}_{kind}.jpg"

slots = threading.Semaphore(2)

def render(row, kind):
    out = cached(row, kind)
    if os.path.exists(out):
        return out
    size = 240 if kind == "t" else 2048
    tmp = f"{out}.{threading.get_ident()}.tmp"
    with slots:
        if row["video"]:
            for at in ("1", "0"):
                subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", at, "-i", row["path"],
                    "-frames:v", "1", "-vf", "scale=320:-2", "-f", "image2", "-c:v", "mjpeg", tmp],
                    timeout=60)
                if os.path.exists(tmp):
                    break
        else:
            with Image.open(row["path"]) as im:
                im.draft("RGB", (size, size))
                im = ImageOps.exif_transpose(im)
                im.thumbnail((size, size))
                im.convert("RGB").save(tmp, "JPEG", quality=65 if kind == "t" else 85)
        os.replace(tmp, out)
    return out

def taken(row):
    try:
        if not row["video"]:
            with Image.open(row["path"]) as im:
                e = im.getexif()
                v = e.get_ifd(0x8769).get(36867) or e.get(306)
            return datetime.strptime(v[:19], "%Y:%m:%d %H:%M:%S").isoformat()
        v = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format_tags=creation_time",
            "-of", "csv=p=0", row["path"]], capture_output=True, text=True, timeout=30).stdout.strip()
        return datetime.fromisoformat(v.replace("Z", "+00:00")).astimezone().replace(tzinfo=None).isoformat(timespec="seconds")
    except Exception:
        return row["date"]

state = {"reading": None, "found": 0, "errors": {}}

def save(acc, new):
    with db() as c:
        if c.execute("SELECT 1 FROM account WHERE id=?", (acc["id"],)).fetchone():
            c.executemany("""INSERT INTO media(account,path,video,mtime,date) VALUES(?,?,?,?,?)
              ON CONFLICT(account,path) DO UPDATE SET mtime=excluded.mtime,date=excluded.date,done=0""", new)
    new.clear()

def scan(acc):
    with db() as c:
        old = {r["path"]: r["mtime"] for r in c.execute("SELECT path,mtime FROM media WHERE account=?", (acc["id"],))}
    seen, new, errors = set(), [], []
    state.update(reading=acc["name"], found=0)
    for base in acc["path"].split("\n"):
        for root, dirs, files in os.walk(base, onerror=errors.append):
            dirs[:] = [d for d in dirs if not d.startswith((".", "@", "#"))]
            for f in files:
                ext = os.path.splitext(f)[1].lower()
                if f.startswith(".") or ext not in IMG | VID:
                    continue
                p = os.path.join(root, f)
                try:
                    m = int(os.path.getmtime(p))
                except OSError:
                    continue
                seen.add(p)
                state["found"] = len(seen)
                if old.get(p) != m:
                    new.append((acc["id"], p, ext in VID, m, datetime.fromtimestamp(m).isoformat(timespec="seconds")))
                if len(new) >= 200:
                    save(acc, new)
    save(acc, new)
    state["errors"][acc["id"]] = str(errors[0]) if errors else None
    if not errors:
        with db() as c:
            c.executemany("DELETE FROM media WHERE account=? AND path=?", [(acc["id"], p) for p in old.keys() - seen])

wake = threading.Event()

def worker():
    last = 0
    while True:
        try:
            if wake.is_set() or time.time() - last > 3600:
                wake.clear()
                last = time.time()
                with db() as c:
                    accounts = c.execute("SELECT * FROM account").fetchall()
                for a in accounts:
                    scan(a)
                state["reading"] = None
            with db() as c:
                row = c.execute("SELECT * FROM media WHERE done=0 ORDER BY date DESC LIMIT 1").fetchone()
            if not row:
                wake.wait(60)
                continue
            try:
                render(row, "t")
            except Exception as e:
                print("Miniatura fallita:", row["path"], e)
            with db() as c:
                c.execute("UPDATE media SET done=1,date=? WHERE id=?", (taken(row), row["id"]))
        except Exception as e:
            print("Indicizzazione:", e)
            time.sleep(10)

wake.set()
threading.Thread(target=worker, daemon=True).start()
app = FastAPI()

class Account(BaseModel):
    name: str
    path: str

@app.get("/api/accounts")
def accounts():
    with db() as c:
        return [dict(r) for r in c.execute("""SELECT a.*, COUNT(m.id) total, COALESCE(SUM(m.done=0),0) pending
          FROM account a LEFT JOIN media m ON m.account=a.id GROUP BY a.id ORDER BY a.name""")]

@app.post("/api/accounts")
def add(a: Account):
    p, name = inside(a.path.strip()), a.name.strip()
    if not name or not os.path.isdir(p):
        raise HTTPException(400, "Serve un nome e una cartella esistente")
    with db() as c:
        rows = c.execute("SELECT * FROM account").fetchall()
        r = next((r for r in rows if r["name"].lower() == name.lower()), None)
        if r:
            i = r["id"]
            paths = r["path"].split("\n")
            if p not in paths:
                c.execute("UPDATE account SET path=? WHERE id=?", ("\n".join(paths + [p]), i))
        else:
            i = c.execute("INSERT INTO account(name,path) VALUES(?,?)", (name, p)).lastrowid
    wake.set()
    return {"id": i}

@app.delete("/api/accounts/{i}")
def remove(i: int, path: str):
    with db() as c:
        r = c.execute("SELECT path FROM account WHERE id=?", (i,)).fetchone()
        if not r:
            return
        left = [p for p in r["path"].split("\n") if p != path]
        if not left:
            c.execute("DELETE FROM account WHERE id=?", (i,))
        else:
            c.execute("UPDATE account SET path=? WHERE id=?", ("\n".join(left), i))
            for m in c.execute("SELECT id,path FROM media WHERE account=?", (i,)).fetchall():
                if not any(m["path"].startswith(p.rstrip("/") + "/") for p in left):
                    c.execute("DELETE FROM media WHERE id=?", (m["id"],))
    wake.set()

@app.delete("/api/media/{i}")
def trash(i: int):
    with db() as c:
        row = c.execute("SELECT path FROM media WHERE id=?", (i,)).fetchone()
        if not row:
            raise HTTPException(404, "File non trovato")
        src = inside(row["path"])
        dst = os.path.join(MEDIA, "#cestino", os.path.relpath(src, MEDIA))
        if os.path.exists(dst):
            base, ext = os.path.splitext(dst)
            dst = f"{base}_{time.time_ns()}{ext}"
        try:
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            os.rename(src, dst)
        except OSError as e:
            raise HTTPException(400, f"Non riesco a eliminare: {e.strerror}")
        c.execute("DELETE FROM media WHERE path=?", (row["path"],))

def roots(c, account):
    r = c.execute("SELECT path FROM account WHERE id=?", (account,)).fetchone()
    return r["path"].split("\n") if r else []

@app.get("/api/folders")
def folders(account: int):
    with db() as c:
        bases = roots(c, account)
    out = []
    for base in bases:
        for root, sub, _ in os.walk(base):
            sub[:] = sorted(d for d in sub if not d.startswith((".", "@", "#")))
            out.append(root)
    return out

class Move(BaseModel):
    account: int
    ids: list[int]
    to: str

@app.post("/api/move")
def move(m: Move):
    to = inside(m.to)
    moved, failed = 0, []
    with db() as c:
        if not os.path.isdir(to) or not any((to + "/").startswith(b.rstrip("/") + "/") for b in roots(c, m.account)):
            raise HTTPException(400, "Cartella di destinazione non valida")
        for i in m.ids:
            row = c.execute("SELECT * FROM media WHERE id=? AND account=?", (i, m.account)).fetchone()
            if not row or os.path.dirname(row["path"]) == to:
                continue
            src = inside(row["path"])
            base, ext = os.path.splitext(os.path.basename(src))
            dst = os.path.join(to, base + ext)
            if os.path.exists(dst):
                dst = os.path.join(to, f"{base}_{time.time_ns()}{ext}")
            try:
                os.rename(src, dst)
            except OSError as e:
                failed.append(f"{base}{ext}: {e.strerror}")
                continue
            thumbs = [(cached(row, k), cached({"path": dst, "mtime": row["mtime"]}, k)) for k in "tp"]
            for old, new in thumbs:
                if os.path.exists(old):
                    os.replace(old, new)
            c.execute("UPDATE OR REPLACE media SET path=? WHERE path=?", (dst, src))
            c.commit()
            moved += 1
    return {"moved": moved, "failed": failed}

@app.get("/api/status")
def status():
    with db() as c:
        total, pending = c.execute("SELECT COUNT(*), COALESCE(SUM(done=0),0) FROM media").fetchone()
    return {**state, "total": total, "pending": pending, "queued": wake.is_set()}

@app.post("/api/scan")
def rescan():
    wake.set()

@app.get("/api/dirs")
def dirs(path: str = MEDIA):
    p = inside(path)
    if not os.path.isdir(p):
        return []
    return sorted(e.path for e in os.scandir(p) if e.is_dir() and not e.name.startswith((".", "@", "#")))

def where(account, kind, folder=""):
    q = "account=?" + {"foto": " AND video=0", "video": " AND video=1"}.get(kind, "")
    a = [account]
    if folder:
        q += " AND substr(path,1,?)=?"
        a += [len(folder) + 1, folder + "/"]
    return q, a

@app.get("/api/days")
def days(account: int, kind: str = "all", folder: str = ""):
    q, a = where(account, kind, folder)
    with db() as c:
        return [list(r) for r in c.execute(f"SELECT substr(date,1,10) d, COUNT(*) FROM media WHERE {q} GROUP BY d ORDER BY d DESC", a)]

@app.get("/api/items")
def items(account: int, day: str, kind: str = "all", folder: str = ""):
    q, a = where(account, kind, folder)
    with db() as c:
        return [list(r) for r in c.execute(f"SELECT id,video,mtime FROM media WHERE {q} AND date>=? AND date<? ORDER BY date DESC,id", a + [day, day + "U"])]

@app.get("/m/{i}/{kind}")
def media(i: int, kind: str):
    with db() as c:
        row = c.execute("SELECT * FROM media WHERE id=?", (i,)).fetchone()
    if not row or kind not in ("t", "p", "o") or not os.path.isfile(row["path"]):
        raise HTTPException(404)
    inside(row["path"])
    cache = {"Cache-Control": "private, max-age=2592000"}
    if kind == "o":
        return FileResponse(row["path"], filename=os.path.basename(row["path"]), content_disposition_type="inline")
    try:
        return FileResponse(render(row, kind), headers=cache)
    except Exception:
        raise HTTPException(404)

@app.get("/")
def home():
    return FileResponse("static/index.html")
