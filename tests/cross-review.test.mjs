// Cross-review, run from a copy of the plugin through the hook commands it ships, with a stand-in reviewer.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cross-review-")));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const STAND_IN = `#!${process.execPath}
const me = require('path').basename(process.argv[1]), a = process.argv.slice(2), out = { findings: [{ severity: 'must_fix', file: 'a.js', line: 1, problem: 'Wrong sum.', evidence: 'f(1)' }] };
if (a[0] === '--version') process.exit(0);
if (a.includes('status')) { console.log(process.env.SIGNED_OUT ? (me === 'claude' ? '{"loggedIn": false}' : 'Not logged in') : 'Logged in'); process.exit(0); }
process.stdin.resume().on('end', () => { if (me === 'claude') console.log(JSON.stringify({ type: 'result', is_error: false, structured_output: out }));
  else { console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(out) } })); console.log(JSON.stringify({ type: 'turn.completed' })); } });
`;
let n = 0;
function machine() {
  const home = path.join(tmp, `m${++n}`), root = path.join(home, "repo"), plugin = path.join(home, "cache dir"), bin = path.join(home, "bin");
  for (const d of [root, plugin, bin]) fs.mkdirSync(d, { recursive: true });
  for (const d of ["hooks", "scripts"]) fs.cpSync(path.join(source, d), path.join(plugin, d), { recursive: true });
  for (const p of ["claude", "codex"]) fs.writeFileSync(path.join(bin, p), STAND_IN, { mode: 0o755 });
  const env = { ...process.env, HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}`, GIT_CONFIG_GLOBAL: "/dev/null", PLUGIN_ROOT: plugin };
  for (const k of ["ORGX_CROSS_REVIEW_HOME", "TRAIL_PAIR_REVIEW", "CODEX_HOME"]) delete env[k];
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: root, env });
  git("init", "-q"); fs.writeFileSync(path.join(root, "a.js"), "1\n"); git("add", "."); git("commit", "-qm", "start");
  const cli = (args, extra = {}) => spawnSync(process.execPath, [path.join(plugin, "scripts/cross-review/cli.mjs"), ...args], { cwd: root, env: { ...env, ...extra }, encoding: "utf8" });
  const hook = (event) => {
    const { hooks } = JSON.parse(fs.readFileSync(path.join(plugin, "hooks/hooks.json"), "utf8"));
    const { command } = hooks[event].at(-1).hooks[0];
    const r = spawnSync("sh", ["-c", command], { cwd: root, env, encoding: "utf8", input: JSON.stringify({ hook_event_name: event, session_id: "s", cwd: root, prompt: "add" }) });
    assert.equal(r.status, 0, r.stderr); return r.stdout ? JSON.parse(r.stdout) : null;
  };
  const turn = () => { hook("UserPromptSubmit"); fs.appendFileSync(path.join(root, "a.js"), "2\n"); return hook("Stop"); };
  return { home, plugin, cli, turn };
}

test("cross-review does nothing until it is turned on, then sends problems back, and stops when turned off", () => {
  const m = machine(); assert.equal(m.turn(), null); assert.equal(fs.existsSync(path.join(m.home, ".orgx")), false);
  const on = m.cli(["on", "--writer", "codex"]); assert.equal(on.status, 0, on.stderr);
  const sent = m.turn(); assert.equal(sent.decision, "block"); assert.match(sent.reason, /^Claude Code/u); assert.match(sent.systemMessage, /^OrgX cross-review: /u);
  assert.doesNotMatch(on.stdout + JSON.stringify(sent), /trail/iu);
  for (const d of [".claude", ".codex"]) assert.equal(fs.existsSync(path.join(m.home, d)), false);
  assert.equal(m.cli(["off"]).status, 0); assert.equal(m.turn(), null);
});

test("cross-review says when nobody is signed in to the reviewer", () => {
  const m = machine(); assert.match(m.cli(["on", "--writer", "codex"], { SIGNED_OUT: "1" }).stdout, /nobody is signed in/u);
  assert.doesNotMatch(m.cli(["on", "--writer", "codex"]).stdout, /signed in/u);
});

test("an install that lacks the cross-review files stays silent", () => {
  const m = machine(); fs.rmSync(path.join(m.plugin, "scripts/cross-review"), { recursive: true }); assert.equal(m.turn(), null);
});
