// The checks and the one send behind the Approve button. No Herdr imports, so node can test it.
// approve() is called from the confirm dialog's Approve click and from nowhere else.
/**
 * Where `gh` checks a card's PR: { cwd, on }, or null. The card's or the board's `repo` folder on
 * this computer, else the folder the card's terminal is in, on that terminal's machine.
 * A wrong folder cannot approve anything: the PR there would not have the card's head.
 */
export function repoFolder(card, boardRepo, terminal, home) {
  const set = card?.repo || boardRepo;
  if (set) {
    if (typeof set !== "string") return null;
    const cwd = set === "~" || set.startsWith("~/") ? home + set.slice(1) : set;
    return /^([/\\]|[A-Za-z]:[/\\])/.test(cwd) ? { cwd } : null;
  }
  if (!terminal?.cwd) return null;
  const slash = String(terminal.address).indexOf("/");
  return { cwd: terminal.cwd, on: slash > 0 ? terminal.address.slice(0, slash) : undefined };
}

/** What a card asks to have approved, or null: only a review card with pr, head and terminal. */
export function approval(card) {
  if (card?.phase !== "review") return null;
  const { pr, head, terminal } = card;
  if (!Number.isInteger(pr) || pr <= 0) return null;
  if (typeof head !== "string" || !/^[0-9a-f]{40}$/i.test(head)) return null;
  if (typeof terminal !== "string" || !/^([\w.][\w.-]*\/)?t\d+$/.test(terminal)) return null;
  return { pr, head: head.toLowerCase(), terminal };
}

/** One send per PR and head. */
export const sentKey = (a) => `${a.pr}@${a.head}`;

// Why the terminal cannot take the approval now, or null.
function notWaiting(address, agent) {
  if (!agent.live) return `${address} is not running`;
  if (!agent.status) return `${address} is not an agent`;
  if (agent.status !== "idle" && agent.status !== "done") return `${address} is ${agent.status}, not waiting`;
  return null;
}

/**
 * Checks the PR and the worker, then sends "approve #<pr>".
 * folder(): repoFolder()'s answer. agentOf(address): { live, status } read now. record(key): an earlier send's state.
 * setRecord(key, state): "sending" | "sent" | "failed". cancelled(): the dialog is gone.
 * Resolves with { sent: boolean, message }.
 */
export async function approve(card, { exec, folder, agentOf, record, setRecord, cancelled }) {
  const no = (why) => ({ sent: false, message: `Nothing sent: ${why}.` });
  const a = approval(card);
  if (!a) return no("the card does not ask for approval");
  const key = sentKey(a);
  const used = () => no(`a send for PR #${a.pr} at this head was already started`);
  if (record(key)) return used();

  const where = folder();
  if (!where) return no("no repo folder: set \"repo\" in the board file to an absolute or ~/ path");

  let pull;
  try {
    const r = await exec("gh", ["pr", "view", String(a.pr), "--json", "headRefOid,state"], where);
    if (r.code !== 0) return no(`gh cannot read PR #${a.pr}: ${r.stderr.trim() || `exit ${r.code}`}`);
    pull = JSON.parse(r.stdout);
  } catch (e) {
    return no(`gh cannot read PR #${a.pr}: ${e?.message ?? e}`);
  }
  if (pull?.state !== "OPEN") return no(`PR #${a.pr} is ${String(pull?.state ?? "in an unknown state").toLowerCase()}, not open`);
  const head = String(pull.headRefOid ?? "").toLowerCase();
  if (head !== a.head) return no(`the PR head is now ${head.slice(0, 8) || "unknown"}, not ${a.head.slice(0, 8)}`);

  // Everything from here to the send runs without a pause, so two dialogs cannot both pass.
  if (cancelled()) return no("cancelled");
  const why = notWaiting(a.terminal, agentOf(a.terminal));
  if (why) return no(why);
  if (record(key)) return used();
  setRecord(key, "sending");

  // A failed send may still have arrived, so it is never repeated from here.
  const unsure = (detail) => {
    setRecord(key, "failed");
    return {
      sent: false,
      message: `hc send failed: ${detail}. It may or may not have arrived. Look at ${a.terminal}; this button will not send again.`,
    };
  };
  try {
    // hc waits up to 60 s for a person's unfinished draft.
    const r = await exec("hc", ["send", a.terminal, `approve #${a.pr}`], { timeout: 90000 });
    if (r.code !== 0) return unsure(r.stderr.trim() || r.stdout.trim() || `exit ${r.code}`);
  } catch (e) {
    return unsure(e?.message ?? String(e));
  }
  setRecord(key, "sent");
  return { sent: true, message: "sent" };
}
