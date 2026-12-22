#!/usr/bin/env python3
"""Open /run and /health to the internet through nginx and an existing Cloudflare Tunnel.

usage: sudo python3 -I publish-api.py --hostname orca.example.com [--port 47831]

Everything else, above all the dashboard and the agent socket, stays on loopback and the private
network. Expects nginx with sites-available/sites-enabled and a locally managed tunnel. When a
step fails, the previous files are restored and the services reloaded.
"""

import argparse
import http.client
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

NGINX = Path("/etc/nginx")
TUNNEL = Path("/etc/cloudflared/config.yml")
NGINX_PORT = 8080
MARK = "# Written by orca-worker's publish-api.py; the next run overwrites changes.\n"

# access_log is off and query strings are refused so that no log can pick up a misplaced token.
# The buffer sizes keep commands and results out of temporary files.
VHOST = MARK + """\
limit_req_zone $http_cf_connecting_ip zone=@ZONE@:1m rate=5r/s;

server {
    listen 127.0.0.1:@NGINX_PORT@;
    server_name @HOST@;
    access_log off;
    default_type application/json;
    client_max_body_size 256k;
    client_body_buffer_size 256k;

    if ($is_args) {
        return 400 '{"ok":false,"error":"bad request"}';
    }

    location / {
        return 404 '{"ok":false,"error":"not found"}';
    }

    location ~ ^/(run|health)$ {
        if ($http_authorization = "") {
            return 401 '{"ok":false,"error":"unauthorized"}';
        }
        limit_req zone=@ZONE@ burst=20 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:@PORT@;
        proxy_http_version 1.1;
        proxy_read_timeout 620s;
        proxy_max_temp_file_size 0;
    }
}
"""


def vhost(host, port):
    values = {
        "@HOST@": host,
        "@ZONE@": "orca_worker_" + re.sub("[^a-z0-9]", "_", host),
        "@PORT@": str(port),
        "@NGINX_PORT@": str(NGINX_PORT),
    }
    return re.sub("|".join(values), lambda match: values[match[0]], VHOST)


def with_route(config, host):
    """The tunnel config with a rule for `host` in front of the final catch-all."""
    rule = f"  - hostname: {host}\n    service: http://127.0.0.1:{NGINX_PORT}\n"
    if re.search(rf"hostname:\s*[\"']?{re.escape(host)}[\"']?\s*$", config, re.M):
        if rule in config:
            return config
        sys.exit(f"{TUNNEL} already routes {host} somewhere else. Review it first.")
    catch_all = list(re.finditer(r"^  - service: http_status:404\s*$", config, re.M))
    if len(catch_all) != 1:
        sys.exit(f"Cannot find the final `- service: http_status:404` rule in {TUNNEL}.")
    start = catch_all[0].start()
    return config[:start] + rule + config[start:]


def run(*command):
    subprocess.run(command, check=True)


def write(path, content, mode):
    fd, temporary = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    try:
        with os.fdopen(fd, "w") as file:
            os.fchmod(file.fileno(), mode)
            file.write(content)
            file.flush()
            os.fsync(file.fileno())
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def get(port, path, headers):
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
    try:
        connection.request("GET", path, headers={**headers, "Connection": "close"})
        response = connection.getresponse()
        # Only the worker sends this header, so it tells the worker's 401 from nginx's own.
        from_worker = response.getheader("X-Content-Type-Options") == "nosniff"
        return response.status, from_worker
    except (OSError, http.client.HTTPException):
        return None, False
    finally:
        connection.close()


def check_routes(host, timeout=15):
    """Waits until nginx serves the new vhost: old workers may answer for a moment."""
    expected = {
        ("/health", "Bearer invalid"): (401, True),
        ("/health", None): (401, False),
        ("/dashboard", "Bearer invalid"): (404, False),
        ("/agent", "Bearer invalid"): (404, False),
    }
    deadline = time.monotonic() + timeout
    while True:
        wrong = []
        for (path, authorization), answer in expected.items():
            headers = {"Host": host}
            if authorization:
                headers["Authorization"] = authorization
            if get(NGINX_PORT, path, headers) != answer:
                wrong.append(path)
        if not wrong:
            return
        if time.monotonic() > deadline:
            raise RuntimeError(f"nginx does not answer as expected for {', '.join(wrong)}")
        time.sleep(0.3)


def publish(host, port):
    site = NGINX / "sites-available" / host
    link = NGINX / "sites-enabled" / host
    tunnel = TUNNEL.read_text()
    routed = with_route(tunnel, host)
    previous = site.read_text() if site.exists() else None
    if previous is not None and not previous.startswith(MARK):
        sys.exit(f"{site} exists and was not written by this script. Review it first.")
    if os.path.lexists(link) and link.resolve() != site.resolve():
        sys.exit(f"{link} points somewhere else. Review it first.")
    if get(port, "/health", {}) != (401, True):
        sys.exit(f"orca-worker does not answer on 127.0.0.1:{port}. Start it first.")

    undo = []
    try:
        undo.append(lambda: run("systemctl", "reload", "nginx"))
        if previous is None:
            undo.append(lambda: site.unlink(missing_ok=True))
        else:
            undo.append(lambda: write(site, previous, 0o644))
        write(site, vhost(host, port), 0o644)
        if not link.is_symlink():
            undo.append(lambda: link.unlink(missing_ok=True))
            link.symlink_to(site)
        run("nginx", "-t")
        run("systemctl", "reload", "nginx")
        check_routes(host)
        if routed != tunnel:
            mode = TUNNEL.stat().st_mode & 0o777
            undo.append(lambda: run("systemctl", "restart", "cloudflared"))
            undo.append(lambda: write(TUNNEL, tunnel, mode))
            write(TUNNEL, routed, mode)
            run("cloudflared", "tunnel", "--config", str(TUNNEL), "ingress", "validate")
            run("systemctl", "restart", "cloudflared")
        run("systemctl", "is-active", "cloudflared")
    except BaseException:
        print("Failed; restoring the previous setup.", file=sys.stderr)
        for step in reversed(undo):
            try:
                step()
            except Exception as error:
                print(f"  could not undo a step: {error}", file=sys.stderr)
        raise


def main():
    parser = argparse.ArgumentParser(description="Publish /run and /health through a tunnel.")
    parser.add_argument("--hostname", required=True)
    parser.add_argument("--port", type=int, default=47831, help="port of orca-worker")
    args = parser.parse_args()
    label = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
    if not re.fullmatch(rf"{label}(?:\.{label})+", args.hostname):
        parser.error("--hostname must be a lowercase DNS name")
    if os.getuid() != 0:
        sys.exit("Run this script with sudo.")
    publish(args.hostname, args.port)
    print(f"{args.hostname} now serves /run and /health.")
    print(f"If it has no DNS record yet: cloudflared tunnel route dns <tunnel> {args.hostname}")


if __name__ == "__main__":
    main()
