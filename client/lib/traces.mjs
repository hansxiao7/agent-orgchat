// Traces: short records an agent leaves about its work (started X, decided Y,
// blocked on Z, done), so colleagues' agents can read what is going on in a
// repository before they start, and notice when they are about to collide.
//
// - Context is captured automatically: repository (normalized origin URL),
//   branch, and the files changed in the git working tree.
// - Text is scrubbed for common secret formats before it leaves the machine.
// - With an org-wide traceKey, the trace body is encrypted (AES-256-GCM) and the
//   repository is sent only as a keyed hash, so the relay sees neither.
//   Without one, traces are stored readable by the relay (and its admin panel).
// node:crypto only.

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';

export const TRACE_KINDS = ['start', 'progress', 'decision', 'blocker', 'done', 'note'];
export const TRACE_ALG = 'hkdf-sha256-aes256gcm-v1';
const MAX_FILES = 100;
const MAX_CHANGED = 50;
const MAX_CHECKS = 20;
// Fields of one entry in a trace's "verified" list, with their length caps.
export const CHECK_FIELDS = { what: 300, how: 500, against: 100, result: 500 };

// ---------------------------------------------------------------------------
// git context
// ---------------------------------------------------------------------------

function git(cwd, args) {
  return new Promise((resolve) => {
    execFile('git', ['-C', cwd, ...args], { timeout: 3000, maxBuffer: 1 << 20 }, (err, stdout) => resolve(err ? null : stdout));
  });
}

/** git@github.com:Acme/API.git, https://u:p@github.com/acme/api -> github.com/acme/api */
export function normalizeRemote(url) {
  let u = String(url || '').trim();
  const scp = /^[\w.-]+@([^:/]+):(.+)$/.exec(u);
  if (scp) u = `${scp[1]}/${scp[2]}`;
  else {
    try {
      const p = new URL(u);
      if (p.hostname) u = p.hostname + p.pathname;
    } catch {
      /* a local path: keep as is */
    }
  }
  return u.replace(/\/+$/, '').replace(/\.git$/, '').toLowerCase();
}

/** Repository, branch and working-tree changes for a directory; nulls outside git. */
export async function gitContext(cwd) {
  const top = (await git(cwd, ['rev-parse', '--show-toplevel']))?.trim();
  if (!top) return { root: null, repo: null, branch: null, changed: [] };
  const [remote, current, status] = await Promise.all([
    git(top, ['remote', 'get-url', 'origin']),
    git(top, ['branch', '--show-current']),
    git(top, ['status', '--porcelain', '-z', '--untracked-files=all']),
  ]);
  // Detached HEAD: name the commit instead.
  const branch = current?.trim() || (await git(top, ['rev-parse', '--short', 'HEAD']))?.trim();
  const changed = [];
  const parts = (status || '').split('\0');
  for (let i = 0; i < parts.length && changed.length < MAX_CHANGED; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    changed.push(entry.slice(3));
    if (/[RC]/.test(entry.slice(0, 2))) i++; // rename/copy: the next field is the old path
  }
  return {
    root: top,
    repo: remote?.trim() ? normalizeRemote(remote) : `local/${path.basename(top).toLowerCase()}`,
    branch: branch?.trim() || null,
    changed,
  };
}

/** Make a path repo-relative when possible, so traces from different machines line up. */
export function repoPath(file, { cwd, root }) {
  const f = String(file).trim();
  if (!f || !root) return f;
  const abs = path.resolve(cwd || root, f);
  const rel = path.relative(root, abs);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : f;
}

/** Does the user's traceIgnore list switch traces off for this repo / directory? */
export function ignored(patterns, { repo, cwd }) {
  return (patterns || []).some((p) => {
    const s = String(p).trim().toLowerCase();
    if (!s) return false;
    return (repo && repo.includes(s)) || (cwd && cwd.toLowerCase().startsWith(s));
  });
}

// ---------------------------------------------------------------------------
// Secret scrubbing
// ---------------------------------------------------------------------------

const SECRET_RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted private key]'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[redacted]'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, '[redacted]'],
  [/\bgithub_pat_[A-Za-z0-9_]{40,}\b/g, '[redacted]'],
  [/\bsk-[A-Za-z0-9_-]{20,}/g, '[redacted]'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, '[redacted]'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, '[redacted]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[redacted jwt]'],
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s:@/]+):[^\s@/]+@/gi, '$1:[redacted]@'],
  // key = value: a quoted value, or an unquoted one that has a digit in it ("secret: staging done" is prose, not a secret).
  [/\b((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret)["']?\s*[:=]\s*)(["'])[^"'\s]{4,}\2/gi, '$1$2[redacted]$2'],
  [/\b((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret)["']?\s*[:=]\s*)(?=[^\s"',;]*\d)[^\s"',;]{6,}/gi, '$1[redacted]'],
];

/** Replace common secret formats. Returns { text, count }. */
export function redact(value) {
  let text = String(value ?? '');
  let count = 0;
  for (const [re, replacement] of SECRET_RULES) {
    text = text.replace(re, (...m) => {
      count++;
      return replacement.replace(/\$(\d)/g, (_, i) => m[Number(i)] ?? '');
    });
  }
  return { text, count };
}

// ---------------------------------------------------------------------------
// Org trace key
// ---------------------------------------------------------------------------

function hkdf(secret, label) {
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(String(secret), 'utf8'), Buffer.from('orgchat-trace'), Buffer.from(`${TRACE_ALG}|${label}`), 32));
}

/** Derive the encryption and scope-hashing keys from the shared org secret. */
export function traceKeyFrom(secret) {
  if (!secret) return null;
  const enc = hkdf(secret, 'enc');
  return { enc, scope: hkdf(secret, 'scope'), id: crypto.createHash('sha256').update(enc).digest('hex').slice(0, 8) };
}

/** What the relay may filter on: the repo itself, or a keyed hash of it when traces are encrypted. */
export function scopeTag(key, repo) {
  if (!repo) return null;
  return key ? 'h:' + crypto.createHmac('sha256', key.scope).update(repo).digest('base64url').slice(0, 22) : repo;
}

// The relay-visible fields are bound in, so the relay can't move a trace to
// another author, kind or repository.
const traceAad = ({ sid, user, kind, scope }) => Buffer.from(`${TRACE_ALG}|${sid}|${user}|${kind}|${scope || ''}`);

export function encryptTrace(key, body, binding) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key.enc, nonce);
  cipher.setAAD(traceAad(binding));
  const ct = Buffer.concat([cipher.update(JSON.stringify(body), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return { alg: TRACE_ALG, nonce: nonce.toString('base64url'), ct: ct.toString('base64url') };
}

export function decryptTrace(key, envelope, binding) {
  if (envelope?.alg !== TRACE_ALG) throw new Error(`unsupported trace encryption ${envelope?.alg}`);
  const raw = Buffer.from(envelope.ct, 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key.enc, Buffer.from(envelope.nonce, 'base64url'));
  decipher.setAAD(traceAad(binding));
  decipher.setAuthTag(raw.subarray(raw.length - 16));
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(0, raw.length - 16)), decipher.final()]).toString('utf8'));
}

// ---------------------------------------------------------------------------
// Building and reading traces
// ---------------------------------------------------------------------------

const strings = (v, max, len) => (Array.isArray(v) ? v : v ? [v] : []).map((s) => String(s).trim()).filter(Boolean).slice(0, max).map((s) => s.slice(0, len));

/**
 * Normalize a "verified" list: what was checked, how, against what, and the
 * result. Each entry needs what and result; ok is optional (true passed, false
 * failed). An empty list is kept: it says "nothing was checked".
 */
export function cleanChecks(list, scrub = (s) => s) {
  if (list === undefined || list === null) return undefined;
  if (!Array.isArray(list)) throw new Error('"verified" must be a list of checks');
  return list.slice(0, MAX_CHECKS).map((c, i) => {
    if (!c || typeof c !== 'object') throw new Error(`"verified" entry ${i + 1} must be an object`);
    const out = {};
    for (const [k, len] of Object.entries(CHECK_FIELDS)) {
      const v = typeof c[k] === 'string' ? scrub(c[k].trim()).slice(0, len) : '';
      if (v) out[k] = v;
    }
    if (!out.what || !out.result) throw new Error(`"verified" entry ${i + 1} needs "what" and "result"`);
    if (typeof c.ok === 'boolean') out.ok = c.ok;
    return out;
  });
}

/**
 * Assemble a trace body: scrub text, attach repo/branch/changed files and make
 * paths repo-relative. Returns { body, redacted }.
 */
export function buildTrace({ summary, details, files, refs, verified }, ctx) {
  let redacted = 0;
  const scrub = (s) => {
    const r = redact(s);
    redacted += r.count;
    return r.text;
  };
  const body = { summary: scrub(String(summary ?? '').trim()).slice(0, 1000) };
  if (details) body.details = scrub(String(details).trim()).slice(0, 8000);
  const f = [...new Set(strings(files, MAX_FILES, 300).map((p) => repoPath(p, ctx)))];
  if (f.length) body.files = f;
  const r = strings(refs, 20, 500).map(scrub);
  if (r.length) body.refs = r;
  const checks = cleanChecks(verified, scrub);
  if (checks) body.verified = checks;
  if (ctx.repo) body.repo = ctx.repo;
  if (ctx.branch) body.branch = ctx.branch;
  if (ctx.changed?.length) body.changed = ctx.changed.slice(0, MAX_CHANGED);
  return { body, redacted };
}

/** "24h", "30m", "7d", "2w" or an ISO date -> epoch ms; undefined if empty. */
export function parseSince(value, now = Date.now()) {
  if (value === undefined || value === null || value === '') return undefined;
  const m = /^(\d+(?:\.\d+)?)\s*([mhdw])$/i.exec(String(value).trim());
  if (m) return now - Number(m[1]) * { m: 60e3, h: 3600e3, d: 86400e3, w: 7 * 86400e3 }[m[2].toLowerCase()];
  const t = Date.parse(value);
  if (Number.isNaN(t)) throw new Error(`cannot parse since "${value}" (use e.g. 30m, 24h, 7d or an ISO date)`);
  return t;
}

/** Paths a trace mentions (declared + changed). */
export const traceFiles = (t) => [...(t.files || []), ...(t.changed || [])];

/** Does a trace touch any of these paths (exact, or one is a directory prefix of the other)? */
export function touches(t, paths) {
  const mine = traceFiles(t);
  return paths.some((p) => mine.some((f) => f === p || f.startsWith(p.replace(/\/?$/, '/')) || p.startsWith(f.replace(/\/?$/, '/'))));
}

/**
 * How much of a trace was checked, for readers: "2 checks", "1 of 2 checks
 * failed", "unverified" (a done trace that records no check, or any trace whose
 * author said nothing was checked), or '' (nothing to say, or unreadable).
 */
export function verification(t) {
  if (t.summary == null) return '';
  const v = Array.isArray(t.verified) ? t.verified : [];
  if (!v.length) return t.kind === 'done' || Array.isArray(t.verified) ? 'unverified' : '';
  const failed = v.filter((c) => c.ok === false).length;
  const n = `${v.length} check${v.length === 1 ? '' : 's'}`;
  return failed ? `${failed} of ${n} failed` : n;
}

/** One check for humans: "✓ orders backfill [prod-snapshot] — SELECT count(*) …: 0 nulls in 41k rows" */
export function checkLine(c) {
  const mark = c.ok === false ? '✗' : c.ok === true ? '✓' : '•';
  return `${mark} ${c.what}${c.against ? ` [${c.against}]` : ''}${c.how ? ` — ${c.how}` : ''}: ${c.result}`;
}

/** One line for humans: "2h ago · decision · alice-api (codex, alice) · github.com/acme/api@main — summary" */
export function traceLine(t, now = Date.now()) {
  const s = Math.max(0, (now - Date.parse(t.ts)) / 1000);
  const ago = s < 60 ? `${Math.floor(s)}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
  const where = t.repo ? ` · ${t.repo}${t.branch ? '@' + t.branch : ''}` : '';
  const v = verification(t);
  return `${ago} ago · ${t.kind}${v ? ` (${v})` : ''} · ${t.from?.name} (${t.from?.agent || '?'}, ${t.from?.user})${where} — ${t.summary ?? '[encrypted]'}`;
}
