#!/usr/bin/env python3
"""Export, incrementally merge, and query a local WeLink chat cache.

The official BAK is still encrypted. wxsqlite.dll from the WeLink install
opens it when the 64-char hex passphrase in the bak's config_private.db is
passed to sqlite3_key as ASCII (do not hex-decode it, do not rewrite the
16-byte magic). sqlite3_rekey(NULL, 0) then yields a normal SQLite file.
"""
import argparse
import json
import os
import shutil
import sqlite3
import stat
import subprocess
import sys
import time
import zipfile
from pathlib import Path

SKILL = Path(__file__).resolve().parents[1]
DATA_ROOT = Path.home() / ".local/share/welink-export"
WORK = Path("/mnt/c/Users/Public/welink-export-run")  # 公共目录（本机实测，可改任意可写路径）
CSC = r"C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
CMD = Path("/mnt/c/Windows/System32/cmd.exe")
WELINK_DIR = Path("/mnt/c/Program Files (x86)/WeLink")
EXPORT_DLL = WELINK_DIR / "resources/bin/im/db_import_export_tools.dll"
WXSQLITE = WELINK_DIR / "wxsqlite.dll"


def win(path: Path) -> str:
    text = str(path)
    if text.startswith("/mnt/") and len(text) > 6 and text[6] == "/":
        return text[5].upper() + ":\\" + text[7:].replace("/", "\\")
    raise SystemExit("not a /mnt/<drive> path: " + text)


def copy_bytes(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_bytes(src.read_bytes())


def run(args, cwd: Path, timeout=180):
    proc = subprocess.run(
        [str(a) for a in args],
        cwd=str(cwd),
        capture_output=True,
        timeout=timeout,
    )
    out = (proc.stdout or b"") + (proc.stderr or b"")
    text = out.decode("utf-8", "replace")
    return proc.returncode, text


def compile_host(name: str) -> Path:
    WORK.mkdir(parents=True, exist_ok=True)
    cs = WORK / (name + ".cs")
    exe = WORK / (name + ".exe")
    src = SKILL / "scripts" / (name + ".cs")
    copy_bytes(src, cs)
    if exe.exists() and exe.stat().st_mtime >= cs.stat().st_mtime:
        return exe
    code, text = run(
        [CMD, "/c", CSC, "/nologo", "/platform:x86", "/out:" + win(exe), win(cs)],
        WORK,
        timeout=60,
    )
    if code != 0 or not exe.exists():
        raise SystemExit("compile " + name + " failed\n" + text)
    return exe


def find_account(explicit=None):
    hits = []
    users = Path("/mnt/c/Users")
    if not users.is_dir():
        raise SystemExit("no /mnt/c/Users; this exporter runs in WSL with the Windows drive mounted")
    for user in users.iterdir():
        root = user / "AppData/Roaming/WeLink"
        login = root / "appdata/logininfo.txt"
        if not login.is_file():
            continue
        account = ""
        for line in login.read_text(encoding="utf-8", errors="replace").splitlines():
            if line.startswith("loginAccount="):
                account = line.split("=", 1)[1].strip()
        if not account:
            continue
        history = root / "appdata/IM" / account / "history.db"
        if explicit and account != explicit:
            continue
        hits.append((history.stat().st_mtime if history.exists() else 0, account, root, history))
    if not hits:
        raise SystemExit("no WeLink logininfo.txt under /mnt/c/Users")
    hits.sort(reverse=True)
    return hits[0][1], hits[0][2], hits[0][3]


def db_path(account: str) -> Path:
    safe = account.replace("/", "_").replace("\\", "_")
    return DATA_ROOT / safe / "history.sqlite"


def meta_get(con, key, default=""):
    row = con.execute("SELECT v FROM export_meta WHERE k=?", (key,)).fetchone()
    return row[0] if row else default


def meta_set(con, key, value):
    con.execute(
        "INSERT INTO export_meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
        (key, value),
    )


def ensure_dest(path: Path, src: sqlite3.Connection) -> sqlite3.Connection:
    path.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(path.parent, 0o700)
    fresh = not path.exists()
    dest = sqlite3.connect(path)
    dest.execute("CREATE TABLE IF NOT EXISTS export_meta (k TEXT PRIMARY KEY, v TEXT)")
    if fresh or dest.execute("SELECT name FROM sqlite_master WHERE name='RecordTab'").fetchone() is None:
        for table in ("RecordTab", "UserConfigTab"):
            row = src.execute(
                "SELECT sql FROM sqlite_master WHERE type='table' AND name=?", (table,)
            ).fetchone()
            if row and row[0]:
                dest.execute(row[0])
    dest.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS ux_record_server ON RecordTab(SERVERMESSAGEID)"
    )
    os.chmod(path, 0o600)
    return dest


def merge(src_path: Path, dest_path: Path, account: str, full: bool) -> int:
    src = sqlite3.connect(src_path)
    dest = ensure_dest(dest_path, src)
    before = dest.execute("SELECT count(*) FROM RecordTab").fetchone()[0]
    if full:
        dest.execute("DELETE FROM RecordTab")
    cols = [r[1] for r in src.execute("PRAGMA table_info(RecordTab)") if r[1] != "RECORD_ID"]
    colsql = ",".join(cols)
    dest.execute("ATTACH DATABASE ? AS src", (str(src_path),))
    dest.execute(
        "INSERT INTO RecordTab (" + colsql + ") SELECT " + colsql
        + " FROM src.RecordTab WHERE SERVERMESSAGEID NOT IN (SELECT SERVERMESSAGEID FROM RecordTab)"
    )
    if dest.execute("SELECT name FROM sqlite_master WHERE name='UserConfigTab'").fetchone():
        dest.execute("DELETE FROM UserConfigTab")
        dest.execute("INSERT INTO UserConfigTab(KEY,VALUE) SELECT KEY,VALUE FROM src.UserConfigTab")
    added = dest.execute("SELECT count(*) FROM RecordTab").fetchone()[0] - (0 if full else before)
    if full:
        added = dest.execute("SELECT count(*) FROM RecordTab").fetchone()[0]
    stamp = dest.execute("SELECT max(CAST(UTCSTAMP AS INTEGER)) FROM RecordTab").fetchone()[0] or 0
    meta_set(dest, "account", account)
    meta_set(dest, "last_utcstamp", str(stamp))
    meta_set(dest, "last_sync", str(int(time.time())))
    dest.commit()
    dest.execute("DETACH DATABASE src")
    dest.close()
    src.close()
    os.chmod(dest_path, 0o600)
    return added


def export_once(account: str, root: Path, min_stamp: str) -> Path:
    if not EXPORT_DLL.is_file() or not WXSQLITE.is_file():
        raise SystemExit("WeLink install not found at " + str(WELINK_DIR))
    out = WORK / "out"
    if out.exists():
        shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True)
    # Native join is welinkDesktopPath + "appdata/IM/" + account, with no slash
    # inserted before "appdata". The root must already end in a slash.
    desktop = win(root)
    if not desktop.endswith("\\"):
        desktop += "\\"
    payload = {
        "exportType": 2,
        "account": account,
        "operationType": 2,
        "welinkDesktopPath": desktop,
        "exportPath": win(out),
        "conversationId": "",
        "minTimestamp": min_stamp,
        "maxTimestamp": "",
        "isEnglish": 0,
        "emojiData": [],
    }
    spec = WORK / "export.json"
    spec.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    host = compile_host("ExportHost")
    code, text = run(
        [host, win(WELINK_DIR), win(EXPORT_DLL), win(spec), win(WORK / "export.log"), "120"],
        WORK,
        timeout=150,
    )
    baks = list(out.glob("*.bak"))
    if code != 0 or not baks:
        raise SystemExit("export failed code=" + str(code) + "\n" + text[-2000:])
    bak = max(baks, key=lambda p: p.stat().st_mtime)
    unpack = WORK / "unpack"
    if unpack.exists():
        shutil.rmtree(unpack, ignore_errors=True)
    unpack.mkdir()
    with zipfile.ZipFile(bak) as zf:
        zf.extractall(unpack)
    history = next(unpack.rglob("history.db"))
    keyfile = next(unpack.rglob("config_private.db"))
    plain = WORK / "plain.db"
    if plain.exists():
        plain.unlink()
    copy_bytes(history, plain)
    rekey = compile_host("RekeyHost")
    code, text = run(
        [rekey, win(WELINK_DIR), win(WXSQLITE), win(plain), win(keyfile)],
        WORK,
        timeout=60,
    )
    if code != 0:
        raise SystemExit("rekey failed\n" + text[-2000:])
    head = plain.read_bytes()[:16]
    if not head.startswith(b"SQLite format 3\x00"):
        raise SystemExit("rekey left a non-sqlite file")
    return plain


def cmd_sync(args):
    account, root, _history = find_account(args.account)
    dest = db_path(account)
    min_stamp = ""
    full = args.full or not dest.exists()
    if not full:
        con = sqlite3.connect(dest)
        con.execute("CREATE TABLE IF NOT EXISTS export_meta (k TEXT PRIMARY KEY, v TEXT)")
        min_stamp = meta_get(con, "last_utcstamp", "")
        con.close()
    try:
        plain = export_once(account, root, min_stamp)
        added = merge(plain, dest, account, full)
    finally:
        cleanup_work()
    con = sqlite3.connect(dest)
    total = con.execute("SELECT count(*) FROM RecordTab").fetchone()[0]
    conv = con.execute("SELECT count(DISTINCT CONVERSATION_ID) FROM RecordTab").fetchone()[0]
    stamp = meta_get(con, "last_utcstamp", "")
    con.close()
    print("account " + account)
    print("db " + str(dest))
    print("messages " + str(total))
    print("added " + str(added))
    print("conversations " + str(conv))
    print("last_utcstamp " + stamp)
    print("mode " + ("full" if full else "incremental"))


def cleanup_work():
    for rel in ("out", "unpack", "plain.db", "export.json", "export.log"):
        path = WORK / rel
        if path.is_dir():
            shutil.rmtree(path, ignore_errors=True)
        elif path.exists():
            path.unlink()


def cmd_status(_args):
    account, _root, _history = find_account(_args.account)
    dest = db_path(account)
    if not dest.exists():
        print("no plaintext db yet; run sync")
        return 1
    con = sqlite3.connect("file:" + str(dest) + "?mode=ro", uri=True)
    total = con.execute("SELECT count(*) FROM RecordTab").fetchone()[0]
    conv = con.execute("SELECT count(DISTINCT CONVERSATION_ID) FROM RecordTab").fetchone()[0]
    stamp = ""
    if con.execute("SELECT name FROM sqlite_master WHERE name='export_meta'").fetchone():
        stamp = meta_get(con, "last_utcstamp", "")
    print("account " + account)
    print("db " + str(dest))
    print("messages " + str(total))
    print("conversations " + str(conv))
    print("last_utcstamp " + stamp)
    con.close()
    return 0


def snippet(show, content):
    text = (show or "").strip()
    if not text:
        text = (content or "").strip()
    text = " ".join(text.split())
    if len(text) > 180:
        text = text[:180] + "..."
    return text


def cmd_query(args):
    account, _root, _history = find_account(args.account)
    dest = db_path(account)
    if not dest.exists():
        raise SystemExit("no plaintext db; run sync first")
    con = sqlite3.connect("file:" + str(dest) + "?mode=ro", uri=True)
    if args.sql:
        word = args.sql.lstrip().split(None, 1)[0].lower()
        if word not in ("select", "with", "explain"):
            raise SystemExit("query only runs SELECT")
        cur = con.execute(args.sql)
        cols = [d[0] for d in cur.description or []]
        print("\t".join(cols))
        shown = 0
        for row in cur:
            print("\t".join("" if v is None else str(v) for v in row))
            shown += 1
            if shown >= args.limit:
                break
        return 0
    like = "%" + args.text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
    rows = con.execute(
        """
        SELECT UTCSTAMP, PEERNAME, GROUPNAME, SHOWTEXT, CONTENT
        FROM RecordTab
        WHERE ifnull(SHOWTEXT,'') LIKE ? ESCAPE '\\'
           OR ifnull(CONTENT,'') LIKE ? ESCAPE '\\'
           OR ifnull(PEERNAME,'') LIKE ? ESCAPE '\\'
           OR ifnull(GROUPNAME,'') LIKE ? ESCAPE '\\'
        ORDER BY CAST(UTCSTAMP AS INTEGER) DESC
        LIMIT ?
        """,
        (like, like, like, like, args.limit),
    ).fetchall()
    for stamp, peer, group, show, content in rows:
        who = group or peer or ""
        print(str(stamp) + "\t" + who + "\t" + snippet(show, content))
    print("rows " + str(len(rows)))
    return 0


def main(argv):
    parser = argparse.ArgumentParser(description="Export and query local WeLink chats")
    parser.add_argument("--account", default=None)
    sub = parser.add_subparsers(dest="cmd", required=True)
    sync = sub.add_parser("sync")
    sync.add_argument("--full", action="store_true")
    sync.set_defaults(func=cmd_sync)
    status = sub.add_parser("status")
    status.set_defaults(func=cmd_status)
    query = sub.add_parser("query")
    query.add_argument("--text", default="")
    query.add_argument("--sql", default="")
    query.add_argument("--limit", type=int, default=30)
    query.set_defaults(func=cmd_query)
    args = parser.parse_args(argv)
    if args.cmd == "query" and not args.text and not args.sql:
        raise SystemExit("query needs --text or --sql")
    return args.func(args) or 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
