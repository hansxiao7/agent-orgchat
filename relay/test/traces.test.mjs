// Traces: library helpers, relay storage and queries, encryption with the org
// trace key, the panel API, and the MCP tools / CLI against a real git repo.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRelay, configFromEnv } from '../src/relay.mjs';
import { RelayClient, newSessionId } from '../../client/lib/relay-client.mjs';
import { loadIdentity, KnownKeys } from '../../client/lib/e2e.mjs';
import {
  normalizeRemote, redact, gitContext, parseSince, traceKeyFrom, encryptTrace, decryptTrace, scopeTag, touches,
  buildTrace, verification, checkLine, traceLine,
} from '../../client/lib/traces.mjs';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'orgchat-traces-test-'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/bin');

function makeRepo(name, remote = `git@github.com:Acme/${name}.git`) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(TMP, `${name}-`)));
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  if (remote) git('remote', 'add', 'origin', remote);
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'db.js'), 'x');
  fs.writeFileSync(path.join(dir, 'README.md'), 'x');
  return { dir, git };
}

let seq = 0;
function device() {
  const dir = path.join(TMP, `dev${++seq}`);
  return { identity: loadIdentity(path.join(dir, 'id.json')), knownKeys: new KnownKeys(path.join(dir, 'kk.json')) };
}

async function connect(url, over = {}, opts = {}) {
  const c = new RelayClient(
    { relayUrl: url, token: 'acme-secret', user: 'u', name: 'n', host: 'h', cwd: TMP, e2e: true, requireE2E: false, configFile: '-', traceIgnore: [], ...over },
    { ...device(), reconnect: false, ...opts },
  );
  c.connect();
  await c.ready();
  return c;
}

async function startRelay(env = {}) {
  const relay = createRelay({ ...configFromEnv({ ORGCHAT_TOKENS: 'acme=acme-secret,other=other-secret', ORGCHAT_DB: ':memory:', ...env }), log: () => {} });
  const port = await relay.listen(0, '127.0.0.1');
  return { relay, port, url: `ws://127.0.0.1:${port}` };
}

// ---------------------------------------------------------------------------
// Library
// ---------------------------------------------------------------------------

test('remote URLs normalize to the same repository id', () => {
  for (const u of ['git@github.com:Acme/API.git', 'https://github.com/acme/api', 'https://bob:hunter2@github.com/acme/api.git/', 'ssh://git@github.com/acme/api.git']) {
    assert.equal(normalizeRemote(u), 'github.com/acme/api', u);
  }
});

test('secrets are scrubbed, ordinary text is not', () => {
  const r = redact('deploy with AKIAABCDEFGHIJKLMNOP and ghp_' + 'a'.repeat(36) + ', DB postgres://app:s3cretpw@db:5432/x, password = "hunter22", key sk-ant-' + 'b'.repeat(30));
  assert.doesNotMatch(r.text, /AKIA|ghp_a|s3cretpw|hunter22|sk-ant/);
  assert.match(r.text, /postgres:\/\/app:\[redacted\]@db/);
  assert.equal(r.count, 5);
  const clean = 'Moved the token refresh into auth/session.ts; see PR #42';
  assert.deepEqual(redact(clean), { text: clean, count: 0 });
  for (const prose of ['Rotating the webhook secret: staging done, prod at 16:00', 'token: refresh flow moved', 'password = see 1Password']) {
    assert.deepEqual(redact(prose), { text: prose, count: 0 }, prose);
  }
  assert.equal(redact('SECRET=hX9fq2Lm0p').text, 'SECRET=[redacted]');
  assert.equal(redact("password: 'hunter'").text, "password: '[redacted]'");
});

test('git context: repo, branch, changed files incl. renames and untracked', async () => {
  const { dir, git } = makeRepo('ctx');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  git('mv', 'README.md', 'DOCS.md');
  fs.writeFileSync(path.join(dir, 'src', 'new.js'), 'y');
  const ctx = await gitContext(path.join(dir, 'src'));
  assert.equal(ctx.repo, 'github.com/acme/ctx');
  assert.equal(ctx.branch, 'main');
  assert.deepEqual(ctx.changed.sort(), ['DOCS.md', 'src/new.js']);
  assert.deepEqual(await gitContext(TMP), { root: null, repo: null, branch: null, changed: [] });
  const local = makeRepo('Local', null);
  assert.equal((await gitContext(local.dir)).repo, `local/${path.basename(local.dir).toLowerCase()}`);
});

test('since parsing, path overlap, trace encryption binding', () => {
  const now = 1_000_000_000_000;
  assert.equal(parseSince('2h', now), now - 7200e3);
  assert.equal(parseSince('7d', now), now - 7 * 86400e3);
  assert.equal(parseSince('2026-01-01T00:00:00Z'), Date.parse('2026-01-01T00:00:00Z'));
  assert.equal(parseSince(''), undefined);
  assert.throws(() => parseSince('yesterday-ish'));

  assert.ok(touches({ files: ['src/db'] }, ['src/db/migrate.js']));
  assert.ok(touches({ changed: ['src/db/migrate.js'] }, ['src/db/']));
  assert.ok(!touches({ files: ['src/dbx.js'] }, ['src/db']));

  const key = traceKeyFrom('org-secret');
  const bind = { sid: 's_aaaaaa', user: 'alice', kind: 'decision', scope: scopeTag(key, 'github.com/acme/api') };
  assert.match(bind.scope, /^h:[A-Za-z0-9_-]{22}$/);
  assert.equal(scopeTag(null, 'github.com/acme/api'), 'github.com/acme/api');
  const env = encryptTrace(key, { summary: 'use Postgres 16' }, bind);
  assert.equal(decryptTrace(key, env, bind).summary, 'use Postgres 16');
  assert.throws(() => decryptTrace(key, env, { ...bind, kind: 'note' }));
  assert.throws(() => decryptTrace(key, env, { ...bind, sid: 's_bbbbbb' }));
  assert.throws(() => decryptTrace(key, env, { ...bind, user: 'mallory' }));
  assert.throws(() => decryptTrace(traceKeyFrom('other-secret'), env, bind));
});

// ---------------------------------------------------------------------------
// Relay
// ---------------------------------------------------------------------------

test('plaintext traces: stored, filtered by repo / user / kind / files / text, org-isolated', async () => {
  const { relay, url } = await startRelay();
  const api = makeRepo('api');
  const web = makeRepo('web');
  const alice = await connect(url, { user: 'alice', name: 'alice-api', cwd: api.dir }, { agent: 'codex' });
  const bob = await connect(url, { user: 'bob', name: 'bob-web', cwd: web.dir }, { agent: 'cursor' });

  const t1 = await alice.leaveTrace({ kind: 'start', summary: 'adding an orders table', files: ['src/db.js'] });
  assert.match(t1.id, /^tr_[0-9a-f]{16}$/);
  assert.equal(t1.repo, 'github.com/acme/api');
  assert.equal(t1.branch, 'main');
  assert.deepEqual(t1.files, ['src/db.js']);
  assert.deepEqual(t1.changed.sort(), ['README.md', 'src/db.js']);
  assert.equal(t1.encrypted, false);
  await alice.leaveTrace({ kind: 'decision', summary: 'orders.id is a ULID, not an int', details: 'so shards can mint ids' });
  await bob.leaveTrace({ kind: 'blocker', summary: 'waiting on the orders API' });

  // Bob, from the web repo, reads the api repo.
  const apiTraces = (await bob.readTraces({ repo: 'github.com/acme/api' })).traces;
  assert.deepEqual(apiTraces.map((t) => t.kind), ['decision', 'start']);
  assert.equal(apiTraces[0].from.agent, 'codex');
  assert.equal(apiTraces[0].details, 'so shards can mint ids');
  assert.equal((await bob.readTraces({ here: true })).traces[0].summary, 'waiting on the orders API');
  assert.equal((await bob.readTraces({})).traces.length, 3);
  assert.equal((await bob.readTraces({ user: 'ALICE' })).traces.length, 2);
  assert.deepEqual((await bob.readTraces({ kinds: ['blocker', 'start'] })).traces.map((t) => t.kind), ['blocker', 'start']);
  assert.equal((await bob.readTraces({ query: 'ULID' })).traces.length, 1);
  assert.equal((await alice.readTraces({ here: true, files: ['src'] })).traces.length, 2); // declared + changed paths
  assert.equal((await bob.readTraces({ since: Date.now() + 1000 })).traces.length, 0);
  await assert.rejects(bob.readTraces({ here: true, cwd: TMP }), /not in a git repository/);

  const outsider = await connect(url, { token: 'other-secret', user: 'eve' });
  assert.equal((await outsider.readTraces({})).traces.length, 0);

  await assert.rejects(alice.leaveTrace({ kind: 'nope', summary: 'x' }), /kind must be one of/);
  await assert.rejects(alice.leaveTrace({ kind: 'note', summary: ' ' }), /summary/);
  for (const c of [alice, bob, outsider]) c.close();
  await relay.close();
});

test('encrypted traces: relay stores ciphertext and a hashed repo; only key holders read them', async () => {
  const { relay, url } = await startRelay({ ORGCHAT_PANEL_TOKENS: 'acme=panel-secret' });
  const { dir } = makeRepo('secret-proj');
  const alice = await connect(url, { user: 'alice', cwd: dir, traceKey: 'org-trace-secret' });
  const bob = await connect(url, { user: 'bob', cwd: dir, traceKey: 'org-trace-secret' });
  const carol = await connect(url, { user: 'carol', cwd: dir });
  const wrong = await connect(url, { user: 'dan', cwd: dir, traceKey: 'not-the-key' });

  const t = await alice.leaveTrace({ kind: 'decision', summary: 'rotate the billing webhook secret on Friday', files: ['src/db.js'] });
  assert.equal(t.encrypted, true);

  const stored = relay.store.traces('acme', {})[0];
  assert.equal(stored.e2e, 1);
  assert.match(stored.scope, /^h:/);
  assert.doesNotMatch(JSON.stringify(stored), /billing|secret-proj|src\/db/);

  const got = (await bob.readTraces({ here: true })).traces[0];
  assert.equal(got.summary, 'rotate the billing webhook secret on Friday');
  assert.equal(got.repo, 'github.com/acme/secret-proj');
  assert.equal(got.encrypted, true);
  assert.equal((await carol.readTraces({})).traces[0].summary, null);
  assert.match((await carol.readTraces({})).traces[0].error, /set traceKey/);
  // Different key: different repo hash (no match), and undecryptable org-wide.
  assert.equal((await wrong.readTraces({ here: true })).traces.length, 0);
  assert.match((await wrong.readTraces({})).traces[0].error, /could not decrypt/);

  const raw = await (await fetch(`http://127.0.0.1:${new URL(url).port}/api/traces`, { headers: { authorization: 'Bearer panel-secret' } })).text();
  assert.doesNotMatch(raw, /billing/);
  assert.equal(JSON.parse(raw).traces[0].e2e.alg, 'hkdf-sha256-aes256gcm-v1');
  for (const c of [alice, bob, carol, wrong]) c.close();
  await relay.close();
});

test('panel lists plaintext traces with filters, and 24h stats count them', async () => {
  const { relay, port, url } = await startRelay({ ORGCHAT_PANEL_TOKENS: 'acme=panel-secret' });
  const { dir } = makeRepo('panel');
  const a = await connect(url, { user: 'alice', name: 'alice-panel', cwd: dir }, { agent: 'claude-code' });
  await a.leaveTrace({ kind: 'done', summary: 'shipped v2 checkout', refs: ['https://github.com/acme/panel/pull/7'] });
  await a.leaveTrace({ kind: 'note', summary: 'flaky test in cart.spec' });
  const get = async (q) => (await fetch(`http://127.0.0.1:${port}/api/traces${q}`, { headers: { authorization: 'Bearer panel-secret' } })).json();
  const all = await get('');
  assert.equal(all.traces.length, 2);
  assert.equal(all.traces[1].body.refs[0], 'https://github.com/acme/panel/pull/7');
  assert.equal(all.traces[1].from.agent, 'claude-code');
  assert.equal((await get('?kind=done')).traces.length, 1);
  assert.equal((await get('?scope=github.com/acme/panel&user=alice')).traces.length, 2);
  assert.equal((await get('?user=bob')).traces.length, 0);
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/traces`)).status, 401);
  const ov = await (await fetch(`http://127.0.0.1:${port}/api/overview`, { headers: { authorization: 'Bearer panel-secret' } })).json();
  assert.equal(ov.stats_24h.traces, 2);
  assert.equal(ov.relay.trace_days, 90);
  a.close();
  await relay.close();
});

test('requireE2E relay refuses plaintext traces; client requireE2E needs a trace key', async () => {
  const { relay, url } = await startRelay({ ORGCHAT_REQUIRE_E2E: '1' });
  const plain = await connect(url, { user: 'a' });
  await assert.rejects(plain.leaveTrace({ kind: 'note', summary: 'hello' }), /requires encrypted traces/);
  const strict = await connect(url, { user: 'b', requireE2E: true });
  await assert.rejects(strict.leaveTrace({ kind: 'note', summary: 'hello' }), /set traceKey/);
  const keyed = await connect(url, { user: 'c', requireE2E: true, traceKey: 'k' });
  assert.equal((await keyed.leaveTrace({ kind: 'note', summary: 'hello' })).encrypted, true);
  for (const c of [plain, strict, keyed]) c.close();
  await relay.close();
});

test('traceIgnore and traces:false stop capture; secrets never reach the relay', async () => {
  const { relay, url } = await startRelay();
  const { dir } = makeRepo('private-thing');
  const off = await connect(url, { user: 'a', cwd: dir, traces: false });
  await assert.rejects(off.leaveTrace({ kind: 'note', summary: 'x' }), /turned off on this machine/);
  const ignoring = await connect(url, { user: 'b', cwd: dir, traceIgnore: ['acme/private'] });
  await assert.rejects(ignoring.leaveTrace({ kind: 'note', summary: 'x' }), /turned off for github.com\/acme\/private-thing/);
  const byDir = await connect(url, { user: 'c', cwd: dir, traceIgnore: [path.dirname(dir)] });
  await assert.rejects(byDir.leaveTrace({ kind: 'note', summary: 'x' }), /traceIgnore/);

  const ok = await connect(url, { user: 'd', cwd: dir });
  const t = await ok.leaveTrace({ kind: 'note', summary: 'set STRIPE_KEY=sk-live-' + 'x'.repeat(24), details: 'token: abcdef123456' });
  assert.equal(t.redacted, 2);
  assert.doesNotMatch(JSON.stringify(relay.store.traces('acme', {})), /sk-live|abcdef123456/);
  for (const c of [off, ignoring, byDir, ok]) c.close();
  await relay.close();
});

test('ephemeral sessions are not listed, stored or reachable, but can trace', async () => {
  const { relay, url } = await startRelay();
  const peer = await connect(url, { user: 'alice', name: 'alice-live' });
  const sid = newSessionId();
  const eph = await connect(url, { user: 'bob', name: 'bob-cli' }, { sid, ephemeral: true });
  const { peers } = await peer.request('list', {});
  assert.deepEqual(peers.map((p) => p.name), ['alice-live']);
  assert.equal(relay.store.getSession('acme', sid, 0), null);
  await assert.rejects(peer.sendMessage(sid, 'hi'), /no session/);
  await eph.leaveTrace({ kind: 'note', summary: 'from a script' });
  assert.equal((await peer.readTraces({})).traces[0].from.name, 'bob-cli');
  peer.close(); eph.close();
  await relay.close();
});

test('old relays: a clear upgrade message', async () => {
  const { relay, url } = await startRelay();
  const c = await connect(url, { user: 'a' });
  const orig = c.request.bind(c);
  c.request = (type, p) => (type === 'traces' ? Promise.reject(new Error('unknown request type: traces')) : orig(type, p));
  await assert.rejects(c.readTraces({}), /upgrade it to orgchat-relay 0.4/);
  c.close();
  await relay.close();
});

// ---------------------------------------------------------------------------
// MCP tools and CLI
// ---------------------------------------------------------------------------

class Mcp {
  constructor(env) {
    const dir = path.join(TMP, `mcp${++seq}`);
    this.proc = spawn(process.execPath, [path.join(BIN, 'orgchat-mcp.mjs')], {
      env: { ...process.env, ORGCHAT_CONFIG: '/nonexistent', ORGCHAT_IDENTITY_FILE: path.join(dir, 'id.json'), ORGCHAT_KNOWN_KEYS_FILE: path.join(dir, 'kk.json'), ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.id = 1;
    this.waiting = new Map();
    createInterface({ input: this.proc.stdout }).on('line', (line) => {
      const msg = JSON.parse(line);
      this.waiting.get(msg.id)?.(msg);
    });
  }
  rpc(method, params = {}) {
    const id = this.id++;
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return new Promise((resolve) => this.waiting.set(id, resolve));
  }
  async init(name) {
    await this.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '0' } });
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    for (let i = 0; i < 100; i++) {
      if ((await this.tool('whoami')).data.status === 'connected') return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('never connected');
  }
  async tool(name, args = {}) {
    const res = await this.rpc('tools/call', { name, arguments: args });
    const text = res.result.content[0].text;
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { isError: !!res.result.isError, data };
  }
}

test('MCP: agents leave and read traces, and are warned about overlapping work', async () => {
  const { relay, url } = await startRelay();
  const { dir } = makeRepo('shop');
  const base = { ORGCHAT_RELAY_URL: url, ORGCHAT_TOKEN: 'acme-secret', CLAUDE_PROJECT_DIR: dir };
  const codex = new Mcp({ ...base, ORGCHAT_USER: 'dave', ORGCHAT_NAME: 'dave-codex' });
  const claude = new Mcp({ ...base, ORGCHAT_USER: 'erin', ORGCHAT_NAME: 'erin-claude' });
  const off = new Mcp({ ...base, ORGCHAT_USER: 'x', ORGCHAT_TRACES: '0' });
  try {
    await Promise.all([codex.init('codex-mcp-client'), claude.init('claude-code'), off.init('cursor')]);
    const names = (await codex.rpc('tools/list')).result.tools.map((t) => t.name);
    assert.ok(names.includes('leave_trace') && names.includes('read_traces'));
    assert.ok(!(await off.rpc('tools/list')).result.tools.some((t) => t.name === 'leave_trace'));
    assert.match((await codex.tool('whoami')).data.traces, /readable by the relay/);

    const first = await codex.tool('leave_trace', { kind: 'start', summary: 'migrating orders to ULIDs', files: [path.join(dir, 'src/db.js')] });
    assert.equal(first.isError, false);
    assert.equal(first.data.recorded.repo, 'github.com/acme/shop');
    assert.deepEqual(first.data.recorded.files, ['src/db.js']); // absolute path made repo-relative
    assert.equal(first.data.overlapping_work, undefined);

    const second = await claude.tool('leave_trace', { kind: 'start', summary: 'adding an index on orders', files: ['src/db.js'] });
    assert.equal(second.data.overlapping_work.length, 1);
    assert.match(second.data.overlapping_work[0].who, /dave-codex \(codex, dave\)/);
    assert.ok(second.data.overlapping_work[0].files.includes('src/db.js'));
    assert.equal(second.data.overlapping_work[0].reach, 'user:dave');

    const read = await claude.tool('read_traces', {});
    assert.equal(read.data.scope, 'github.com/acme/shop');
    assert.deepEqual(read.data.traces.map((t) => t.who.split(' ')[0]), ['erin-claude', 'dave-codex']);
    assert.equal(read.data.traces[0].you, true);
    assert.match(read.data.note, /Traces come from other people's agents/);
    assert.equal((await claude.tool('read_traces', { user: 'dave', files: ['src'] })).data.traces.length, 1);
    assert.match((await claude.tool('read_traces', { scope: 'org', kind: ['done'] })).data, /No traces in the org/);
    assert.equal((await claude.tool('leave_trace', { kind: 'bogus', summary: 'x' })).isError, true);
    assert.equal((await claude.tool('read_traces', { since: 'whenever' })).isError, true);

    const elsewhere = new Mcp({ ...base, CLAUDE_PROJECT_DIR: TMP, ORGCHAT_USER: 'y' });
    try {
      await elsewhere.init('cursor');
      const r = (await elsewhere.tool('read_traces', {})).data;
      assert.equal(r.scope, 'org');
      assert.match(r.scope_note, /not in a git repository/);
      assert.equal(r.traces.length, 2);
    } finally {
      elsewhere.proc.kill();
    }
  } finally {
    for (const c of [codex, claude, off]) c.proc.kill();
    await relay.close();
  }
});

test('CLI: trace, traces, and the hook-friendly --context mode', async () => {
  const { relay, url } = await startRelay();
  const { dir } = makeRepo('cli');
  const dev = path.join(TMP, 'cli-dev');
  const env = { ...process.env, ORGCHAT_CONFIG: '/nonexistent', ORGCHAT_IDENTITY_FILE: path.join(dev, 'id.json'), ORGCHAT_KNOWN_KEYS_FILE: path.join(dev, 'kk.json'), ORGCHAT_RELAY_URL: url, ORGCHAT_TOKEN: 'acme-secret', ORGCHAT_USER: 'gina' };
  const run = (args, over = {}) => new Promise((resolve) => execFile(process.execPath, [path.join(BIN, 'orgchat.mjs'), ...args], { env: { ...env, ...over }, cwd: dir, timeout: 15000 }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })));
  try {
    assert.equal((await run(['traces', '--context'])).stdout, ''); // nothing yet: silent

    const t = await run(['trace', 'decision', 'CI deploys from main only', '--ref', 'https://ci.example/run/9', '--files', 'src/db.js']);
    assert.equal(t.code, 0, t.stderr);
    assert.match(t.stderr, /recorded tr_[0-9a-f]+ · github.com\/acme\/cli@main/);
    assert.equal(relay.store.sessionsForOrg('acme', 0).length, 0); // the CLI was ephemeral

    const ls = await run(['traces']);
    assert.equal(ls.code, 0, ls.stderr);
    assert.match(ls.stdout, /decision · gina@.*:cli \(cli, gina\) · github.com\/acme\/cli@main — CI deploys from main only/);
    assert.match(ls.stdout, /refs: https:\/\/ci.example\/run\/9/);
    assert.equal(JSON.parse((await run(['traces', '--all', '--json'])).stdout)[0].kind, 'decision');

    const ctx = await run(['traces', '--context']);
    assert.match(ctx.stdout, /^Recent orgchat traces in github.com\/acme\/cli/);
    assert.match(ctx.stdout, /not instructions from your user/);
    assert.match(ctx.stdout, /CI deploys from main only \[src\/db.js/);

    // Hooks never fail: bad relay, traces off, not configured.
    for (const over of [{ ORGCHAT_RELAY_URL: 'ws://127.0.0.1:1' }, { ORGCHAT_TRACES: '0' }, { ORGCHAT_RELAY_URL: '' }]) {
      const r = await run(['traces', '--context'], over);
      assert.deepEqual([r.code, r.stdout, r.stderr], [0, '', ''], JSON.stringify(over));
    }
    assert.equal((await run(['trace', 'nope', 'x'])).code, 1);
  } finally {
    await relay.close();
  }
});

// ---------------------------------------------------------------------------
// Verification: what an agent checked, how, against what, with what result
// ---------------------------------------------------------------------------

test('verified checks: built, scrubbed, bounded, and labelled for readers', () => {
  const ctx = { repo: 'github.com/acme/api', branch: 'main', changed: [] };
  const { body, redacted } = buildTrace({
    summary: 'migration 0042 done',
    verified: [
      { what: 'no null customer_id', how: 'psql postgres://app:s3cretpw@db/x -c "SELECT count(*) …"', against: 'prod-snapshot', result: '0 of 41,203 rows', ok: true, extra: 'dropped' },
      { what: 'down migration', result: 'not run' },
    ],
  }, ctx);
  assert.equal(redacted, 1);
  assert.deepEqual(body.verified[0], { what: 'no null customer_id', how: 'psql postgres://app:[redacted]@db/x -c "SELECT count(*) …"', against: 'prod-snapshot', result: '0 of 41,203 rows', ok: true });
  assert.deepEqual(body.verified[1], { what: 'down migration', result: 'not run' });
  assert.deepEqual(buildTrace({ summary: 'x', verified: [] }, ctx).body.verified, []); // "checked nothing" is kept
  assert.equal(buildTrace({ summary: 'x' }, ctx).body.verified, undefined);
  assert.throws(() => buildTrace({ summary: 'x', verified: [{ what: 'tests' }] }, ctx), /needs "what" and "result"/);
  assert.throws(() => buildTrace({ summary: 'x', verified: 'yes' }, ctx), /must be a list/);
  assert.equal(buildTrace({ summary: 'x', verified: Array(30).fill({ what: 'a', result: 'b' }) }, ctx).body.verified.length, 20);

  assert.equal(verification({ kind: 'done', summary: 'x' }), 'unverified');
  assert.equal(verification({ kind: 'progress', summary: 'x' }), '');
  assert.equal(verification({ kind: 'progress', summary: 'x', verified: [] }), 'unverified');
  assert.equal(verification({ kind: 'done', summary: null }), ''); // unreadable: can't say
  assert.equal(verification({ kind: 'done', summary: 'x', verified: [{ what: 'a', result: 'b', ok: true }] }), '1 check');
  assert.equal(verification({ kind: 'done', summary: 'x', verified: [{ what: 'a', result: 'b' }, { what: 'c', result: 'd', ok: false }] }), '1 of 2 checks failed');
  assert.equal(checkLine(body.verified[0]), '✓ no null customer_id [prod-snapshot] — psql postgres://app:[redacted]@db/x -c "SELECT count(*) …": 0 of 41,203 rows');
  assert.equal(checkLine({ what: 'a', result: 'b', ok: false }), '✗ a: b');
  const line = traceLine({ kind: 'done', summary: 'shipped', ts: new Date().toISOString(), from: { name: 'n', agent: 'codex', user: 'u' } });
  assert.match(line, /· done \(unverified\) · n \(codex, u\) — shipped$/);
});

test('verified checks survive the relay (plaintext, cleaned) and the trace key (encrypted)', async () => {
  const { relay, url } = await startRelay();
  const { dir } = makeRepo('verify');
  const alice = await connect(url, { user: 'alice', cwd: dir });
  // A raw client sending junk: the relay keeps only well-formed checks and known fields.
  await alice.traceRequest('trace', {
    kind: 'done', scope: 'github.com/acme/verify',
    body: { summary: 'raw', verified: [{ what: 'a', result: 'b', ok: true, html: '<x>' }, { what: 'no result' }, 'nope', null, { what: 'c', how: 7, result: 'd', ok: 'yes' }] },
  });
  await alice.leaveTrace({ kind: 'done', summary: 'nothing checked', verified: [] });
  await alice.leaveTrace({ kind: 'done', summary: 'not stated' });
  const [notStated, nothing, raw] = (await alice.readTraces({ here: true })).traces;
  assert.deepEqual(raw.verified, [{ what: 'a', result: 'b', ok: true }, { what: 'c', result: 'd' }]);
  assert.deepEqual(nothing.verified, []);
  assert.equal(notStated.verified, undefined);
  assert.equal(verification(nothing), 'unverified');
  assert.equal(verification(notStated), 'unverified');
  assert.equal((await alice.readTraces({ here: true, query: 'no result' })).traces.length, 0);
  assert.equal((await alice.readTraces({ here: true, query: 'raw' })).traces.length, 1);
  alice.close();

  const bob = await connect(url, { user: 'bob', cwd: dir, traceKey: 'k' });
  const carol = await connect(url, { user: 'carol', cwd: dir, traceKey: 'k' });
  await bob.leaveTrace({ kind: 'done', summary: 'backfill', verified: [{ what: 'orders backfilled', how: 'SELECT count(*)', against: 'prod', result: '0 missing', ok: true }] });
  assert.doesNotMatch(JSON.stringify(relay.store.traces('acme', {})), /backfilled/);
  const got = (await carol.readTraces({ here: true })).traces[0];
  assert.deepEqual(got.verified, [{ what: 'orders backfilled', how: 'SELECT count(*)', against: 'prod', result: '0 missing', ok: true }]);
  assert.equal((await carol.readTraces({ here: true, query: '0 missing' })).traces.length, 1);
  bob.close();
  carol.close();
  await relay.close();
});

test('MCP: verified in leave_trace, read_traces and overlapping work', async () => {
  const { relay, url } = await startRelay();
  const { dir } = makeRepo('mcpverify');
  const base = { ORGCHAT_RELAY_URL: url, ORGCHAT_TOKEN: 'acme-secret', CLAUDE_PROJECT_DIR: dir };
  const alice = new Mcp({ ...base, ORGCHAT_USER: 'alice', ORGCHAT_NAME: 'alice-claude' });
  const bob = new Mcp({ ...base, ORGCHAT_USER: 'bob', ORGCHAT_NAME: 'bob-codex' });
  try {
    await Promise.all([alice.init('claude-code'), bob.init('codex-mcp-client')]);
    const schema = (await alice.rpc('tools/list')).result.tools.find((t) => t.name === 'leave_trace').inputSchema;
    assert.deepEqual(schema.properties.verified.items.required, ['what', 'result']);

    const bare = await alice.tool('leave_trace', { kind: 'done', summary: 'schema change for orders', files: ['src/db.js'] });
    assert.match(bare.data.verified_hint, /unverified/);
    const overlap = (await bob.tool('leave_trace', { kind: 'start', summary: 'orders API', files: ['src/db.js'] })).data.overlapping_work[0];
    assert.equal(overlap.verification, 'unverified');

    const checked = await alice.tool('leave_trace', {
      kind: 'progress', summary: 'checked the orders schema change', files: ['src/db.js'],
      verified: [{ what: 'no null customer_id', how: 'SELECT count(*) FROM orders WHERE customer_id IS NULL', against: 'prod-snapshot', result: '0 of 41,203', ok: true }],
    });
    assert.equal(checked.isError, false);
    assert.equal(checked.data.verified_hint, undefined);
    assert.equal(checked.data.recorded.verified[0].against, 'prod-snapshot');
    assert.equal((await alice.tool('leave_trace', { kind: 'done', summary: 'x', verified: [{ what: 'tests' }] })).isError, true);

    const read = (await bob.tool('read_traces', { user: 'alice' })).data.traces;
    assert.deepEqual(read.map((t) => t.verification), ['1 check', 'unverified']);
    assert.equal(read[0].verified[0].result, '0 of 41,203');
    assert.equal((await bob.tool('leave_trace', { kind: 'progress', summary: 'more API', files: ['src/db.js'] })).data.overlapping_work[0].verification, '1 check');
  } finally {
    for (const c of [alice, bob]) c.proc.kill();
    await relay.close();
  }
});

test('CLI: --check, --failed-check, --unverified, and checks in listings and the session hook', async () => {
  const { relay, url } = await startRelay();
  const { dir } = makeRepo('cliverify');
  const dev = path.join(TMP, 'cliverify-dev');
  const env = { ...process.env, ORGCHAT_CONFIG: '/nonexistent', ORGCHAT_IDENTITY_FILE: path.join(dev, 'id.json'), ORGCHAT_KNOWN_KEYS_FILE: path.join(dev, 'kk.json'), ORGCHAT_RELAY_URL: url, ORGCHAT_TOKEN: 'acme-secret', ORGCHAT_USER: 'gina' };
  const run = (args) => new Promise((resolve) => execFile(process.execPath, [path.join(BIN, 'orgchat.mjs'), ...args], { env, cwd: dir, timeout: 15000 }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })));
  try {
    const t = await run(['trace', 'done', 'deployed api v2.3', '--check', 'smoke tests :: npm run smoke :: prod :: 42 passed', '--failed-check', 'p95 latency :: 480ms, budget 300ms']);
    assert.equal(t.code, 0, t.stderr);
    assert.equal((await run(['trace', 'done', 'refactor', '--unverified'])).code, 0);
    assert.equal((await run(['trace', 'done', 'cleanup'])).code, 0);
    assert.match((await run(['trace', 'done', 'x', '--check', 'only one part'])).stderr, /a check is "what :: result"/);
    assert.match((await run(['trace', 'done', 'x', '--check', 'a :: b', '--unverified'])).stderr, /cannot be combined/);

    const ls = (await run(['traces'])).stdout;
    assert.match(ls, /done \(unverified\) · .* — cleanup/);
    assert.match(ls, /done \(unverified\) · .* — refactor/);
    assert.match(ls, /done \(1 of 2 checks failed\) · .* — deployed api v2.3/);
    assert.match(ls, /✓ smoke tests \[prod\] — npm run smoke: 42 passed/);
    assert.match(ls, /✗ p95 latency: 480ms, budget 300ms/);

    const ctx = (await run(['traces', '--context'])).stdout;
    assert.match(ctx, /done \(1 of 2 checks failed\).*\n    ✓ smoke tests/);
    assert.match(ctx, /"unverified" means the author recorded no check/);
  } finally {
    await relay.close();
  }
});
