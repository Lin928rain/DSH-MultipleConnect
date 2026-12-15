import { hasDshImInputOrigin } from '../../src/channels/shared/harness-client.mjs';
import { replyDeliveryChange } from '../../src/channels/shared/reply-delivery.mjs';
import { outboundArtifactRegistry } from '../../src/channels/shared/semantic/artifact.mjs';
import { createTriggeredReply, extractTextBlocks, triggeredInput } from '../../src/channels/shared/triggered-reply.mjs';

function readOpenTurn(session, { seq = session?.seq, turn } = {}) {
  // Read up to this live boundary, even if the observer attached mid-turn.
  // Restored history does not emit session/event on the Host.
  const batches = [];
  for (let to = seq ?? session?.events?.length; to > 0;) {
    const from = Math.max(0, to - 128);
    const events = typeof session.snapshotEvents === 'function'
      ? session.snapshotEvents(from, to) : session.events?.slice(from, to) ?? [];
    const boundary = events.findLastIndex(({ type }) => type === 'turn/start' || type === 'turn/end');
    if (boundary >= 0) {
      const start = events[boundary];
      if (start.type !== 'turn/start' || (turn !== undefined && start.data?.turn !== turn)) return null;
      batches.push(events.slice(boundary + 1));
      return { start, events: batches.reverse().flat() };
    }
    batches.push(events);
    to = from;
  }
  return null;
}

function isAppendedInput(event) {
  return event.type === 'user/message' && (event.surfaceOp === 'append' || event.surfaceOp === undefined);
}

function isWakeOrigin(kind) {
  return kind === 'alarm' || kind === 'wake';
}

export function replyDeliveryTurnKind(scope, session, { main, isInboxNotification, triggeredDelivery } = {}) {
  if (!session?.id) return null;
  if (triggeredDelivery?.ownsDirectTurn(session) || outboundArtifactRegistry.hasActiveConsumer(session)) return 'im';
  const active = readOpenTurn(session);
  if (!active) return null;
  let interactive = false;
  let wake = false;
  for (const event of active.events) {
    if (!isAppendedInput(event)) continue;
    const kind = triggeredInput(event, isInboxNotification);
    if (kind === 'interactive') {
      const source = event.data?.source ?? event.data?.message?.source;
      if (hasDshImInputOrigin(scope, source?.rpcId, session.id)) return 'im';
      interactive = true;
    }
    if (isWakeOrigin(kind)) wake = true;
  }
  return wake && !interactive && main?.current()?.sessionId === session.id ? 'wake' : null;
}

export function installTriggeredReplyDelivery(ctx, { main, wakeDelivery, isInboxNotification, logger }) {
  let stopped = false;
  const active = new WeakMap();
  const directTurns = new WeakSet();
  const alarmDeliveries = new WeakMap();
  const pending = new Map();
  const classify = (event) => triggeredInput(event, isInboxNotification);
  function createTurn(start) {
    return {
      turn: start.data.turn, seq: start.seq, wake: false, interactive: false, enabled: false,
      legacy: createTriggeredReply(classify), send: null, alarmIds: new Set(), notes: new Set(),
    };
  }

  function observe(state, event) {
    state.seq = event.seq;
    if (event.data?.turn !== undefined && event.data.turn !== state.turn) return;
    state.legacy.observe(event);
    if (isAppendedInput(event)) {
      const kind = classify(event);
      state.interactive ||= kind === 'interactive';
      state.wake ||= isWakeOrigin(kind);
      const id = event.data?.id ?? event.data?.message?.id;
      if (kind === 'alarm' && typeof id === 'string') state.alarmIds.add(id);
    }
    const enabled = replyDeliveryChange(event);
    if (state.wake && !state.interactive && enabled !== undefined) state.enabled = enabled;
  }

  function enqueue(sessionId, send, text) {
    const job = (pending.get(sessionId) ?? Promise.resolve()).then(() => stopped ? undefined : send(text))
      .then((result) => {
        if (result) logger.info?.('[dsh-multiple-connect] triggered reply:', result);
        return result;
      })
      .catch((error) => {
        logger.warn?.('[dsh-multiple-connect] triggered reply delivery failed:', error?.code ?? error?.name);
        return 'IM delivery failed';
      })
      .finally(() => { if (pending.get(sessionId) === job) pending.delete(sessionId); });
    pending.set(sessionId, job);
    return job;
  }

  const dispose = ctx.on?.('session/event', (session, event) => {
    const sessionId = session?.id;
    if (stopped || !Number.isSafeInteger(event?.seq) || !sessionId) return;
    if (event.type === 'turn/start' || event.type === 'turn/end') directTurns.delete(session);
    if (isAppendedInput(event)) {
      const source = event.data?.source ?? event.data?.message?.source;
      if (hasDshImInputOrigin(ctx?.[Symbol.for('cordis.root')] ?? ctx?.root ?? ctx, source?.rpcId, sessionId)) directTurns.add(session);
    }
    if (main.current()?.sessionId !== sessionId) return;
    if (event.type === 'turn/start') {
      active.set(session, createTurn(event));
      return;
    }
    let state = active.get(session);
    if (state && (state.closed || event.seq <= state.seq)) return;
    if (!state || event.seq !== state.seq + 1) {
      const snapshot = readOpenTurn(session, { seq: event.seq, turn: event.data?.turn });
      if (!snapshot) return;
      if (!state || state.turn !== snapshot.start.data.turn) state = createTurn(snapshot.start);
      // Rebuild state but never re-send text from before this live event.
      for (const earlier of snapshot.events) if (earlier.seq > state.seq) observe(state, earlier);
      active.set(session, state);
    }
    observe(state, event);
    if (event.type === 'turn/end' && state.turn === event.data.turn) {
      state.closed = true;
      if (state.wake) return;
      const text = state.legacy.text(event.data.reason);
      if (text) enqueue(sessionId, (text) => wakeDelivery.send(sessionId, text), text);
      return;
    }
    if (!state.wake || state.interactive || !state.enabled || event.type !== 'assistant/message'
      || (event.data?.turn !== undefined && event.data.turn !== state.turn) || event.data?.interrupted === true
      || (event.surfaceOp !== undefined && event.surfaceOp !== 'append')) return;
    const text = extractTextBlocks(event.data).join('\n\n').trim();
    if (text) {
      state.send ??= wakeDelivery.open(sessionId);
      state.delivery = enqueue(sessionId, state.send, text).then((note) => { if (note) state.notes.add(note); });
      if (state.alarmIds.size > 0) {
        let alarms = alarmDeliveries.get(session);
        if (!alarms) alarmDeliveries.set(session, alarms = new Map());
        for (const id of state.alarmIds) alarms.set(id, state);
        while (alarms.size > 32) alarms.delete(alarms.keys().next().value);
      }
    }
  }, { global: true });
  return {
    ownsDirectTurn: (session) => directTurns.has(session),
    async alarmNote(session, id) {
      const alarms = alarmDeliveries.get(session);
      const state = alarms?.get(id);
      if (!state) return undefined;
      alarms.delete(id);
      await state.delivery;
      return [...state.notes].join('. ') || undefined;
    },
    async close() {
      stopped = true;
      dispose?.();
      await Promise.allSettled(pending.values());
    },
  };
}
