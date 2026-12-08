import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ConnectStore, DEFAULT_CONNECTION_SETTINGS } from '../../../plugin-src/host/connect-store.mjs';
import { createMultipleConnect } from '../../../plugin-src/host/multiple-connect.mjs';
import { DingtalkHarnessBridge } from '../../../src/channels/dingtalk/dingtalk-bridge.mjs';
import { QqHarnessBridge } from '../../../src/channels/qq/qq-bridge.mjs';
import { SlackHarnessBridge } from '../../../src/channels/slack/slack-bridge.mjs';
import { directAccessPolicy } from '../access-policy-fixture.mjs';

const adapters = [
  {
    name: 'DingTalk',
    conversationId: 'group:team',
    create: ({ send, ...options }) => new DingtalkHarnessBridge({
      ...options,
      clientId: 'client',
      clientSecret: 'secret',
      api: { sendText: async ({ text }) => send(text) },
    }),
    message: (id, sender, addressed) => ({
      msgId: id, senderStaffId: sender, conversationType: '2', conversationId: 'team',
      msgtype: 'text', text: { content: id }, isInAtList: addressed,
      sessionWebhook: 'https://oapi.dingtalk.com/robot/reply?ticket=test',
    }),
  },
  {
    name: 'QQ',
    conversationId: 'group:team',
    create: ({ send, ...options }) => new QqHarnessBridge({
      ...options,
      ownerUserOpenid: '*',
      bot: { appId: 'bot', sendText: async (_target, text) => send(text) },
    }),
    message: (id, sender, addressed) => ({
      messageId: id, senderId: sender, kind: 'group', groupOpenid: 'team',
      rawEventType: 'GROUP_MESSAGE_CREATE',
      content: addressed ? `<@bot> ${id}` : id,
      replyTarget: { scope: 'group', targetId: 'team', msgId: id },
    }),
  },
  {
    name: 'Slack',
    conversationId: 'team',
    create: ({ send, ...options }) => new SlackHarnessBridge({
      ...options,
      bot: { sendText: async (_target, text) => send(text) },
    }),
    message: (id, sender, addressed) => ({
      messageId: id, senderId: sender, kind: 'group', conversationId: 'team',
      content: id, addressed, replyTarget: { id: 'team' },
    }),
  },
];

test('managed ingress checks group access before persisting and requires a mention to start or interrupt a turn', async (t) => {
  for (const adapter of adapters) {
    await t.test(adapter.name, async () => {
      const directory = await mkdtemp(join(tmpdir(), 'dsh-ingress-'));
      const store = new ConnectStore(':memory:');
      const runtime = createMultipleConnect({}, { multipleConnect: { dataDir: directory } }, {
        listBots: async () => [],
      }, {
        store,
        host: {
          workspace: async () => ({ workspaceId: 'workspace' }),
          available: () => true,
          create: async () => 'main',
          initialize: async () => {},
        },
      });
      const turnStarted = Promise.withResolvers();
      const releaseTurn = Promise.withResolvers();
      const seenTurns = [];
      const replies = [];
      let interrupts = 0;
      const inbox = (id) => store.message('bot', adapter.conversationId, id);
      const accessPolicy = directAccessPolicy();
      accessPolicy.getSettings().group.allowlist.users.push({ id: 'allowed', canExecuteCommands: true });
      const harness = {
        ask: async (sessionId) => {
          seenTurns.push({ sessionId, saved: inbox('internal')?.text });
          turnStarted.resolve();
          await releaseTurn.promise;
          return 'reply';
        },
        workspaceSession: () => ({ stopActiveTurn: async () => { interrupts += 1; } }),
      };
      const connection = runtime.connection('bot', harness);
      const createBridge = () => {
        const seenMessages = new Set();
        return adapter.create({
          accessPolicy,
          harness: { ...harness, multipleConnect: connection },
          send: (text) => replies.push(text),
          state: {
            sessionFor: () => 'main',
            hasSeen: (id) => seenMessages.has(id),
            markSeen: async (id) => seenMessages.add(id),
          },
        });
      };
      const configure = (mode) => store.configure('bot', { ...DEFAULT_CONNECTION_SETTINGS, mode });
      const bridge = createBridge();
      const accept = (id, sender, addressed, options) => bridge.accept(adapter.message(id, sender, addressed), options);
      try {
        configure('external');
        await accept('denied-external', 'stranger', true);
        await accept('external', 'allowed', true);
        assert.equal(inbox('denied-external'), undefined);
        assert.equal(inbox('external')?.text, 'external');

        configure('internal');
        await accept('denied-internal', 'stranger', false);
        assert.equal(inbox('denied-internal'), undefined);
        assert.deepEqual(seenTurns, []);
        assert.deepEqual(replies, []);

        const active = accept('internal', 'allowed', true);
        await Promise.race([turnStarted.promise, active.then(() => assert.fail('internal message did not reach Harness'))]);
        const unaddressed = accept('unaddressed', 'allowed', false, { busyMessageMode: 'interrupt' });
        try {
          assert.equal(inbox('unaddressed')?.text, 'unaddressed');
          assert.equal(interrupts, 0);
        } finally {
          releaseTurn.resolve();
          await Promise.all([active, unaddressed]);
        }

        // A fresh bridge loses its in-process message IDs but shares the inbox.
        await createBridge().accept(adapter.message('internal', 'allowed', true));
        assert.deepEqual(seenTurns, [{ sessionId: 'main', saved: 'internal' }]);
        assert.deepEqual(replies, ['reply']);
      } finally {
        await runtime.close();
        await rm(directory, { recursive: true, force: true });
      }
    });
  }
});
