import { SET_IM_REPLY_DELIVERY } from '../../src/channels/shared/reply-delivery.mjs';
import { triggeredInput } from '../../src/channels/shared/triggered-reply.mjs';

const WAKE_DELIVERY_HINT = `如果本轮需要通知用户，请先\`${SET_IM_REPLY_DELIVERY}({"enabled":true})\`，再输出要发送的内容。`;

export function installReplyDeliveryTool(ctx, turnKind, { main, isInboxNotification } = {}) {
  if (typeof ctx?.tools?.register !== 'function') return;
  ctx.tools.register({
    name: SET_IM_REPLY_DELIVERY,
    description: 'Enable or disable delivery of subsequent assistant text to IM for the current turn. Direct IM turns start enabled. Scheduled wakes and external inbox threshold wakes start disabled. Takes effect when this tool succeeds. Text written before enabling stays in DSH. This tool does not send text, change the recipient, or end the turn.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { enabled: { type: 'boolean' } }, required: ['enabled'],
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: { enabled: { type: 'boolean' } }, required: ['enabled'],
      },
      render: (_args, { enabled }) => [{ type: 'text', text: `IM reply delivery is ${enabled ? 'enabled' : 'disabled'} for subsequent text in this turn.` }],
      presentationMeta: (_args, { enabled }) => ({ [SET_IM_REPLY_DELIVERY]: enabled }),
    },
    async execute({ enabled }, exec) {
      if (typeof enabled !== 'boolean' || !turnKind(exec?.agent?.session)) {
        throw new Error('IM reply delivery is only available in a direct IM turn or an eligible main-conversation wake.');
      }
      return { enabled };
    },
  });
  ctx.systemPrompt?.section?.({
    name: 'dsh-multiple-connect:reply-delivery',
    order: 119,
    text: 'On scheduled wakes and DSH-MultipleConnect external inbox threshold notices, assistant text stays in DSH by default. If the user needs an IM update on such a turn, call set_im_reply_delivery with enabled=true, wait for success, then write the update as assistant text. Leave delivery disabled if no update is needed. Direct IM turns reply to the originating chat by default. In either case, call set_im_reply_delivery with enabled=false before writing text you want to keep in DSH. The setting starts fresh next turn and previously withheld text is never sent.',
  });
  if (!main) return;
  ctx.on?.('agent/pre-step', async ({ agent }, next) => {
    const decision = await next();
    if (decision?.kind !== 'enter' || main.current()?.sessionId !== agent.session.id) return decision;

    // The host owns native schedule prompts. Add the same instruction to any
    // eligible wake here, once per batch, before its messages reach the model.
    let lastWake;
    for (const [index, message] of decision.messages.entries()) {
      const kind = triggeredInput({ data: message }, isInboxNotification);
      if (kind === 'interactive') return decision;
      if (kind === 'alarm' || kind === 'wake') lastWake = index;
    }
    if (lastWake === undefined) return decision;

    const message = decision.messages[lastWake];
    const content = [...message.content, { type: 'text', text: `\n\n${WAKE_DELIVERY_HINT}` }];
    return { ...decision, messages: decision.messages.with(lastWake, { ...message, content }) };
  }, { global: true });
}
