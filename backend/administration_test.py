import asyncio
import json
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

import bcrypt
from fastapi import HTTPException
from pydantic import ValidationError

from fastapi.routing import APIRoute

import administration as access
import auth
import server
from db import transaction
from server import app


def request_status(path, method="GET", data=None):
    """Exercise the real ASGI app without opening a socket or adding a test dependency."""
    async def request():
        body = json.dumps(data).encode() if data is not None else b""
        sent = []
        delivered = False

        async def receive():
            nonlocal delivered
            if not delivered:
                delivered = True
                return {"type": "http.request", "body": body, "more_body": False}
            await asyncio.Future()

        async def send(message):
            sent.append(message)

        await app({"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
                   "method": method, "scheme": "https", "path": path, "raw_path": path.encode(),
                   "query_string": b"", "root_path": "", "client": ("127.0.0.1", 12345),
                   "server": ("localhost", 443), "headers": [(b"content-type", b"application/json"),
                   (b"content-length", str(len(body)).encode()), (b"x-iris", b"1")]}, receive, send)
        return next(message["status"] for message in sent if message["type"] == "http.response.start")

    return asyncio.run(asyncio.wait_for(request(), timeout=10))


class AccessControlTest(TestCase):
    def setUp(self):
        self.admin = {"id": "admin-id", "role": "admin"}
        self.teacher = {"id": "teacher-id", "role": "teacher"}
        self.student = {"id": "student-id", "role": "student"}
        self.db = Mock()

    def test_only_admin_can_access_dashboard_routes(self):
        for user in (self.student, self.teacher):
            with self.assertRaises(HTTPException) as failure:
                access.administrator(user, Mock(), self.db)
            self.assertEqual(failure.exception.status_code, 403)
        for ready, two_step, recent, method, status in (
            (False, False, False, "POST", None), (True, False, True, "GET", 403),
            (True, True, False, "GET", None), (True, True, False, "POST", 428), (True, True, True, "POST", None),
        ):
            with (patch("administration.features.ready", return_value=ready), patch("administration.auth.admin_two_step", True),
                  patch("administration.twostep.enabled", return_value=two_step), patch("administration.auth.recent", return_value=recent)):
                try:
                    self.assertEqual(access.administrator(self.admin, Mock(method=method), self.db), self.admin)
                    self.assertIsNone(status)
                except HTTPException as failure:
                    self.assertEqual(failure.status_code, status)
        with self.assertRaises(HTTPException) as failure:
            auth.academic_account(self.admin)
        self.assertEqual(failure.exception.status_code, 403)

    def test_role_guard_applied_at_http_boundary(self):
        try:
            app.dependency_overrides[transaction] = lambda: self.db
            for role in ("student", "teacher"):
                app.dependency_overrides[auth.current] = lambda: {"id": role, "role": role}
                self.assertEqual(request_status("/api/admin/accounts"), 403)
                self.assertEqual(request_status("/api/admin/invitations"), 403)
                self.assertEqual(request_status("/api/admin/audit"), 403)
                self.assertEqual(request_status("/api/admin/invitations", "POST", {"email": "teacher@example.org"}), 403)
            self.db.run.assert_not_called()
            self.db.all.assert_not_called()
        finally:
            app.dependency_overrides.clear()

    def test_suspension_overrides_development_approval(self):
        for role in ("student", "teacher", "admin"):
            for approved in (True, False):
                self.assertFalse(auth.allowed({"role": role, "approved": approved, "suspended": True}))

    def test_public_registration_cannot_create_staff(self):
        for role in ("teacher", "admin"):
            with self.assertRaises(ValidationError):
                auth.Register(email="user@example.org", name="User", password="Example test password!", role=role)

    def test_invitation_stores_digest_only(self):
        self.db.one.side_effect = [None, None]
        result = access.invite(access.Invite(email="teacher@example.org"), self.admin, self.db)
        token = result["token"]
        self.assertEqual(len(token), 43)
        inserts = self.db.run.call_args_list
        self.assertIn(auth.digest(token), inserts[0].args)
        self.assertNotIn(token, inserts[0].args)
        self.assertIn("teacher_invited", inserts[1].args)

    @patch("administration.auth_limit")
    @patch("administration.address", return_value="127.0.0.1")
    def test_invitation_creates_pending_teacher_without_session(self, _address, _limit):
        token = "a" * 43
        password = "Test password for teacher!"
        data = access.AcceptInvite(email="teacher@example.org", name="Teacher", password=password, token=token)
        # The last lookup is the feature check: notifications are skipped before the upgrade.
        self.db.one.side_effect = [{"id": "invite-id", "email": data.email, "created_by": "admin-id"}, None, None]
        result = access.accept(data, SimpleNamespace(), self.db)
        self.assertEqual(result, {"pending": True})
        lookup = self.db.one.call_args_list[0].args
        self.assertIn("FOR UPDATE", lookup[0])
        self.assertIn("expires_at>UTC_TIMESTAMP()", lookup[0])
        self.assertEqual(lookup[1:], (auth.digest(token), data.email))
        write = self.db.run.call_args_list[0].args
        self.assertIn("'teacher',FALSE", write[0])
        self.assertTrue(bcrypt.checkpw(password.encode(), write[-1].encode()))
        self.assertIn("accepted_at", self.db.run.call_args_list[1].args[0])

    @patch("administration.auth_limit")
    @patch("administration.address", return_value="127.0.0.1")
    def test_invalid_or_redeemed_invitation_cannot_create_account(self, _address, _limit):
        self.db.one.return_value = None
        data = access.AcceptInvite(email="teacher@example.org", name="Teacher", password="Test password for teacher!", token="a" * 43)
        with self.assertRaises(HTTPException) as failure:
            access.accept(data, SimpleNamespace(), self.db)
        self.assertEqual(failure.exception.status_code, 400)
        self.db.run.assert_not_called()

    def test_account_update_revokes_sessions_and_is_audited(self):
        for action, approved, suspended in [("approve", False, False), ("suspend", True, False), ("restore", True, True), ("demote_student", True, False)]:
            self.db.reset_mock()
            self.db.one.return_value = {"email": "teacher@example.org", "role": "teacher", "approved": approved, "suspended": suspended}
            access.change_account(self.teacher["id"], access.AccountChange(action=action), self.admin, self.db)
            self.assertIn("DELETE FROM sessions", self.db.run.call_args_list[1].args[0])
            self.assertIn(action, self.db.run.call_args_list[2].args)

    def test_dashboard_cannot_change_admin_privileges(self):
        self.db.one.return_value = {"email": "admin@example.org", "role": "admin", "approved": True, "suspended": False}
        with self.assertRaises(HTTPException) as failure:
            access.change_account(self.admin["id"], access.AccountChange(action="suspend"), self.admin, self.db)
        self.assertEqual(failure.exception.status_code, 403)
        self.db.run.assert_not_called()

    def test_setup_status_separates_a_bad_key_from_finished_setup(self):
        for administrator, key, state in [(None, "", "unconfigured"), (None, "s" * 31, "unconfigured"), (None, "s" * 32, "open"), ({"id": "1"}, "", "complete"), ({"id": "1"}, "s" * 32, "complete")]:
            self.db.one.return_value = administrator
            with patch("administration.env", return_value=key):
                self.assertEqual(access.admin_setup_status(self.db), {"state": state})

    @patch("administration.env", return_value="")
    def test_initial_admin_setup_disabled_without_secret(self, _env):
        with self.assertRaises(HTTPException) as failure:
            with patch("administration.auth_limit"):
                access.create_initial_admin(access.InitialAdmin(
                    setup_key="s" * 32, name="Owner", email="owner@example.org",
                    password="A long example password!"), SimpleNamespace(client=SimpleNamespace(host="127.0.0.1"), headers={}))
        self.assertEqual(failure.exception.status_code, 503)

    @patch("administration.env", return_value="s" * 32)
    @patch("administration.auth_limit")
    @patch("administration.address", return_value="127.0.0.1")
    def test_initial_admin_setup_one_time_and_locked(self, _address, _limit, _env):
        data = access.InitialAdmin(setup_key="s" * 32, name="Owner",
                                   email="owner@example.org", password="A long example password!")
        connection = Mock()
        transaction = Mock()
        transaction.__enter__ = Mock(return_value=connection)
        transaction.__exit__ = Mock(return_value=False)
        with patch("administration.engine.begin", return_value=transaction):
            self.db.one.side_effect = [{"code": "admin"}, None, None]
            with patch("administration.Database", return_value=self.db):
                self.assertEqual(access.create_initial_admin(data, SimpleNamespace()), {"created": True})
                self.assertIn("FOR UPDATE", self.db.one.call_args_list[0].args[0])
                self.assertIn("'admin',TRUE,FALSE", self.db.run.call_args.args[0])
                self.db.reset_mock()
                self.db.one.side_effect = [{"code": "admin"}, {"id": "already"}]
                with self.assertRaises(HTTPException) as failure:
                    access.create_initial_admin(data, SimpleNamespace())
                self.assertEqual(failure.exception.status_code, 409)
                self.db.run.assert_not_called()

    def test_every_administrator_address_checks_the_role(self):
        def checks(part):
            return part.call is access.administrator or any(map(checks, part.dependencies))

        routers = [part.router for part in vars(server).values() if hasattr(part, "router")]
        routes = [r for router in routers for r in router.routes if isinstance(r, APIRoute) and r.path.startswith("/admin")]
        self.assertGreaterEqual(len(routes), 20)
        self.assertEqual([r.path for r in routes if not checks(r.dependant)], [])
        for role in ("student", "teacher", "parent"):
            with self.assertRaises(HTTPException) as failure:
                access.administrator({"role": role}, Mock(), self.db)
            self.assertEqual(failure.exception.status_code, 403)

    @patch("administration.env", return_value="s" * 32)
    @patch("administration.auth_limit")
    @patch("administration.address", return_value="127.0.0.1")
    def test_initial_admin_setup_rejects_wrong_key(self, _address, _limit, _env):
        data = access.InitialAdmin(setup_key="x" * 32, name="Owner",
                                   email="owner@example.org", password="A long example password!")
        with self.assertRaises(HTTPException) as failure:
            access.create_initial_admin(data, SimpleNamespace())
        self.assertEqual(failure.exception.status_code, 403)
