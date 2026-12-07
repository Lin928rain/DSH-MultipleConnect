import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const directory = await mkdtemp(join(tmpdir(), 'proactive-im-delivery-'));
const outfile = join(directory, 'proactive-test.mjs');
const { analyzeWakeTurn, FRAMING_MARKER, PROACTIVE_SOURCE_KIND, WakeDriver, DEFAULT_CONFIG } = await (async () => {
  try {
    await build({
      stdin: {
        contents: [
          'export { analyzeWakeTurn } from "./observer.ts";',
          'export { FRAMING_MARKER, PROACTIVE_SOURCE_KIND } from "./framing.ts";',
          'export { WakeDriver } from "./wake.ts";',
          'export { DEFAULT_CONFIG } from "./config.ts";',
        ].join('\n'),
        resolveDir: fileURLToPath(new URL('../vendor/proactive/src/', import.meta.url)),
      },
      bundle: true, platform: 'node', format: 'esm', outfile,
      plugins: [{
        name: 'host-externals',
        setup(builder) {
          builder.onResolve({ filter: /^@deepseek-ai\// }, ({ path }) => ({
            path: import.meta.resolve(path), external: true,
          }));
        },
      }],
    });
    return await import(pathToFileURL(outfile).href);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
})();

const start = { type: 'turn/start', data: {} };
const wake = { type: 'user/message', data: {
  source: { kind: PROACTIVE_SOURCE_KIND }, content: [{ type: 'text', text: FRAMING_MARKER + ' test alarm' }],
} };
const user = { type: 'user/message', data: { source: { kind: 'user' } } };
const assistant = (text) => ({ type: 'assistant/message', data: { text } });
const tool = (name, type = 'tool/call') => ({ type, data: { name } });
const end = (kind) => ({ type: 'turn/end', data: { reason: { kind } } });

test('a wake keeps its local reply summary and budget for its own framed turn', () => {
  const final = 'wake reply '.repeat(50).trim();
  const actual = analyzeWakeTurn([
    start, wake, { type: 'user/message', data: { source: { kind: 'runtime-context', form: 'snapshot' } } },
    assistant('A pre-tool progress message'), tool('read'), assistant(final), end('completed'),
    start, user, assistant('A subsequent conversation'), end('completed'),
  ], 0);
  assert.equal(actual.decision, 'reply');
  assert.equal(actual.budgetDelta, 1);
  assert.match(actual.replySummary, /^A pre-tool progress message\nwake reply /u);
  assert.doesNotMatch(actual.replySummary, /subsequent conversation/u);
  assert.ok(actual.replySummary.length < final.length);
});

test('a scheduled wake can finish quietly or explicitly reclaim its DSH turn', () => {
  assert.equal(analyzeWakeTurn([start, wake, tool('no_reply'), end('completed')], 0).compactable, false);
  const reclaimed = analyzeWakeTurn([start, wake, tool('proactive_reclaim'), end('completed')], 0);
  assert.equal(reclaimed.decision, 'no_reply');
  assert.equal(reclaimed.compactable, true);
});

test('the scheduler settles once and records the DSH answer independently of IM delivery', async () => {
  const events = [];
  const session = { events, get seq() { return events.length; } };
  let wakeCount = 0;
  const agent = {
    session,
    async runMaintenance(job) { return job(); },
    followup(message) {
      wakeCount++;
      events.push(start, { type: 'user/message', data: message });
    },
    async whenIdle() {
      events.push(assistant('正文'), end('completed'));
    },
  };
  const driver = new WakeDriver({
    agents: { get: () => agent },
    config: DEFAULT_CONFIG,
    log() {},
  });
  const alarm = { id: 'alarm', type: 'once', prompt: '通知我', timeZone: 'UTC', target: { mode: 'resume', sessionId: 'main' } };
  const success = await driver.fire(alarm);
  assert.equal(success.outcome, 'ok');
  assert.equal(success.analysis.replySummary, '正文');
  assert.equal(wakeCount, 1);
});
