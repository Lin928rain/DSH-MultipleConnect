import assert from 'node:assert/strict';
import test from 'node:test';
import { ConnectStore } from '../plugin-src/host/connect-store.mjs';
import { permitsToolSend, ptcWorkInstalled } from '../plugin-src/host/ptc-permissions.mjs';

import {
  IM_SEND_TOOL,
  createImSendToolDefinition,
  installImSendTool,
} from '../src/channels/shared/im-send-tool.mjs';

test('send_im delivers through an explicit botId + targetId and reports success', async () => {
  const calls = [];
  const definition = createImSendToolDefinition({
    send: async (botId, targetId, text, options) => {
      calls.push({ botId, targetId, text, options });
    },
  });
  const signal = AbortSignal.timeout(1000);

  const result = await definition.execute(
    { botId: 'bot-a', targetId: 'daily-report', text: '构建已完成。' },
    { signal },
  );

  assert.deepEqual(result, { sent: true });
  assert.equal(calls.length, 1);
  assert.deepEqual(
    { botId: calls[0].botId, targetId: calls[0].targetId, text: calls[0].text },
    { botId: 'bot-a', targetId: 'daily-report', text: '构建已完成。' },
  );
  assert.equal(calls[0].options?.signal, signal);
});

test('send_im surfaces delivery errors with their public code', async () => {
  const failure = Object.assign(new Error('The bot is offline'), { code: 'bot-not-connected' });
  const definition = createImSendToolDefinition({
    send: async () => { throw failure; },
  });

  await assert.rejects(
    definition.execute({ botId: 'bot-a', targetId: 'daily-report', text: 'hi' }, {}),
    /send_im failed \(bot-not-connected\): The bot is offline/,
  );
});

test('send_im rejects a half-specified explicit target', async () => {
  const definition = createImSendToolDefinition({ send: async () => {} });

  await assert.rejects(
    definition.execute({ botId: 'bot-a', text: 'hi' }, {}),
    /send_im failed \(bad-request\): botId, targetId and text are required/,
  );
});

test('installImSendTool registers the tool and the prompt section, or refuses cleanly', () => {
  const registered = [];
  const sections = [];
  const ctx = {
    tools: { register: (tool) => registered.push(tool) },
    systemPrompt: { section: (section) => sections.push(section) },
  };
  const send = async () => {};

  assert.equal(installImSendTool(ctx, { send }), true);
  assert.equal(registered[0].name, IM_SEND_TOOL);
  assert.deepEqual(registered[0].parameters.required, ['botId', 'targetId', 'text']);
  assert.equal(sections[0].name, 'dsh-multiple-connect:send-im');
  assert.match(sections[0].text, /originating IM chat receives it automatically/);

  assert.equal(installImSendTool({}, { send }), false);
  assert.equal(installImSendTool(ctx, {}), false);
  assert.throws(() => createImSendToolDefinition({}), TypeError);
});

test('PTC tool permissions inherit, allow either origin independently, and survive a hidden settings save', async () => {
  const store = new ConnectStore(':memory:');
  try {
    const botId = 'bot';
    for (const toolSend of [false, true]) {
      const legacy = { mode: 'external', autoNotify: false, threshold: 1, toolSend };
      store.configure(botId, { ...legacy, ptcToolSend: null });
      assert.equal(permitsToolSend(store.settings(botId), { ptc: true, installed: true }), toolSend);
      for (const ptcToolSend of [false, true]) {
        store.configure(botId, { ...legacy, ptcToolSend });
        store.configure(botId, legacy);
        const settings = store.settings(botId);
        assert.equal(permitsToolSend(settings), toolSend);
        assert.equal(permitsToolSend(settings, { ptc: true, installed: true }), ptcToolSend);
        assert.equal(permitsToolSend(settings, { ptc: true, installed: false }), toolSend);
      }
    }
    for (const installed of [false, true]) {
      const ctx = { pluginManager: { listBundles: async () => [{ name: 'dsh-ptcwork', installed }] } };
      assert.equal(await ptcWorkInstalled(ctx), installed);
    }
  } finally {
    store.close();
  }
});

test('send_im passes the trusted PTC origin to text and file delivery', async () => {
  const calls = [];
  const send = async (...args) => { calls.push(args.at(-1)); };
  const tool = createImSendToolDefinition({ send, sendAttachment: send });
  const target = { botId: 'bot', targetId: 'chat' };
  await tool.execute({ ...target, text: 'direct' }, {});
  await tool.execute({ ...target, text: 'PTC' }, { parent: Symbol() });
  await tool.execute({ ...target, path: 'report.png' }, { parent: Symbol() });
  assert.deepEqual(calls.map((call) => call.ptc), [undefined, true, true]);
});
