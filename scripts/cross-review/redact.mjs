// Secrets never leave a transcript through trail. Everything trail stores, uploads or sends to Jev passes here first.
// Detection is gitleaks' default ruleset (221 provider rules with keyword prefilters and entropy thresholds; MIT,
// refreshed by scripts/update-secret-rules.mjs) plus the few formats it doesn't cover that show up in agent work.
// For names, emails, phones and addresses as well, turn on OpenAI Privacy Filter for outgoing text (src/pii.mjs).
import fs from 'node:fs';

const RULES = JSON.parse(fs.readFileSync(new URL('./secret-rules.json', import.meta.url), 'utf8'));
// Formats gitleaks doesn't ship that agents quote: OpenRouter and OrgX keys, and bare Authorization headers.
const EXTRA = [
  { id: 'openrouter-api-key', re: 'sk-or-v1-[0-9a-f]{64}', flags: 'g', group: 0, keywords: ['sk-or-'] },
  { id: 'orgx-api-key', re: '\\boxk_[A-Za-z0-9_-]{20,}', flags: 'g', group: 0, keywords: ['oxk_'] },
  { id: 'authorization-header', re: '\\b(?:authorization|x-api-key)\\s*[:=]\\s*["\']?(?:bearer|basic|token)?\\s*([A-Za-z0-9._~+/=-]{24,})', flags: 'gi', group: 1, keywords: ['authorization', 'x-api-key'] },
];
const ALL_RULES = [...EXTRA, ...RULES.rules];
const STOP = RULES.stopwords || [];

let compiled = null;
let allowRegexes = null;
let anyKeywordRe = null;
let alwaysRunIndices = null;
let keywordEntries = null;

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function initMatcher() {
  if (compiled) return;
  compiled = ALL_RULES.map((r) => ({ ...r, rx: null }));
  alwaysRunIndices = [];
  const kwMap = new Map();
  for (let i = 0; i < compiled.length; i += 1) {
    const kws = compiled[i].keywords;
    if (!kws || kws.length === 0) {
      alwaysRunIndices.push(i);
      continue;
    }
    for (const raw of kws) {
      const k = raw.toLowerCase();
      let list = kwMap.get(k);
      if (!list) {
        list = [];
        kwMap.set(k, list);
      }
      list.push(i);
    }
  }
  const uniqueKeywords = [...kwMap.keys()].sort((a, b) => b.length - a.length);
  anyKeywordRe = uniqueKeywords.length ? new RegExp(uniqueKeywords.map(escapeRegex).join('|')) : null;
  keywordEntries = uniqueKeywords.map((k) => [k, kwMap.get(k)]);
}

function ruleRegex(r) {
  if (!r.rx) r.rx = new RegExp(r.re, r.flags.includes('g') ? r.flags : r.flags + 'g');
  return r.rx;
}

function entropy(s) {
  const c = Object.create(null);
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    c[ch] = (c[ch] || 0) + 1;
  }
  let h = 0;
  for (const k in c) {
    const p = c[k] / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

function allowed(secret) {
  if (!allowRegexes) allowRegexes = RULES.allow.map((a) => new RegExp(a.re, a.flags));
  for (let i = 0; i < allowRegexes.length; i += 1) {
    if (allowRegexes[i].test(secret)) return true;
  }
  const lower = secret.toLowerCase();
  for (let i = 0; i < STOP.length; i += 1) {
    if (lower.includes(STOP[i])) return true;
  }
  return false;
}

/** Every secret found in `s`, as [start, end, ruleId], non-overlapping, leftmost-longest. */
export function findSecrets(s) {
  if (typeof s !== 'string' || s.length < 8) return [];
  initMatcher();
  const lower = s.toLowerCase();
  const hasKeyword = anyKeywordRe !== null && anyKeywordRe.test(lower);
  if (!hasKeyword && alwaysRunIndices.length === 0) return [];

  const candidateIndices = new Set(alwaysRunIndices);
  if (hasKeyword) {
    for (let i = 0; i < keywordEntries.length; i += 1) {
      const [kw, indices] = keywordEntries[i];
      if (lower.includes(kw)) {
        for (let j = 0; j < indices.length; j += 1) candidateIndices.add(indices[j]);
      }
    }
  }

  const orderedCandidates = [...candidateIndices].sort((a, b) => a - b);
  const hits = [];
  for (let c = 0; c < orderedCandidates.length; c += 1) {
    const r = compiled[orderedCandidates[c]];
    const rx = ruleRegex(r);
    rx.lastIndex = 0;
    let m;
    while ((m = rx.exec(s))) {
      if (m[0].length === 0) { rx.lastIndex++; continue; }
      // gitleaks: secretGroup if set, else the first non-empty capture group, else the whole match.
      const g = r.group && m[r.group] != null ? r.group : Math.max(0, m.findIndex((x, i) => i > 0 && x));
      const secret = m[g];
      if (!secret) continue;
      if (r.entropy && entropy(secret) < r.entropy) continue;
      if (allowed(secret)) continue;
      const start = m.index + (g ? m[0].indexOf(secret) : 0);
      hits.push([start, start + secret.length, r.id]);
    }
  }
  if (hits.length <= 1) return hits;
  hits.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const out = [];
  for (const h of hits) if (!out.length || h[0] >= out[out.length - 1][1]) out.push(h);
  return out;
}

export function redact(s) {
  const hits = findSecrets(s);
  if (!hits.length) return s;
  let out = '';
  let at = 0;
  for (const [a, b, id] of hits) { out += s.slice(at, a) + `[redacted:${id}]`; at = b; }
  return out + s.slice(at);
}

/** Redact every string inside a JSON-serializable value. */
export function redactDeep(v) {
  if (typeof v === 'string') return redact(v);
  if (Array.isArray(v)) {
    const out = new Array(v.length);
    for (let i = 0; i < v.length; i += 1) out[i] = redactDeep(v[i]);
    return out;
  }
  if (v && typeof v === 'object') {
    const out = {};
    const keys = Object.keys(v);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      out[k] = redactDeep(v[k]);
    }
    return out;
  }
  return v;
}

export const RULESET = { source: RULES.source, commit: RULES.commit, rules: ALL_RULES.length };
