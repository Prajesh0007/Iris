from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

from fastapi import HTTPException

from google_login import Credential, login, verify_claims


class GoogleClaimsTest(TestCase):
    def setUp(self):
        self.nonce = "n" * 43
        self.request = SimpleNamespace(cookies={"iris_google_nonce": self.nonce})
        self.db = Mock()
        self.data = Credential(credential="credential-placeholder", role="student")
        self.claims = {
            "nonce": self.nonce,
            "sub": "123456",
            "email": "s@example.org",
            "email_verified": True,
            "name": "Student",
        }

    @patch("google_login.env", return_value="configured-client")
    @patch("google_login.verify_oauth2_token")
    def test_client_binding_nonce_and_use_once(self, verifier, _env):
        verifier.return_value = self.claims
        self.assertEqual(
            verify_claims(self.data, self.request, self.db),
            ("123456", "s@example.org", "Student"),
        )
        self.assertEqual(verifier.call_args.kwargs["audience"], "configured-client")
        self.db.run.assert_called_once()
        self.db.one.return_value = None
        with self.assertRaises(HTTPException) as failure:
            verify_claims(self.data, self.request, self.db)
        self.assertEqual(failure.exception.status_code, 401)
        self.assertEqual(verifier.call_count, 1)

    @patch("google_login.env", return_value="configured-client")
    @patch("google_login.verify_oauth2_token")
    def test_reject_unverified_email_and_wrong_nonce(self, verifier, _env):
        for changes in ({"email_verified": False}, {"nonce": "different"}):
            verifier.return_value = {**self.claims, **changes}
            with self.assertRaises(HTTPException) as failure:
                verify_claims(self.data, self.request, self.db)
            self.assertEqual(failure.exception.status_code, 401)
        self.db.run.assert_not_called()

    @patch("google_login.twostep.enabled", return_value=False)
    @patch("google_login.session", return_value={"user": "signed in"})
    @patch("google_login.verify_claims", return_value=("123456", "t@example.org", "Teacher"))
    def test_account_decides_the_role(self, _claims, _session, _two_step):
        account = {"id": "1", "email": "t@example.org", "name": "T", "approved": True, "suspended": False}
        self.db.one.return_value = {**account, "role": "teacher"}
        self.assertEqual(login(self.data, self.request, Mock(), self.db), {"user": "signed in"})
        self.db.one.return_value = {**account, "role": "admin"}
        with self.assertRaises(HTTPException) as failure:
            login(self.data, self.request, Mock(), self.db)
        self.assertEqual(failure.exception.status_code, 403)
