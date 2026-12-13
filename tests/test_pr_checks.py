"""Tests for pr_checks.py through the watcher's pull request snapshot and fleet_status.py's waits_on."""
from __future__ import annotations

import unittest
from unittest import mock

from tests.helpers import add_script_paths

add_script_paths()
import pr_waits  # noqa: E402
import watch_prs  # noqa: E402


def check_run(event, status="COMPLETED"):
    return {"__typename": "CheckRun", "status": status, "checkSuite": {"workflowRun": {"event": event}}}


TARGET_ONLY = {"state": "SUCCESS", "contexts": {"nodes": [check_run("pull_request_target")]}}
PULL_REQUEST_RAN = {"state": "SUCCESS", "contexts": {"nodes": [check_run("pull_request_target"), check_run("pull_request")]}}
STATUS_ONLY = {"state": "SUCCESS", "contexts": {"nodes": [{"__typename": "StatusContext", "state": "SUCCESS"}]}}


def watched_pr(rollup, mergeable="MERGEABLE"):
    return {
        "state": "OPEN", "reviewDecision": "", "headRefName": "feat", "mergeable": mergeable,
        "author": {"login": "me"},
        "reviews": {"totalCount": 0, "nodes": []},
        "comments": {"totalCount": 0, "nodes": []},
        "commits": {"nodes": [{"commit": {"statusCheckRollup": rollup}}]},
    }


def listed_pr(rollup, mergeable="MERGEABLE"):
    return {
        "number": 5, "createdAt": "2026-12-01T00:00:00Z", "isDraft": False, "mergeable": mergeable,
        "baseRefName": "main", "reviewDecision": None, "reviewRequests": {"totalCount": 0},
        "commits": {"nodes": [{"commit": {"committedDate": "2026-12-02T00:00:00Z", "statusCheckRollup": rollup}}]},
        "reviewThreads": {"nodes": []},
        "latestOpinionatedReviews": {"nodes": []},
        "timelineItems": {"nodes": []},
    }


class TestWatcherChecks(unittest.TestCase):
    def snapshot(self, prs):
        repository = {f"p{n}": pr for n, pr in prs.items()}
        response = {"data": {"viewer": {"login": "me"}, "repository": repository}}
        with mock.patch.object(watch_prs, "run_json", return_value=(response, None)):
            snap, failed = watch_prs.pr_snapshot([f"org/repo#{n}" for n in prs])
        self.assertEqual(failed, {})
        return snap

    def test_checks_pass_only_once_a_check_on_the_pull_requests_code_finished(self):
        before = self.snapshot({10: watched_pr(None), 11: watched_pr(None), 12: watched_pr(None)})
        after = self.snapshot({10: watched_pr(TARGET_ONLY), 11: watched_pr(PULL_REQUEST_RAN), 12: watched_pr(STATUS_ONLY)})
        self.assertEqual(list(watch_prs.pr_events(before, after)),
                         ["pr repo#11 checks success", "pr repo#12 checks success"])

    def test_a_conflict_is_reported_once_and_never_as_passed_checks(self):
        before = self.snapshot({10: watched_pr(None)})
        conflicting = self.snapshot({10: watched_pr(TARGET_ONLY, "CONFLICTING")})
        self.assertEqual(list(watch_prs.pr_events(before, conflicting)), ["pr repo#10 merge conflict"])
        recomputing = self.snapshot({10: watched_pr(TARGET_ONLY, "UNKNOWN")})
        watch_prs.hold_unknown_conflict(conflicting, recomputing)
        self.assertEqual(list(watch_prs.pr_events(conflicting, recomputing)), [])
        again = self.snapshot({10: watched_pr(TARGET_ONLY, "CONFLICTING")})
        self.assertEqual(list(watch_prs.pr_events(recomputing, again)), [])


class TestStatusWaits(unittest.TestCase):
    def waits(self, rollup, mergeable="MERGEABLE"):
        return pr_waits.waits_on(listed_pr(rollup, mergeable), {})[:2]

    def test_pull_request_target_runs_alone_wait_on_ci(self):
        self.assertEqual(self.waits(TARGET_ONLY), ("CI", "checks not started"))
        self.assertEqual(self.waits(PULL_REQUEST_RAN), ("the user", "ready to merge"))

    def test_a_conflict_is_reported_as_a_conflict(self):
        self.assertEqual(self.waits(TARGET_ONLY, "CONFLICTING"), ("the fleet", "merge conflict"))
        self.assertEqual(self.waits(None, "CONFLICTING"), ("the fleet", "merge conflict"))

    def test_no_checks_at_all_is_not_called_passed(self):
        self.assertEqual(self.waits(None), ("the user", "ready to merge, no checks reported"))


if __name__ == "__main__":
    unittest.main()
