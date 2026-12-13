"""Tests for what delegate_start.py and delegate_cap.py check before a delegate starts."""
from __future__ import annotations

import json
import subprocess
import unittest

from tests.helpers import COORD_SCRIPTS, Sandbox, add_script_paths, make_terminal

add_script_paths()
import delegate_start  # noqa: E402


class TestStartGuards(unittest.TestCase):
    def setUp(self):
        self.sb = Sandbox()
        self.sb.write_backlog("demo", "# demo\n\n## Boundary\nOwns.\n\n## Standing yes\n\n## Open\n\n## Done\n")

    def tearDown(self):
        self.sb.cleanup()

    def test_a_start_after_its_own_allowed_check_uses_the_slot_that_check_held(self):
        self.sb.write_backlog("other", "# other\n\n## Boundary\nOwns.\n\n## Open\n")
        settings = json.loads(self.sb.config_path.read_text())
        settings["max_global_working_delegates"] = 2
        self.sb.config_path.write_text(json.dumps(settings))
        terms = [make_terminal("t1", None, "demo", "done", role="coordinator"),
                 make_terminal("t2", "o1", "other", "working")]
        tf = self.sb.root / "terms.json"
        tf.write_text(json.dumps(terms))

        def check(*flags):
            return self.sb.run_script(COORD_SCRIPTS / "delegate_cap.py", "--domain", "demo", "--terminals", str(tf),
                                      *flags, env_extra={"HC_TERMINAL_ID": "t1"})

        first = check("--starting", "d1")
        self.assertEqual(first.returncode, 0, first.stdout + first.stderr)
        again = check("--starting", "d1")
        self.assertEqual(again.returncode, 0, again.stdout + again.stderr)
        self.assertIn("d1 already holds a slot", again.stdout)
        another = check("--starting", "d2")
        self.assertEqual(another.returncode, 1, another.stdout + another.stderr)

    def test_delegate_start_refuses_a_main_checkout_but_not_a_worktree_or_a_plain_folder(self):
        repo = self.sb.root / "repo"
        subprocess.run(["git", "init", "-q", "-b", "main", str(repo)], check=True)
        subprocess.run(["git", "-C", str(repo), "-c", "user.email=t@e.com", "-c", "user.name=T", "commit", "-q",
                        "--allow-empty", "-m", "init"], check=True)
        worktree = self.sb.root / "worktrees" / "repo" / "task"
        subprocess.run(["git", "-C", str(repo), "worktree", "add", "-q", "-b", "task", str(worktree)], check=True)
        plain = self.sb.root / "notes-folder"
        plain.mkdir()
        (repo / "sub").mkdir()
        self.assertTrue(delegate_start.main_checkout(str(repo)))
        self.assertTrue(delegate_start.main_checkout(str(repo / "sub")))
        self.assertFalse(delegate_start.main_checkout(str(worktree)))
        self.assertFalse(delegate_start.main_checkout(str(plain)))

        brief = self.sb.root / "BRIEF.md"
        brief.write_text("# Brief\n")
        coordinator = json.dumps(make_terminal("t1", None, "demo", "done", role="coordinator"))
        listed = json.dumps({"terminals": [{"address": "t1", "agent": "claude-code", "status": {"state": "done"}}]})
        self.sb.write_stub("hc", f"""case "$1" in
  ls) echo '{listed}' ;;
  get) echo '{coordinator}' ;;
esac
""")
        res = self.sb.run_script(COORD_SCRIPTS / "delegate_start.py", "d1", "--task", "t", "--cwd", str(repo),
                                 "--brief", str(brief), "--model", "sonnet", env_extra={"HC_TERMINAL_ID": "t1"})
        self.assertEqual(res.returncode, 2, res.stdout + res.stderr)
        self.assertIn("main checkout", res.stderr)
        self.assertIn("worktree add", res.stderr)

    def test_the_shell_commands_line_goes_before_the_report_heading_once(self):
        line = delegate_start.SHELL_COMMANDS_LINE
        with_report = self.sb.root / "with-report.md"
        with_report.write_text("# Brief\n\n## Goal\n\nShip it.\n\n## Report\n\nWrite REPORT.md.\n")
        self.assertTrue(delegate_start.add_shell_commands_line(str(with_report)))
        self.assertFalse(delegate_start.add_shell_commands_line(str(with_report)))
        self.assertEqual(with_report.read_text(),
                         f"# Brief\n\n## Goal\n\nShip it.\n\n{line}\n\n## Report\n\nWrite REPORT.md.\n")
        open_fence = self.sb.root / "open-fence.md"
        open_fence.write_text("# Brief\n\n```sh\nmake check")
        self.assertTrue(delegate_start.add_shell_commands_line(str(open_fence)))
        self.assertEqual(open_fence.read_text(), f"# Brief\n\n```sh\nmake check\n```\n\n{line}\n")


if __name__ == "__main__":
    unittest.main()
