import base64
import json
from unittest import TestCase
from unittest.mock import MagicMock, Mock, patch

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature

import push


def raw(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


class PushTest(TestCase):
    def test_signature_names_the_service_and_verifies(self):
        key = ec.generate_private_key(ec.SECP256R1())
        with patch.dict("os.environ", {"APP_URL": "https://iris.example"}):
            token, public = push.signature(key, "https://fcm.googleapis.com").removeprefix("vapid t=").split(",k=")
        head, body, proof = token.split(".")
        self.assertEqual(json.loads(raw(body))["aud"], "https://fcm.googleapis.com")
        self.assertEqual(json.loads(raw(body))["sub"], "https://iris.example")
        value = raw(proof)
        signed = encode_dss_signature(int.from_bytes(value[:32], "big"), int.from_bytes(value[32:], "big"))
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), raw(public)).verify(signed, f"{head}.{body}".encode(), ec.ECDSA(hashes.SHA256()))

    @patch("push.features.ready", return_value=True)
    @patch("push.private_key", return_value=ec.generate_private_key(ec.SECP256R1()))
    @patch("push.requests.post")
    @patch("push.engine")
    @patch("push.Database")
    def test_alert_carries_no_text_and_forgets_dead_devices(self, database, engine, post, _key, _ready):
        database.return_value.all.return_value = [
            {"digest": "a", "endpoint": "https://fcm.googleapis.com/a"}, {"digest": "b", "endpoint": "https://web.push.apple.com/b"},
        ]
        connection = MagicMock()
        engine.begin.return_value.__enter__.return_value = connection
        post.side_effect = lambda address, **_: Mock(status_code=410 if address.endswith("b") else 201)
        push.deliver({"someone"})
        self.assertEqual(post.call_count, 2)
        for call in post.call_args_list:
            self.assertFalse({"data", "json"} & call.kwargs.keys())
            self.assertFalse(call.kwargs["allow_redirects"])
        connection.exec_driver_sql.assert_called_once_with("DELETE FROM push_devices WHERE digest=%s", [("b",)])

    @patch("push.engine")
    def test_a_failure_never_reaches_the_request(self, engine):
        engine.begin.side_effect = RuntimeError
        push.deliver({"someone"})
