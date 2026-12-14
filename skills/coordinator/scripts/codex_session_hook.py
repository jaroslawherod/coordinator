#!/usr/bin/env python3
"""
A Codex SessionStart hook that records a fleet delegate's Codex session id on its terminal.

Codex runs it with the hook input as JSON on stdin. In a herdr-core terminal that has HC_TERMINAL_ID and
the label fleet.agent=codex, it sets the label codex.session=<session_id>, which delegate_end.py copies
into the ended record so --resume can run `codex resume <id>`. Each SessionStart overwrites the label, so
after /clear it holds the latest id. Anywhere else it does nothing. A Codex session started inside the
delegate's own terminal inherits HC_TERMINAL_ID and the parent's CODEX_THREAD_ID, so it is skipped when
CODEX_THREAD_ID differs from the hook input's session_id.

Its two hc calls take at most 2 seconds each, inside the 5-second timeout the setup entry gives it.

It ignores every error and always exits 0, so it never blocks Codex starting.
"""

import json
import os
import shutil
import subprocess
import sys

HC_TIMEOUT_SECONDS = 2
HC_FALLBACK_DIRS = ("~/.local/bin", "/opt/homebrew/bin", "/usr/local/bin")


def find_hc():
    on_path = shutil.which("hc")
    if on_path:
        return on_path
    for folder in HC_FALLBACK_DIRS:
        candidate = os.path.join(os.path.expanduser(folder), "hc")
        if os.access(candidate, os.X_OK):
            return candidate
    return None


def main():
    terminal = os.environ.get("HC_TERMINAL_ID")
    hook_input = json.load(sys.stdin)
    session_id = hook_input.get("session_id")
    hc = find_hc()
    if not (terminal and hc and isinstance(session_id, str) and session_id):
        return
    inherited_session_id = os.environ.get("CODEX_THREAD_ID")
    if inherited_session_id and inherited_session_id != session_id:
        return
    got = subprocess.run([hc, "get", terminal, "--json"], capture_output=True, text=True,
                         timeout=HC_TIMEOUT_SECONDS)
    labels = json.loads(got.stdout).get("labels") or {}
    if got.returncode != 0 or labels.get("fleet.agent") != "codex":
        return
    subprocess.run([hc, "label", terminal, f"codex.session={session_id}"], capture_output=True,
                   timeout=HC_TIMEOUT_SECONDS)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
