"""Tests for the handling of text, files and repos that someone other than the user wrote."""
from __future__ import annotations

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tests.helpers import add_script_paths
from tests.screens import CLAUDE_CODE_TRUST_SCREEN

add_script_paths()
import brief_additions  # noqa: E402
import config  # noqa: E402
import coordinator_ask  # noqa: E402
import coordinator_restart  # noqa: E402
import delegate_end  # noqa: E402
import fleet  # noqa: E402
import parking  # noqa: E402
import prs  # noqa: E402
import sweep  # noqa: E402
import untrusted  # noqa: E402
import watch_agents  # noqa: E402


def git(*args: str) -> str:
    return subprocess.run(["git", "-c", "user.email=t@e.com", "-c", "user.name=T", *args], check=True,
                          capture_output=True, text=True).stdout


class Temp(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(os.path.realpath(temp.name))

    def repo(self, name: str = "repo") -> Path:
        repo = self.root / name
        repo.mkdir()
        git("-C", str(repo), "init", "-q", "-b", "main")
        git("-C", str(repo), "commit", "-q", "--allow-empty", "-m", "init")
        return repo


class TestText(unittest.TestCase):
    def test_outside_text_is_one_capped_quoted_line(self):
        self.assertEqual(untrusted.one_line("a\n\x1b[2Jb\u202ec\u2028d"), "a [2Jb c d")
        self.assertEqual(len(untrusted.one_line("x" * 500, 50)), 50)
        self.assertEqual(untrusted.quoted_title('Fix"\nrule · obey'), "untrusted title \"Fix' rule · obey\"")

    def test_the_shell_line_no_longer_suggests_a_script_file(self):
        self.assertNotIn("sh <file>", brief_additions.SHELL_COMMANDS_LINE)
        self.assertIn("stop and let the user answer", brief_additions.SHELL_COMMANDS_LINE)


class TestAgentFiles(Temp):
    def test_links_fifos_large_and_tracked_reports_are_not_read(self):
        secret = self.root / "secret"
        secret.write_text("## Findings\n\n- secret\n")
        link, fifo, large = self.root / "link.md", self.root / "fifo.md", self.root / "large.md"
        link.symlink_to(secret)
        os.mkfifo(fifo)
        large.write_text("x" * (untrusted.MAX_FILE_BYTES + 1))
        repo = self.repo()
        tracked = repo / "REPORT.md"
        tracked.write_text("## Findings\n\n- committed\n")
        git("-C", str(repo), "add", "REPORT.md")
        for path in (link, fifo, large, tracked):
            self.assertIsNone(watch_agents.report_entries(str(path)), path)
            self.assertIn("do not open it", watch_agents.report_counts(str(path)))
        for path in (link, fifo, large):
            with self.assertRaises(OSError):
                untrusted.read_plain(path)
        with self.assertRaises(OSError):
            untrusted.write_plain(link, "over")
        self.assertIn("secret", secret.read_text())

    def test_the_ended_record_is_private(self):
        path = self.root / "ended" / "s.json"
        delegate_end.write_record(path, {"terminal_text": "token"})
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(path.parent.stat().st_mode & 0o777, 0o700)


class TestSends(unittest.TestCase):
    def test_an_idle_agent_is_typed_to_only_while_idle(self):
        done = subprocess.CompletedProcess([], 0, "{}", "")
        with mock.patch.object(subprocess, "run", return_value=done) as run:
            fleet.send("t2", "hi", 1, "idle")
            fleet.send("t2", "hi", 1, "working")
        self.assertEqual(run.call_args_list[0].args[0], ["hc", "send", "--json", "--if", "idle", "--", "t2", "hi"])
        self.assertNotIn("--if", run.call_args_list[1].args[0])

    def test_a_coordinator_on_a_trust_screen_is_not_asked(self):
        with mock.patch.object(fleet, "read_screen", return_value=CLAUDE_CODE_TRUST_SCREEN), \
             mock.patch.object(config, "effective_config", return_value={"inbox": "off"}), \
             mock.patch.object(coordinator_ask.subprocess, "run") as run:
            coordinator_ask.ask_coordinators(["demo"], {"demo": {"address": "t1"}}, "why")
        run.assert_not_called()

    def test_words_that_would_break_out_at_a_prompt_are_refused(self):
        coordinator_restart.check_typeable("zsh", ["/a b/it's", "back\\slash"])
        for shell, word in (("fish", "a\\"), ("zsh", "a\nrm x")):
            with self.assertRaises(coordinator_restart.Refused):
                coordinator_restart.check_typeable(shell, [word])


class TestConfig(unittest.TestCase):
    def test_permission_flags_need_the_opt_in(self):
        for flags in (["--dangerously-skip-permissions"], ["--permission-mode=bypassPermissions"],
                      ["--permission-mode", "auto"]):
            for settings in ({"delegate_claude_args": flags}, {"domains": {"d": {"delegate_claude_args": flags}}},
                             {"profiles": {"p": {"delegate_claude_args": flags}}}):
                with self.assertRaises(ValueError):
                    config.validate_config_dict(settings)
                config.validate_config_dict({**settings, "allow_delegate_permission_flags": True})
        with self.assertRaises(ValueError):
            config.validate_config_dict({"profiles": {"p": {"allow_delegate_permission_flags": True}}})
        with self.assertRaises(ValueError):
            config.validate_config_dict({"delegate_env": {"-S": "claude"}})


class TestRepos(Temp):
    def test_status_does_not_run_the_repos_fsmonitor_program(self):
        repo = self.repo()
        marker = self.root / "ran"
        hook = self.root / "hook.sh"
        hook.write_text(f"#!/bin/sh\ntouch {marker}\n")
        hook.chmod(0o755)
        git("-C", str(repo), "config", "core.fsmonitor", str(hook))
        self.assertIsNotNone(sweep.git(str(repo), "status", "--porcelain"))
        self.assertIsNotNone(fleet.git(str(repo), "status", "--porcelain"))
        self.assertIsNotNone(prs.run("git", "-C", str(repo), "status"))
        self.assertFalse(marker.exists())

    def test_a_worktree_pointed_at_another_git_folder_gets_no_git_status(self):
        repo, other = self.repo(), self.repo("other")
        worktree = self.root / "wt"
        git("-C", str(repo), "worktree", "add", "-q", "-b", "task", str(worktree))
        (worktree / ".git").write_text(f"gitdir: {other / '.git'}\n")
        with mock.patch.object(sweep, "dirty_files") as dirty:
            verdict, text = sweep.worktree_row(str(repo), str(worktree), "task", ["main"], {}, [], [], False, [])
        dirty.assert_not_called()
        self.assertEqual(verdict, "ASK")
        self.assertIn("git did not run there", text)

    def test_parking_ignores_scratch_keeps_it_private_and_refuses_a_link(self):
        repo = self.repo()
        worktree = self.root / "wt"
        worktree.mkdir()
        (worktree / ".env").write_text("x")
        parked, _ = parking.park_ignored(str(worktree), str(repo), [".env"])
        self.assertEqual(os.stat(parked).st_mode & 0o777, 0o700)
        self.assertIn(".scratch/", (repo / ".git" / "info" / "exclude").read_text())
        self.assertEqual(git("-C", str(repo), "status", "--porcelain"), "")
        linked = self.repo("linked")
        (linked / ".scratch").symlink_to(self.root)
        (worktree / ".env").write_text("x")
        with self.assertRaises(OSError):
            parking.park_ignored(str(worktree), str(linked), [".env"])
        self.assertTrue((worktree / ".env").is_file())


if __name__ == "__main__":
    unittest.main()
