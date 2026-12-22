# Board

The Coordinator layout has a kanban board (`herdr/mods/coordinator-board`).
It shows one card per item in Open, in the phase it has reached, and what
waits on the user. It only reads the file below. A coordinator writes it.

Keep it only when the user uses the board: the file exists, or they ask for it.

## The file

`coordinator-board.json` in the Herdr app's home (`~/.config/herdr-app/`).

```json
{
  "repo": "~/src/app",
  "updated": "2030-01-31T12:00:00Z",
  "limits": { "implement": 3, "review": 2 },
  "cards": [
    {
      "domain": "web-app",
      "title": "Keep the form after a failed save",
      "phase": "review",
      "terminal": "t7",
      "issue": 12,
      "url": "https://github.com/OWNER/REPO/issues/12",
      "pr": 34,
      "head": "0123456789abcdef0123456789abcdef01234567",
      "ci": "pass",
      "since": "2030-01-31T11:40:00Z",
      "progress": { "done": 3, "total": 4 },
      "note": "Waiting for your yes to merge.",
      "question": "Merge now? (1) Yes (2) After the release. Recommendation: 1."
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `cards` | Required. The only required card field is `phase`. |
| `repo` | An absolute or `~/` folder of the Git checkout where `gh` checks a card's PR. A card's own `repo` wins. With neither, the folder the card's terminal is in |
| `updated` | When the file was last written, ISO 8601 |
| `limits` | Most cards wanted per phase; the column marks full and over |
| `phase` | `todo`, `plan`, `implement`, `ci`, `review`, `ship` or `done`. A card with another value is not shown |
| `domain` | The coordinator that owns the card |
| `title` | The task in a few words |
| `terminal` | The address of the session that does the work and gets the answer, as `hc ls` shows it |
| `issue`, `url` | The issue's number and web address |
| `pr`, `head` | The PR's number or web address, and its full 40-character head commit. The Approve button needs a numeric `pr`, a `head`, a `terminal` and the `review` phase |
| `ci` | `pass`, `fail` or `running` |
| `since` | When the card entered its phase, ISO 8601 |
| `progress` | `done` and `total` tasks |
| `note` | One line on where it stands |
| `blocked` | Why the card cannot move. It puts the card under Needs you |
| `question` | The open ask, self-contained. It puts the card under Needs you and opens in the question popup. Choices written as `(1) … (2) …` or numbered lines become buttons |

## Rules for coordinators

- Several coordinators share the file. Change only the cards of your own
  domain. Hold an exclusive lock on `coordinator-board.json.lock` (Python's
  `fcntl.flock`) while you read, change and write it, and write to a
  temporary file that you then rename over it.
- Update a card in the turn its item changes, with the notes. The notes stay
  the record; the board is a view of them.
- Every ask that waits on the user is some card's `question`. Remove it in the
  turn it is answered, and write a new one for a new ask. A delegate's
  question, from its `REPORT.md`, goes on its card as you relay it.
- Set `head` only for a commit you have verified, and move it when the PR's
  head moves. Leave it out until the PR is ready for the user's yes.

## What the board sends

Only the user's own click sends anything, with `hc send`:

- **Approve**, after a confirm dialog, sends `approve #<pr>` to the card's
  terminal. It first checks that the PR is open with that head and that the
  agent is idle or done. It is the user's yes to merge that PR at that head.
- **Send** or Enter in the question popup sends the typed answer to the
  session that asked. Nothing is sent to a session at a permission prompt.

A coordinator, delegate or script never sends either on the user's behalf.
When an answer arrives at a delegate, its coordinator reads it in the
`REPORT.md` and records the decision.

## Needs you

A card waits on the user when it has `blocked` or `question`; when its session
stopped (`inbox.stop`), has asks in its inbox (`inbox.needs-you`), is blocked
or in error, or is no longer running; or when a sub-agent of it is blocked. A
finished session counts until the user looks at it, except a delegate's: its
coordinator reports that. A session waiting only on a command it declared with
`fleet.waiting.<task id>` counts as idle. These match the sidebar.
