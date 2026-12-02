const SILENT_OR_DELIVERED_TOOLS = new Set(['send_im', 'no_reply', 'proactive_reclaim', 'proactive_silence']);
const CONTEXT_FORMS = new Set(['instructions', 'catalog', 'snapshot', 'recall']);
const CONTEXT_SOURCES = new Set([
  'system-prompt', 'model-selection', 'tool-registry', 'action-cards', 'runtime-context',
  'working-directory', 'user-approval', 'ptc-mode', 'compact-checkpoint', 'cordis-host-runner',
  'plan-mode', 'session-reference', 'dsh-im', 'plugin:dsh-im',
]);
const TRIGGER_SOURCES = new Set(['schedule', 'goal', 'webhook', 'continuum', 'subagent-settled', 'agent-message', 'team-message']);
const INTERACTIVE_SOURCES = new Set(['user', 'retry', 'user-question-reply', 'skill-invocation']);

export function isProactiveSource(source) {
  return source?.kind === 'dsh-proactive' || source?.kind === 'plugin:dsh-proactive'
    || (source?.kind === 'plugin' && source.plugin === 'dsh-proactive');
}

export function triggeredInput(event, isInboxNotification) {
  const source = event.data?.source;
  const { kind, form } = source ?? {};
  if (isProactiveSource(source)) return 'alarm';
  if (INTERACTIVE_SOURCES.has(kind)) {
    return kind === 'user' && isInboxNotification?.(source.rpcId) ? 'trigger' : 'interactive';
  }
  const firstText = event.data?.content?.[0]?.text;
  if (CONTEXT_SOURCES.has(kind) || CONTEXT_FORMS.has(form)
    || (kind === 'schedule' && typeof firstText === 'string' && firstText.startsWith('[SCHEDULE CHANGE]\n'))) {
    return 'context';
  }
  if (TRIGGER_SOURCES.has(kind) || (typeof kind === 'string' && (form === 'notice' || form === 'relay'))) {
    return 'trigger';
  }
  return 'interactive';
}

export function extractTextBlocks(data) {
  const blocks = data?.blocks;
  if (Array.isArray(blocks)) {
    return blocks.filter((block) => block?.type === 'text' && typeof block.text === 'string' && block.text.trim())
      .map(({ text }) => text);
  }
  if (typeof data?.text === 'string' && data.text.trim()) return [data.text];
  const content = data?.message?.content;
  return Array.isArray(content) ? extractTextBlocks({ blocks: content }) : [];
}

// Shared by the Host event listener and the alarm's durable history reader.
// Only final text after the last tool call can leave the conversation.
export function createTriggeredReply(classifyInput) {
  let triggered = false;
  let blocked = false;
  const parts = [];
  return {
    observe(event) {
      if (event.type === 'user/message' && (event.surfaceOp === 'append' || event.surfaceOp === undefined)) {
        const input = classifyInput(event);
        if (input === 'trigger') triggered = true;
        else if (input !== 'context') blocked = true;
      }
      if (blocked) return;
      if (event.type === 'tool/call' || event.type === 'tool/code-dispatch-start') {
        parts.length = 0;
        if (SILENT_OR_DELIVERED_TOOLS.has(event.data?.name)) blocked = true;
      }
      if (triggered && event.type === 'assistant/message' && event.data?.interrupted !== true
        && (event.surfaceOp === 'append' || event.surfaceOp === undefined)) {
        parts.push(...extractTextBlocks(event.data));
      }
    },
    text(reason) {
      const completed = (typeof reason === 'string' ? reason : reason?.kind) === 'completed';
      return triggered && !blocked && completed ? parts.join('\n\n').trim() : '';
    },
  };
}
