import { SET_IM_REPLY_DELIVERY } from '../../src/channels/shared/reply-delivery.mjs';

export function installReplyDeliveryTool(ctx, turnKind) {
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
}
