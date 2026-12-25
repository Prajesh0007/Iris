import asyncio
import os
import ssl
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from fastapi import HTTPException

import campus
import db
import mail
import server


class ProductionConfigurationTest(TestCase):
    def test_remote_production_mysql_requires_verified_tls(self):
        with patch.dict(os.environ, {"DB_HOST": "db.example.org", "DB_SOCKET": "", "VERCEL": "1", "DB_TLS": "", "DB_TLS_CA_FILE": ""}):
            context = db.tls_options()["ssl"]
            self.assertTrue(context.check_hostname)
            self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)

    def test_local_mysql_remains_usable(self):
        with patch.dict(os.environ, {"DB_HOST": "127.0.0.1", "DB_SOCKET": "", "VERCEL": "", "NODE_ENV": "test", "DB_TLS": ""}):
            self.assertEqual(db.tls_options(), {})

    def test_marketplace_tidb_requires_complete_verified_connection(self):
        variables = {
            "DB_HOST": "", "DB_SOCKET": "", "DB_PORT": "", "DB_USER": "",
            "DB_PASSWORD": "", "DB_NAME": "", "TIDB_HOST": "gateway.example.org",
            "TIDB_PORT": "4000", "TIDB_USER": "example.user",
            "TIDB_PASSWORD": "fixture", "TIDB_DATABASE": "iris",
            "VERCEL": "1", "DB_TLS_CA_FILE": "",
        }
        with patch.dict(os.environ, variables):
            self.assertTrue(db.configured())
            self.assertEqual(db.db_setting("DB_NAME"), "iris")
            self.assertEqual(db.database_port(), 4000)
            self.assertTrue(db.tls_options()["ssl"].check_hostname)
            with patch.dict(os.environ, {"TIDB_PASSWORD": ""}):
                self.assertFalse(db.configured())
            with patch.dict(os.environ, {"DB_HOST": "explicit.example.org"}):
                self.assertFalse(db.use_tidb())
                self.assertFalse(db.configured())

    def test_vercel_upload_limit_accounts_for_encoding(self):
        with patch.dict(os.environ, {"VERCEL": "1"}):
            self.assertEqual(campus.upload_limit(), 3_000_000)
            self.assertLess(campus.upload_body_limit(), 4_500_000)
        with patch.dict(os.environ, {"VERCEL": ""}):
            self.assertEqual(campus.upload_limit(), 5_000_000)

    def test_maintenance_rejects_missing_and_wrong_secret(self):
        with patch("server.sweep") as sweep:
            for secret, header, status in [
                ("test", "Bearer incorrect", 401),
                ("test", "", 401),
            ]:
                with patch.dict(os.environ, {"CRON_SECRET": secret}):
                    with self.assertRaises(HTTPException) as error:
                        server.scheduled_maintenance(SimpleNamespace(headers={"authorization": header}))
                    self.assertEqual(error.exception.status_code, status)
            sweep.assert_not_called()

    def test_serverless_instance_survives_failed_startup_work(self):
        async def start():
            async with server.lifespan(server.app):
                return True

        with patch.dict(os.environ, {"VERCEL": "1"}), patch("server.catch_up", side_effect=RuntimeError) as catch_up:
            self.assertTrue(asyncio.run(start()))
            catch_up.assert_called_once_with()

    def test_email_needs_a_server_and_a_trusted_address(self):
        for host, address, expected in [("", "", False), ("smtp.example.org", "", False), ("smtp.example.org", "https://iris.example.org", True)]:
            with patch.dict(os.environ, {"SMTP_HOST": host, "APP_URL": address}):
                self.assertEqual(mail.enabled(), expected)

    def test_email_password_is_never_sent_unencrypted(self):
        settings = {"SMTP_HOST": "smtp.example.org", "SMTP_PORT": "587", "SMTP_USER": "iris@example.org", "SMTP_PASSWORD": "fixture", "MAIL_FROM": "", "APP_URL": "https://iris.example.org"}
        with patch.dict(os.environ, settings), patch("mail.smtplib.SMTP") as connect:
            relay = connect.return_value.__enter__.return_value
            relay.starttls.side_effect = mail.smtplib.SMTPNotSupportedError
            self.assertFalse(mail.send("a@example.org", "Hello", "Text", "x"))
            relay.login.assert_not_called()
            relay.send_message.assert_not_called()

    def test_maintenance_without_a_secret_is_limited(self):
        with patch.dict(os.environ, {"CRON_SECRET": ""}), patch("server.sweep", return_value=0), patch("server.remind"), patch("server.auth.auth_limit") as limit:
            self.assertEqual(server.scheduled_maintenance(SimpleNamespace(headers={})), {"processed": 0})
            limit.assert_called_once()

    def test_authorized_maintenance(self):
        with patch.dict(os.environ, {"CRON_SECRET": "test"}), patch("server.sweep", return_value=4) as sweep, patch("server.remind") as remind:
            result = server.scheduled_maintenance(SimpleNamespace(headers={"authorization": "Bearer test"}))
            self.assertEqual(result, {"processed": 4})
            sweep.assert_called_once_with(True)
            remind.assert_called_once_with()
