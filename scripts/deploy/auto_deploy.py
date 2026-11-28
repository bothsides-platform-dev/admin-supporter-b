"""Promote the CI-tested main revision on the existing admin listener."""
import argparse
import fcntl
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time

APP = "admin-supporter-b"
PUBLIC_HOST = "admin.support-b.com"
REF = "refs/heads/deploy/production"
ENV_FILES = (".env", ".env.local", ".env.production", ".env.production.local")
SHA = re.compile(r"[0-9a-f]{40}")


def output(*args, **kwargs):
    return subprocess.check_output(args, text=True, **kwargs).strip()


def run(*args, **kwargs):
    subprocess.run(args, check=True, **kwargs)


REPOSITORY = "https://github.com/bothsides-platform-dev/admin-supporter-b.git"
# A slot is pairs/<sha>/admin -> releases/admin/<sha>. The names date from when
# marketing shipped from its own repository: the installed bootstrap.py and the
# releases made then still resolve healthy/admin and current/marketing.


def repository():
    return REPOSITORY


def point(link, destination):
    """Replace a symlink without an interval in which it doesn't exist."""
    temporary = link.with_name(link.name + ".new")
    temporary.unlink(missing_ok=True)
    temporary.symlink_to(destination)
    temporary.replace(link)


def approved_revision(url, env):
    result = subprocess.run(["git", "ls-remote", "--exit-code", url, REF], env=env, text=True,
                            stdout=subprocess.PIPE, timeout=45)
    if result.returncode == 2:
        return None  # This repository has not promoted its first main commit yet.
    result.check_returncode()
    sha, ref = result.stdout.strip().split()
    if not SHA.fullmatch(sha) or ref != REF:
        raise ValueError("Invalid production ref")
    return sha


def prepare(root, sha, url, env):
    parent = root / "releases/admin"
    parent.mkdir(parents=True, exist_ok=True)
    release = parent / sha
    if release.is_dir():
        return release
    stage = Path(tempfile.mkdtemp(prefix=".prepare-", dir=parent))
    try:
        run("git", "init", "--quiet", cwd=stage)
        run("git", "fetch", "--quiet", "--depth=1", "--no-tags", url, REF, cwd=stage, env=env, timeout=240)
        if output("git", "rev-parse", "FETCH_HEAD", cwd=stage) != sha:
            raise RuntimeError("CI promoted a newer revision during preparation; retrying on the next check")
        run("git", "checkout", "--quiet", "--detach", sha, cwd=stage)
        shutil.rmtree(stage / ".git")
        run("pnpm", "install", "--frozen-lockfile", cwd=stage)
        for name in ENV_FILES:
            config = root / "shared" / name
            if config.is_file():
                (stage / name).symlink_to(config)
        run("node", "--check", "server.mjs", cwd=stage)
        run("node", "--input-type=module", "-e",
            'import { mountMarketing } from "./marketing/server/embedded.js"; if (typeof mountMarketing !== "function") process.exit(1)', cwd=stage)
        run("pnpm", "build", cwd=stage, env={**os.environ, "NODE_OPTIONS": "--max-old-space-size=1024",
                                             "NEXT_TELEMETRY_DISABLED": "1"})
        for retired in ("supporter-b.store", "supporter-b.com"):
            scan = subprocess.run(["grep", "-rlF", retired, ".next/static", ".next/server"], cwd=stage, stdout=subprocess.DEVNULL)
            if scan.returncode != 1:
                raise RuntimeError("Production build contains a retired domain or could not be checked")
        stage.rename(release)
        return release
    finally:
        if stage.exists():
            shutil.rmtree(stage)


def admin_process():
    apps = [p for p in json.loads(output("pm2", "jlist")) if p["name"] == APP]
    if len(apps) > 1:
        raise RuntimeError("Expected a single admin process")
    return apps[0]["pm2_env"] if apps else None


def http_ready(marketing):
    conn = http.client.HTTPConnection("127.0.0.1", 4242, timeout=3)
    # Connect to the local listener with the same Host that Caddy forwards.
    headers = {"Host": PUBLIC_HOST}
    try:
        conn.request("GET", "/login", headers=headers)
        login = conn.getresponse()
        login.read()
        if login.status != 200:
            return False
        if marketing:
            conn.request("GET", "/.well-known/oauth-protected-resource/marketing/mcp", headers=headers)
            meta = conn.getresponse()
            return meta.status == 200 and json.load(meta).get("resource") == f"https://{PUBLIC_HOST}/marketing/mcp"
        return True
    except (OSError, ValueError, http.client.HTTPException):
        return False
    finally:
        conn.close()


def activate(root, slot):
    app = admin_process()
    if app:
        run("pm2", "delete", APP)
    for _ in range(80):
        try:
            with socket.create_connection(("127.0.0.1", 4242), timeout=1):
                pass
        except ConnectionRefusedError:
            break
        time.sleep(0.25)
    else:
        raise RuntimeError("The previous listener still holds port 4242")
    if slot:
        # A two-repository release reads its marketing code through this link.
        point(root / "current", slot)
        directory = (slot / "admin").resolve(strict=True)
    else:
        (root / "current").unlink(missing_ok=True)
        directory = (root / "legacy").resolve(strict=True)
    run("pm2", "start", str(directory / "ecosystem.config.cjs"), "--only", APP)
    for _ in range(30):
        if http_ready(bool(slot)):
            app = admin_process()
            if app and app["status"] == "online" and Path(app["pm_cwd"]).resolve() == directory:
                run("pm2", "save")
                return
        time.sleep(1)
    raise RuntimeError("Admin release did not become healthy on port 4242")


def prune(root, keep):
    # A kept two-repository slot still needs its marketing release for a rollback.
    retained = {link.resolve() for slot in keep for link in slot.iterdir()}
    for kind in (root / "releases").iterdir():
        for release in kind.iterdir():
            if SHA.fullmatch(release.name) and release not in retained:
                shutil.rmtree(release)
    for slot in (root / "pairs").iterdir():
        if re.fullmatch(r"[0-9a-f]{40}(-[0-9a-f]{40})?", slot.name) and slot not in keep:
            shutil.rmtree(slot)


def deploy(root, retry=False):
    good_link = root / "healthy"
    good = good_link.resolve(strict=True) if good_link.is_symlink() else None
    pending = root / "activating"
    if pending.exists():
        # A host reboot can interrupt the short interval between stop and save.
        activate(root, good)
        pending.unlink()
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
    url = repository()
    sha = approved_revision(url, env)
    if not sha:
        return
    failed = root / "failed"
    if (good and (good / "admin").resolve().name == sha) or \
            (not retry and failed.is_file() and failed.read_text().strip() == sha):
        return
    release = prepare(root, sha, url, env)
    slot = root / "pairs" / sha
    slot.mkdir(parents=True, exist_ok=True)
    point(slot / "admin", release)
    # The tested head must still match after the possibly long Next build.
    if approved_revision(url, env) != sha:
        return
    expected = ((good / "admin") if good else (root / "legacy")).resolve(strict=True)
    app = admin_process()
    if app and Path(app["pm_cwd"]).resolve() != expected:
        raise RuntimeError("The live admin release changed outside auto-deploy. Check its path before switching.")
    print("Activating admin", sha, flush=True)
    pending.touch()
    try:
        activate(root, slot)
    except Exception:
        failed.write_text(sha + "\n")
        activate(root, good)
        pending.unlink()
        raise
    if good:
        point(root / "previous", good)
    point(good_link, slot)
    pending.unlink()
    failed.unlink(missing_ok=True)
    prune(root, {slot, good} - {None})
    print("Healthy on port 4242:", sha, flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--retry", action="store_true", help="Retry a revision that previously failed the live health check")
    args = parser.parse_args()
    # PM2 snapshots its caller's environment. Both cron and a manual retry must
    # let Next read its actual runtime settings from the shared files at boot.
    for name in list(os.environ):
        if name not in {"HOME", "USER", "LOGNAME", "PATH", "LANG", "LC_ALL", "TMPDIR", "SHELL", "PM2_HOME"}:
            del os.environ[name]
    os.environ["CI"] = "1"
    root = Path.home() / "admin-production"
    # The initially installed controller hands off to the last healthy admin release.
    controller = root / "healthy/admin/scripts/deploy/auto_deploy.py"
    if Path(__file__).resolve() == root / "bootstrap.py" and controller.is_file():
        os.execv(sys.executable, [sys.executable, str(controller), *sys.argv[1:]])
    os.umask(0o077)
    with (root / "deploy.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        deploy(root, args.retry)


if __name__ == "__main__":
    main()
