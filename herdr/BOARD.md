# The kanban board

The Coordinator layout's board shows one card per unit of work: an issue, its
branch and its pull request. The coordinators write the board file and follow
the rules below. The board enforces nothing: it reads the file, marks what
breaks a limit, and sends only what you click (Approve, or an answer).

## The file

`coordinator-board.json` in the Herdr app's home, `~/.config/herdr-app/`.

```json
{
  "updated": "2026-01-01T12:00:00Z",
  "limits": { "plan": 3, "implement": 2, "ci": 6, "review": 10, "ship": 2 },
  "cards": [
    { "issue": 12, "title": "Add the form", "url": "https://github.com/owner/repo/issues/12",
      "phase": "implement", "terminal": "t7", "since": "2026-01-01T11:40:00Z" }
  ]
}
```

Several coordinators write it. Each changes only its own cards, under a lock:

```sh
B=~/.config/herdr-app/coordinator-board.json
flock $B.lock sh -c "jq '<filter>' $B > $B.tmp && mv $B.tmp $B"
```

`limits` is optional. Without a key the board uses PLAN 3, IMPLEMENT 2, CI 6
and REVIEW/SHIP 10 (`review`). `ship` is an extra limit inside REVIEW/SHIP.

| Card field | Meaning |
|---|---|
| `issue`, `title`, `url` | the GitHub issue. Approve reads the repo from `url` |
| `phase` | `todo`, `plan`, `implement`, `ci`, `review`, `ship` or `done` |
| `since` | when the phase began, ISO 8601 |
| `terminal` | the worker's address |
| `epic` | the epic the item belongs to |
| `pr`, `head` | PR number, and the full SHA you were asked to approve |
| `ci` | `pass`, `fail` or `running` |
| `progress` | `{ "done": n, "total": n }` tasks |
| `note` | one line of state, such as the names of the failing checks |
| `blocked` | why the item needs the person |
| `question` | the worker's question, word for word, with options and a recommendation |
| `bounces` | returns from CI or review to `implement` for failed checks |
| `returning` | `true` while a return waits for room |
| `paused` | `slot` or `dependency` |
| `waits` | what the item waits for, such as `#12` or `GitHub review` |
| `fast` | `true` when it skipped PLAN |
| `outcome` | on a `done` card that did not merge: `failed`, `cancelled` or `rejected` |

## Approve

The button shows on a `review` card with `url`, `pr`, `head` (40 hex digits)
and `terminal`, and not while the card is `blocked`, has a `question` or says
`ci: fail`. The dialog reads the PR's title and checks from GitHub. On your
click the board sends `approve #<pr>` only if the worker's folder has the
card's repo as its `origin`, the PR is open at that head with no failed check,
the card is unchanged and the worker is idle. The message names no repo or
commit, because the autopilot accepts only the bare form, so its own gate must
still refuse a head that moved.

The file is written by agents. The board drops hidden and direction-changing
characters from it and opens only `https://github.com/` links.

## Flow rules

These are for the coordinator that writes the file.

- Items are pulled. Start one only when its next column has a free slot, and
  count every card in the file first, not only your own.
- An item whose issue has the `fast-path` label goes from TODO to IMPLEMENT.
- In PLAN, post the plan as one comment on the issue and update that comment.
  The plan needs no approval. An item with an open question stays in PLAN.
- Moves: TODO, PLAN, IMPLEMENT, CI (PR reported), REVIEW/SHIP (checks green),
  DONE (merged). Work that needs no PR goes from PLAN or IMPLEMENT to DONE.
- Failed checks, requested changes or a merge conflict return the item to
  `implement`. A plan proved wrong returns it to `plan`.
- A return may take IMPLEMENT one over its limit. A new start may not.
- Count a bounce for each return for failed checks. At the third, set
  `blocked` and ask the person. Their answer, or green checks, resets it to 0.
- An item that depends on another does not start before that one is in CI,
  and does not enter REVIEW/SHIP before that one is there or done. While it
  waits, set `paused` to `dependency`: it holds no slot.
- A blocked item, or one paused for a slot, keeps its slot.
- A worker runs only in PLAN, IMPLEMENT and the merge step. In CI and review,
  watch the PR instead.
- Merging follows the project's own approval rules. An approval holds for one
  head commit: on a new commit, move the item back to `ci` and set the new
  `head`. No agent sends or types an approval.

## Needs you

The top strip lists the cards that wait on the person: `blocked` or `question`
set, an agent or helper asking, a worker that is gone, three bounces, a
finished agent you have not looked at, or more than 24 hours in review.
