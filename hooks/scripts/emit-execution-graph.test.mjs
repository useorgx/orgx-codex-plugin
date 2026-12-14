import test from "node:test";
import assert from "node:assert/strict";

import {
  deriveGraphFromRecords,
  buildExecutionGraphEvent,
  executionGraphIdempotencyKey,
  maybeEmitExecutionGraph,
  postExecutionGraph,
} from "./emit-execution-graph.mjs";

const records = [
  { event: "session_start", source_client: "codex", session_id: "s1", summary: {} },
  { event: "post_tool_use", source_client: "codex", session_id: "s1", summary: { tool_name: "Edit" } },
  { event: "post_tool_use", source_client: "codex", session_id: "s1", summary: { tool_name: "Bash" } },
  { event: "post_tool_use_failure", source_client: "codex", session_id: "s1", summary: { tool_name: "Bash" } },
];

test("deriveGraphFromRecords: root + one step per tool event, no edges", () => {
  const { nodes, edges } = deriveGraphFromRecords(records);
  assert.equal(nodes.length, 4); // session + 3 tool events
  assert.equal(nodes[0].id, "session");
  assert.equal(nodes[1].title, "Edit");
  assert.deepEqual(edges, []);
});

test("deriveGraphFromRecords: a *_failure event marks that step failed", () => {
  const { nodes } = deriveGraphFromRecords(records);
  assert.equal(nodes[2].status, "completed"); // Bash post_tool_use
  assert.equal(nodes[3].status, "failed"); // Bash post_tool_use_failure
});

test("deriveGraphFromRecords: non-tool/no-tool_name records are ignored", () => {
  const { nodes } = deriveGraphFromRecords([
    { event: "session_start", summary: {} },
    { event: "subagent_start", summary: {} },
  ]);
  assert.equal(nodes.length, 1); // only the root
});

test("deriveGraphFromRecords: empty input still yields one honest root node", () => {
  const { nodes, edges } = deriveGraphFromRecords([]);
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].status, "completed");
  assert.deepEqual(edges, []);
});

test("buildExecutionGraphEvent: null without an initiative id", () => {
  assert.equal(buildExecutionGraphEvent({ records, env: {}, sessionId: "s1" }), null);
});

test("buildExecutionGraphEvent: cursor source, correlation_id run identity", () => {
  const event = buildExecutionGraphEvent({
    records,
    env: { ORGX_INITIATIVE_ID: "9e52303c-430a-4472-a5ae-ec3ab169e4f3" },
    sessionId: "s1",
  });
  assert.equal(event.source_client, "codex");
  assert.equal(event.run_id, undefined);
  assert.equal(event.correlation_id, "s1");
  assert.deepEqual(event.trust_events, []);
});

test("maybeEmitExecutionGraph: no-op unless ORGX_EMIT_EXECUTION_GRAPH set", async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return { ok: true, json: async () => ({}) }; };
  const res = await maybeEmitExecutionGraph({
    records,
    env: { ORGX_INITIATIVE_ID: "x", ORGX_API_KEY: "k" },
    fetchImpl,
  });
  assert.equal(res.skipped, "not_enabled");
  assert.equal(called, false);
});

test("maybeEmitExecutionGraph: enabled + configured POSTs the derived graph", async () => {
  let postedUrl = null;
  let postedBody = null;
  const fetchImpl = async (url, init) => {
    postedUrl = url;
    postedBody = JSON.parse(init.body);
    return { ok: true, json: async () => ({ data: { execution_graph_fingerprint: "xgf_x" } }) };
  };
  const res = await maybeEmitExecutionGraph({
    records,
    env: {
      ORGX_EMIT_EXECUTION_GRAPH: "1",
      ORGX_API_KEY: "k",
      ORGX_USER_ID: "u",
      ORGX_INITIATIVE_ID: "9e52303c-430a-4472-a5ae-ec3ab169e4f3",
      ORGX_BASE_URL: "https://useorgx.com",
    },
    fetchImpl,
  });
  assert.equal(res.emitted, true);
  assert.equal(postedUrl, "https://useorgx.com/api/v1/live/execution-graph");
  assert.equal(postedBody.source_client, "codex");
  assert.equal(postedBody.initiative_id, "9e52303c-430a-4472-a5ae-ec3ab169e4f3");
});

test("maybeEmitExecutionGraph: a failing POST never throws", async () => {
  const fetchImpl = async () => ({ ok: false, status: 500, json: async () => ({}) });
  const res = await maybeEmitExecutionGraph({
    records,
    env: { ORGX_EMIT_EXECUTION_GRAPH: "1", ORGX_API_KEY: "k", ORGX_INITIATIVE_ID: "x" },
    fetchImpl,
  });
  assert.equal(res.skipped, "emit_failed");
});

test("postExecutionGraph: Idempotency-Key is stable per run + graph bytes", async () => {
  const seen = [];
  const fetchImpl = async (_url, init) => {
    seen.push({ key: init.headers["Idempotency-Key"], body: init.body });
    return { ok: true, json: async () => ({ data: {} }) };
  };
  const env = { ORGX_INITIATIVE_ID: "9e52303c-430a-4472-a5ae-ec3ab169e4f3" };
  const event = buildExecutionGraphEvent({ records, env, sessionId: "s1" });
  const retried = buildExecutionGraphEvent({ records, env, sessionId: "s1" });
  const grown = buildExecutionGraphEvent({
    records: [...records, { event: "post_tool_use", session_id: "s1", summary: { tool_name: "Read" } }],
    env,
    sessionId: "s1",
  });

  for (const e of [event, retried, grown]) {
    await postExecutionGraph({ event: e, apiKey: "k", fetchImpl });
  }

  assert.match(seen[0].key, /^execution-graph:s1:[0-9a-f]{32}$/);
  assert.equal(seen[1].key, seen[0].key, "a retry of the same graph reuses its key");
  assert.equal(seen[1].body, seen[0].body);
  assert.notEqual(seen[2].key, seen[0].key, "a different graph gets a new key");
  assert.equal(
    executionGraphIdempotencyKey(event, seen[0].body),
    seen[0].key
  );
  assert.match(
    executionGraphIdempotencyKey({ ...event, run_id: "run-7" }, seen[0].body),
    /^execution-graph:run-7:/
  );
});

test("a run-bound graph retains the exact native session and excludes unrelated records", async () => {
  const env = {
    ORGX_API_KEY: "k", ORGX_INITIATIVE_ID: "i", ORGX_RUN_ID: "r",
    ORGX_EMIT_EXECUTION_GRAPH: "1", ORGX_SESSION_ID: "s1",
  };
  const batch = [...records,
    { ...records[1], session_id: "s2" },
    { ...records[1], source_client: "claude-code" }];
  let body;
  await maybeEmitExecutionGraph({
    records: batch, env,
    fetchImpl: async (_url, init) => {
      body = JSON.parse(init.body);
      return { ok: true, json: async () => ({}) };
    },
  });
  assert.equal(body.run_id, "r");
  assert.deepEqual(body.session, { client_name: "codex", conversation_id: "s1" });
  assert.equal(body.nodes.length, 4);
});

test("mixed or invented session IDs never produce a graph for the first worker", async () => {
  const env = { ORGX_API_KEY: "k", ORGX_INITIATIVE_ID: "i", ORGX_EMIT_EXECUTION_GRAPH: "1" };
  for (const [batch, expected] of [
    [[...records, { ...records[1], session_id: "s2" }], "ambiguous_session"],
    [[{ ...records[1], session_id: "unknown-session-1" }], "invalid_session"],
    [[{ ...records[1], source_client: "claude-code" }], "missing_session"],
  ]) {
    const result = await maybeEmitExecutionGraph({
      env, records: batch, fetchImpl: async () => { throw Error("unexpected write"); },
    });
    assert.equal(result.skipped, expected);
  }
});

test("long native identities never collide through prefix truncation", () => {
  const env = { ORGX_INITIATIVE_ID: "i" };
  const ids = ["a", "b"].map(x => "s".repeat(120) + x);
  const events = ids.map(sessionId => buildExecutionGraphEvent({ records, env, sessionId }));
  assert.notEqual(events[0].correlation_id, events[1].correlation_id);
  assert.equal(events[0].session.conversation_id, ids[0]);
});
