#!/usr/bin/env node
// Beat 4 recording (0.4 launch): the admin panel's Traces timeline while agents leave traces.
// Real relay, real orgchat clients and git repos (scripted, labelled as different agents: demo data).
// One agent encrypts with the org trace key; the panel decrypts it in the browser.
// Needs Google Chrome and puppeteer-core (set PUPPETEER_CORE to its path, or `npm i -g puppeteer-core`).
//
//   node docs/demo/beat4-traces-panel.mjs     -> docs/demo/out/beat4-traces-panel.mp4

import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRelay, configFromEnv } from '../../relay/src/relay.mjs';
import { RelayClient } from '../../client/lib/relay-client.mjs';
import { loadIdentity, KnownKeys } from '../../client/lib/e2e.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const puppeteer = require(process.env.PUPPETEER_CORE || 'puppeteer-core');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orgchat-beat4-'));
const frames = path.join(tmp, 'frames');
fs.mkdirSync(frames);
const TRACE_KEY = 'demo-org-trace-key';

const relay = createRelay({ ...configFromEnv({ ORGCHAT_TOKENS: 'acme=t', ORGCHAT_PANEL_TOKENS: 'acme=panel', ORGCHAT_DB: ':memory:' }), log: () => {} });
const port = await relay.listen(0, '127.0.0.1');
const url = `ws://127.0.0.1:${port}`;

// A clone of acme/<repo> with some files changed in the working tree.
function repo(name, owner, changed) {
  const dir = path.join(tmp, `${owner}-${name}`);
  fs.mkdirSync(dir, { recursive: true });
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', `git@github.com:acme/${name}.git`);
  for (const f of changed) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), 'x');
  }
  return dir;
}

async function peer(user, name, agent, cwd, traceKey) {
  const c = new RelayClient(
    { relayUrl: url, token: 't', user, name, host: 'mbp', cwd, e2e: true, configFile: '-', traceKey },
    { agent, identity: loadIdentity(path.join(tmp, `${name}.json`)), knownKeys: new KnownKeys(path.join(tmp, `${name}-kk.json`)), onMessage: () => {} },
  );
  c.connect();
  await c.ready();
  return c;
}

const alice = await peer('alice@acme.com', 'alice-api', 'claude-code', repo('api', 'alice', ['db/migrations/0042_orders.sql', 'db/schema.sql']));
const bob = await peer('bob@acme.com', 'bob-api', 'claude-code', repo('api', 'bob', ['db/schema.sql']));
const dan = await peer('dan@acme.com', 'dan-web', 'codex', repo('web', 'dan', ['src/checkout/Checkout.tsx']));
const erin = await peer('erin@acme.com', 'erin-infra', 'gemini-cli', repo('infra', 'erin', ['terraform/payments.tf']), TRACE_KEY);
const frank = await peer('frank@acme.com', 'frank-ios', 'cursor', repo('ios', 'frank', ['App/Cart/CartView.swift']));

// Earlier in the day.
await alice.leaveTrace({ kind: 'start', summary: 'Adding the orders table: migration 0042 + schema.sql' });
await alice.leaveTrace({ kind: 'decision', summary: 'orders.id is a ULID, not a serial int', details: 'Shards mint ids without a round trip.' });

const script = [
  [1.0, () => dan.leaveTrace({ kind: 'blocker', summary: 'Checkout needs GET /orders/:id; waiting on the orders API', refs: ['https://github.com/acme/web/issues/88'] })],
  [2.3, () => bob.leaveTrace({ kind: 'start', summary: 'Index on orders.created_at as migration 0043, after 0042 merges' })],
  [3.6, () => erin.leaveTrace({ kind: 'progress', summary: 'Rotating the payments webhook secret: staging done, prod at 16:00' })],
  [4.9, () => frank.leaveTrace({ kind: 'note', summary: 'Cart badge reads the new orders count endpoint once it ships' })],
  [6.2, () => alice.leaveTrace({ kind: 'done', summary: 'Orders API merged: GET/POST /orders, 0042 applied on staging', refs: ['https://github.com/acme/api/pull/412'] })],
];

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new' });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 940, deviceScaleFactor: 1 });
await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
await page.goto(`http://127.0.0.1:${port}/panel?refresh=0.4`);
await page.type('#token', 'panel');
await page.type('#traceKeyLogin', TRACE_KEY);
await page.click('button.primary');
await page.waitForSelector('#traces .trace');
// Start the shot on the Traces section.
await page.evaluate(() => window.scrollTo(0, document.querySelector('#traces').closest('section').offsetTop - 16));
await new Promise((r) => setTimeout(r, 600));

const FPS = 10;
const DURATION = 10;
const start = Date.now();
let n = 0;
const pending = [...script];
let filtered = false;
while (Date.now() - start < DURATION * 1000) {
  const t = (Date.now() - start) / 1000;
  while (pending.length && pending[0][0] <= t) pending.shift()[1]();
  if (!filtered && t > 7.6) {
    filtered = true;
    page.type('#fRepo', 'acme/api', { delay: 60 });
  }
  await page.screenshot({ path: path.join(frames, `f${String(n++).padStart(4, '0')}.png`) });
  const next = start + (n * 1000) / FPS;
  await new Promise((r) => setTimeout(r, Math.max(0, next - Date.now())));
}
await browser.close();
for (const c of [alice, bob, dan, erin, frank]) c.close();
await relay.close();

const out = path.join(here, 'out', 'beat4-traces-panel.mp4');
fs.mkdirSync(path.dirname(out), { recursive: true });
const realFps = n / DURATION;
execFileSync('ffmpeg', ['-v', 'error', '-y', '-framerate', realFps.toFixed(2), '-i', path.join(frames, 'f%04d.png'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', out]);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${out}: ${n} frames, ${realFps.toFixed(1)} fps`);
