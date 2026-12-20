import io
import json
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from model_manager import ModelManager, ModelActionError
from test_app import CFG, call, web


class FakeOllama:
    def __init__(self):
        self.installed = {"qwen3:1.7b"}
        self.mutations = []
        self.running = set()
        self.allow_jobs = threading.Event()
        self.allow_jobs.set()

    def open(self, req, timeout):
        assert req.full_url.startswith("http://127.0.0.1:11434/")
        route = req.full_url.split("11434")[1]
        if route in ("/api/tags","/api/ps"):
            models = self.installed if route == "/api/tags" else self.running
            return io.BytesIO(json.dumps({"models":[{"name":tag,"size":123} for tag in sorted(models)]}).encode())
        self.allow_jobs.wait(1)
        payload = json.loads(req.data)
        self.mutations.append((req.method,route,payload))
        if route == "/api/pull":
            self.installed.add(payload["model"].casefold())
            return io.BytesIO(b'{"status":"downloading","completed":5,"total":10}\n{"status":"success"}\n')
        if route == "/api/delete":
            self.installed.discard(payload["model"].casefold())
            return io.BytesIO()
        raise AssertionError(route)


class ModelsTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.fake = FakeOllama()
        self.manager = ModelManager("http://127.0.0.1:11434",Path(self.dir.name),"qwen3:1.7b",self.fake)
        self.stats = patch("model_manager.os.statvfs", return_value=type("FS",(),{"f_frsize":4096,"f_bavail":2_500_000})())
        self.stats.start()
        self.addCleanup(self.stats.stop)

    def wait_job(self):
        deadline = time.monotonic()+2
        while time.monotonic() < deadline:
            j = self.manager.status()["job"]
            if j and j["state"] != "running":
                return j
            time.sleep(0.01)
        self.fail("job timed out")

    def test_install_then_remove_requires_each_distinct_approval(self):
        tag = "qwen3:4b-instruct-2507-q4_K_M"
        plan = self.manager.create_plan({"action":"install","tag":tag})
        self.assertEqual(self.fake.mutations,[])
        with self.assertRaises(ModelActionError):
            self.manager.approve({"token":"not approved"})
        self.manager.approve({"token":plan["token"]})
        self.assertEqual(self.wait_job()["state"],"done")
        self.assertEqual(self.fake.mutations,[("POST","/api/pull",{"model":tag,"stream":True,"insecure":False})])
        self.assertTrue(next(m for m in self.manager.status()["catalog"] if m["tag"]==tag)["installed"])
        with self.assertRaises(ModelActionError):
            self.manager.approve({"token":plan["token"]})
        self.fake.running.add(tag.lower())
        with self.assertRaisesRegex(ModelActionError,"model_running"):
            self.manager.create_plan({"action":"remove","tag":tag})
        self.fake.running.clear()
        remove = self.manager.create_plan({"action":"remove","tag":tag})
        self.assertEqual(len(self.fake.mutations),1)
        self.manager.approve({"token":remove["token"]})
        self.assertEqual(self.wait_job()["state"],"done")
        self.assertEqual(self.fake.mutations[-1],("DELETE","/api/delete",{"model":tag}))
        self.assertIn("qwen3:1.7b",self.fake.installed)

    def test_protected_and_arbitrary_requests_cannot_start_job(self):
        for payload in [{"action":"remove","tag":"qwen3:1.7b"},{"action":"install","tag":"https://other.test/model"},
                        {"action":"install","tag":"qwen3.5:2b","endpoint":"https://other.test"}]:
            with self.assertRaises(ModelActionError):
                self.manager.create_plan(payload)
        self.assertEqual(self.fake.mutations,[])

    def test_owner_origin_and_server_side_plan(self):
        with patch("app.HTTP", self.fake), web(lambda *_:"unused",{**CFG,"state":self.dir.name}) as port:
            def req(route, body, **headers):
                return call(port,"POST","/ai/models/"+route,json.dumps(body),**headers)
            self.assertEqual(req("status",{},token="wrong")[0],403)
            self.assertEqual(req("plan",{"action":"install","tag":"qwen3.5:2b"},origin="https://other.test")[0],403)
            self.assertEqual(req("approve",{"token":"invented"})[0],409)
            self.assertEqual(req("status",{})[0],200)
            self.assertEqual(self.fake.mutations,[])
