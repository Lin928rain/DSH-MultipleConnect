export const SET_IM_REPLY_DELIVERY = 'set_im_reply_delivery';

// Host-projected metadata, outside model text and tool arguments. Only a
// committed, successful result can change the delivery state.
export function replyDeliveryChange(event) {
  if (event?.type !== 'tool/result' && event?.type !== 'tool/ptc-dispatch'
    && event?.type !== 'tool/code-dispatch-end') return undefined;
  if (event.surfaceOp !== undefined && event.surfaceOp !== 'append') return undefined;
  // Native results project metadata next to the tool message. A programmatic
  // tool dispatch carries its result outside the assistant surface.
  const data = event.data;
  const result = data?.result ?? data;
  if (data?.error || result?.error || result?.message?.isError || result?.isError || result?.ok === false) return undefined;
  const enabled = (result?.meta ?? data?.meta)?.[SET_IM_REPLY_DELIVERY];
  return typeof enabled === 'boolean' ? enabled : undefined;
}

export function isAssistantTextEvent(event) {
  return event.type === 'assistant/message'
    || (event.type === 'assistant/chunk' && event.data?.chunk?.type === 'text-delta');
}
