#!/usr/bin/env node
// Claude Code and Codex review each other's changes. pair.mjs, paths.mjs, redact.mjs and secret-rules.json are copies
// from useorgx/trail (src/), where they are tested against both programs. Change them there first.
import { fileURLToPath } from 'node:url';
process.env.ORGX_CROSS_REVIEW_PLUGIN = '1';
const { pairCommand } = await import('./pair.mjs');
try { process.exitCode = await pairCommand(process.argv.slice(2), fileURLToPath(import.meta.url)); }
catch (error) { process.stderr.write(`OrgX cross-review: ${error.message}\n`); process.exitCode = 1; }
process.exit();
