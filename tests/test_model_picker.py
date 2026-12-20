import io
import json
import tempfile
import unittest
from unittest.mock import patch

from test_app import CFG, call, web


class PickerTest(unittest.TestCase):
    def test_project_and_installed_models_are_filtered_and_routed(self):
        seen = []
        class Fake:
            def open(self, req, timeout):
                if req.full_url == "https://api.openai.com/v1/models":
                    return io.BytesIO(b'{"data":[{"id":"gpt-5-nano"},{"id":"do-not-spend"}]}')
                if req.full_url == "http://127.0.0.1:11434/api/tags":
                    return io.BytesIO(b'{"models":[{"name":"qwen3:1.7b"},{"name":"unlisted"}]}')
                raise AssertionError(req.full_url)
        def provider(cfg, mode, messages):
            seen.append((mode,cfg.get("local_model"),cfg.get("cloud_model")))
            return "ok"
        with tempfile.TemporaryDirectory() as d, patch("app.HTTP", Fake()), patch("app.openai_key",return_value="test-only"), web(provider,{**CFG,"state":d}) as port:
            def send(route, payload):
                status,data,_=call(port,"POST","/ai/"+route,json.dumps(payload))
                return status,json.loads(data)
            code, choices = send("models/choices",{})
            self.assertEqual(code,200)
            self.assertEqual([m["id"] for m in choices["cloud"]],["gpt-5.4-mini","gpt-5-nano"])
            self.assertEqual([m["id"] for m in choices["local"]],["qwen3:1.7b"])
            base = {"id":None,"message":"test"}
            self.assertEqual(send("chats/send",{**base,"mode":"openai","model":"gpt-5-mini"})[0],400)
            self.assertEqual(send("chats/send",{**base,"mode":"local","model":"gpt-5-nano"})[0],400)
            self.assertEqual(send("chats/send",{**base,"mode":"openai","model":"gpt-5-nano"})[0],200)
            self.assertEqual(send("chats/send",{**base,"mode":"local","model":"qwen3:1.7b"})[0],200)
            self.assertEqual(seen,[("openai",None,"gpt-5-nano"),("local","qwen3:1.7b",None)])
