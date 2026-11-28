import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import call, patch

module = Path(__file__).resolve().parents[1] / "auto_deploy.py"


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    loaded = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loaded)
    return loaded


deploy = load("admin_deploy", module)
two_repo = load("two_repo_deploy", Path(__file__).with_name("fixtures") / "two_repo_controller.py")


class ReadinessTest(unittest.TestCase):
    def test_loopback_probe_uses_the_public_admin_host(self):
        with patch.object(deploy.http.client, "HTTPConnection") as connect:
            conn = connect.return_value
            response = conn.getresponse.return_value
            response.status = 200
            response.read.return_value = b'{"resource":"https://admin.support-b.com/marketing/mcp"}'
            self.assertTrue(deploy.http_ready(True))
            connect.assert_called_once_with("127.0.0.1", 4242, timeout=3)
            headers = {"Host": "admin.support-b.com"}
            self.assertEqual(conn.request.call_args_list, [
                call("GET", "/login", headers=headers),
                call("GET", "/.well-known/oauth-protected-resource/marketing/mcp", headers=headers),
            ])
            response.read.return_value = b'{"resource":"https://other.example/marketing/mcp"}'
            self.assertFalse(deploy.http_ready(True))


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.root = self.base / "production"
        self.root.mkdir()
        (self.root / "shared").mkdir()
        (self.root / "shared/.env.production").write_text("AUTH_URL=https://admin.support-b.com\n")
        legacy = self.base / "old-admin"
        legacy.mkdir()
        (self.root / "legacy").symlink_to(legacy)
        self.repo("admin", {"server.mjs": "export {}", "marketing/server/embedded.js": "export function mountMarketing() {}"})
        bin_dir = self.base / "bin"
        bin_dir.mkdir()
        pnpm = bin_dir / "pnpm"
        pnpm.write_text('#!/bin/sh\nif test "$1" = build; then mkdir -p .next/static .next/server; echo build >> "$TEST_BUILDS"; fi\n')
        pnpm.chmod(0o700)
        self.builds = self.base / "builds"
        self.starts = []
        self.fail_next = False
        for mock in [patch.dict(os.environ, PATH=str(bin_dir) + os.pathsep + os.environ["PATH"], TEST_BUILDS=str(self.builds)),
                     patch.object(deploy, "repository", return_value=(self.base / "admin").as_uri()),
                     patch.object(deploy, "admin_process", return_value=None),
                     patch.object(deploy, "activate", side_effect=self.activate)]:
            mock.start()
            self.addCleanup(mock.stop)

    def repo(self, kind, files):
        repo = self.base / kind
        repo.mkdir()
        self.git(kind, "init", "-q", "-b", "main")
        (repo / "package.json").write_text('{"type":"module"}')
        for name, text in files.items():
            (repo / name).parent.mkdir(parents=True, exist_ok=True)
            (repo / name).write_text(text)
        self.commit(kind, "initial")

    def git(self, kind, *args):
        return subprocess.check_output(["git", "-c", "user.email=ci@example.test", "-c", "user.name=CI",
                                        "-c", "commit.gpgsign=false", *args],
                                       cwd=self.base / kind, text=True).strip()

    def commit(self, kind, message):
        (self.base / kind / "revision").write_text(message)
        self.git(kind, "add", ".")
        self.git(kind, "commit", "-qm", message)
        return self.git(kind, "rev-parse", "HEAD")

    def promote(self, kind="admin"):
        self.git(kind, "update-ref", deploy.REF, "HEAD")

    def activate(self, root, slot):
        self.starts.append(slot)
        if slot:
            deploy.point(root / "current", slot)
        else:
            (root / "current").unlink(missing_ok=True)
        if self.fail_next:
            self.fail_next = False
            raise RuntimeError("health check failed")

    def initial(self):
        self.promote()
        deploy.deploy(self.root)
        return (self.root / "healthy").resolve(strict=True)

    def test_waits_for_the_ci_ref_and_builds_each_revision_once(self):
        deploy.deploy(self.root)
        self.assertEqual(self.starts, [])
        old = self.initial()
        self.assertEqual((old / "admin/.env.production").resolve(), self.root / "shared/.env.production")
        self.commit("admin", "untested")
        deploy.deploy(self.root)
        self.assertEqual(self.starts, [old])
        self.promote()
        deploy.deploy(self.root)
        new = (self.root / "current").resolve(strict=True)
        self.assertEqual(self.starts, [old, new])
        self.assertEqual(new.name, self.git("admin", "rev-parse", "HEAD"))
        self.assertEqual(self.builds.read_text().splitlines(), ["build", "build"])
        self.assertEqual((self.root / "previous").resolve(), old)

    def test_rejects_a_revision_whose_marketing_module_does_not_load(self):
        (self.base / "admin/marketing/server/embedded.js").write_text("export const other = 1")
        self.commit("admin", "broken")
        self.promote()
        with self.assertRaises(subprocess.CalledProcessError):
            deploy.deploy(self.root)
        self.assertEqual(self.starts, [])
        self.assertFalse(self.builds.exists())

    def test_takes_over_from_a_two_repository_release(self):
        """Production starts on a pair that the previous controller activated."""
        self.repo("marketing", {"server/embedded.js": "export function mountMarketing() {}"})
        origins = {kind: (self.base / kind).as_uri() for kind in ("admin", "marketing")}
        self.promote("marketing")
        with patch.object(two_repo, "repositories", return_value=origins), \
                patch.object(two_repo, "admin_process", return_value=None), \
                patch.object(two_repo, "activate", side_effect=self.activate):
            self.promote()
            two_repo.deploy(self.root)
            first = (self.root / "healthy").resolve(strict=True)
            # The move itself is still activated by the controller of the release before it.
            controller = self.base / "admin/scripts/deploy/auto_deploy.py"
            controller.parent.mkdir(parents=True)
            controller.write_text(module.read_text())
            moved = self.commit("admin", "marketing moves into this repository")
            self.promote()
            two_repo.deploy(self.root)
        pair = (self.root / "healthy").resolve(strict=True)
        self.assertEqual(self.starts, [first, pair])
        handoff = self.root / "healthy/admin/scripts/deploy/auto_deploy.py"
        self.assertEqual(handoff.read_text(), module.read_text())

        deploy.deploy(self.root)
        self.assertEqual(self.starts, [first, pair])

        self.commit("admin", "next")
        self.promote()
        self.fail_next = True
        with self.assertRaisesRegex(RuntimeError, "health check"):
            deploy.deploy(self.root)
        self.assertEqual((self.root / "current").resolve(), pair)
        self.assertTrue((self.root / "current/marketing/server/embedded.js").is_file())
        self.assertEqual((self.root / "healthy").resolve(), pair)

        deploy.deploy(self.root, retry=True)
        slot = (self.root / "healthy").resolve(strict=True)
        self.assertEqual(slot.name, self.git("admin", "rev-parse", "HEAD"))
        self.assertTrue(handoff.is_file())
        self.assertEqual((self.root / "previous").resolve(), pair)
        self.assertTrue((pair / "marketing/server/embedded.js").is_file())
        self.assertFalse(first.exists())

        self.commit("admin", "later")
        self.promote()
        deploy.deploy(self.root)
        self.assertFalse(pair.exists())
        self.assertEqual(list((self.root / "releases/marketing").iterdir()), [])
        self.assertEqual({r.name for r in (self.root / "releases/admin").iterdir()},
                         {slot.name, self.git("admin", "rev-parse", "HEAD")})
        self.assertNotIn(moved, {r.name for r in (self.root / "releases/admin").iterdir()})

    def test_failure_restores_previous_release_and_explicit_retry_recovers(self):
        old = self.initial()
        (self.root / "shared/keep").write_text("persistent")
        self.commit("admin", "update")
        self.promote()
        self.fail_next = True
        with self.assertRaisesRegex(RuntimeError, "health check"):
            deploy.deploy(self.root)
        self.assertEqual((self.root / "current").resolve(), old)
        self.assertEqual((self.root / "healthy").resolve(), old)
        count = len(self.starts)
        deploy.deploy(self.root)
        self.assertEqual(len(self.starts), count)
        deploy.deploy(self.root, retry=True)
        self.assertNotEqual((self.root / "healthy").resolve(), old)
        self.assertEqual((self.root / "shared/keep").read_text(), "persistent")

    def test_installer_preserves_cron_and_existing_settings(self):
        legacy = (self.root / "legacy").resolve()
        (legacy / "ecosystem.config.cjs").touch()
        (legacy / ".env.production").write_text("MARKETING_DATA_DIR=/existing/data\n")
        home = self.base / "account"
        home.mkdir()
        cron = self.base / "crontab"
        cron.write_text("0 1 * * * existing-job\n")
        for name, script in {
            "crontab": 'if [ "$1" = -l ]; then cat "$TEST_CRON"; else cp "$1" "$TEST_CRON"; fi',
            "pm2": 'printf \'[{"name":"admin-supporter-b","pm2_env":{"status":"online","pm_cwd":"%s"}}]\\n\' "$TEST_LEGACY"',
        }.items():
            stub = self.base / "bin" / name
            stub.write_text("#!/bin/sh\n" + script + "\n")
            stub.chmod(0o700)
        env = {**os.environ, "HOME": str(home), "TEST_CRON": str(cron), "TEST_LEGACY": str(legacy)}
        for _ in range(2):
            subprocess.run(["bash", module.with_name("install-auto-deploy.sh")], check=True, env=env, stdout=subprocess.DEVNULL)
        actual = home / "admin-production"
        self.assertEqual(cron.read_text().count("admin-supporter-b:auto-deploy"), 1)
        self.assertIn("existing-job", cron.read_text())
        self.assertEqual((actual / "shared/.env.production").read_text(), "MARKETING_DATA_DIR=/existing/data\n")
        self.assertFalse((actual / "shared/.env.production.local").exists())
        self.assertEqual((actual / "bootstrap.py").read_text(), module.read_text())
        self.assertFalse((home / ".ssh").exists())

    def test_installer_gives_marketing_a_persistent_data_directory(self):
        legacy = (self.root / "legacy").resolve()
        (legacy / "ecosystem.config.cjs").touch()
        (legacy / ".env.production").write_text("AUTH_URL=https://admin.support-b.com\n")
        home = self.base / "account"
        home.mkdir()
        for name, script in {
            "crontab": 'if [ "$1" = -l ]; then echo "no crontab for ci" >&2; exit 1; fi',
            "pm2": 'printf \'[{"name":"admin-supporter-b","pm2_env":{"status":"online","pm_cwd":"%s"}}]\\n\' "$TEST_LEGACY"',
        }.items():
            stub = self.base / "bin" / name
            stub.write_text("#!/bin/sh\n" + script + "\n")
            stub.chmod(0o700)
        subprocess.run(["bash", module.with_name("install-auto-deploy.sh")], check=True, stdout=subprocess.DEVNULL,
                       env={**os.environ, "HOME": str(home), "TEST_LEGACY": str(legacy)})
        shared = home / "admin-production/shared"
        self.assertEqual((shared / ".env.production.local").read_text().strip(),
                         'MARKETING_DATA_DIR="' + str(shared / "marketing-data") + '"')

    def test_failed_first_activation_restores_legacy(self):
        self.fail_next = True
        with self.assertRaisesRegex(RuntimeError, "health check"):
            self.initial()
        self.assertIsNone(self.starts[-1])
        self.assertFalse((self.root / "current").is_symlink())
        self.assertTrue((self.root / "legacy").is_dir())

    def test_interrupted_switch_recovers_before_contacting_git(self):
        old = self.initial()
        (self.root / "activating").touch()
        with patch.object(deploy, "approved_revision", side_effect=ConnectionError):
            with self.assertRaises(ConnectionError):
                deploy.deploy(self.root)
        self.assertEqual(self.starts, [old, old])
        self.assertFalse((self.root / "activating").exists())

    def test_does_not_switch_if_a_new_revision_was_promoted_while_building(self):
        self.promote()
        head = self.git("admin", "rev-parse", "HEAD")
        with patch.object(deploy, "approved_revision", side_effect=[head, "a" * 40]):
            deploy.deploy(self.root)
        self.assertEqual(self.starts, [])
