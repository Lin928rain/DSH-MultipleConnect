import * as React from 'react';

import { h } from './i18n.js';
import { PlatformAssistantMessageDefault, SCALAR_HUMANIZE_FIELDS } from './channels/shared/humanize-fields.js';

// These constants are duplicated in plugin-src/host/humanize-rpc.mjs and
// src/channels/shared/humanize-settings.mjs to avoid importing Node.js
// built-in modules into the browser bundle.
export const HUMANIZE_RPC_CHANNEL = '/dsh-im-humanize';
export const HUMANIZE_SETTINGS_TAB_ID = 'humanize-settings';
export const HUMANIZE_ENDPOINTS = Object.freeze({
  get: 'humanize.get',
  set: 'humanize.set',
  getChannel: 'humanize.channel.get',
  setChannel: 'humanize.channel.set',
});

function presentError(error, fallback) {
  return error?.message || fallback;
}

function unwrapRpcResult(result) {
  if (result?.ok === true) return result.value;
  if (result?.ok === false) {
    const error = new Error(result.error?.message || '请求失败，请稍后重试。');
    error.code = result.error?.code;
    throw error;
  }
  return result;
}

export function ChannelAssistantMessageSettings({ channel, rpcCall, children }) {
  const [setting, setSetting] = React.useState(null);
  const [error, setError] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const signalRef = React.useRef(null);
  const saving = React.useRef(false);
  const load = React.useCallback(async (signal) => {
    setError(null);
    try {
      const value = unwrapRpcResult(await rpcCall(HUMANIZE_ENDPOINTS.getChannel, { channel }, signal));
      if (!signal.aborted) setSetting(value);
    } catch (caught) {
      if (!signal.aborted) setError(presentError(caught, '无法读取拟人化设置，请稍后重试。'));
    }
  }, [channel, rpcCall]);

  React.useEffect(() => {
    if (typeof rpcCall !== 'function') return undefined;
    const controller = new AbortController();
    signalRef.current = controller.signal;
    void load(controller.signal);
    return () => controller.abort();
  }, [load, rpcCall]);

  const save = async (value) => {
    const signal = signalRef.current;
    if (saving.current || !setting || !signal || signal.aborted) return;
    saving.current = true;
    setBusy(true);
    setError(null);
    try {
      const updated = unwrapRpcResult(await rpcCall(HUMANIZE_ENDPOINTS.setChannel, { channel, value }));
      if (!signal.aborted) setSetting(updated);
    } catch (caught) {
      if (!signal.aborted) setError(presentError(caught, '保存失败，请稍后重试。'));
    } finally {
      saving.current = false;
      if (!signal.aborted) setBusy(false);
    }
  };

  if (typeof rpcCall !== 'function') return children ?? null;
  return h(PlatformAssistantMessageDefault.Provider, { value: setting?.override ?? setting?.inherited ?? null },
    children,
    h('section', { className: 'dim-globalSection dim-connectCard' },
    h('label', { className: 'dim-humanizeField' },
      h('span', { className: 'dim-humanizeFieldName' }, '工具前的助手文字单独发送'),
      h('select', {
        value: setting?.override == null ? '' : String(setting.override),
        disabled: busy || !setting,
        onChange: (event) => void save(event.target.value === '' ? null : event.target.value === 'true'),
      },
      h('option', { value: '' }, !setting ? '跟随通用设置'
        : setting.inherited ? '跟随通用设置（开）' : '跟随通用设置（关）'),
      h('option', { value: 'true' }, '开启'),
      h('option', { value: 'false' }, '关闭'))),
    error && h('p', { role: 'alert', className: 'dim-humanizeStatus' }, error),
    error && !setting && h('button', { type: 'button', className: 'dim-deliveryButton',
      onClick: () => void load(signalRef.current) }, '重试')));
}

export function HumanizeSettingsPanel({ rpcCall }) {
  const [phase, setPhase] = React.useState('loading');
  const [loadError, setLoadError] = React.useState(null);
  const [settings, setSettings] = React.useState(null);
  const [saveError, setSaveError] = React.useState(null);
  const [saveSucceeded, setSaveSucceeded] = React.useState(false);
  const [isSaving, setIsSaving] = React.useState(false);
  const mounted = React.useRef(true);
  const saving = React.useRef(false);

  const invoke = React.useCallback(async (endpoint, payload = {}, signal) => {
    if (typeof rpcCall !== 'function') throw new Error('拟人化设置暂不可用。');
    return unwrapRpcResult(await rpcCall(endpoint, payload, signal));
  }, [rpcCall]);

  const loadSettings = React.useCallback(async ({ signal } = {}) => {
    setPhase('loading');
    setLoadError(null);
    try {
      const value = await invoke(HUMANIZE_ENDPOINTS.get, {}, signal);
      if (signal?.aborted || !mounted.current) return;
      setSettings(value);
      setPhase('ready');
    } catch (caught) {
      if (signal?.aborted || caught?.name === 'AbortError' || !mounted.current) return;
      setLoadError(presentError(caught, '无法读取拟人化设置，请稍后重试。'));
      setPhase('error');
    }
  }, [invoke]);

  React.useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void loadSettings({ signal: controller.signal });
    return () => {
      mounted.current = false;
      controller.abort();
    };
  }, [loadSettings]);

  const updateField = (field, value) => {
    setSaveSucceeded(false);
    setSettings((prev) => ({ ...prev, [field]: value }));
  };

  const save = async () => {
    if (phase !== 'ready' || saving.current) return;
    saving.current = true;
    setIsSaving(true);
    setSaveError(null);
    setSaveSucceeded(false);
    try {
      const fields = SCALAR_HUMANIZE_FIELDS.map(({ key }) => [key, settings[key]]);
      const updated = await invoke(HUMANIZE_ENDPOINTS.set, Object.fromEntries(fields));
      if (!mounted.current) return;
      setSettings(updated);
      setSaveSucceeded(true);
    } catch (caught) {
      if (!mounted.current) return;
      setSaveError(presentError(caught, '保存失败，请稍后重试。'));
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  };

  if (phase === 'loading') {
    return h('div', { className: 'dim-globalSection dim-humanizeSettings--loading' },
      h('p', null, '正在加载…'));
  }

  if (phase === 'error') {
    return h('div', { className: 'dim-globalSection' },
      h('p', { className: 'dim-humanizeStatus', 'data-tone': 'error', role: 'alert' }, loadError),
      h('div', { className: 'dim-humanizeActions' },
        h('button', {
          type: 'button',
          className: 'dim-deliveryButton',
          onClick: () => void loadSettings(),
        }, '重试')));
  }

  if (!settings) {
    return h('div', { className: 'dim-globalSection' },
      h('p', { className: 'dim-humanizeStatus' }, '暂无可用设置。'));
  }

  return h('section', { className: 'dim-generalSettingsPage dim-humanizeSettings' },
    h('header', { className: 'dim-generalSettingsHeader' },
      h('h2', null, '拟人化设置')),
    h('section', { className: 'dim-globalSection' },
      h('p', { className: 'dim-humanizeDesc' },
        '控制 AI 回复的发送方式，让对话更像真人交流。'),

      // Scalar settings — labels, hints, and option lists come from the
      // shared field table (the same texts the per-bot editor shows).
      ...SCALAR_HUMANIZE_FIELDS.map((field) => (field.kind === 'boolean'
        ? h('label', { key: field.key, className: 'dim-humanizeField' },
          h('span', { className: 'dim-humanizeFieldRow' },
            h('input', {
              type: 'checkbox',
              checked: settings[field.key] !== false,
              onChange: (e) => updateField(field.key, e.target.checked),
            }),
            h('span', { className: 'dim-humanizeFieldName' }, field.label)),
          h('span', { className: 'dim-humanizeFieldHint' }, field.hint))
        : h('label', { key: field.key, className: 'dim-humanizeField' },
          h('span', { className: 'dim-humanizeFieldName' }, field.label),
          h('select', {
            value: settings[field.key] === 'burst' && field.key === 'typingIndicator' ? 'continuous' : settings[field.key],
            onChange: (e) => updateField(field.key, e.target.value),
          },
          field.options.filter((option) => option.value !== 'burst').map((opt) =>
            h('option', { key: opt.value, value: opt.value }, opt.label),
          )),
          h('span', { className: 'dim-humanizeFieldHint' }, field.hint)))),

      h('span', { className: 'dim-humanizeFieldHint dim-humanizePerBotHint' },
        '工具前的助手文字发送方式可在各平台单独覆盖。机器人设置优先。'),

      // Save button
      h('div', { className: 'dim-humanizeActions' },
        h('button', {
          type: 'button',
          className: 'dim-deliveryButton dim-humanizeSave',
          'data-kind': 'primary',
          disabled: isSaving,
          onClick: () => void save(),
        }, isSaving ? '保存中…' : '保存'),
        saveSucceeded
          ? h('span', { className: 'dim-humanizeStatus', 'data-tone': 'success', role: 'status' }, '已保存')
          : null,
        saveError
          ? h('span', { className: 'dim-humanizeStatus', 'data-tone': 'error', role: 'alert' }, saveError)
          : null,
      ),
    ),
  );
}
