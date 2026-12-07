import { ALLOWED_PRESENTATION_MODES } from './semantic/artifact.mjs';

export const IM_SEND_TOOL = 'send_im';

export function createImSendToolDefinition({ send, sendAttachment }) {
  if (typeof send !== 'function') throw new TypeError('A delivery send function is required');
  const acceptsAttachment = typeof sendAttachment === 'function';
  return Object.freeze({
    name: IM_SEND_TOOL,
    description: 'Send text' + (acceptsAttachment ? ' or one local attachment' : '')
      + ' to a saved IM target. Specify botId and targetId explicitly. The connection must permit the current tool call origin.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        botId: { type: 'string', description: 'Messaging connection ID.' },
        targetId: { type: 'string', description: 'Saved target ID on that connection.' },
        text: { type: 'string', description: 'Message text.' },
        ...(acceptsAttachment ? {
          path: { type: 'string', description: 'Path to a file within the current workspace. Use this or text.' },
          as: { type: 'string', enum: [...ALLOWED_PRESENTATION_MODES], description: 'Optional attachment presentation.' },
        } : {}),
      },
      required: acceptsAttachment ? ['botId', 'targetId'] : ['botId', 'targetId', 'text'],
      ...(acceptsAttachment ? { oneOf: [{ required: ['text'], not: { required: ['as'] } }, { required: ['path'] }] } : {}),
    },
    output: {
      schema: { type: 'object', properties: { sent: { type: 'boolean' } }, required: ['sent'] },
      render: (_args, value) => [{ type: 'text', text: value.sent ? 'IM message delivered.' : 'IM message was not delivered.' }],
    },
    async execute({ botId, targetId, text, path, as }, exec) {
      const isText = path === undefined && as === undefined && typeof text === 'string' && text.trim();
      const isAttachment = acceptsAttachment && text === undefined && typeof path === 'string' && path.trim()
        && (as === undefined || ALLOWED_PRESENTATION_MODES.has(as));
      if (![botId, targetId].every((value) => typeof value === 'string' && value.trim())
        || (!isText && !isAttachment)) {
        const payload = acceptsAttachment ? 'exactly one of text or path' : 'text';
        throw new Error('send_im failed (bad-request): botId, targetId and ' + payload + ' are required');
      }
      try {
        const options = { signal: exec?.signal, ...(exec?.parent !== undefined ? { ptc: true } : {}) };
        if (isAttachment) {
          await sendAttachment(botId, targetId, path, {
            ...options, as, workspace: exec?.agent?.session?.header?.cwd,
          });
        } else {
          await send(botId, targetId, text, options);
        }
        return { sent: true };
      } catch (error) {
        throw new Error(`send_im failed (${error?.code ?? 'delivery-failed'}): ${error?.message ?? String(error)}`);
      }
    },
  });
}

export function installImSendTool(ctx, { send, sendAttachment } = {}) {
  if (!ctx?.tools?.register || typeof send !== 'function') return false;
  ctx.tools.register(createImSendToolDefinition({ send, sendAttachment }));
  ctx.systemPrompt?.section?.({
    name: 'dsh-multiple-connect:send-im',
    order: 117,
    text: 'Write an ordinary reply for an inbound message on an internal IM connection. Only that originating IM chat receives it automatically. Scheduled wakes and external inbox threshold wakes keep ordinary text in DSH unless set_im_reply_delivery enables delivery to the configured internal direct chat. For explicit IM delivery, use send_im with a specific permitted botId and targetId.'
      + (typeof sendAttachment === 'function' ? ' Pass text or a workspace file path. Use a separate call for each attachment.' : '')
      + ' External inbox notifications provide only counts. read_im_messages reads both modes, read_im_resources opens quotes and forwards, and open_im_attachment explicitly fetches one file.',
  });
  return true;
}
