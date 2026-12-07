import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { scheduledPtcIntegration } from '../plugin-src/host/scheduled-ptc.mjs';

const directory = await mkdtemp(join(tmpdir(), 'proactive-im-delivery-'));
const outfile = join(directory, 'proactive-test.mjs');
const { analyzeWakeTurn, FRAMING_MARKER, PROACTIVE_SOURCE_KIND, WakeDriver, DEFAULT_CONFIG,
  ProactiveStore, ProactiveScheduler, buildAlarm, validateCreateArgs, createArgsFromForm, parseScheduleFile } = await (async () => {
  try {
    await build({
      stdin: {
        contents: [
          'export { analyzeWakeTurn } from "./observer.ts";',
          'export { FRAMING_MARKER, PROACTIVE_SOURCE_KIND } from "./framing.ts";',
          'export { WakeDriver } from "./wake.ts";',
          'export { DEFAULT_CONFIG } from "./config.ts";',
          'export { ProactiveStore } from "./store.ts";',
          'export { ProactiveScheduler } from "./scheduler.ts";',
          'export { buildAlarm, validateCreateArgs } from "./alarm-factory.ts";',
          'export { createArgsFromForm } from "./panel/contract.ts";',
          'export { parseScheduleFile } from "./schedule-file.ts";',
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

test('the proactive form and declared schedule validate script actions with optional script-only prompts', () => {
  const form = { executionMode: 'script', ptcScript: 'brief', prompt: '', kind: 'once', afterSeconds: 5 };
  const args = createArgsFromForm(form);
  const spec = validateCreateArgs(args, 'DUMMYIDxxxxxxxxx');
  const result = buildAlarm('DUMMYIDxxxxxxxxx', spec, Date.now());
  assert.deepEqual(result.alarm.execution, { mode: 'script', name: 'brief' });
  assert.equal(result.alarm.prompt, '');
  assert.equal(validateCreateArgs({ ...args, execution_mode: 'script_then_agent' }, 'DUMMYIDxxxxxxxxx').code, 'invalid_prompt');
  const file = parseScheduleFile('alarms.json', JSON.stringify({ version: 1, execution_mode: 'script',
    ptc_script: 'brief', entries: [{ id: 'first', after_seconds: 1 }, { id: 'second', after_seconds: 2, execution_mode: 'agent' }] }));
  assert.equal(file.entries[0].args.ptc_script, 'brief');
  assert.equal(file.entries[1].args.ptc_script, undefined);
});

test('the scheduled runner goes through the scoped host executor without a model step', async () => {
  const signal = new AbortController().signal;
  const library = { version: 1, resolve: () => ({ project: 'project', name: 'brief', revision: 'rev', description: 'Generate brief' }) };
  const { prepare } = scheduledPtcIntegration({ get: () => library });
  const agent = { ctx: { get: () => ({
    execute: async (batch) => {
      assert.equal(batch.agent, agent);
      assert.equal(batch.signal, signal);
      assert.equal(batch.log, undefined);
      assert.equal(batch.calls[0].name, 'run_code');
      assert.deepEqual(JSON.parse(batch.calls[0].arguments), {
        script: 'brief', project: 'project', expectedRevision: 'rev', description: 'Generate brief',
      });
      return { results: [{ callId: batch.calls[0].id, result: { isError: false, content: [{ type: 'text', text: 'report' }] } }] };
    },
  }) } };
  assert.equal(await prepare(agent, { name: 'brief' }).run(signal), 'report');
});

test('a script-only alarm settles without a model round', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'scheduled-ptc-test-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const { store } = await ProactiveStore.load(dataDir);
  const now = Date.now();
  const spec = validateCreateArgs({ after_seconds: 1, execution_mode: 'script', ptc_script: 'daily' }, 'DUMMYIDxxxxxxxxx');
  const { alarm } = buildAlarm('DUMMYIDxxxxxxxxx', spec, now);
  store.addAlarm({ ...alarm, status: 'in-flight' });
  const controller = new AbortController();
  const driver = new WakeDriver({ store, config: DEFAULT_CONFIG, log() {},
    agents: { get: () => ({
      runMaintenance: (job) => job(controller.signal),
      followup: () => assert.fail('script-only alarm opened a model turn'),
    }) },
    ptc: { prepare: () => ({ revision: 'first', run: async () => 'computed result' }) },
  });
  const result = await driver.fire(alarm);
  assert.equal(result.outcome, 'ok');
  assert.match(result.analysis.note, /daily.*first.*computed result/s);
  const reloaded = await ProactiveStore.load(dataDir);
  assert.equal(reloaded.store.getAlarm(alarm.id).ptcCheckpoint.stage, 'done');
});

test('a busy wake retries only the Agent stage and keeps the script result across restart', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'scheduled-ptc-resume-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  let { store } = await ProactiveStore.load(dataDir);
  const now = Date.now();
  const spec = validateCreateArgs({ after_seconds: 1, prompt: 'Summarize', execution_mode: 'script_then_agent', ptc_script: 'daily' }, 'DUMMYIDxxxxxxxxx');
  const { alarm } = buildAlarm('DUMMYIDxxxxxxxxx', spec, now);
  store.addAlarm(alarm);
  let executions = 0;
  let makeBusy = true;
  const controller = new AbortController();
  const events = [];
  const agent = {
    session: { events, get seq() { return events.length; } },
    runMaintenance(job) {
      if (makeBusy && executions) throw new Error('busy');
      return job(controller.signal);
    },
    followup(message) {
      assert.match(message.content[0].text, /computed result/);
      events.push(start, { type: 'user/message', data: message });
    },
    async whenIdle() { events.push(assistant('done'), end('completed')); },
  };
  const getDriver = () => new WakeDriver({ store, config: DEFAULT_CONFIG, log() {},
    agents: { get: () => agent },
    ptc: { prepare: () => ({ revision: 'rev', run: async () => { executions++; return 'computed result'; } }) },
  });
  const driver = getDriver();
  const scheduler = new ProactiveScheduler({ store, config: DEFAULT_CONFIG, log() {}, runWake: (task) => driver.fire(task) });
  assert.equal(await scheduler.fireOne(alarm, now), 'retry');
  scheduler.deferRetry(alarm, 500);
  await store.persist();
  ({ store } = await ProactiveStore.load(dataDir));
  const pending = store.getAlarm(alarm.id);
  assert.equal(pending.ptcCheckpoint.stage, 'done');
  makeBusy = false;
  store.replaceAlarm({ ...pending, status: 'in-flight' });
  assert.equal((await getDriver().fire(pending)).outcome, 'ok');
  assert.equal(executions, 1);
  const recovered = store.getAlarm(alarm.id);
  assert.equal(recovered.ptcCheckpoint.stage, 'wake_queued');
  assert.equal((await getDriver().fire(recovered)).retry, false);
  assert.equal(executions, 1);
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
