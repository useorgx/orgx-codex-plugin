/**
 * Gateway credentials authenticate the peer transport only. They must never
 * become ambient authority for Codex, git hooks, MCP servers, or shell tools
 * spawned by the peer.
 */
export const GATEWAY_SECRET_ENV_KEYS = [
  'ORGX_API_KEY',
  'ORGX_GATEWAY_KEY',
];

export function captureGatewayCredential(env = process.env) {
  const apiKey = env.ORGX_API_KEY ?? env.ORGX_GATEWAY_KEY;
  for (const key of GATEWAY_SECRET_ENV_KEYS) delete env[key];
  return apiKey;
}

export function sanitizedChildProcessEnv(
  baseEnv = process.env,
  overrides = {},
) {
  const env = { ...baseEnv, ...overrides };
  for (const key of GATEWAY_SECRET_ENV_KEYS) delete env[key];
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete env[key];
  }
  return env;
}

// Do not let the daemon's previous assignment leak into another worker.
// The gateway authenticates the task. These IDs are context, never a grant.
export function dispatchScope(task, context, workspaceId) {
  if (workspaceId && task.workspace_id && task.workspace_id !== workspaceId) {
    throw new Error('task_workspace_mismatch');
  }
  return {
    ORGX_SOURCE_CLIENT: 'codex',
    ORGX_WORKSPACE_ID: workspaceId ?? task.workspace_id,
    ORGX_INITIATIVE_ID: task.initiative_id ?? undefined,
    ORGX_WORKSTREAM_ID: task.workstream_id ?? undefined,
    ORGX_TASK_ID: task.task_id ?? undefined,
    ORGX_RUN_ID: context.run_id,
    ORGX_EXPERIMENT_RUN_ID: undefined,
    ORGX_SESSION_ID: undefined,
    ORGX_CORRELATION_ID: undefined,
    ORGX_SESSION_WORK_CONTEXT: undefined,
    ORGX_SESSION_WORK_CONTEXT_PATH: undefined,
  };
}
