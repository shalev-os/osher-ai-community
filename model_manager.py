"""Explicitly approved, limited Ollama model operations over the private API."""
import json
import os
import re
import secrets
import threading
import time
import urllib.request

CATALOG = {
    "qwen3:1.7b": ("Qwen3 1.7B", 1500, "Small general-purpose model"),
    "qwen3:4b-instruct-2507-q4_K_M": ("Qwen3 4B Instruct", 2600, "Larger text model; may be slow on this host"),
    "dicta-il/DictaLM-3.0-1.7B-Thinking:q4_k_m": ("DictaLM 3.0 1.7B", 1200, "Hebrew and English; test before using"),
    "qwen3.5:2b": ("Qwen3.5 2B", 3300, "Multilingual; runtime may need extra memory"),
}
MAX_RESPONSE = 128 * 1024
NAME = re.compile(r"[A-Za-z0-9_.:/-]{1,160}", re.ASCII)


class ModelActionError(Exception):
    def __init__(self, status, code):
        self.status = status
        self.code = code


class ModelManager:
    def __init__(self, endpoint, state, protected, opener):
        self.endpoint = endpoint  # Validated private origin by application configuration.
        self.state = state
        self.protected = {protected.casefold(), "qwen3:1.7b"}
        self.opener = opener
        self.lock = threading.Lock()
        self.plan = None
        self.job = None

    def _request(self, method, path, body=None, *, timeout=5):
        assert (method, path) in {("GET", "/api/tags"), ("GET", "/api/ps"),
                                  ("POST", "/api/pull"), ("DELETE", "/api/delete")}
        req = urllib.request.Request(self.endpoint + path,
                                     None if body is None else json.dumps(body).encode("ascii"),
                                     {"Content-Type": "application/json"}, method=method)
        return self.opener.open(req, timeout=timeout)

    def _inventory(self, path="/api/tags"):
        try:
            with self._request("GET", path) as resp:
                raw = resp.read(MAX_RESPONSE + 1)
            if len(raw) > MAX_RESPONSE:
                raise ValueError()
            models = json.loads(raw)["models"]
            if not isinstance(models, list) or len(models) > 250:
                raise ValueError()
            rows = {}
            for item in models:
                if not isinstance(item, dict):
                    continue
                name, size = item.get("name") or item.get("model"), item.get("size")
                if isinstance(name, str) and NAME.fullmatch(name):
                    rows[name.casefold()] = size if type(size) is int and 0 <= size < 10**14 else None
            return rows
        except (OSError, TypeError, ValueError, KeyError):
            raise ModelActionError(503, "model_unavailable") from None

    def _copy_job(self):
        return None if self.job is None else dict(self.job)

    def status(self):
        try:
            installed = self._inventory()
        except ModelActionError:
            installed = None
        with self.lock:
            job = self._copy_job()
        catalog = [
            {"tag": tag, "title": title, "estimated_mb": mb, "note": note,
             "installed": None if installed is None else tag.casefold() in installed,
             "size": None if installed is None else installed.get(tag.casefold()), "protected": tag.casefold() in self.protected}
            for tag, (title, mb, note) in CATALOG.items()
        ]
        others = [] if installed is None else [
            {"tag": tag, "size": size} for tag, size in sorted(installed.items()) if tag not in {name.casefold() for name in CATALOG}
        ]
        return {"available": installed is not None, "catalog": catalog, "others": others, "job": job}

    def _recheck(self, op, tag):
        if not isinstance(tag, str) or tag not in CATALOG or op not in ("install", "remove"):
            raise ModelActionError(400, "model_invalid")
        if op == "remove" and tag.casefold() in self.protected:
            raise ModelActionError(409, "model_protected")
        installed = self._inventory()
        if op == "install":
            if tag.casefold() in installed:
                raise ModelActionError(409, "model_installed")
            try:
                fs = os.statvfs(self.state)
                if fs.f_frsize * fs.f_bavail < (CATALOG[tag][1] + 1024) * 1_048_576:
                    raise ModelActionError(409, "model_storage")
            except OSError:
                raise ModelActionError(503, "model_unavailable") from None
        elif tag.casefold() not in installed:
            raise ModelActionError(404, "model_missing")
        elif tag.casefold() in self._inventory("/api/ps"):
            raise ModelActionError(409, "model_running")

    def create_plan(self, payload):
        if set(payload) != {"action", "tag"}:
            raise ModelActionError(400, "model_invalid")
        op, tag = payload["action"], payload["tag"]
        self._recheck(op, tag)
        with self.lock:
            if self.job and self.job["state"] == "running":
                raise ModelActionError(409, "model_busy")
            ticket = secrets.token_urlsafe(24)
            self.plan = (ticket, op, tag, time.monotonic() + 45)
        return {"token": ticket, "action": op, "tag": tag, "estimated_mb": CATALOG[tag][1]}

    def approve(self, payload):
        if set(payload) != {"token"} or not isinstance(payload["token"], str) or len(payload["token"]) > 64:
            raise ModelActionError(400, "model_invalid")
        with self.lock:
            if self.job and self.job["state"] == "running":
                raise ModelActionError(409, "model_busy")
            plan = self.plan
            if not plan or plan[3] < time.monotonic() or payload["token"] != plan[0]:
                raise ModelActionError(409, "model_plan_expired")
            self.plan = None
            _, op, tag, _ = plan
            self.job = {"action":op,"tag":tag,"state":"running","stage":"checking","error":None}
            task = threading.Thread(target=self._run, args=(op, tag), daemon=True)
            try:
                task.start()
            except RuntimeError:
                self.job = None
                raise ModelActionError(503, "model_unavailable") from None
            return {"job": self._copy_job()}

    def _set(self, **changes):
        with self.lock:
            self.job.update(changes)

    def _run(self, op, tag):
        try:
            self._recheck(op, tag)
            if op == "remove":
                self._set(stage="removing")
                with self._request("DELETE", "/api/delete", {"model":tag}):
                    pass
                if tag.casefold() in self._inventory():
                    raise ModelActionError(503, "model_operation_failed")
            else:
                self._set(stage="downloading")
                started = time.monotonic()
                with self._request("POST", "/api/pull", {"model":tag,"stream":True,"insecure":False}, timeout=35) as resp:
                    confirmed = False
                    while time.monotonic() - started < 360:
                        raw = resp.readline(8193)
                        if not raw or len(raw) > 8192:
                            break
                        frame = json.loads(raw)
                        if not isinstance(frame, dict) or "error" in frame:
                            break
                        stage = frame.get("status")
                        if stage == "success":
                            confirmed = True
                            break
                        if stage in ("verifying sha256 digest","writing manifest"):
                            self._set(stage="verifying", layer_percent=None)
                        else:
                            total, current = frame.get("total"), frame.get("completed")
                            if type(total) is int and type(current) is int and 0 <= current <= total < 10**14 and total:
                                self._set(stage="downloading", layer_percent=100*current//total)
                    if not confirmed:
                        raise ModelActionError(503, "model_operation_failed")
                if tag.casefold() not in self._inventory():
                    raise ModelActionError(503, "model_operation_failed")
            self._set(state="done",stage="complete",layer_percent=None)
        except ModelActionError as exc:
            self._set(state="failed",stage="failed",error=exc.code,layer_percent=None)
        except (OSError, TypeError, ValueError):
            self._set(state="failed",stage="failed",error="model_operation_failed",layer_percent=None)
