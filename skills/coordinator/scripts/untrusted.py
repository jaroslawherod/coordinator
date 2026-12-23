"""
Text and files that someone other than the user wrote: issue titles, what a
delegate's terminal and inbox hold, and the REPORT.md and BRIEF.md in folders
a delegate can write in.
"""

from __future__ import annotations

import os
import stat
import subprocess
import unicodedata

LINE_LIMIT = 200
TITLE_LIMIT = 120
MAX_FILE_BYTES = 256 * 1024
GIT_TIMEOUT_SECONDS = 60


def one_line(value, limit: int = LINE_LIMIT) -> str:
    """value on one line: control, format and space characters become single spaces, cut at limit characters."""
    text = " ".join("".join(" " if unicodedata.category(c)[0] in "CZ" else c for c in str(value)).split())
    return text if len(text) <= limit else text[:limit - 1].rstrip() + "…"


def quoted_title(title) -> str:
    """An issue or pull request title, marked as data its author wrote."""
    words = one_line(title, TITLE_LIMIT).replace('"', "'")
    return f'untrusted title "{words}"'


def tracked_by_git(path: str) -> bool:
    command = ["git", "-c", "core.fsmonitor=false", "--literal-pathspecs", "-C", os.path.dirname(path) or ".",
               "ls-files", "--error-unmatch", "--", os.path.basename(path)]
    try:
        return subprocess.run(command, capture_output=True, timeout=GIT_TIMEOUT_SECONDS).returncode == 0
    except FileNotFoundError:
        return False
    except (OSError, subprocess.TimeoutExpired):
        return True


def unsafe_file(path: str, check_tracked: bool = True) -> str:
    """Why the file a delegate could have made must not be read, or ""."""
    try:
        found = os.lstat(path)
    except OSError:
        return "it cannot be read"
    if not stat.S_ISREG(found.st_mode):
        return "it is not a regular file"
    if os.path.islink(os.path.dirname(path)):
        return "its folder is a symlink"
    if found.st_size > MAX_FILE_BYTES:
        return f"it is over {MAX_FILE_BYTES // 1024} KB"
    if check_tracked and tracked_by_git(path):
        return "Git tracks it"
    return ""


def _open_regular(path, flags: int) -> int:
    """Open without following a symlink or waiting on a FIFO, and only a regular file."""
    descriptor = os.open(path, flags | os.O_NOFOLLOW | os.O_NONBLOCK)
    if not stat.S_ISREG(os.fstat(descriptor).st_mode):
        os.close(descriptor)
        raise OSError(f"not a regular file: {path}")
    return descriptor


def read_plain(path) -> str:
    """The text of a regular file of at most MAX_FILE_BYTES, line endings kept."""
    with os.fdopen(_open_regular(path, os.O_RDONLY), "rb") as opened:
        data = opened.read(MAX_FILE_BYTES + 1)
    if len(data) > MAX_FILE_BYTES:
        raise OSError(f"over {MAX_FILE_BYTES // 1024} KB: {path}")
    return data.decode("utf-8")


def write_plain(path, text: str) -> None:
    with os.fdopen(_open_regular(path, os.O_WRONLY), "wb") as opened:
        opened.truncate(0)
        opened.write(text.encode("utf-8"))
