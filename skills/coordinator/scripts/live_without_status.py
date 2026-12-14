"""Whether a delegate's terminal is running an agent that has not reported a status yet."""
import fleet
from fleet import CheckError
from terminal_agents import AGENT_NAMES


def process_alive(address: str) -> bool:
    """The terminal is live and its process has not exited, as `hc get` shows it."""
    try:
        terminal = fleet.terminal_or_none(address)
    except CheckError:
        return False
    return bool(terminal) and terminal.get("state") == "live" and terminal.get("exit_code") is None


def note(address: str, program: str) -> str:
    """program is the agent's command, such as fleet.CLAUDE or fleet.CODEX."""
    return (f"{AGENT_NAMES[program]} is running in terminal {address} but has not reported a status within "
            f"{fleet.SECONDS_TO_WAIT_FOR_AGENT} seconds. Its startup hooks may still be running.")
