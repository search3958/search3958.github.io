// Runtime-owned key-value state with type checking and per-key subscriptions.
// Only keys that were defined (from UI bindings) can be read or written; an
// unknown key is an error, never silently created.

import { MosaicError, ErrorCodes } from './errors.js';

const VALUE_TYPES = new Set(['string', 'number', 'boolean']);

function describeValue(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  const type = typeof value;
  if (type === 'number' || type === 'string' || type === 'boolean') return `${type} (${JSON.stringify(value)})`;
  return type;
}

function checkValue(key, value) {
  const type = typeof value;
  if (value === null || !VALUE_TYPES.has(type) || (type === 'number' && !Number.isFinite(value))) {
    throw new MosaicError(
      ErrorCodes.UI_STATE_TYPE_MISMATCH,
      `State '${key}' only accepts string, number or boolean values, got ${describeValue(value)}`,
      { details: { stateKey: key, value } },
    );
  }
  return type;
}

export class StateStore {
  constructor() {
    /** @type {Map<string, any>} */
    this.values = new Map();
    /** @type {Map<string, string>} */
    this.types = new Map();
    /** @type {Map<string, Set<(value: any, previous: any, key: string) => void>>} */
    this.subscribers = new Map();
  }

  /**
   * Defines a state key. Re-defining an existing key with the same type keeps
   * the current value (used when navigating between screens).
   */
  define(key, initialValue) {
    if (typeof key !== 'string' || key.length === 0) {
      throw new MosaicError(ErrorCodes.UI_STATE_TYPE_MISMATCH, 'State key must be a non-empty string');
    }
    const type = checkValue(key, initialValue);
    if (this.values.has(key)) {
      if (this.types.get(key) !== type) {
        throw new MosaicError(
          ErrorCodes.UI_STATE_TYPE_MISMATCH,
          `State '${key}' is already defined as ${this.types.get(key)}, cannot redefine as ${type}`,
          { details: { stateKey: key, expected: this.types.get(key), actual: type } },
        );
      }
      return this.values.get(key);
    }
    this.values.set(key, initialValue);
    this.types.set(key, type);
    this.subscribers.set(key, new Set());
    return initialValue;
  }

  has(key) {
    return this.values.has(key);
  }

  typeOf(key) {
    return this.types.get(key) ?? null;
  }

  keys() {
    return [...this.values.keys()];
  }

  get(key) {
    if (!this.values.has(key)) {
      throw new MosaicError(ErrorCodes.UI_STATE_NOT_FOUND, `State '${key}' is not defined`, {
        details: { stateKey: key },
      });
    }
    return this.values.get(key);
  }

  /**
   * Updates a key. Returns true when the value changed and subscribers ran.
   * Writing the same value is a no-op so no redraw is requested.
   */
  set(key, value) {
    if (!this.values.has(key)) {
      throw new MosaicError(ErrorCodes.UI_STATE_NOT_FOUND, `State '${key}' is not defined`, {
        details: { stateKey: key },
      });
    }
    const type = checkValue(key, value);
    const expected = this.types.get(key);
    if (type !== expected) {
      throw new MosaicError(
        ErrorCodes.UI_STATE_TYPE_MISMATCH,
        `State '${key}' expects ${expected}, got ${describeValue(value)}`,
        { details: { stateKey: key, expected, actual: type } },
      );
    }
    const previous = this.values.get(key);
    if (Object.is(previous, value)) return false;
    this.values.set(key, value);
    const listeners = this.subscribers.get(key);
    if (listeners) {
      let firstError = null;
      for (const listener of [...listeners]) {
        try {
          listener(value, previous, key);
        } catch (err) {
          if (firstError === null) firstError = err;
        }
      }
      if (firstError !== null) throw firstError;
    }
    return true;
  }

  /**
   * Subscribes to changes for one key. Throws when the key is undefined.
   * @returns {() => void} unsubscribe function
   */
  subscribe(key, listener) {
    if (!this.values.has(key)) {
      throw new MosaicError(ErrorCodes.UI_STATE_NOT_FOUND, `State '${key}' is not defined`, {
        details: { stateKey: key },
      });
    }
    if (typeof listener !== 'function') throw new TypeError('State listener must be a function');
    const listeners = this.subscribers.get(key);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  snapshot() {
    return Object.fromEntries(this.values);
  }
}
