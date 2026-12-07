import assert from 'node:assert/strict';
import test from 'node:test';
import { installReplyDeliveryTool } from '../plugin-src/host/reply-delivery-tool.mjs';
import { replyDeliveryTurnKind } from '../plugin-src/host/triggered-reply-delivery.mjs';
import { HarnessReplyTracker, visibleProgressUpdates } from '../src/channels/shared/harness-client.mjs';
import { extractCompletedTurnAnswer } from '../src/channels/shared/deferred-delivery.mjs';
import { recoverAssistantTextByTimestamp } from '../src/channels/shared/session-reply-recovery.mjs';
import { outboundArtifactRegistry } from '../src/channels/shared/semantic/artifact.mjs';

const text = (text, step) => ({ type: 'assistant/message', surfaceOp: 'append', data: {
  step, message: { content: [{ type: 'text', text }, { type: 'reasoning', text: `Reasoning ${step}` }] },
} });
const delta = (text, step) => ({ type: 'assistant/chunk', data: { step, chunk: { type: 'text-delta', text } } });
const call = { type: 'tool/call', data: { name: 'set_im_reply_delivery', callId: 'settings', arguments: '{"enabled":true}' } };
const toggle = (value, error = false) => ({ type: 'tool/result', surfaceOp: 'append', data: {
  message: { isError: error, source: { kind: 'tool', callId: 'settings' } }, meta: { set_im_reply_delivery: value },
} });
const end = { type: 'turn/end', data: { reason: { kind: 'completed' } } };
const user = { type: 'user/message', data: { source: { kind: 'user', rpcId: 'origin' } } };
const start = { type: 'turn/start', data: {} };
const stream = (...events) => events.map((event, seq) => ({
  ...event, seq, time: 100 + seq, data: { turn: 1, ...event.data },
}));

test('direct IM starts enabled; a successful mute drops queued text and reopening admits only new text', () => {
  for (const finalAnswerOnly of [false, true]) {
    const tracker = new HarnessReplyTracker({ promptRpcId: 'origin', reasoning: true, finalAnswerOnly });
    const events = stream(start, user, text('already displayed', 1), text('queued before mute', 2),
      call, toggle(false), delta('muted draft', 3), text('muted final', 3), call, toggle(true, true),
      text('still muted', 4), toggle(true), text('reopened', 5), end);
    const displayed = tracker.consumeAll(events.slice(0, 3), { live: true });
    assert.ok(displayed.some((event) => event.type === 'text' && event.text === 'already displayed'));
    const pending = tracker.consumeAll(events.slice(3, 5), { live: true });
    const newUpdates = tracker.consumeAll(events.slice(5), { live: true });
    assert.ok(pending.filter(({ type }) => ['assistant-message', 'text'].includes(type))
      .every((update) => !tracker.canPublish(update)));
    assert.ok(newUpdates.some(({ type, text }) => type === 'reasoning' && text === 'Reasoning 3'));
    assert.deepEqual(newUpdates.filter(({ type }) => type === 'assistant-message').map(({ text }) => text), ['reopened']);
    assert.ok(visibleProgressUpdates(newUpdates).some(({ type }) => type === 'reply-delivery-disabled'));
    assert.equal(tracker.finalAnswer, 'reopened');
    assert.equal(extractCompletedTurnAnswer(events.toReversed(), { turn: 1, finalAnswerOnly }).text, 'reopened');
  }
});

test('a muted final response stays out of deferred delivery and quoted reply recovery', async () => {
  const events = stream(start, user, text('undelivered draft', 1), toggle(false), text('hidden answer', 2), end);
  assert.equal(extractCompletedTurnAnswer(events, { turn: 1 }).found, false);
  const session = {
    async readHistory({ beforeSeq }) {
      const page = beforeSeq === undefined ? events.slice(4) : events.slice(0, 4);
      return { events: page.map((event) => ({ event })), hasMore: beforeSeq === undefined };
    },
  };
  assert.equal(await recoverAssistantTextByTimestamp({ session, quotedAt: 104, toleranceMs: 0 }), null);
});

test('programmatic tool result metadata follows the same live and recovered boundaries', () => {
  const projected = (enabled, isError) => ({ type: 'tool/ptc-dispatch', data: {
    turn: undefined, result: { isError, meta: { set_im_reply_delivery: enabled } },
  } });
  const events = stream(start, user, projected(false, false), text('muted', 1),
    projected(true, true), text('still muted', 2), projected(true, false), text('visible', 3), end);
  const tracker = new HarnessReplyTracker({ promptRpcId: 'origin' });
  tracker.consumeAll(events);
  assert.equal(tracker.answer, 'visible');
  assert.equal(extractCompletedTurnAnswer(events, { turn: 1 }).text, 'visible');
});

test('the tool accepts an active main wake or a claimed direct IM turn', async () => {
  const mainSession = { id: 'main', events: stream(start, { type: 'user/message', data: { source: { kind: 'schedule' } } }) };
  const scope = {};
  const main = { current: () => ({ sessionId: 'main' }) };
  const direct = { id: 'direct', events: stream(start, user) };
  const onlyDesktop = { id: 'desktop', events: stream(start, user) };
  const release = outboundArtifactRegistry.openConsumer(direct.id, 'origin');
  outboundArtifactRegistry.observeSessionEvent(direct, direct.events[0]);
  outboundArtifactRegistry.observeSessionEvent(direct, direct.events[1]);
  let tool;
  installReplyDeliveryTool({ tools: { register(definition) { tool = definition; } } },
    (session) => replyDeliveryTurnKind(scope, session, { main }));
  try {
    const enabled = await tool.execute({ enabled: true }, { agent: { session: mainSession } });
    assert.deepEqual(tool.output.presentationMeta({}, enabled), { set_im_reply_delivery: true });
    assert.deepEqual(await tool.execute({ enabled: false }, { agent: { session: direct } }), { enabled: false });
    await assert.rejects(() => tool.execute({ enabled: true }, { agent: { session: onlyDesktop } }), /only available/);
    await assert.rejects(() => tool.execute({ enabled: 'true' }, { agent: { session: mainSession } }), /only available/);
  } finally {
    release();
    outboundArtifactRegistry.disposeSession(direct);
  }
});
