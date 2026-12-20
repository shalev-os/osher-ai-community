import http.client
import json
import tempfile
import threading
import unittest
from contextlib import contextmanager
from http.server import ThreadingHTTPServer
from unittest.mock import patch

import app

CFG = {"demo": False, "local_enabled": True, "base": "/ai/", "origin": "https://example.test",
       "ollama": "http://127.0.0.1:11434", "key": ""}


@contextmanager
def web(provider, cfg=CFG, streaming_provider=app.stream_openai):
    server = ThreadingHTTPServer(("127.0.0.1", 0),
                                 app.handler(cfg, lambda token: token == "good-test-assertion", provider, streaming_provider))
    worker = threading.Thread(target=server.serve_forever, daemon=True)
    worker.start()
    try:
        yield server.server_port
    finally:
        server.shutdown()
        server.server_close()
        worker.join()


def call(port, method, url, body=None, *, token="good-test-assertion", origin=CFG["origin"]):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
    headers = {"Cf-Access-Jwt-Assertion": token, "Origin": origin, "Content-Type": "application/json"}
    try:
        conn.request(method, url, body=body, headers=headers)
        r = conn.getresponse()
        return r.status, r.read(), dict(r.getheaders())
    finally:
        conn.close()


class AppTest(unittest.TestCase):
    def test_saved_history_is_private_persistent_and_mode_bound(self):
        seen = []
        def fake(cfg, mode, messages):
            seen.append((mode, messages))
            return "שלום"
        def post_history(port, route, payload, **headers):
            status, data, reply_headers = call(port, "POST", "/ai/" + route, json.dumps(payload), **headers)
            self.assertEqual(reply_headers["Cache-Control"], "no-store")
            return status, json.loads(data)
        with tempfile.TemporaryDirectory() as directory:
            cfg = {**CFG, "state": directory}
            with web(fake, cfg) as port:
                create = {"mode": "local", "id": None, "message": "Private local prompt"}
                self.assertEqual(post_history(port, "chats/send", create, token="wrong")[0], 403)
                self.assertEqual(post_history(port, "chats/list", {"mode": "local"}, origin="https://evil.test")[0], 403)
                self.assertFalse(seen)
                status, response = post_history(port, "chats/send", create)
                self.assertEqual(status, 200)
                chat_id = response["id"]
                for route, params in (("read", {}), ("rename", {"title": "Cannot rename"}),
                                      ("delete", {}), ("send", {"message": "Cannot send"})):
                    self.assertEqual(post_history(port, "chats/" + route, {"mode": "openai", "id": chat_id, **params})[0], 404)
                self.assertEqual(post_history(port, "chats/list", {"mode": "openai"})[1], {"chats": []})
                self.assertEqual(post_history(port, "chat", {"mode": "openai", "messages": [
                    {"role": "user", "content": "Client-supplied history"}]})[0], 400)
                self.assertEqual(len(seen), 1)
                self.assertEqual(post_history(port, "chats/rename", {"mode": "local", "id": chat_id, "title": "Renamed"})[0], 200)
            with web(fake, cfg) as port:
                self.assertEqual(post_history(port, "chats/list", {"mode": "local"})[1]["chats"][0]["title"], "Renamed")
                self.assertEqual(post_history(port, "chats/send", {"mode": "local", "id": chat_id, "message": "Follow-up"})[0], 200)
                self.assertEqual([turn["content"] for turn in seen[-1][1]], ["Private local prompt", "שלום", "Follow-up"])
                self.assertEqual(len(post_history(port, "chats/read", {"mode": "local", "id": chat_id})[1]["messages"]), 4)
                self.assertEqual(post_history(port, "chats/send", {"mode": "openai", "id": None, "message": "Cloud only"})[0], 200)
                self.assertEqual(seen[-1], ("openai", [{"role":"user", "content": "Cloud only"}]))
                self.assertEqual(post_history(port, "chats/delete", {"mode": "local", "id": chat_id})[0], 200)
                self.assertEqual(post_history(port, "chats/read", {"mode": "local", "id": chat_id})[0], 404)

    def test_openai_only_blocks_every_local_route_without_removing_history(self):
        received = []
        def fake(cfg, mode, messages):
            received.append(mode)
            return "ok"
        with tempfile.TemporaryDirectory() as directory:
            cfg = {**CFG, "state": directory}
            with web(fake, cfg) as port:
                code, data, _ = call(port, "POST", "/ai/chats/send", json.dumps(
                    {"mode": "local", "id": None, "message": "keep private"}))
                self.assertEqual(code, 200)
                local_id = json.loads(data)["id"]
            with web(fake, {**cfg, "local_enabled": False}) as port:
                result = json.loads(call(port, "GET", "/ai/status")[1])
                self.assertFalse(result["local_enabled"])
                self.assertIsNone(result["local_model"])
                cases = {"list": {}, "read": {"id": local_id}, "delete": {"id": local_id},
                         "rename": {"id": local_id, "title": "changed"},
                         "send": {"id": local_id, "message": "do not send"}}
                for verb, args in cases.items():
                    self.assertEqual(call(port, "POST", "/ai/chats/"+verb,
                                          json.dumps({"mode": "local", **args}))[0], 404)
                self.assertEqual(call(port, "POST", "/ai/chats/read", json.dumps(
                    {"mode": "openai", "id": local_id}))[0], 404)
                self.assertEqual(call(port, "POST", "/ai/chats/send", json.dumps(
                    {"mode": "openai", "id": None, "message": "openai-only test"}))[0], 200)
            with web(fake, cfg) as port:
                code, data, _ = call(port, "POST", "/ai/chats/read", json.dumps(
                    {"mode": "local", "id": local_id}))
                self.assertEqual(code, 200)
                self.assertEqual(json.loads(data)["messages"][0]["content"], "keep private")
            self.assertEqual(received, ["local", "openai"])

    def test_openai_only_blocks_local_stateless_route(self):
        with web(lambda *_: self.fail("disabled provider called"), {**CFG, "local_enabled": False}) as port:
            self.assertEqual(call(port, "POST", "/ai/chat", json.dumps(
                {"mode": "local", "messages": [{"role": "user", "content": "do not send"}]}))[0], 404)

    def test_server_mode_requires_owner_origin_and_has_no_arbitrary_action(self):
        with tempfile.TemporaryDirectory() as directory:
            cfg = {**CFG, "state": directory}
            with web(lambda *_: "ok", cfg) as port:
                self.assertEqual(call(port, "POST", "/ai/server/status", b"{}", token="wrong")[0], 403)
                self.assertEqual(call(port, "POST", "/ai/server/admission", b'{"paused":true}', origin="https://other.test")[0], 403)
                self.assertEqual(call(port, "POST", "/ai/server/admission", b'{"paused":1}')[0], 400)
                self.assertEqual(call(port, "POST", "/ai/server/admission", b'{"paused":true,"extra":1}')[0], 400)
                self.assertEqual(call(port, "POST", "/ai/server/anything", b"{}")[0], 404)
                status, body, _ = call(port, "POST", "/ai/server/status", b"{}")
                self.assertEqual(status, 200)
                self.assertEqual(set(json.loads(body)), {"paused","active_request","uptime_seconds","state_free_mib",
                    "host_load_1m","host_logical_cpus","host_memory_total_mib","host_memory_available_mib"})

    def test_pause_is_persistent_and_does_not_send_or_hide_history(self):
        seen = []
        def fake(cfg, mode, messages):
            seen.append(mode)
            return "ok"
        with tempfile.TemporaryDirectory() as directory:
            cfg = {**CFG, "state": directory}
            with web(fake, cfg) as port:
                self.assertEqual(call(port, "POST", "/ai/server/admission", b'{"paused":true}')[0], 200)
            with web(fake, cfg) as port:
                self.assertEqual(json.loads(call(port, "POST", "/ai/server/status", b"{}")[1])["paused"], True)
                for mode in ("openai", "local"):
                    payload = json.dumps({"id":None,"mode":mode,"message":"do not send"})
                    status, data, _ = call(port, "POST", "/ai/chats/send", payload)
                    self.assertEqual(status, 503)
                    self.assertEqual(json.loads(data), {"error": "paused"})
                self.assertEqual(call(port, "POST", "/ai/chats/list", b'{"mode":"openai"}')[0], 200)
                self.assertEqual(seen, [])
                self.assertEqual(call(port, "POST", "/ai/server/admission", b'{"paused":false}')[0], 200)
                self.assertEqual(call(port, "POST", "/ai/chats/send", b'{"id":null,"mode":"openai","message":"test"}')[0], 200)
                self.assertEqual(seen, ["openai"])

    def test_stream_saves_only_completed_answer_and_respects_provider_boundary(self):
        seen = []
        def fake_stream(cfg, messages, emit):
            seen.append(messages)
            emit("first ")
            if messages[-1]["content"] == "fail":
                raise app.Failure(502, "provider")
            emit("second")
            return "first second"
        def never(*_):
            self.fail("A streamed request used the nonstream provider.")
        with tempfile.TemporaryDirectory() as d, web(never, {**CFG, "state":d}, fake_stream) as port:
            def send(content, **kw):
                return call(port, "POST", "/ai/chats/stream", json.dumps(
                    {"mode":"openai","id":None,"message":content}), **kw)
            self.assertEqual(send("blocked", origin="https://wrong.test")[0],403)
            self.assertEqual(send("blocked", token="wrong")[0],403)
            self.assertEqual(seen,[])
            status, data, headers = send("ok")
            self.assertEqual(status,200)
            self.assertEqual(headers["X-Accel-Buffering"],"no")
            progress = [json.loads(line) for line in data.splitlines()]
            self.assertEqual(progress[:2],[{"delta":"first "},{"delta":"second"}])
            last = progress[2]["done"]
            self.assertEqual(last["answer"],"first second")
            status, data, _ = send("fail")
            self.assertEqual(status,200)
            self.assertEqual([json.loads(line) for line in data.splitlines()],[
                {"delta":"first "},{"error":"provider"}])
            status,data,_ = call(port,"POST","/ai/chats/list",b'{"mode":"openai"}')
            self.assertEqual(status,200)
            self.assertEqual([item["id"] for item in json.loads(data)["chats"]],[last["id"]])
            self.assertEqual(call(port,"POST","/ai/server/admission",b'{"paused":true}')[0],200)
            self.assertEqual(send("paused")[0],503)
            self.assertEqual(len(seen),2)

    def test_upstream_stream_parses_events_without_relaying_metadata(self):
        import io
        from email.message import Message
        class Input(io.BytesIO):
            headers = Message()
        Input.headers["Content-Type"] = "text/event-stream"
        events = [
            {"type":"response.created","sensitive":"not sent"},
            {"type":"response.output_text.delta","delta":"hello"},
            {"type":"response.output_text.delta","delta":" world"},
            {"type":"response.completed"},
        ]
        wire = b"".join(b"data: " + json.dumps(e).encode() + b"\n\n" for e in events)
        seen = []
        with patch("app.openai_key", return_value="fake"), patch("app.HTTP.open",return_value=Input(wire)) as api:
            self.assertEqual(app.stream_openai(CFG,[],seen.append),"hello world")
            self.assertEqual(api.call_args.args[0].full_url,"https://api.openai.com/v1/responses")
            data = json.loads(api.call_args.args[0].data)
            self.assertTrue(data["stream"])
            self.assertFalse(data["store"])
        self.assertEqual(seen,["hello"," world"])

    def test_history_requires_private_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            app.Path(directory).chmod(0o755)
            with self.assertRaises(ValueError):
                app.handler({**CFG, "state": directory}, lambda _: True)

    def test_saved_failed_provider_does_not_save(self):
        def fail(*args):
            raise app.Failure(502, "provider")
        with tempfile.TemporaryDirectory() as directory, web(fail, {**CFG, "state": directory}) as port:
            status, _, _ = call(port, "POST", "/ai/chats/send", json.dumps({"mode":"local", "id":None, "message":"hello"}))
            self.assertEqual(status, 502)
            self.assertEqual(json.loads(call(port, "POST", "/ai/chats/list", b'{"mode":"local"}')[1]), {"chats": []})

    def test_local_model_must_be_allowlisted_server_configuration(self):
        with patch.dict("app.os.environ", {"OSHER_DEMO": "1", "OSHER_LOCAL_MODEL": "https://evil.test"}):
            with self.assertRaises(ValueError):
                app.config()
        with patch.dict("app.os.environ", {"OSHER_DEMO": "1", "OSHER_LOCAL_MODEL": app.LOCAL_MODELS[1]}):
            self.assertEqual(app.config()["local_model"], app.LOCAL_MODELS[1])

    def test_routes_and_content_security(self):
        with web(lambda *_: "not called") as port:
            status, html, headers = call(port, "GET", "/ai/")
            self.assertEqual(status, 200)
            self.assertIn(b"Osher AI", html)
            self.assertEqual(headers["Cache-Control"], "no-store")
            self.assertIn("frame-ancestors 'none'", headers["Content-Security-Policy"])
            for path in ("/ai/app.css", "/ai/app.js", "/ai/status"):
                self.assertEqual(call(port, "GET", path)[0], 200)
            self.assertEqual(call(port, "GET", "/ai/../app.py")[0], 404)
            self.assertEqual(call(port, "GET", "/ai/?message=secret")[0], 404)

    def test_rejects_without_auth_and_cross_origin_before_provider(self):
        def never(*args):
            self.fail("Unauthorized caller reached provider")
        with web(never) as port:
            self.assertEqual(call(port, "GET", "/ai/", token="")[0], 403)
            self.assertEqual(call(port, "POST", "/ai/chat", b"{}", token="wrong")[0], 403)
            self.assertEqual(call(port, "POST", "/ai/chat", b"{}", origin="https://another.test")[0], 403)

    def test_provider_choice_and_history(self):
        seen = []
        def fake(cfg, mode, messages):
            seen.append((mode, messages))
            return "שלום"
        with web(fake) as port:
            for mode in ("local", "openai"):
                msg = [{"role": "user", "content": "שלום"}]
                status, body, _ = call(port, "POST", "/ai/chat", json.dumps({"mode": mode, "messages": msg}))
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(body), {"answer": "שלום"})
                self.assertEqual(seen[-1], (mode, msg))

    def test_invalid_and_oversized_prompts(self):
        with web(lambda *_: self.fail("invalid request reached provider")) as port:
            cases = [(b"{}", 400), (b"not json", 400), (b"x" * 16400, 413),
                     (json.dumps({"mode": "local", "messages": [{"role": "system", "content": "x"}]}), 400),
                     (json.dumps({"mode": "auto", "messages": [{"role": "user", "content": "x"}]}), 400),
                     (json.dumps({"mode": "local", "messages": [{"role": "user", "content": "ק" * 3000}]}, ensure_ascii=False).encode(), 413)]
            for body, expected in cases:
                self.assertEqual(call(port, "POST", "/ai/chat", body)[0], expected)

    def test_fake_provider_never_reaches_network(self):
        with patch("app.post", side_effect=AssertionError("demo tried to connect")):
            for mode in ("local", "openai"):
                self.assertIn("preview", app.answer({**CFG, "demo": True}, mode, []).lower())

    def test_local_failure_does_not_fallback_to_openai(self):
        with patch("app.post", side_effect=app.Failure(502, "provider")) as send:
            with self.assertRaises(app.Failure):
                app.answer(CFG, "local", [])
            self.assertEqual(send.call_count, 1)
            self.assertEqual(send.call_args.args[0], CFG["ollama"] + "/api/chat")
            self.assertEqual(send.call_args.args[1]["keep_alive"], 0)

    def test_cloud_without_key_never_sends(self):
        with patch("app.post") as send, self.assertRaises(app.Failure) as caught:
            app.answer(CFG, "openai", [])
        self.assertEqual(caught.exception.code, "key")
        send.assert_not_called()

    def test_production_needs_access_settings(self):
        with self.assertRaises(ValueError):
            app.make_authorizer({**CFG, "team": "", "aud": "", "owner": ""})

    def test_budget_and_openai_destination(self):
        with patch("app.Path.read_text", return_value="sk-not-a-real-test-key_1234567890"):
            with patch("app.post", return_value={"output":[{"content":[{"type":"output_text","text":"ok"}]}]}) as send:
                self.assertEqual(app.answer({**CFG, "key": "/fake"}, "openai", []), "ok")
        self.assertEqual(send.call_args.args[0], "https://api.openai.com/v1/responses")
        self.assertEqual(send.call_args.args[1]["max_output_tokens"], 256)
        self.assertIs(send.call_args.args[1]["store"], False)


if __name__ == "__main__":
    unittest.main()
