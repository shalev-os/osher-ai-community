import os
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa

import app


class AccessTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    def test_requires_signed_owner_claims(self):
        cfg = {"demo": False, "team": "osher-test", "aud": "osher-test-aud", "owner": "owner@example.com"}
        issuer = "https://osher-test.cloudflareaccess.com"
        now = int(time.time())
        claims = {"iss": issuer, "aud": [cfg["aud"]], "iat": now, "exp": now + 60,
                  "sub": "test-id", "email": "owner@example.com"}
        with patch.object(jwt, "PyJWKClient") as client:
            client.return_value.get_signing_key_from_jwt.return_value = SimpleNamespace(key=self.key.public_key())
            authorize = app.make_authorizer(cfg)
            client.assert_called_once_with(issuer + "/cdn-cgi/access/certs", timeout=4, lifespan=300)
            self.assertTrue(authorize(jwt.encode(claims, self.key, algorithm="RS256")))
            self.assertFalse(authorize(""))
            for wrong in ({"exp": now - 1}, {"iss": "https://other.example"},
                          {"aud": ["another-app"]}, {"email": "other@example.com"}):
                self.assertFalse(authorize(jwt.encode({**claims, **wrong}, self.key, algorithm="RS256")))
            self.assertFalse(authorize(jwt.encode(claims, "test-only-secret-not-used-anywhere", algorithm="HS256")))

    def test_local_provider_cannot_be_configured_for_public_internet(self):
        with patch.dict(os.environ, {"OSHER_DEMO": "1", "OSHER_OLLAMA_URL": "http://203.0.113.1:11434"}, clear=True):
            with self.assertRaises(ValueError):
                app.config()


if __name__ == "__main__":
    unittest.main()
