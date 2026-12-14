# Start a delegate

`<scripts>` is this skill's `scripts/` folder. `delegate_start.py` runs the
cap check in [fleet.md](fleet.md) and sets the labels it describes.

1. Worktree, in the user's worktree folder. Without a convention of theirs,
   use `<parent>/worktrees/<repo>/<name>`, where `<parent>` is the folder
   that holds the repo; fleet-sweep looks there for leftover processes:
   `git -C <repo> worktree add <parent>/worktrees/<repo>/<name> -b <branch> <base>`.
   Then install the repo's dependencies in the worktree, the way the repo's
   own docs or lockfile say, so its checks run there: formatter and linter
   plugins resolve from the worktree's own folder, not the main checkout's.
   For a pnpm repo that is `pnpm install --frozen-lockfile --offline`,
   which hardlinks from the pnpm store and costs little disk.
   A domain with no repo skips this; the delegate's folder is the domain's.
   `delegate_start.py` refuses a `--cwd` inside a repo's main checkout, the
   working tree the repo was cloned into, and prints the worktree command. A
   domain that works in a shared main checkout on purpose, such as a dotfiles
   repo or a notes folder inside one, passes `--in-main-checkout`. A linked
   worktree and a folder outside Git need neither.
2. Brief: write it from brief.md into the worktree's `.scratch/BRIEF.md`.
3. Start it:
   `<scripts>/delegate_start.py <name> --task "<task>" --cwd <worktree> --brief <brief path> --model <sonnet|opus|fable> [--effort <low|medium|high|xhigh|max>]`.
   For a Codex delegate pass `--agent codex` instead of the Claude Code
   options:
   `<scripts>/delegate_start.py <name> --task "<task>" --cwd <worktree> --brief <brief path> --agent codex [--model <Codex model>]`.
   It runs the cap check, starts Claude Code or Codex in a new terminal named
   `<name>` with the brief as its first message, and opens the tab
   "<domain> [<task>]". The terminal is your child, so the app lists the
   delegate under you, and it keeps running when your session ends. When the
   brief lacks any of the three report headings of brief.md, it first adds
   to the brief file. A brief with its own "Report" heading gets only
   brief.md's list of the missing headings and its lead sentence, at the end
   of that section. Any other brief gets brief.md's Report section appended,
   without the entries for headings the brief already has. A code block or HTML
   comment the brief leaves open is closed before anything is added after it.
   For a Claude Code delegate it also adds, once, a line saying that Claude
   Code's permission check stops at a shell command it cannot fully parse, so
   the delegate runs one literal command per shell call.
   When Git
   does not ignore `.scratch/` in the worktree, it adds it to the repo's
   `info/exclude`. Pick the model for each task from its
   brief, with no default: the cheapest model that will do this task well.
   A brief that settles what to build and how to check it needs less than
   one that leaves design, ambiguous requirements or a hard diagnosis to the
   delegate. Say in one line why you chose the model, in the reply that
   names the tab. Pass `fable` or `--effort` only when
   the user names them: without `--effort` the delegate runs at the effort
   in their Claude Code settings. Every Claude Code delegate also gets the config's
   `delegate_claude_args`, such as `["--autocompact", "300000"]` to compact
   earlier and keep each response cheaper, and every delegate gets the
   environment variables in the config's `delegate_env`.

   The models differ by agent. Claude Code takes `sonnet`, `opus` or `fable`,
   and `--model` is required. Codex takes any model name Codex accepts, passed
   as `codex -m <model>`. Without `--model` it runs Codex's own default. A
   Codex delegate takes no `--effort` and no `delegate_claude_args`. It runs
   `codex --no-daemon`, so its commands run in its own terminal. Codex cannot
   be given a session id, so its terminal carries a fleet-made one as
   `fleet.session`, beside `fleet.agent=codex`. The cap check,
   `fleet_status.py` and the watcher count and watch it like any other
   delegate. `delegate_end.py` ends it, and measures how long it has been
   quiet from its last status change. It does not resume it: resume it with
   `codex resume` in its folder.
4. Write the handle the script prints in the task's item in Open. It holds
   the name, terminal address, tab label, worktree, branch, session id and
   model.
5. Confirm it started: `hc get <name>` shows `working`. When it does not
   within a minute, read the terminal with `hc read <name>`. A dialog,
   including the folder trust prompt in a new worktree, is the user's: name
   the tab. Start the next delegate only after this one shows `working`, so
   the next cap check counts it. When Codex stops on a screen that waits for
   the user, such as "Trust this folder?" or "Hooks need review",
   `delegate_start.py` types nothing, prints the tab and the screen, and exits
   3. It still prints the handle: write it in Open, and tell the user which
   tab waits on them.
