import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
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
const savedLibrary = { version: 1, resolve: (_agent, project, name) => ({ project: project ?? 'project', name, revision: 'rev', description: 'Generate brief' }) };
const missingToolResult = (name) => ({ isError: true, error: { message: `unknown tool "${name}"`, info: { code: 'UNKNOWN_TOOL' } } });
const scriptOutput = (text) => ({ isError: false, content: [{ type: 'text', text }] });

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
  const settings = { ...form, runWhileBusy: true, important: true, minIdleSeconds: 60 };
  const wire = createArgsFromForm(settings);
  assert.equal(wire.important, true);
  assert.equal(wire.run_while_busy, true);
  assert.equal(wire.min_idle_seconds, undefined);
  assert.equal(validateCreateArgs(wire, 'DUMMYIDxxxxxxxxx').execution.runWhileBusy, true);
  assert.equal(validateCreateArgs({ ...wire, execution_mode: 'script_then_agent' }, 'DUMMYIDxxxxxxxxx').code, 'invalid_trigger');
  const declared = parseScheduleFile('alarms.json', JSON.stringify({ version: 1, execution_mode: 'script',
    ptc_script: 'brief', important: true, run_while_busy: true,
    entries: [{ id: 'first', after_seconds: 1 }, { id: 'second', after_seconds: 2, execution_mode: 'agent', important: false }] }));
  assert.equal(declared.entries[0].args.run_while_busy, true);
  assert.equal(declared.entries[0].args.important, true);
  assert.equal(declared.entries[1].args.run_while_busy, undefined);
  assert.equal(declared.entries[1].args.important, false);
});

test('the scheduled runner goes through the scoped host executor without a model step', async () => {
  const signal = new AbortController().signal;
  const { prepare } = scheduledPtcIntegration({ get: () => savedLibrary });
  const agent = { ctx: { get: () => ({
    executable(name, scope) {
      assert.equal(name, 'ptc_run');
      assert.equal(scope, agent);
    },
    execute: async (batch) => {
      assert.equal(batch.agent, agent);
      assert.equal(batch.signal, signal);
      assert.equal(batch.log, undefined);
      assert.equal(batch.calls[0].name, 'run_code');
      assert.deepEqual(JSON.parse(batch.calls[0].arguments), {
        script: 'brief', project: 'project', expectedRevision: 'rev', description: 'Generate brief',
      });
      return { results: [{ callId: batch.calls[0].id, result: scriptOutput('report') }] };
    },
  }) } };
  assert.equal(await prepare(agent, { name: 'brief' }).run(signal), 'report');
});

test('the scheduled runner uses the scoped Native entry and only falls back when that entry is unavailable', async () => {
  const { prepare } = scheduledPtcIntegration({ get: () => savedLibrary });
  const signal = new AbortController().signal;
  for (const { first, hasNative, expected, calls: expectedCalls } of [
    { first: scriptOutput('report'), hasNative: true, expected: 'report', calls: ['ptc_run'] },
    { first: { isError: true, error: { message: 'unknown tool "ptc_run": only `run_code` is callable directly', info: { code: 'UNKNOWN_TOOL' } } },
      hasNative: true, expected: 'report', calls: ['ptc_run', 'run_code'] },
    { first: missingToolResult('run_code'), hasNative: false, expected: /PTCWork.*ptc_run/, calls: ['run_code'] },
    { first: missingToolResult('read'), hasNative: true, expected: /unknown tool "read"/, calls: ['ptc_run'] },
    { first: { isError: true, error: { message: 'Tool access denied', info: { code: 'TOOL_ACCESS_DENIED' } } },
      hasNative: true, expected: /Tool access denied/, calls: ['ptc_run'] },
    { first: { isError: true, error: { message: 'The saved PTC script revision changed.' } },
      hasNative: true, expected: /revision changed/, calls: ['ptc_run'] },
  ]) {
    const calls = [];
    const agent = { ctx: { get: () => ({
      executable(name, scope) {
        assert.equal(name, 'ptc_run');
        assert.equal(scope, agent);
        return hasNative ? { name } : undefined;
      },
      async execute(batch) {
        assert.equal(batch.agent, agent);
        assert.equal(batch.signal, signal);
        const [call] = batch.calls;
        assert.deepEqual(JSON.parse(call.arguments), {
          script: 'brief', project: 'project', expectedRevision: 'rev', description: 'Generate brief',
        });
        assert.ok(calls.every(({ id }) => id !== call.id));
        calls.push(call);
        const result = calls.length === 1 ? first : scriptOutput('report');
        return { results: [{ callId: call.id, result }] };
      },
    }) } };
    const result = prepare(agent, { name: 'brief' }).run(signal);
    if (typeof expected === 'string') assert.equal(await result, expected);
    else await assert.rejects(result, expected);
    assert.deepEqual(calls.map(({ name }) => name), expectedCalls);
  }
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
  assert.equal(await scheduler.fireOne(alarm, now), 'deferred');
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

test('independent Native scripts use an isolated Agent with the source preset and policies', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'scheduled-ptc-independent-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const { store } = await ProactiveStore.load(dataDir);
  const sessionId = 'source-session';
  const events = [{ type: 'sandbox/mode', data: { mode: 'read-only' } },
    { type: 'working-directory/change', data: { cwd: dataDir } }];
  const source = {
    session: { id: sessionId, header: { cwd: tmpdir(), agentPreset: 'native-preset' }, events },
    runMaintenance: () => assert.fail('the busy source must never be claimed'),
  };
  const currentPreset = [];
  const workerEvents = [];
  const calls = [];
  const guardScopes = [];
  let guard;
  let mirror;
  let disposed = false;
  const agentCtx = {
    on(name, callback) { if (name === 'session/event') mirror = callback; },
    get: () => ({
      guard: (callback) => { guard = callback; },
      executable: (name, agent) => (agent === source && name === 'read') || name === 'ptc_run',
      checkGuards: ({ name, agent }) => { guardScopes.push({ name, agent }); },
      async execute(batch) {
        assert.equal(batch.agent, worker);
        const [call] = batch.calls;
        calls.push(call.name);
        assert.equal(guard({ ...call, agent: worker }), undefined);
        const result = call.name === 'ptc_run' ? scriptOutput('script ran') : missingToolResult(call.name);
        return { results: [{ callId: call.id, result }] };
      },
    }),
  };
  const worker = {
    ctx: agentCtx,
    session: {
      header: {},
      requestHeader() {},
      append: (type, data) => workerEvents.push({ type, data }),
    },
    runMaintenance: (job) => job(new AbortController().signal),
    followup: () => assert.fail('script-only execution must have no model round'),
  };
  const options = { after_seconds: 1, execution_mode: 'script', ptc_script: 'daily', run_while_busy: true, min_idle_seconds: 600 };
  const { alarm } = buildAlarm(sessionId, validateCreateArgs(options, sessionId), Date.now());
  store.addAlarm({ ...alarm, status: 'in-flight' });
  const driver = new WakeDriver({
    store, config: DEFAULT_CONFIG, log() {},
    agents: {
      get: (id) => id === sessionId ? source : undefined,
      create: async ({ sessionId: id, meta, setup }) => {
        assert.notEqual(id, sessionId);
        assert.deepEqual(meta, { parentSession: sessionId, cwd: tmpdir(), agentPreset: 'native-preset', origin: 'subagent' });
        worker.session.header = meta;
        await setup(agentCtx, worker);
        return { agent: worker, dispose: async () => { disposed = true; } };
      },
    },
    agentPresets: { mount: async (_ctx, id) => { currentPreset.push(id); } },
    ptc: scheduledPtcIntegration({ get: () => savedLibrary }),
  });
  assert.equal((await driver.fire(alarm)).outcome, 'ok');
  assert.deepEqual(calls, ['ptc_run']);
  assert.deepEqual(currentPreset, ['native-preset']);
  assert.deepEqual(workerEvents, events);
  assert.equal(guard({ name: 'read' }), undefined);
  assert.match(guard({ name: 'write' }), /does not permit/);
  assert.deepEqual(guardScopes, [{ name: 'ptc_run', agent: source }, { name: 'read', agent: source }]);
  mirror(source.session, { type: 'sandbox/mode', data: { mode: 'workspace-write' } });
  assert.deepEqual(workerEvents.at(-1).data, { mode: 'workspace-write' });
  assert.equal(disposed, true);
});

test('important alarms preserve original order across waits and restart while ordinary jobs keep their busy limit', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'proactive-priority-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  let { store } = await ProactiveStore.load(dataDir);
  const base = Date.now();
  let now = base + 1000;
  let busy = true;
  const fired = [];
  const put = (prompt, seconds, sessionId, important) => {
    const spec = validateCreateArgs({ after_seconds: seconds, prompt, important }, sessionId);
    const { alarm } = buildAlarm(sessionId, spec, base);
    store.addAlarm(alarm);
    return alarm;
  };
  const later = put('second important', 2, 'target-session', true);
  const earlier = put('first important', 1, 'target-session', true);
  const unrelated = put('other target', 1, 'other-session', true);
  const ordinary = put('ordinary', 1, 'busy-ordinary', false);
  const repeating = put('periodic', 600, 'target-session', true);
  store.replaceAlarm({ ...repeating, type: 'every', trigger: { everySeconds: 600, anchor: new Date(base).toISOString() } });
  const makeScheduler = (config = DEFAULT_CONFIG) => {
    const get = (id) => {
      const events = [];
      return {
        session: { get seq() { return events.length; }, events },
        runMaintenance(job) {
          if (id === 'busy-ordinary' || (id === 'target-session' && busy)) throw new Error('busy');
          return job();
        },
        followup(message) {
          const body = message.content[0].text;
          fired.push(['first important', 'second important', 'other target', 'periodic'].find((name) => body.includes(name)));
          events.push(start, { type: 'user/message', data: message });
        },
        async whenIdle() { events.push(end('completed')); },
      };
    };
    const driver = new WakeDriver({ store, config, now: () => now, log() {}, agents: { get } });
    return new ProactiveScheduler({ store, config, now: () => now, log() {}, runWake: (alarm) => driver.fire(alarm) });
  };
  let scheduler = makeScheduler();
  const lane = { independent: false, bootHandled: true };
  await scheduler.drive(lane);
  assert.deepEqual(fired, [unrelated.prompt]);
  assert.equal(store.getAlarm(earlier.id).originalDueAt, earlier.nextDueAt);
  now = base + 2000;
  busy = false;
  await scheduler.drive(lane);
  assert.deepEqual(fired, [unrelated.prompt], 'later work cannot pass a head waiting for its next check');
  busy = true;
  for (let i = 0; i < 24; i++) {
    now += 30_000;
    await scheduler.drive(lane);
  }
  assert.equal(store.getAlarm(earlier.id).status, 'scheduled');
  assert.equal(store.getAlarm(later.id).status, 'scheduled');
  assert.equal(store.getAlarm(ordinary.id).status, 'completed');
  assert.equal(store.getAlarm(repeating.id).status, 'scheduled');
  await store.persist();
  ({ store } = await ProactiveStore.load(dataDir));
  assert.equal(store.getAlarm(later.id).originalDueAt, later.nextDueAt);
  assert.equal(store.getAlarm(earlier.id).waitingFor, 'target-session');
  scheduler = makeScheduler({ ...DEFAULT_CONFIG, bootOverduePolicy: 'drop' });
  busy = false;
  now += 60_000;
  await scheduler.drive({ independent: false });
  assert.deepEqual(fired, [unrelated.prompt, earlier.prompt, later.prompt, repeating.prompt]);
  assert.equal(store.getAlarm(earlier.id).waitingFor, undefined);
  const next = store.getAlarm(repeating.id);
  assert.equal(next.runCount, 1);
  assert.ok(Date.parse(next.nextDueAt) > now);
  assert.equal(next.originalDueAt, undefined);
  await store.persist();
});

test('independent alarms run while an earlier alarm is still driving the Agent', { timeout: 5000 }, async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'proactive-two-lanes-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const { store } = await ProactiveStore.load(dataDir);
  const base = Date.now();
  const sessionId = 'target-session';
  const wake = buildAlarm(sessionId, validateCreateArgs({ after_seconds: 1, prompt: 'Wake' }, sessionId), base).alarm;
  const script = buildAlarm(sessionId, validateCreateArgs({
    after_seconds: 2, execution_mode: 'script', ptc_script: 'daily', run_while_busy: true,
  }, sessionId), base).alarm;
  store.addAlarm(wake);
  store.addAlarm(script);
  const release = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const scheduler = new ProactiveScheduler({
    store, config: DEFAULT_CONFIG, now: () => base + 3000, log() {},
    runWake: async (alarm) => {
      if (alarm.id === wake.id) {
        entered.resolve();
        await release.promise;
      } else {
        await entered.promise;
      }
      return { outcome: 'ok', analysis: { decision: 'no_reply', budgetDelta: 0 } };
    },
  });
  t.after(() => { release.resolve(); scheduler.stop(); });
  scheduler.start();
  try {
    while (store.getAlarm(script.id).status !== 'completed') await delay(5);
    assert.equal(store.getAlarm(wake.id).status, 'in-flight');
  } finally {
    release.resolve();
  }
  while (store.getAlarm(wake.id).status !== 'completed') await delay(5);
  scheduler.stop();
  await store.persist();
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
