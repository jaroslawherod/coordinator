// The checks and the one send behind the Approve button. No Herdr imports, so node can test it.
// approve() is called from the confirm dialog's Approve click and from nowhere else.
/** What a card asks to have approved, or null: only a review card with pr, head and terminal. */
export function approval(card) {
  if (card?.phase !== "review" || card.blocked || card.ci === "fail") return null;
  if (typeof card.question === "string" && card.question.trim()) return null;
  const { pr, head, terminal } = card;
  if (!Number.isInteger(pr) || pr <= 0) return null;
  if (typeof head !== "string" || !/^[0-9a-f]{40}$/i.test(head)) return null;
  if (typeof terminal !== "string" || !/^([\w.][\w.-]*\/)?t\d+$/.test(terminal)) return null;
  return { pr, head: head.toLowerCase(), terminal };
}

/** "owner/name" from the card's GitHub address, or null. */
export function repoOf(card) {
  const found = typeof card?.url === "string" ? card.url.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\//) : null;
  return found ? found[1] : null;
}

/** "owner/name" of a GitHub remote address, or null. */
export function remoteRepo(remote) {
  const found = String(remote).trim()
    .match(/^(?:git@github\.com:|(?:ssh:\/\/git@|https:\/\/(?:[^@\/]+@)?)github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/);
  return found ? found[1] : null;
}

const FAILED = ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"];

/** "fail", "running", "pass" or "none" from gh's statusCheckRollup. */
export function checksOf(rollup) {
  const checks = Array.isArray(rollup) ? rollup : [];
  if (checks.some((c) => FAILED.includes(c.conclusion ?? c.state))) return "fail";
  if (checks.some((c) => (c.status ? c.status !== "COMPLETED" : c.state !== "SUCCESS"))) return "running";
  return checks.length ? "pass" : "none";
}

/** The PR as GitHub has it now: { title, checks }, with { why } when it cannot be approved. */
export async function lookUp(card, exec) {
  const a = approval(card);
  if (!a) return { why: "the card does not ask for approval" };
  const repo = repoOf(card);
  if (!repo) return { why: "the card has no GitHub address to check the PR against" };
  let pull;
  try {
    const r = await exec("gh", ["pr", "view", String(a.pr), "--repo", repo, "--json", "headRefOid,state,title,statusCheckRollup"]);
    if (r.code !== 0) return { why: `gh cannot read PR #${a.pr}: ${r.stderr.trim() || `exit ${r.code}`}` };
    pull = JSON.parse(r.stdout);
  } catch (e) {
    return { why: `gh cannot read PR #${a.pr}: ${e?.message ?? e}` };
  }
  const found = { title: String(pull?.title ?? "").replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " "), checks: checksOf(pull?.statusCheckRollup) };
  const no = (why) => ({ ...found, why });
  if (pull?.state !== "OPEN") return no(`PR #${a.pr} is ${String(pull?.state ?? "in an unknown state").toLowerCase()}, not open`);
  const head = String(pull.headRefOid ?? "").toLowerCase();
  if (head !== a.head) return no(`the PR head is now ${head.slice(0, 8) || "unknown"}, not ${a.head.slice(0, 8)}`);
  if (found.checks === "fail") return no("a check of this head failed");
  return found;
}

// Why the worker's folder is not a clone of `repo`, or null. The message carries no repo name.
async function wrongRepo(address, repo, folderOf, exec) {
  const { cwd, on } = folderOf(address) ?? {};
  if (!cwd) return `the folder of ${address} is unknown`;
  try {
    const r = await exec("git", ["remote", "get-url", "origin"], on ? { cwd, on } : { cwd });
    const found = r.code === 0 ? remoteRepo(r.stdout) : null;
    if (found?.toLowerCase() === repo.toLowerCase()) return null;
    return `${address} works in ${found ?? "a folder with no GitHub origin"}, not ${repo}`;
  } catch (e) {
    return `cannot read the repo of ${address}: ${e?.message ?? e}`;
  }
}

/** One send per PR and head. */
export const sentKey = (card, a) => `${repoOf(card)}#${a.pr}@${a.head}`;

// Why the terminal cannot take the approval now, or null.
function notWaiting(address, agent) {
  if (!agent.live) return `${address} is not running`;
  if (!agent.status) return `${address} is not an agent`;
  if (agent.status !== "idle" && agent.status !== "done") return `${address} is ${agent.status}, not waiting`;
  return null;
}

/**
 * Checks the PR, the card and the worker, then sends "approve #<pr>".
 * agentOf(address): { live, status } read now. folderOf(address): { cwd, on }. readCards(): the
 * board's cards now. record(key): an earlier send's state. setRecord(key, state):
 * "sending" | "sent" | "failed". cancelled(): the dialog is gone.
 * Resolves with { sent: boolean, message }.
 */
export async function approve(card, { exec, agentOf, folderOf, readCards, record, setRecord, cancelled }) {
  const no = (why) => ({ sent: false, message: `Nothing sent: ${why}.` });
  const a = approval(card);
  if (!a) return no("the card does not ask for approval");
  const repo = repoOf(card);
  if (!repo) return no("the card has no GitHub address to check the PR against");
  const key = sentKey(card, a);
  const used = () => no(`a send for PR #${a.pr} at this head was already started`);
  if (record(key)) return used();

  const wrong = await wrongRepo(a.terminal, repo, folderOf, exec);
  if (wrong) return no(wrong);
  const { why: refused } = await lookUp(card, exec);
  if (refused) return no(refused);
  let cards;
  try {
    cards = await readCards();
  } catch (e) {
    return no(`cannot re-read the board: ${e?.message ?? e}`);
  }
  const same = cards.filter((c) => c.terminal === card.terminal && c.issue === card.issue);
  const now = same.length === 1 ? approval(same[0]) : null;
  if (!now || now.pr !== a.pr || now.head !== a.head || repoOf(same[0]) !== repo) return no("the card changed or is gone");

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
