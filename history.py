"""Private, bounded conversation storage (one authenticated owner per origin)."""
from contextlib import closing, contextmanager
from pathlib import Path
import json
import sqlite3
import time
import uuid


class HistoryError(Exception):
    def __init__(self, code):
        self.code = code


class History:
    def __init__(self, directory):
        path = Path(directory)
        if not path.is_absolute() or not path.is_dir() or path.stat().st_mode & 0o077:
            raise ValueError("History requires a private absolute state directory")
        self.path = path / "history.sqlite3"
        with self.open() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS chats (
                id TEXT PRIMARY KEY, mode TEXT NOT NULL CHECK(mode IN ('local', 'openai')),
                title TEXT NOT NULL, updated INTEGER NOT NULL, messages TEXT NOT NULL
            )""")

    @contextmanager
    def open(self):
        with closing(sqlite3.connect(self.path, timeout=2)) as db, db:
            db.row_factory = sqlite3.Row
            yield db

    @staticmethod
    def get(db, chat_id):
        row = db.execute("SELECT * FROM chats WHERE id = ?", (chat_id,)).fetchone()
        if row is None:
            raise HistoryError("missing")
        return row

    def list(self, mode):
        with self.open() as db:
            return [dict(row) for row in db.execute(
                "SELECT id,title,updated FROM chats WHERE mode = ? ORDER BY updated DESC,id", (mode,))]

    def read(self, chat_id, mode):
        with self.open() as db:
            entry = dict(self.get(db, chat_id))
            if entry["mode"] != mode:
                raise HistoryError("missing")
            entry["messages"] = json.loads(entry["messages"])
            return entry

    def check_space(self):
        with self.open() as db:
            if db.execute("SELECT count(*) FROM chats").fetchone()[0] >= 200:
                raise HistoryError("capacity")

    def append(self, chat_id, mode, old, content, answer):
        messages = old + [{"role": "user", "content": content}, {"role": "assistant", "content": answer}]
        data = json.dumps(messages, ensure_ascii=False)
        now = time.time_ns() // 1_000_000
        with self.open() as db:
            if chat_id is None:
                db.execute("BEGIN IMMEDIATE")
                if db.execute("SELECT count(*) FROM chats").fetchone()[0] >= 200:
                    raise HistoryError("capacity")
                chat_id = uuid.uuid4().hex
                title = " ".join(content.split())[:80]
                db.execute("INSERT INTO chats VALUES (?,?,?,?,?)", (chat_id, mode, title, now, data))
            else:
                updated = db.execute("UPDATE chats SET updated=?,messages=? WHERE id=? AND mode=? AND messages=?",
                                     (now, data, chat_id, mode, json.dumps(old, ensure_ascii=False)))
                if updated.rowcount != 1:
                    raise HistoryError("changed")
        return chat_id

    def edit(self, chat_id, mode, operation, title=None):
        with self.open() as db:
            if operation == "delete":
                updated = db.execute("DELETE FROM chats WHERE id=? AND mode=?", (chat_id, mode))
            else:
                updated = db.execute("UPDATE chats SET title=? WHERE id=? AND mode=?", (title, chat_id, mode))
            if updated.rowcount != 1:
                raise HistoryError("missing")
