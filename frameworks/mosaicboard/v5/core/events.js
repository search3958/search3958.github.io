// Event binding table. Each (element, event type) pair can be bound once;
// bindings are removed when the element goes away or the screen changes so
// DOM listeners and handler references cannot accumulate.
//
// Bindings are keyed by the element node object itself (not by a string uid)
// so stale references from a replaced screen can never collide with newly
// parsed screens that restart their uid counter.

import { MosaicError, ErrorCodes } from './errors.js';
import { elementLabel } from './validator.js';

export class EventManager {
  constructor() {
    /** @type {Map<object, Map<string, object>>} */
    this.byNode = new Map();
    this.count = 0;
  }

  static keyFor(node, type) {
    return `${node.uid}:${type}`;
  }

  static attributeFor(type) {
    return type === 'click' ? 'on-click' : `on-${type}`;
  }

  register(node, type, handler) {
    if (!node || !node.uid) throw new TypeError('EventManager.register requires an element node');
    if (typeof type !== 'string' || type.length === 0) throw new TypeError('Event type must be a non-empty string');
    if (typeof handler !== 'string' || handler.length === 0) {
      throw new MosaicError(ErrorCodes.UI_EVENT_HANDLER_NOT_FOUND, `Event '${type}' on ${elementLabel(node)} has no handler`, {
        file: node.location?.file ?? null,
        line: node.location?.line ?? null,
        column: node.location?.column ?? null,
        element: elementLabel(node),
      });
    }
    let table = this.byNode.get(node);
    if (!table) {
      table = new Map();
      this.byNode.set(node, table);
    }
    if (table.has(type)) {
      const existing = table.get(type);
      throw new MosaicError(
        ErrorCodes.UI_EVENT_DUPLICATE,
        `Event '${type}' is already registered on ${elementLabel(node)} (handler '${existing.handler}')`,
        {
          file: node.location?.file ?? null,
          line: node.location?.line ?? null,
          column: node.location?.column ?? null,
          element: elementLabel(node),
          attribute: EventManager.attributeFor(type),
        },
      );
    }
    const loc = node.attrLocations?.[EventManager.attributeFor(type)] ?? node.location;
    const binding = {
      node,
      type,
      handler,
      file: loc?.file ?? null,
      line: loc?.line ?? null,
      column: loc?.column ?? null,
    };
    table.set(type, binding);
    this.count += 1;
    return binding;
  }

  get(node, type) {
    return this.byNode.get(node)?.get(type) ?? null;
  }

  has(node, type) {
    return Boolean(this.byNode.get(node)?.has(type));
  }

  remove(node, type) {
    const table = this.byNode.get(node);
    if (!table) return false;
    const removed = table.delete(type);
    if (removed) this.count -= 1;
    if (table.size === 0) this.byNode.delete(node);
    return removed;
  }

  /** Unregisters every event bound on this element (called when it is removed). */
  removeElement(node) {
    const table = this.byNode.get(node);
    if (!table) return 0;
    const removed = table.size;
    this.count -= removed;
    this.byNode.delete(node);
    return removed;
  }

  clear() {
    this.byNode.clear();
    this.count = 0;
  }

  entries() {
    const out = [];
    for (const table of this.byNode.values()) {
      for (const binding of table.values()) out.push(binding);
    }
    return out;
  }

  get size() {
    return this.count;
  }
}
