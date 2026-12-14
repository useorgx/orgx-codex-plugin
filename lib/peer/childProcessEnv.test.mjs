import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  captureGatewayCredential,
  dispatchScope,
  sanitizedChildProcessEnv,
} from './childProcessEnv.mjs';

describe('peer child-process environment isolation', () => {
  it('captures and removes both accepted gateway credential variables', () => {
    const env = {
      ORGX_API_KEY: 'oxk_primary',
      ORGX_GATEWAY_KEY: 'oxk_legacy',
      ORGX_WORKSPACE_ID: 'workspace-1',
    };

    assert.equal(captureGatewayCredential(env), 'oxk_primary');
    assert.equal(env.ORGX_API_KEY, undefined);
    assert.equal(env.ORGX_GATEWAY_KEY, undefined);
    assert.equal(env.ORGX_WORKSPACE_ID, 'workspace-1');
  });

  it('removes gateway credentials after overrides while preserving run scope', () => {
    const child = sanitizedChildProcessEnv(
      { PATH: '/bin', ORGX_API_KEY: 'oxk_parent' },
      {
        ORGX_GATEWAY_KEY: 'oxk_override',
        ORGX_RUN_ID: 'run-1',
      },
    );

    assert.deepEqual(child, { PATH: '/bin', ORGX_RUN_ID: 'run-1' });
  });
});

describe('dispatch assignment isolation', () => {
  it('uses the assigned initiative and clears unrelated daemon identities', () => {
    const env = {
      ORGX_EXPERIMENT_RUN_ID: 'other-experiment',
      ORGX_INITIATIVE_ID: 'other',
      ORGX_WORKSTREAM_ID: 'unrelated',
      ORGX_SESSION_WORK_CONTEXT: 'other context',
      ORGX_CORRELATION_ID: 'unrelated',
      ORGX_GATEWAY_KEY: 'private',
    };
    const scope = dispatchScope({ initiative_id: 'i', task_id: 't' }, { run_id: 'r' }, 'w');
    assert.deepEqual(sanitizedChildProcessEnv(env, scope), {
      ORGX_SOURCE_CLIENT: 'codex',
      ORGX_INITIATIVE_ID: 'i',
      ORGX_TASK_ID: 't',
      ORGX_WORKSPACE_ID: 'w',
      ORGX_RUN_ID: 'r',
    });
    assert.equal(env.ORGX_INITIATIVE_ID, 'other');
    assert.equal(sanitizedChildProcessEnv(env,
      dispatchScope({}, { run_id: 'r2' }, 'w')).ORGX_INITIATIVE_ID, undefined);
  });

  it('refuses to assign the runner to a different workspace', () => {
    assert.throws(() => dispatchScope({ workspace_id: 'w2' }, { run_id: 'r' }, 'w'),
      /task_workspace_mismatch/);
  });
});
