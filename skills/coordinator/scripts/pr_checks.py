"""What a pull request's checks say about its head commit, from GitHub's status check rollup.

GitHub attaches pull_request_target runs to a pull request's head commit, but
they run the base branch's workflow, not the pull request's code. Right after
a push, and on a pull request that conflicts with its base, which gets no
pull_request run, they can be the only checks, and the rollup then reads
SUCCESS though the pull request's own checks never ran.
"""

ROLLUP_FIELDS = """statusCheckRollup { state contexts(first: 100) { nodes { __typename
  ... on CheckRun { status checkSuite { workflowRun { event } } }
  ... on StatusContext { state } } } }"""
NOT_STARTED = "NOT_STARTED"
UNFINISHED = {"PENDING", "EXPECTED"}


def ran_on_the_pull_request(context):
    """A check that finished on the pull request's own code: a status, or a check run from any event but
    pull_request_target."""
    if context.get("__typename") == "StatusContext":
        return context.get("state") not in UNFINISHED
    run = (context.get("checkSuite") or {}).get("workflowRun") or {}
    return context.get("status") == "COMPLETED" and run.get("event") != "pull_request_target"


def checks_state(rollup):
    """The rollup's state, None when the head commit has no checks, or NOT_STARTED when it reads SUCCESS
    though no check of the first 100 finished on the pull request's own code."""
    if not rollup:
        return None
    contexts = (rollup.get("contexts") or {}).get("nodes") or []
    if rollup.get("state") == "SUCCESS" and not any(ran_on_the_pull_request(c or {}) for c in contexts):
        return NOT_STARTED
    return rollup.get("state")
