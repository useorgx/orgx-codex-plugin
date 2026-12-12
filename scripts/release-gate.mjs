#!/usr/bin/env node
// Only an explicit main dispatch may create a missing lightweight tag.
import { appendFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function releaseMetadata(pkg, manifest, plugin, env) {
  if (pkg.version !== manifest.version || pkg.version !== plugin.version) {
    throw new Error('release versions disagree across package and plugin manifests');
  }
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pkg.version)
      || !/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(pkg.name)) {
    throw new Error('invalid release package name or version');
  }
  const releaseTag = `v${pkg.version}`;
  if (env.GITHUB_REF_TYPE === 'tag' && env.GITHUB_REF_NAME !== releaseTag) {
    throw new Error(`tag ${env.GITHUB_REF_NAME} does not match package ${releaseTag}`);
  }
  return {
    name: pkg.name,
    version: pkg.version,
    release_tag: releaseTag,
    npm_tag: pkg.version.includes('-') ? 'alpha' : 'latest',
  };
}

export function isReleaseEvent(env, metadata) {
  return env.GITHUB_EVENT_NAME === 'push'
    && env.GITHUB_REF_TYPE === 'tag'
    && env.GITHUB_REF_NAME === metadata.release_tag
    && env.GITHUB_REF === `refs/tags/${metadata.release_tag}`;
}

async function getJson(fetchImpl, url, headers = {}, absentMessage) {
  const response = await fetchImpl(url, {
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  // Authentication, rate limits, outages and malformed responses are not absence.
  if (response.status !== 200 && response.status !== 404) {
    throw new Error(`release lookup failed: HTTP ${response.status} from ${url}`);
  }
  const data = await response.json();
  if (response.status === 404) {
    if (absentMessage?.(data)) return null;
    throw new Error(`release lookup returned an unconfirmed 404 from ${url}`);
  }
  if (data === null) throw new Error(`release lookup returned empty metadata from ${url}`);
  return data;
}

function assertDispatch({ metadata, env, headSha, inputs }) {
  if (env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.GITHUB_REF !== 'refs/heads/main'
      || env.GITHUB_REF_TYPE !== 'branch' || env.GITHUB_REF_NAME !== 'main'
      || !/^[a-f0-9]{40}$/.test(headSha) || headSha !== env.GITHUB_SHA
      || inputs?.release_sha !== headSha || inputs?.release_tag !== metadata.release_tag) {
    throw new Error('dispatch requires the exact main checkout SHA and declared version tag');
  }
}

async function publicationBlocker(fetchImpl, api, headers, metadata) {
  const [published, release] = await Promise.all([
    getJson(fetchImpl,
      `https://registry.npmjs.org/${encodeURIComponent(metadata.name)}/${metadata.version}`,
      {}, (data) => data === `version not found: ${metadata.version}`),
    getJson(fetchImpl, `${api}/releases/tags/${metadata.release_tag}`, headers,
      (data) => data?.message === 'Not Found'),
  ]);
  if (published !== null && (published?.name !== metadata.name || published?.version !== metadata.version)) {
    throw new Error('registry returned unexpected release metadata');
  }
  if (release !== null && (release?.tag_name !== metadata.release_tag
      || !Number.isInteger(release?.id) || !Array.isArray(release?.assets))) {
    throw new Error('GitHub returned unexpected release metadata');
  }
  // Do not repair partial releases automatically with freshly packed bytes.
  if (published !== null) return 'version already published to npm';
  if (release !== null) return 'GitHub release already exists';
  return null;
}

async function assertRemoteMain(fetchImpl, api, headers, headSha) {
  const main = await getJson(fetchImpl, `${api}/git/ref/heads/main`, headers);
  if (main?.ref !== 'refs/heads/main' || main.object?.type !== 'commit' || main.object.sha !== headSha) {
    throw new Error('remote main does not match the validated commit');
  }
}

export async function releaseDecision({ metadata, env, headSha, inputs, fetchImpl = fetch }) {
  const skip = (reason) => ({ ...metadata, publish: false, reason });
  const manual = env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.GITHUB_REF === 'refs/heads/main';
  if (manual) assertDispatch({ metadata, env, headSha, inputs });
  if (!manual && !isReleaseEvent(env, metadata)) return skip('validation-only event');
  if (!/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY ?? '') || !env.GH_TOKEN) {
    throw new Error('release lookup requires the GitHub repository and token');
  }
  if (!/^[a-f0-9]{40}$/.test(headSha ?? '') || headSha !== env.GITHUB_SHA) {
    throw new Error('checkout does not match the release event commit');
  }
  const api = `https://api.github.com/repos/${env.GITHUB_REPOSITORY}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${env.GH_TOKEN}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const tagUrl = `${api}/git/ref/tags/${metadata.release_tag}`;
  if (manual) {
    const existing = await getJson(fetchImpl, tagUrl, headers, (data) => data?.message === 'Not Found');
    if (existing === null) {
      // Never recreate a tag for an existing or partially published release.
      const blocker = await publicationBlocker(fetchImpl, api, headers, metadata);
      if (blocker) return skip(blocker);
      await assertRemoteMain(fetchImpl, api, headers, headSha);
      const ref = `refs/tags/${metadata.release_tag}`;
      const created = await fetchImpl(`${api}/git/refs`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ref, sha: headSha }),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      if (created.status !== 201) throw new Error(`tag creation failed: HTTP ${created.status}`);
    }
    // Neither a successful POST nor an earlier lookup is proof of the live tag.
    await assertRemoteMain(fetchImpl, api, headers, headSha);
  }
  const tag = await getJson(fetchImpl, tagUrl, headers);
  if (manual && tag?.ref !== `refs/tags/${metadata.release_tag}`) throw new Error('unexpected remote tag ref');
  let object = tag?.object;
  // Lightweight and annotated tags must both resolve to the validated commit.
  for (let depth = 0; object?.type === 'tag' && depth < 10; depth += 1) {
    if (!/^[a-f0-9]{40}$/.test(object.sha)) throw new Error('invalid tag object');
    object = (await getJson(fetchImpl, `${api}/git/tags/${object.sha}`, headers))?.object;
  }
  if (object?.type !== 'commit' || object.sha !== headSha) {
    throw new Error('remote version tag does not match the validated commit');
  }
  const blocker = await publicationBlocker(fetchImpl, api, headers, metadata);
  if (blocker) return skip(blocker);
  return { ...metadata, publish: true, reason: 'unpublished version at the matching tag' };
}

async function main() {
  const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
  const metadata = releaseMetadata(read('package.json'), read('plugin.manifest.json'),
    read('.codex-plugin/plugin.json'), process.env);
  const manual = process.env.GITHUB_EVENT_NAME === 'workflow_dispatch';
  const inputs = manual ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).inputs : undefined;
  const checkout = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (process.argv[2] === '--validate') {
    if (manual) assertDispatch({ metadata, env: process.env, headSha: checkout(), inputs });
    console.log(`release-gate: validated ${metadata.release_tag}`);
    return;
  }
  const decision = await releaseDecision({
    metadata,
    env: process.env,
    inputs,
    headSha: checkout(),
  });
  console.log(`release-gate: ${decision.reason}`);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT,
      Object.entries(decision).map(([key, value]) => `${key}=${value}\n`).join(''));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`release-gate: ${error.message}`);
    process.exitCode = 1;
  });
}
