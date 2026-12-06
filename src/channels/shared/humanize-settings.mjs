/**
 * Humanization settings store for the dsh-im-humanize fork.
 *
 * The field table itself lives in humanize-schema.mjs; this module owns the
 * file-backed store and the RPC boundary in front of it.
 */
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  DEFAULT_HUMANIZE_SETTINGS,
  HUMANIZE_KEYS,
  normalizeHumanizeSettings,
  validateHumanizeUpdate,
} from './humanize-schema.mjs';

export {
  DEFAULT_HUMANIZE_SETTINGS,
  HUMANIZE_KEYS,
  normalizeHumanizeSettings,
  validateHumanizeUpdate,
};

export const HUMANIZE_RPC_CHANNEL = '/dsh-im-humanize';

export const HUMANIZE_ENDPOINTS = Object.freeze({
  get: 'humanize.get',
  set: 'humanize.set',
  getChannel: 'humanize.channel.get',
  setChannel: 'humanize.channel.set',
});

export function validChannelHumanizePayload(payload, { write = false } = {}) {
  return payload !== null && typeof payload === 'object' && !Array.isArray(payload)
    && Object.hasOwn(payload, 'channel') && typeof payload.channel === 'string'
    && /^[a-z][a-z-]{0,31}$/.test(payload.channel)
    && Object.keys(payload).length === (write ? 2 : 1)
    && (!write || (Object.hasOwn(payload, 'value')
      && (payload.value === null || typeof payload.value === 'boolean')));
}

/**
 * A file-backed store for humanization settings.
 */
export class HumanizeSettingsStore {
  #path;
  #settings;
  #channelSeparate = {};
  #writes = Promise.resolve();
  #loaded = false;

  constructor(path) {
    this.#path = path;
    this.#settings = { ...DEFAULT_HUMANIZE_SETTINGS };
  }

  async load() {
    if (this.#loaded) return this.#settings;
    try {
      const raw = await readFile(this.#path, 'utf8');
      this.#restore(JSON.parse(raw));
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      // File doesn't exist yet — use defaults
    }
    this.#loaded = true;
    return this.#settings;
  }

  /**
   * Synchronous twin of load() for activation paths that must not defer
   * their caller past the first tick (plugin route mounting). Idempotent
   * with load(): whichever runs first populates the shared snapshot.
   */
  loadSync() {
    if (this.#loaded) return this.#settings;
    try {
      const raw = readFileSync(this.#path, 'utf8');
      this.#restore(JSON.parse(raw));
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      // File doesn't exist yet — use defaults
    }
    this.#loaded = true;
    return this.#settings;
  }

  get() {
    return { ...this.#settings };
  }

  separateAssistantMessagesFor(channel) {
    return Object.hasOwn(this.#channelSeparate, channel) ? this.#channelSeparate[channel] : null;
  }

  update(partial) {
    return this.#write(() => ({ settings: normalizeHumanizeSettings({ ...this.#settings, ...partial }) }));
  }

  updateChannelSeparateAssistantMessages(channel, value) {
    return this.#write(() => {
      const channels = { ...this.#channelSeparate };
      if (value === null) delete channels[channel];
      else channels[channel] = value;
      return { channels };
    });
  }

  #restore(parsed) {
    this.#settings = normalizeHumanizeSettings(parsed);
    this.#channelSeparate = Object.fromEntries(Object.entries(parsed?.separateAssistantMessagesByChannel ?? {})
      .filter(([channel, value]) => typeof value === 'boolean' && validChannelHumanizePayload({ channel })));
  }

  #write(change) {
    const result = this.#writes.then(async () => {
      const { settings = this.#settings, channels = this.#channelSeparate } = change();
      await this.#persist(settings, channels);
      this.#settings = settings;
      this.#channelSeparate = channels;
      return this.get();
    });
    this.#writes = result.catch(() => {});
    return result;
  }

  async #persist(settings, channels) {
    await mkdir(dirname(this.#path), { recursive: true, mode: 0o700 });
    // Atomic write: a crash mid-write leaves the .tmp file behind and the
    // previously committed settings intact.
    const temporary = `${this.#path}.tmp`;
    const snapshot = Object.keys(channels).length
      ? { ...settings, separateAssistantMessagesByChannel: channels }
      : settings;
    await writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await rename(temporary, this.#path);
  }
}

/**
 * Create an RPC handler for humanization settings.
 */
export function createHumanizeRpcHandler({ store, logger = null, channelDefault } = {}) {
  if (!store || typeof store.get !== 'function' || typeof store.update !== 'function') {
    throw new TypeError('createHumanizeRpcHandler requires a HumanizeSettingsStore');
  }
  return async (endpoint, payload, signal) => {
    if (signal?.aborted) {
      return { ok: false, error: { code: 'cancelled', message: 'Request cancelled.' } };
    }
    try {
      if (endpoint === HUMANIZE_ENDPOINTS.get) {
        return { ok: true, value: store.get() };
      }
      if (endpoint === HUMANIZE_ENDPOINTS.getChannel || endpoint === HUMANIZE_ENDPOINTS.setChannel) {
        const write = endpoint === HUMANIZE_ENDPOINTS.setChannel;
        if (!validChannelHumanizePayload(payload, { write })) {
          return { ok: false, error: { code: 'bad-request', message: 'Invalid channel humanization request.' } };
        }
        const { channel, value } = payload;
        if (write) await store.updateChannelSeparateAssistantMessages(channel, value);
        return { ok: true, value: {
          override: store.separateAssistantMessagesFor(channel),
          inherited: (channelDefault?.(channel) ?? store.get().separateAssistantMessages) === true,
        } };
      }
      if (endpoint === HUMANIZE_ENDPOINTS.set) {
        if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
          return { ok: false, error: { code: 'bad-request', message: 'Invalid payload.' } };
        }
        // Reject — never coerce — malformed values at the RPC boundary.
        validateHumanizeUpdate(payload);
        const updated = await store.update(payload);
        logger?.info?.('[dsh-im] humanization settings updated:', updated);
        return { ok: true, value: updated };
      }
      return { ok: false, error: { code: 'bad-request', message: `Unknown endpoint: ${endpoint}` } };
    } catch (error) {
      if (error?.code === 'invalid-humanize-settings'
        || error?.code === 'invalid-send-delay'
        || error?.code === 'invalid-typing-burst') {
        return {
          ok: false,
          error: {
            code: error.code,
            message: error.message,
            ...(error.field ? { field: error.field } : {}),
          },
        };
      }
      logger?.error?.('[dsh-im] humanization RPC error:', error);
      return { ok: false, error: { code: 'internal', message: error?.message ?? 'Internal error' } };
    }
  };
}
