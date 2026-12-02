import { createTriggeredReply, triggeredInput } from '../../src/channels/shared/triggered-reply.mjs';

function turnEvents(session, end) {
  // Read up to this live boundary, even if the observer attached mid-turn.
  // Restored history does not emit session/event on the Host.
  const batches = [];
  for (let to = end.seq; to > 0;) {
    const from = Math.max(0, to - 128);
    const events = typeof session.snapshotEvents === 'function'
      ? session.snapshotEvents(from, to) : session.events?.slice(from, to) ?? [];
    const boundary = events.findLastIndex(({ type }) => type === 'turn/start' || type === 'turn/end');
    if (boundary >= 0) {
      const start = events[boundary];
      if (start.type !== 'turn/start' || start.data?.turn !== end.data.turn) return [];
      batches.push(events.slice(boundary + 1));
      return batches.reverse().flat();
    }
    batches.push(events);
    to = from;
  }
  return [];
}

export function installTriggeredReplyDelivery(ctx, { main, wakeDelivery, isInboxNotification, logger }) {
  let stopped = false;
  const pending = new Set();
  const dispose = ctx.on?.('session/event', (session, event) => {
    const sessionId = session?.id;
    if (stopped || event?.type !== 'turn/end' || !Number.isSafeInteger(event.seq)
      || !Number.isSafeInteger(event.data?.turn) || !sessionId || main.current()?.sessionId !== sessionId) return;

    const reply = createTriggeredReply((input) => triggeredInput(input, isInboxNotification));
    for (const input of turnEvents(session, event)) {
      if (input.data?.turn === undefined || input.data.turn === event.data.turn) reply.observe(input);
    }
    const text = reply.text(event.data.reason);
    if (!text) return;
    const job = wakeDelivery.send(sessionId, text)
      .then((result) => { if (result) logger.info?.('[dsh-multiple-connect] triggered reply:', result); })
      .catch((error) => logger.warn?.('[dsh-multiple-connect] triggered reply delivery failed:', error?.code ?? error?.name))
      .finally(() => pending.delete(job));
    pending.add(job);
  }, { global: true });
  return async () => {
    stopped = true;
    dispose?.();
    await Promise.allSettled(pending);
  };
}
