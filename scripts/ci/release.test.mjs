import assert from "node:assert/strict";
import { ensureTags, required, verifyCI } from "./release.mjs";

const sha = "a".repeat(40);
const other = "b".repeat(40);
const success = { status: "completed", conclusion: "success" };
const run = {
  ...success, path: ".github/workflows/ci.yml", event: "push", head_branch: "main", head_sha: sha,
  id: 17, run_number: 7, run_attempt: 2,
};
const jobs = Object.entries(required).map(([name, steps]) => ({
  ...success, name, run_id: run.id, run_attempt: run.run_attempt, head_sha: sha,
  steps: steps.map((name) => ({ ...success, name })),
}));

// Only the exact read endpoints are available. Each response can be varied
// independently, including a new run or retry starting during verification.
function api(runs, attempt = jobs, next = runs) {
  return (route) => {
    if (route === `actions/runs/17/attempts/2/jobs?per_page=100`) {
      return { total_count: attempt.length, jobs: attempt };
    }
    assert.equal(route, `actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=${sha}&per_page=100`);
    const page = { total_count: runs.length, workflow_runs: runs };
    runs = next;
    return page;
  };
}

await verifyCI(sha, api([run])); // A complete second attempt is fine.
for (const patch of [
  { event: "workflow_dispatch" }, { head_branch: "feature" }, { head_sha: other },
  { path: ".github/workflows/other.yml" }, { conclusion: "cancelled" }, { run_attempt: undefined },
]) {
  await assert.rejects(verifyCI(sha, api([{ ...run, ...patch }])));
}
const newer = { ...run, id: 18, run_number: 8 };
await assert.rejects(verifyCI(sha, api([run, { ...newer, conclusion: "failure" }])));
await assert.rejects(verifyCI(sha, api([run, { ...run, run_attempt: 3, conclusion: "failure" }])));
await assert.rejects(verifyCI(sha, api([run], jobs, [newer])));
await assert.rejects(verifyCI(sha, api([run], jobs, [{ ...run, run_attempt: 3 }])));
await assert.rejects(verifyCI(sha, api([run], jobs.slice(1)))); // partial retry
for (const patch of [
  { run_id: 16 }, { run_attempt: 1 }, { head_sha: other }, { conclusion: "skipped" },
  { steps: jobs[0].steps.filter(({ name }) => name !== "Typecheck") },
  { steps: jobs[0].steps.map((s) => s.name === "Test" ? { ...s, conclusion: "skipped" } : s) },
]) {
  await assert.rejects(verifyCI(sha, api([run], [{ ...jobs[0], ...patch }, ...jobs.slice(1)])));
}

let waits = 0;
const wait = async () => { waits++; };
await verifyCI(sha, api([], jobs, [run]), 1, wait);
await assert.rejects(verifyCI(sha, api([{ ...run, status: "in_progress" }]), 2, wait));
assert.equal(waits, 3);

const tag = "v1.2.3";
const release = `refs/tags/${tag}`;
const go = `refs/tags/go/${tag}`;
const annotated = (ref, commit) => `${other}\t${ref}\n${commit}\t${ref}^{}\n`;
const current = annotated(release, sha);
const noWrite = () => assert.fail("must not create a tag");
ensureTags(tag, sha, () => current + annotated(go, sha), noWrite);
ensureTags(tag, sha, () => `${sha}\t${release}\n${sha}\t${go}\n`, noWrite);
assert.throws(() => ensureTags(tag, sha, () => current + annotated(go, other), noWrite), /different commit/);
assert.throws(() => ensureTags(tag, sha, () => annotated(release, other), noWrite), /moved/);
assert.throws(() => ensureTags(tag, sha, () => annotated(go, sha), noWrite), /missing/);
let refs = current;
ensureTags(tag, sha, () => refs, (ref, commit) => {
  assert.equal(ref, go);
  assert.equal(commit, sha);
  refs += `${commit}\t${ref}\n`;
});
assert.throws(() => ensureTags(tag, sha, () => current, () => {}), /after creation/);
refs = current;
ensureTags(tag, sha, () => refs, () => {
  refs += annotated(go, sha);
  throw Error("already exists");
});
assert.throws(() => ensureTags(tag, sha, () => current, () => { throw Error("denied"); }), /denied/);
