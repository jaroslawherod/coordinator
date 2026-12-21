"""Tests for delegate_cap.py --send and Claude Code's account dialog."""
from __future__ import annotations

import json
import unittest

from tests.helpers import COORD_SCRIPTS, Sandbox, make_terminal
from tests.screens import ACCOUNT_DIALOG_SCREEN


class TestAccountDialog(unittest.TestCase):
    def setUp(self):
        self.sb = Sandbox()
        self.sb.write_backlog("demo", "# demo\n\n## Boundary\nOwns.\n\n## Standing yes\n\n## Open\n\n## Done\n")

    def tearDown(self):
        self.sb.cleanup()

    def test_send_refuses_or_reports_undelivered_when_the_account_dialog_shows(self):
        send_log = self.sb.root / "sends.log"
        screen = self.sb.root / "screen.txt"
        after_send = self.sb.root / "after-send.txt"
        self.sb.write_stub("hc", f"""case "$1" in
  read) cat "{screen}" ;;
  send) echo "$@" >> "{send_log}"; cp "{after_send}" "{screen}"; echo '{{"ok":true}}' ;;
esac
""")
        tf = self.sb.root / "terms.json"
        tf.write_text(json.dumps([make_terminal("t1", None, "demo", "done", role="coordinator"),
                                  make_terminal("t2", "d1", "demo", "working")]))

        def send(before: str, after: str):
            screen.write_text(before)
            after_send.write_text(after)
            return self.sb.run_script(COORD_SCRIPTS / "delegate_cap.py", "--domain", "demo", "--to", "d1", "--send",
                                      "go", "--terminals", str(tf), env_extra={"HC_TERMINAL_ID": "t1"})

        refused = send(ACCOUNT_DIALOG_SCREEN, ACCOUNT_DIALOG_SCREEN)
        self.assertEqual(refused.returncode, 2, refused.stdout + refused.stderr)
        self.assertIn("NOT SENT", refused.stderr)
        self.assertIn("arrow keys", refused.stderr)
        self.assertFalse(send_log.exists())

        opened = send("ready", ACCOUNT_DIALOG_SCREEN)
        self.assertEqual(opened.returncode, 2, opened.stdout + opened.stderr)
        self.assertIn("NOT DELIVERED", opened.stderr)

        rule = "\u2500" * 40
        quoted = f"{ACCOUNT_DIALOG_SCREEN}\n{rule}\n\u276f \n{rule}\n  auto mode on\n"
        delivered = send(quoted, quoted)
        self.assertEqual(delivered.returncode, 0, delivered.stdout + delivered.stderr)

        notice = ("This session belongs to another account, so nothing was sent. Send a message to choose which "
                  f"account to use.\n{rule}\n\u276f \n{rule}\n")
        sent_past_notice = send(notice, notice)
        self.assertEqual(sent_past_notice.returncode, 0, sent_past_notice.stdout + sent_past_notice.stderr)

        self.sb.write_stub("hc", 'case "$1" in read) exit 1 ;; send) echo \'{"ok":true}\' ;; esac\n')
        unreadable = send("", "")
        self.assertEqual(unreadable.returncode, 0, unreadable.stdout + unreadable.stderr)

    def test_a_codex_delegate_that_prints_the_title_still_gets_the_message(self):
        self.sb.write_stub("hc", f"""case "$1" in
  read) echo "This session belongs to another account" ;;
  send) echo '{{"ok":true}}' ;;
esac
""")
        codex = make_terminal("t2", "d1", "demo", "working")
        codex["labels"]["fleet.agent"] = "codex"
        codex["foreground"] = {"pid": 1001, "argv": ["/opt/codex/bin/codex", "--no-daemon"]}
        tf = self.sb.root / "terms.json"
        tf.write_text(json.dumps([make_terminal("t1", None, "demo", "done", role="coordinator"), codex]))
        sent = self.sb.run_script(COORD_SCRIPTS / "delegate_cap.py", "--domain", "demo", "--to", "d1", "--send", "go",
                                  "--terminals", str(tf), env_extra={"HC_TERMINAL_ID": "t1"})
        self.assertEqual(sent.returncode, 0, sent.stdout + sent.stderr)


if __name__ == "__main__":
    unittest.main()
