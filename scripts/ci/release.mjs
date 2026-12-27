// No dependency install or product code in the publishing job.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

export const required = {
  "Build, Test & Lint (Bun)": ["Checkout", "Setup Bun", "Select checks", "Install", "Build", "Typecheck", "CI fixtures", "Test", "Lint", "Pack hygiene"],
  "Go": ["Checkout", "Setup Go", "Build", "Format", "Tidy", "Vet", "Race tests", "Save main race results"],
  "Dual-Runtime Smoke Test (Node 22 + pnpm)": ["Checkout", "Setup pnpm", "Setup Node", "Install", "Build", "Verify compiled ESM imports under Node"],
};

function complete(item, label) {
  assert(item?.status === "completed" && item.conclusion === "success", `${label} did not complete successfully`);
}

function latest(sha, page) {
  const runs = page.workflow_runs;
  assert.equal(page.total_count, runs.length, "Incomplete CI run listing");
  for (const run of runs) {
    assert(run.path === ".github/workflows/ci.yml" && run.event === "push" &&
      run.head_branch === "main" && run.head_sha === sha, "Unexpected CI run identity");
    for (const n of [run.id, run.run_number, run.run_attempt]) assert(Number.isSafeInteger(n) && n > 0);
  }
  return runs.sort((a, b) => b.run_number - a.run_number || b.run_attempt - a.run_attempt)[0];
}

// Never search for an older green result. GitHub can mark a partial rerun green
// using jobs from earlier attempts, so query and check the specific attempt.
export async function verifyCI(sha, get, retries = 0, wait = sleep) {
  const runs = `actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=${sha}&per_page=100`;
  let run = latest(sha, get(runs));
  while (retries-- > 0 && (!run || ["requested", "waiting", "pending", "queued", "in_progress"].includes(run.status))) {
    console.log("Waiting for main push CI...");
    await wait(20000);
    run = latest(sha, get(runs));
  }
  complete(run, "Latest main push CI");
  const { id, run_attempt: attempt } = run;
  const { jobs, total_count } = get(`actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`);
  assert.equal(total_count, jobs.length, "Incomplete jobs listing");
  assert.equal(jobs.length, Object.keys(required).length, "Expected a complete CI attempt");
  for (const [name, steps] of Object.entries(required)) {
    const job = jobs.find((item) => item.name === name);
    complete(job, name);
    assert(job.run_id === id && job.run_attempt === attempt && job.head_sha === sha, `Stale ${name} job`);
    for (const step of steps) {
      const matches = job.steps.filter((item) => item.name === step);
      assert.equal(matches.length, 1, `Expected one ${name}: ${step}`);
      complete(matches[0], `${name}: ${step}`);
    }
  }
  const current = latest(sha, get(runs));
  complete(current, "Main CI recheck");
  assert(current.id === id && current.run_attempt === attempt, "CI changed during verification");
  console.log(`Verified main CI run ${id}, attempt ${attempt} for ${sha}`);
}

// ls-remote includes a ^{} line with the peeled commit for annotated tags.
// Require an exact match on the release ref, and create the Go ref only if absent.
export function ensureTags(tag, sha, list, create) {
  assert.match(tag, /^v\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/);
  const release = `refs/tags/${tag}`;
  const go = `refs/tags/go/${tag}`;
  function check() {
    const refs = new Map();
    for (const line of list(release, go).trim().split("\n")) {
      const [hash, ref] = line.split("\t");
      assert(/^[0-9a-f]{40}$/.test(hash) && ref && !refs.has(ref), "Invalid remote ref listing");
      refs.set(ref, hash);
    }
    const target = (ref) => refs.get(`${ref}^{}`) ?? refs.get(ref);
    assert(refs.has(release) && target(release) === sha, "Release tag missing or moved");
    if (!target(go)) return false;
    assert(refs.has(go) && target(go) === sha, "Go tag targets a different commit");
    return true;
  }
  if (check()) return;
  try {
    create(go, sha);
  } catch (error) {
    // A concurrent create or a lost response is safe only after reconciliation.
    if (!check()) throw error;
    return;
  }
  assert(check(), "Missing Go tag after creation");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert(["verify", "publish"].includes(process.argv[2]));
  const { GITHUB_SHA, GITHUB_REF_NAME, GITHUB_REF_TYPE, GITHUB_REPOSITORY } = process.env;
  assert.equal(GITHUB_REF_TYPE, "tag");
  assert.match(GITHUB_SHA, /^[0-9a-f]{40}$/);
  const command = (bin, ...args) => execFileSync(bin, args, { encoding: "utf8", timeout: 15000 });
  const sha = command("git", "rev-parse", "HEAD").trim();
  assert.equal(command("git", "rev-parse", `${GITHUB_SHA}^{commit}`).trim(), sha);
  const api = (route, ...args) => command("gh", "api", `repos/${GITHUB_REPOSITORY}/${route}`, ...args);
  const publish = process.argv[2] === "publish";
  await verifyCI(sha, (route) => JSON.parse(api(route)), publish ? 0 : 30);
  if (publish) {
    ensureTags(GITHUB_REF_NAME, sha,
      (release, go) => command("git", "ls-remote", "--tags", "origin", release, `${release}^{}`, go, `${go}^{}`),
      (ref, commit) => api("git/refs", "--method", "POST", "-f", `ref=${ref}`, "-f", `sha=${commit}`));
  }
}
