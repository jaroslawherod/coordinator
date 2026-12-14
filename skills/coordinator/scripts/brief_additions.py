"""What delegate_start.py adds to a brief before the delegate reads it: the report headings it lacks, and for a
Claude Code delegate the line on the shell commands Claude Code's permission check stops at."""

from __future__ import annotations

from pathlib import Path

import watch_agents
from check_error import CheckError

BRIEF_TEMPLATE = Path(__file__).resolve().parent.parent / "brief.md"
SHELL_COMMANDS_LINE = (
    "Claude Code's permission check stops for the user's answer at a shell command it cannot fully parse, such as "
    "`sh -c`, or `rm` on a variable or a glob. Run one literal command per shell call, and put a multi-step check "
    "in a `.scratch/` script that you run with `sh <file>`."
)


def report_section(coordinator_address: str) -> str:
    """brief.md's Report section, from its heading to the end of the brief template's code block."""
    lines = BRIEF_TEMPLATE.read_text(encoding="utf-8").splitlines()
    if "## Report" not in lines:
        raise CheckError(f"no \"## Report\" line in {BRIEF_TEMPLATE}")
    section = []
    for line in lines[lines.index("## Report"):]:
        if line.startswith("```"):
            break
        section.append(line)
    return "\n".join(section).strip().replace("<coordinator's address>", coordinator_address)


def without_headings(section: str, present: list[str]) -> str:
    """The Report section without its list entries for the report headings the brief already has."""
    entry_starts = tuple(f"- `## {title}`" for title in present)
    kept, dropping = [], False
    for line in section.splitlines():
        if not line.startswith("  "):
            dropping = line.lower().startswith(entry_starts)
        if not dropping:
            kept.append(line)
    return "\n".join(kept).replace("these three headings", "these headings")


def heading_list(section: str) -> str:
    """The part of brief.md's Report section that asks for the report headings: its lead sentence and list."""
    lines = section.splitlines()
    start = next((number for number, line in enumerate(lines) if line.startswith("Then add these")), None)
    if start is None:
        raise CheckError(f"no \"Then add these\" line in the Report section of {BRIEF_TEMPLATE}")
    kept, in_list = [], False
    for line in lines[start:]:
        if in_list and not line.strip():
            break
        in_list = in_list or line.startswith("- ")
        kept.append(line)
    return "\n".join(kept).replace("Then add these", "In `REPORT.md` beside this brief, add these", 1)


def add_report_section(brief: str, coordinator_address: str) -> bool:
    """Add the report headings a brief lacks. True when it did.

    A brief with its own "Report" section gets only the list of missing headings and its lead sentence, at the
    end of that section. Any other brief gets brief.md's Report section appended.
    """
    path = Path(brief)
    with path.open(encoding="utf-8", newline="") as opened:
        text = opened.read()
    outside_code, closing_line = watch_agents.read_fences(text)
    words = " ".join(" ".join(line for _, line in outside_code).split()).lower()
    headings = watch_agents.headings_in(outside_code)
    titles = {title for _, title in headings.values()}
    present = [title for title, _, _ in watch_agents.REPORT_HEADINGS
               if title in titles or f"`## {title}`" in words]
    if len(present) == len(watch_agents.REPORT_HEADINGS):
        return False
    section = report_section(coordinator_address)
    own = next(((number, level) for number, (level, title) in headings.items() if title == "report"), None)
    if own:
        section = heading_list(section)
    if present:
        section = without_headings(section, present)
    after_own = None
    if own:
        after_own = next((number for number, (level, _) in headings.items() if number > own[0] and level <= own[1]),
                         None)
    lines = text.splitlines(keepends=True)
    head, tail = "".join(lines[:after_own]), "" if after_own is None else "".join(lines[after_own:])
    line_break = "\r\n" if "\r\n" in text else "\n"
    addition = "" if head.endswith(("\n", "\r")) else line_break
    if closing_line and not tail:
        addition += closing_line + line_break
    if (head + addition).splitlines()[-1:] != [""]:
        addition += line_break
    addition += section.replace("\n", line_break) + line_break
    if tail:
        addition += line_break
    with path.open("w", encoding="utf-8", newline="") as written:
        written.write(head + addition + tail)
    return True


def add_shell_commands_line(brief: str) -> bool:
    """Add SHELL_COMMANDS_LINE to a brief that lacks it, before its Report heading or at its end. True when it did."""
    path = Path(brief)
    with path.open(encoding="utf-8", newline="") as opened:
        text = opened.read()
    if SHELL_COMMANDS_LINE in text:
        return False
    outside_code, closing_line = watch_agents.read_fences(text)
    report = next((number for number, (_, title) in watch_agents.headings_in(outside_code).items() if title == "report"),
                  None)
    line_break = "\r\n" if "\r\n" in text else "\n"
    if report is None:
        head, tail = text, ""
        if head and not head.endswith(("\n", "\r")):
            head += line_break
        if closing_line:
            head += closing_line + line_break
    else:
        lines = text.splitlines(keepends=True)
        head, tail = "".join(lines[:report]), line_break + "".join(lines[report:])
    head = head.rstrip("\r\n") + line_break * 2 if head.strip() else ""
    with path.open("w", encoding="utf-8", newline="") as written:
        written.write(head + SHELL_COMMANDS_LINE + line_break + tail)
    return True
