"""Private Osher AI web application."""
from __future__ import annotations

import hmac
import json
import os
import re
import sqlite3
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from ipaddress import ip_address, ip_network
from pathlib import Path
from urllib.parse import urlsplit

from history import History, HistoryError
from server_metrics import snapshot as host_snapshot
from model_manager import CATALOG, ModelManager, ModelActionError

CLOUD_DEFAULT = "gpt-5.4-mini"
CLOUD_CHOICES = {CLOUD_DEFAULT:"GPT-5.4 mini", "gpt-5-mini":"GPT-5 mini", "gpt-5-nano":"GPT-5 nano"}
LOCAL_MODELS = ("qwen3:1.7b", "qwen3:4b-instruct-2507-q4_K_M", "dicta-il/DictaLM-3.0-1.7B-Thinking:q4_k_m")

STATIC = Path(__file__).resolve().parent / "static"
ASSETS = {"": ("index.html", "text/html; charset=utf-8"),
          "app.css": ("app.css", "text/css; charset=utf-8"),
          "app.js": ("app.js", "text/javascript; charset=utf-8")}
MAX_BODY = 16_384
MAX_TEXT = 3500
MAX_RESULT = 512_000
BUSY = threading.BoundedSemaphore(1)
PRIVATE_NETS = tuple(map(ip_network, ("127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "::1/128", "fc00::/7")))


class Failure(Exception):
    def __init__(self, status, code):
        self.status, self.code = status, code


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())


def config():
    demo = os.getenv("OSHER_DEMO") == "1"
    raw_origin = os.getenv("OSHER_ORIGIN", "http://127.0.0.1:8074" if demo else "")
    origin = urlsplit(raw_origin)
    if not origin.netloc or origin.path or origin.query or origin.fragment or origin.username:
        raise ValueError("OSHER_ORIGIN must be an origin")
    if origin.scheme != "https" and not (demo and origin.hostname == "127.0.0.1"):
        raise ValueError("Production requires an HTTPS origin")
    base = os.getenv("OSHER_BASE", "/ai/")
    if not re.fullmatch(r"/(?:[a-z0-9-]+/)*", base):
        raise ValueError("Invalid OSHER_BASE")
    endpoint = urlsplit(os.getenv("OSHER_OLLAMA_URL", "http://127.0.0.1:11434"))
    if not endpoint.hostname or endpoint.scheme != "http" or endpoint.username or endpoint.path or endpoint.query or endpoint.fragment:
        raise ValueError("OSHER_OLLAMA_URL must be a private HTTP origin")
    try:
        host = ip_address(endpoint.hostname)
    except ValueError:
        raise ValueError("OSHER_OLLAMA_URL requires a loopback or private IP") from None
    if not any(host in ip_address_range for ip_address_range in PRIVATE_NETS):
        raise ValueError("OSHER_OLLAMA_URL requires a loopback or private IP")
    local_setting = os.getenv("OSHER_ENABLE_LOCAL", "0")
    if local_setting not in ("0", "1"):
        raise ValueError("OSHER_ENABLE_LOCAL must be 0 or 1")
    model = os.getenv("OSHER_LOCAL_MODEL", LOCAL_MODELS[0])
    if model not in LOCAL_MODELS:
        raise ValueError("OSHER_LOCAL_MODEL is not allowlisted")
    return {
        "local_model": model,
        "local_enabled": local_setting == "1",
        "state": "" if demo else os.getenv("STATE_DIRECTORY", ""),
        "demo": demo, "base": base, "origin": raw_origin,
        "team": os.getenv("OSHER_CF_TEAM", ""),
        "aud": os.getenv("OSHER_CF_AUD", ""),
        "owner": os.getenv("OSHER_OWNER_EMAIL", "").strip().lower(),
        "ollama": endpoint.geturl(),
        "key": os.getenv("OSHER_OPENAI_KEY_FILE") or
               (str(Path(os.environ["CREDENTIALS_DIRECTORY"]) / "openai") if "CREDENTIALS_DIRECTORY" in os.environ else ""),
    }


def make_authorizer(cfg):
    if cfg["demo"]:
        return lambda assertion: True
    if not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", cfg["team"]) or not cfg["aud"] or not cfg["owner"]:
        raise ValueError("Production requires Access team, audience and owner email")
    import jwt
    issuer = f'https://{cfg["team"]}.cloudflareaccess.com'
    jwks = jwt.PyJWKClient(issuer + "/cdn-cgi/access/certs", timeout=4, lifespan=300)

    def allowed(token):
        if not token or len(token) > 8192:
            return False
        try:
            signing_key = jwks.get_signing_key_from_jwt(token)
            claims = jwt.decode(token, signing_key.key, algorithms=["RS256"],
                                issuer=issuer, audience=cfg["aud"],
                                options={"require": ["exp", "iat", "iss", "aud", "sub"]})
            email = claims.get("email", "")
            return isinstance(email, str) and hmac.compare_digest(email.lower().encode(), cfg["owner"].encode())
        except (jwt.PyJWTError, OSError, ValueError, TypeError):
            return False
    return allowed


def parse_prompt(body):
    try:
        value = json.loads(body.decode("utf-8"))
    except (ValueError, UnicodeError):
        raise Failure(400, "request")
    if type(value) is not dict or set(value) != {"mode", "messages"}:
        raise Failure(400, "request")
    mode, messages = value["mode"], value["messages"]
    if mode not in ("local", "openai") or type(messages) is not list or len(messages) not in (1, 3, 5):
        raise Failure(400, "request")
    size = 0
    for ix, msg in enumerate(messages):
        if type(msg) is not dict or set(msg) != {"role", "content"} or msg["role"] != ("user" if ix % 2 == 0 else "assistant"):
            raise Failure(400, "request")
        content = msg["content"]
        if type(content) is not str or not content.strip() or len(content) > MAX_TEXT:
            raise Failure(400, "request")
        try:
            size += len(content.encode())
        except UnicodeError:
            raise Failure(400, "request")
    if size > MAX_TEXT:
        raise Failure(413, "size")
    return mode, messages


def post(url, data, headers=None, timeout=55):
    req = urllib.request.Request(url, json.dumps(data).encode(),
                                 {"Content-Type": "application/json", **(headers or {})}, method="POST")
    try:
        with HTTP.open(req, timeout=timeout) as response:
            return json.loads(response.read(MAX_RESULT + 1))
    except urllib.error.HTTPError as exc:
        if exc.code == 429:
            raise Failure(429, "limit")
        raise Failure(502, "provider")
    except (OSError, ValueError):
        raise Failure(502, "provider")


def openai_key(cfg):
    try:
        key = Path(cfg["key"]).read_text(encoding="ascii").strip() if cfg["key"] else ""
    except (OSError, UnicodeError):
        key = ""
    if not re.fullmatch(r"sk-[A-Za-z0-9_-]{20,}", key):
        raise Failure(503, "key")
    return key


def openai_request(messages, *, streaming=False, model=CLOUD_DEFAULT):
    payload = {"model": model, "input": messages, "store": False, "max_output_tokens": 256}
    if streaming:
        payload["stream"] = True
    return payload


def stream_openai(cfg, messages, on_delta):
    key = openai_key(cfg)
    req = urllib.request.Request(
        "https://api.openai.com/v1/responses",
        json.dumps(openai_request(messages, streaming=True, model=cfg.get("cloud_model", CLOUD_DEFAULT))).encode(),
        {"Content-Type":"application/json","Accept":"text/event-stream","Authorization":"Bearer " + key},
        method="POST",
    )
    started = time.monotonic()
    limit, count, raw_count = 8000, 0, 0
    pieces, data = [], []
    try:
        with HTTP.open(req, timeout=40) as response:
            if response.headers.get_content_type() != "text/event-stream":
                raise Failure(502, "provider")
            while True:
                raw = response.readline(65537)
                raw_count += len(raw)
                if not raw or len(raw) > 65536 or raw_count > MAX_RESULT or time.monotonic() - started > 58:
                    break
                line = raw.rstrip(b"\r\n")
                if line.startswith(b"data:"):
                    data.append(line[5:].lstrip())
                    continue
                if line or not data:
                    continue
                packet = b"\n".join(data)
                data.clear()
                if packet == b"[DONE]":
                    break
                item = json.loads(packet)
                if not isinstance(item, dict):
                    raise Failure(502, "provider")
                kind = item.get("type")
                if kind in ("response.output_text.delta","response.refusal.delta"):
                    delta = item.get("delta")
                    if not isinstance(delta, str):
                        raise Failure(502, "provider")
                    delta = delta[:limit-count]
                    if delta:
                        pieces.append(delta)
                        count += len(delta)
                        on_delta(delta)
                elif kind in ("response.completed","response.incomplete"):
                    if kind == "response.incomplete":
                        detail = (item.get("response") or {}).get("incomplete_details") or {}
                        if detail.get("reason") != "max_output_tokens":
                            raise Failure(502, "provider")
                    text = "".join(pieces)
                    if text.strip():
                        return text
                    break
                elif kind in ("response.failed","error"):
                    break
    except urllib.error.HTTPError as exc:
        if exc.code == 429:
            raise Failure(429, "limit") from None
        raise Failure(502, "provider") from None
    except (BrokenPipeError, ConnectionResetError):
        raise
    except (OSError, ValueError, AttributeError, TypeError):
        raise Failure(502, "provider") from None
    raise Failure(502, "provider")


def answer(cfg, mode, messages):
    if cfg["demo"]:
        return ("Preview reply only. No model was contacted."
                if mode == "local" else "OpenAI preview only. No cloud request was sent and there was no charge.")
    if mode == "local":
        response = post(cfg["ollama"] + "/api/chat", {
            "model": cfg.get("local_model", LOCAL_MODELS[0]), "messages": messages, "stream": False,
            "think": False, "keep_alive": 0, "options": {"num_ctx": 1024, "num_predict": 192},
        }, timeout=60)
        result = response.get("message", {}).get("content", "")
    else:
        key = openai_key(cfg)
        response = post("https://api.openai.com/v1/responses", openai_request(messages, model=cfg.get("cloud_model", CLOUD_DEFAULT)),
                        {"Authorization": "Bearer " + key}, timeout=40)
        result = "\n".join(part.get("text", "") for item in response.get("output", [])
                           for part in item.get("content", []) if part.get("type") == "output_text")
    if not isinstance(result, str) or not result.strip():
        raise Failure(502, "provider")
    return result[:8000]


class BoundedServer(ThreadingHTTPServer):
    request_queue_size = 24
    slots = threading.BoundedSemaphore(12)

    def process_request(self, request, address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, address)
        except BaseException:
            self.slots.release()
            raise

    def process_request_thread(self, request, address):
        try:
            super().process_request_thread(request, address)
        finally:
            self.slots.release()


def handler(cfg, allowed, provider=answer, streaming_provider=stream_openai):
    history = History(cfg["state"]) if cfg.get("state") else None
    local_enabled = cfg.get("local_enabled", False)
    state = Path(cfg["state"]) if history and not cfg["demo"] else None
    pause_file = state / "provider.paused" if state is not None else None
    model_manager = ModelManager(cfg["ollama"], state, cfg.get("local_model", LOCAL_MODELS[0]), HTTP) if state else None
    gate = threading.Lock()
    started = time.monotonic()
    cloud_lock = threading.Lock()
    cloud_cache = None

    def cloud_catalog():
        nonlocal cloud_cache
        with cloud_lock:
            if cloud_cache is not None and time.monotonic() < cloud_cache[0]:
                return cloud_cache[1]
            tags = {CLOUD_DEFAULT}
            if not cfg["demo"]:
                try:
                    req = urllib.request.Request("https://api.openai.com/v1/models",
                        headers={"Authorization": "Bearer " + openai_key(cfg)}, method="GET")
                    with HTTP.open(req, timeout=5) as response:
                        raw = response.read(MAX_RESULT + 1)
                    if len(raw) <= MAX_RESULT:
                        inventory = json.loads(raw).get("data")
                        if isinstance(inventory,list):
                            tags |= {m["id"] for m in inventory if isinstance(m,dict)
                                     and isinstance(m.get("id"),str) and m["id"] in CLOUD_CHOICES}
                except (Failure, OSError, ValueError, TypeError, AttributeError):
                    pass
            cloud_cache = (time.monotonic()+180, tags)
            return tags

    def chat_choices(payload):
        if payload:
            raise Failure(400, "request")
        installed = []
        if model_manager is not None and local_enabled:
            installed = [{"id": m["tag"], "label": m["title"]}
                         for m in model_manager.status()["catalog"] if m["installed"] is True]
        return {"cloud":[{"id":k,"label":v} for k,v in CLOUD_CHOICES.items() if k in cloud_catalog()],
                "local":installed, "default":CLOUD_DEFAULT}

    def config_for_model(request, mode):
        selected = request.get("model")
        if "model" not in request:
            return cfg
        if not isinstance(selected,str) or not selected or len(selected)>160:
            raise Failure(400,"model_choice")
        if mode == "openai" and selected in CLOUD_CHOICES and selected in cloud_catalog():
            return {**cfg,"cloud_model":selected}
        if mode == "local" and selected in CATALOG:
            return {**cfg,"local_model":selected}
        raise Failure(400,"model_choice")

    def is_paused():
        if pause_file is None:
            return False
        try:
            pause_file.lstat()
        except FileNotFoundError:
            return False
        except OSError:
            raise Failure(503, "server_unavailable") from None
        return True

    def admit():
        with gate:
            if is_paused():
                raise Failure(503, "paused")
            if not BUSY.acquire(blocking=False):
                raise Failure(429, "busy")

    def server_action(route, request):
        if state is None or pause_file is None:
            raise Failure(404, "path")
        with gate:
            try:
                if route == "server/admission":
                    if set(request) != {"paused"} or type(request["paused"]) is not bool:
                        raise Failure(400, "request")
                    if request["paused"]:
                        try:
                            fd = os.open(pause_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                        except FileExistsError:
                            pass
                        else:
                            os.close(fd)
                    else:
                        pause_file.unlink(missing_ok=True)
                elif request:
                    raise Failure(400, "request")
                fs = os.statvfs(state)
                paused = is_paused()
            except OSError:
                raise Failure(503, "server_unavailable") from None
            idle = BUSY.acquire(blocking=False)
            if idle:
                BUSY.release()
            return {"paused": paused, "active_request": not idle,
                    "uptime_seconds": int(time.monotonic() - started),
                    "state_free_mib": fs.f_bavail * fs.f_frsize // (1024 * 1024),
                    **host_snapshot()}

    def require_mode(mode):
        if mode == "local" and not local_enabled:
            raise Failure(404, "mode_disabled")

    def saved(path, request, on_delta=None):
        if not history:
            raise Failure(503, "history")
        mode = request.get("mode")
        if mode not in ("local", "openai"):
            raise Failure(400, "request")
        require_mode(mode)
        chat_id = request.get("id")
        if path == "chats/list" and set(request) == {"mode"}:
            return {"chats": history.list(mode)}
        if path in ("chats/send", "chats/stream") and set(request) in ({"id","mode","message"},{"id","mode","message","model"}):
            if path == "chats/stream" and (on_delta is None or mode != "openai" or cfg["demo"]):
                raise Failure(404, "path")
            if chat_id is not None and (not isinstance(chat_id, str) or not re.fullmatch(r"[a-f0-9]{32}", chat_id)):
                raise Failure(400, "request")
            content = request["message"]
            pending = {"role": "user", "content": content}
            parse_prompt(json.dumps({"mode": mode, "messages": [pending]}).encode())
            cfg_for_request = config_for_model(request, mode)
            admit()
            try:
                old = history.read(chat_id, mode)["messages"] if chat_id else []
                if len(old) >= 200:
                    raise HistoryError("capacity")
                if chat_id is None:
                    history.check_space()
                batch = [pending]
                for count in (4, 2):
                    candidate = old[-count:] + [pending]
                    if sum(len(msg["content"].encode()) for msg in candidate) <= MAX_TEXT:
                        batch = candidate
                        break
                result = streaming_provider(cfg_for_request, batch, on_delta) if on_delta else provider(cfg_for_request, mode, batch)
                return {"id": history.append(chat_id, mode, old, content, result), "answer": result}
            finally:
                BUSY.release()
        if not isinstance(chat_id, str) or not re.fullmatch(r"[a-f0-9]{32}", chat_id):
            raise Failure(400, "request")
        if path == "chats/read" and set(request) == {"id", "mode"}:
            return history.read(chat_id, mode)
        if path == "chats/delete" and set(request) == {"id", "mode"}:
            history.edit(chat_id, mode, "delete")
            return {}
        if path == "chats/rename" and set(request) == {"id", "mode", "title"}:
            title = request["title"]
            if not isinstance(title, str) or not 0 < len(title.strip()) <= 80 or len(title.encode()) > 320:
                raise Failure(400, "request")
            history.edit(chat_id, mode, "rename", title.strip())
            return {}
        raise Failure(400, "request")

    class Handler(BaseHTTPRequestHandler):
        # No URI, prompt, auth header, response or secret is written to logs.
        def log_message(self, *_):
            return

        def setup(self):
            super().setup()
            self.connection.settimeout(12)

        def emit(self, status, data, content_type):
            body = data if isinstance(data, bytes) else json.dumps(data, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
            self.end_headers()
            self.wfile.write(body)

        def emit_stream(self, request):
            opened = False
            def write(event):
                nonlocal opened
                if not opened:
                    self.send_response(200)
                    self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
                    self.send_header("Cache-Control", "no-store, no-transform")
                    self.send_header("X-Content-Type-Options", "nosniff")
                    self.send_header("X-Accel-Buffering", "no")
                    self.send_header("Connection", "close")
                    self.end_headers()
                    self.close_connection = True
                    opened = True
                self.wfile.write(json.dumps(event, ensure_ascii=True).encode("ascii") + b"\n")
                self.wfile.flush()
            try:
                final = saved("chats/stream", request, lambda delta: write({"delta":delta}))
                write({"done":final})
            except (BrokenPipeError, ConnectionResetError, TimeoutError):
                self.close_connection = True
            except (Failure, HistoryError, sqlite3.Error, OSError, ValueError) as exc:
                if isinstance(exc, Failure):
                    status, code = exc.status, exc.code
                elif isinstance(exc, HistoryError):
                    status, code = (404 if exc.code == "missing" else 409), exc.code
                else:
                    status, code = 503, "history"
                if opened:
                    try:
                        write({"error":code})
                    except (BrokenPipeError, ConnectionResetError, TimeoutError):
                        self.close_connection = True
                else:
                    self.error(status, code)

        def error(self, status, code):
            self.emit(status, {"error": code}, "application/json; charset=utf-8")

        def authorize(self):
            return allowed(self.headers.get("Cf-Access-Jwt-Assertion", ""))

        def do_GET(self):
            if not self.authorize():
                return self.error(403, "access")
            path = self.path
            if path == cfg["base"] + "status":
                return self.emit(200, {"demo": cfg["demo"], "history": bool(history), "server_controls": state is not None,
                                       "cloud_stream": state is not None, "model_library": model_manager is not None,
                                       "local_enabled": local_enabled,
                                       "local_model": cfg.get("local_model", LOCAL_MODELS[0]) if local_enabled else None}, "application/json; charset=utf-8")
            if not path.startswith(cfg["base"]) or path[len(cfg["base"]):] not in ASSETS:
                return self.error(404, "path")
            name, kind = ASSETS[path[len(cfg["base"]):]]
            self.emit(200, (STATIC / name).read_bytes(), kind)

        def do_POST(self):
            if not self.authorize():
                return self.error(403, "access")
            route = self.path.removeprefix(cfg["base"]) if self.path.startswith(cfg["base"]) else ""
            if route not in ("chat", "chats/list", "chats/read", "chats/rename", "chats/delete", "chats/send", "chats/stream", "server/status", "server/admission",
                             "models/status", "models/plan", "models/approve", "models/choices"):
                return self.error(404, "path")
            if self.headers.get_all("Origin") != [cfg["origin"]]:
                return self.error(403, "origin")
            if self.headers.get("Content-Type", "").split(";")[0].strip().lower() != "application/json" or self.headers.get("Transfer-Encoding"):
                return self.error(415, "request")
            lengths = self.headers.get_all("Content-Length", [])
            if len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,6}", lengths[0]):
                return self.error(400, "request")
            length = int(lengths[0])
            if not 0 < length <= MAX_BODY:
                return self.error(413, "size")
            try:
                body = self.rfile.read(length)
                if route != "chat":
                    try:
                        request = json.loads(body.decode())
                        if not isinstance(request, dict):
                            raise ValueError()
                    except (ValueError, UnicodeError):
                        raise Failure(400, "request")
                    if route == "chats/stream":
                        return self.emit_stream(request)
                    if route == "models/choices":
                        return self.emit(200, chat_choices(request), "application/json; charset=utf-8")
                    if route.startswith("models/"):
                        if model_manager is None:
                            raise Failure(404, "path")
                        if route == "models/status":
                            if request:
                                raise Failure(400, "request")
                            output = model_manager.status()
                        elif route == "models/plan":
                            output = model_manager.create_plan(request)
                        else:
                            output = model_manager.approve(request)
                        return self.emit(200, output, "application/json; charset=utf-8")
                    action = server_action if route.startswith("server/") else saved
                    return self.emit(200, action(route, request), "application/json; charset=utf-8")
                if history:
                    raise Failure(400, "request")
                mode, messages = parse_prompt(body)
                require_mode(mode)
                admit()
                try:
                    result = provider(cfg, mode, messages)
                finally:
                    BUSY.release()
                self.emit(200, {"answer": result}, "application/json; charset=utf-8")
            except (Failure, ModelActionError) as exc:
                self.error(exc.status, exc.code)
            except HistoryError as exc:
                self.error(404 if exc.code == "missing" else 409, exc.code)
            except sqlite3.Error:
                self.error(503, "history")
            except UnicodeError:
                self.error(400, "request")
            except TimeoutError:
                self.error(408, "request")
            except (ValueError, TypeError, AttributeError):
                self.error(502, "provider")

    return Handler


if __name__ == "__main__":
    try:
        cfg = config()
        if not cfg["demo"] and not cfg["state"]:
            raise ValueError("Production needs private state")
        authorize = make_authorizer(cfg)
        port = int(os.getenv("OSHER_PORT", "8074"))
        BoundedServer(("127.0.0.1", port), handler(cfg, authorize)).serve_forever()
    except (ValueError, OSError, ImportError, sqlite3.Error):
        sys.exit("Osher AI startup failed; check the service configuration and private state directory.")
