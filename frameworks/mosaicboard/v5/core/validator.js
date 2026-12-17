// Validates the UI tree against the component and attribute set.
// Unknown components/attributes are hard errors: the language stays small on
// purpose and unhandled markup must never be silently ignored.
//
// The same rules apply to dynamic fragments added through the DOM API:
// validateUiFragment / validateInsertion / validateParentChildren /
// validateAttrChange / validateAttrRemoval reuse the exact document rules.

import { MosaicError, ErrorCodes } from './errors.js';
import { isIconName, ICON_NAMES } from './icons.js';

/** Resolved transition mode used when nothing else says otherwise. */
export const DEFAULT_TRANSITION = 'smooth';

export const COMPONENTS = Object.freeze({
  // Layout -------------------------------------------------------------------
  window: { kind: 'container', rootOnly: true, allowsText: false, attrs: ['title', 'primary', 'back', 'transition'] },
  column: { kind: 'container', allowsText: false, attrs: ['id', 'width', 'height', 'padding', 'spacing'] },
  row: { kind: 'container', allowsText: false, attrs: ['id', 'width', 'height', 'padding', 'spacing'] },
  scroll: { kind: 'container', allowsText: false, attrs: ['id', 'width', 'height', 'padding', 'spacing'] },
  frame: { kind: 'container', allowsText: false, attrs: ['id', 'width', 'height', 'padding'] },
  card: { kind: 'container', allowsText: false, attrs: ['id', 'width', 'height', 'padding', 'spacing'] },
  grid: { kind: 'container', allowsText: false, attrs: ['id', 'width', 'height', 'padding', 'spacing', 'columns'] },
  divider: { kind: 'leaf', allowsText: false, attrs: ['id', 'width', 'height'] },
  embed: { kind: 'leaf', allowsText: false, required: ['screen'], attrs: ['id', 'screen', 'width', 'height'] },
  space: { kind: 'leaf', allowsText: false, attrs: ['id', 'width', 'height'] },

  // Display ------------------------------------------------------------------
  text: { kind: 'leaf', allowsText: true, attrs: ['id', 'bind', 'size', 'width', 'height'] },
  badge: { kind: 'leaf', allowsText: true, attrs: ['id', 'bind', 'size', 'width', 'height'] },
  image: { kind: 'leaf', allowsText: false, required: ['src'], attrs: ['id', 'src', 'width', 'height'] },

  // Actions / inputs ---------------------------------------------------------
  // `button` deliberately has no radius/colour attribute: every corner and
  // tone comes from the platform design system so apps match the OS.
  button: {
    kind: 'leaf',
    allowsText: true,
    attrs: ['id', 'on-click', 'to', 'toggle', 'variant', 'size', 'icon', 'icon-end', 'disabled', 'selected', 'transition', 'width', 'height'],
  },
  'button-group': { kind: 'container', allowsText: false, childrenOnly: ['button'], attrs: ['id', 'width', 'height', 'padding', 'spacing'] },
  chip: { kind: 'leaf', allowsText: true, attrs: ['id', 'on-click', 'size', 'icon', 'selected', 'width', 'height'] },
  input: { kind: 'leaf', allowsText: false, attrs: ['id', 'bind', 'placeholder', 'size', 'width', 'height', 'on-change', 'caret'] },
  textarea: { kind: 'leaf', allowsText: true, attrs: ['id', 'bind', 'placeholder', 'rows', 'size', 'width', 'height', 'on-change', 'caret'] },
  checkbox: { kind: 'leaf', allowsText: true, attrs: ['id', 'bind', 'checked', 'size', 'width', 'height', 'on-change'] },
  switch: { kind: 'leaf', allowsText: true, attrs: ['id', 'bind', 'checked', 'size', 'width', 'height', 'on-change'] },
  'radio-group': { kind: 'container', allowsText: false, childrenOnly: ['radio'], attrs: ['id', 'bind', 'width', 'height', 'padding', 'spacing', 'on-change'] },
  radio: { kind: 'leaf', allowsText: true, required: ['value'], attrs: ['value', 'checked', 'size'] },
  slider: { kind: 'leaf', allowsText: false, attrs: ['id', 'bind', 'value', 'min', 'max', 'step', 'width', 'height', 'on-change'] },
  select: { kind: 'container', allowsText: false, childrenOnly: ['option'], attrs: ['id', 'bind', 'size', 'width', 'height', 'on-change'] },
  option: { kind: 'leaf', allowsText: true, required: ['value'], attrs: ['value', 'selected'] },

  // Feedback -----------------------------------------------------------------
  progress: { kind: 'leaf', allowsText: false, attrs: ['id', 'bind', 'value', 'max', 'indeterminate', 'variant', 'width', 'height'] },

  // Material 3 Expressive widgets --------------------------------------------
  list: { kind: 'container', allowsText: false, childrenOnly: ['list-item'], attrs: ['id', 'bind', 'sortable', 'on-change', 'width', 'height', 'padding'] },
  'list-item': {
    kind: 'container',
    allowsText: true,
    attrs: ['id', 'bind', 'value', 'icon', 'on-click', 'to', 'toggle', 'transition', 'size', 'width', 'height'],
  },
  accordion: { kind: 'container', allowsText: false, childrenOnly: ['accordion-item'], attrs: ['id', 'width', 'height', 'padding'] },
  'accordion-item': { kind: 'container', allowsText: false, required: ['title'], attrs: ['id', 'bind', 'title', 'open', 'on-change'] },
  sidebar: { kind: 'container', allowsText: false, attrs: ['id', 'bind', 'open', 'width', 'padding', 'spacing', 'on-change'] },
  fab: { kind: 'container', allowsText: true, attrs: ['id', 'on-click', 'to', 'icon', 'transition', 'size', 'width', 'height'] },
  'fab-action': { kind: 'leaf', allowsText: false, required: ['label'], attrs: ['id', 'label', 'icon', 'on-click', 'to', 'transition'] },
  tabs: { kind: 'container', allowsText: false, childrenOnly: ['tab'], attrs: ['id', 'bind', 'size', 'width', 'on-change'] },
  tab: { kind: 'leaf', allowsText: true, required: ['value'], attrs: ['value', 'panel', 'icon'] },

  // Sheets, bars and conversational UI ----------------------------------------
  'bottom-sheet': {
    kind: 'container',
    allowsText: false,
    attrs: ['id', 'bind', 'open', 'title', 'width', 'padding', 'spacing', 'on-change'],
  },
  'bottom-nav': { kind: 'container', allowsText: false, childrenOnly: ['bottom-nav-item'], attrs: ['id', 'bind', 'width', 'on-change'] },
  'bottom-nav-item': {
    kind: 'leaf',
    allowsText: true,
    required: ['value', 'label'],
    attrs: ['id', 'value', 'label', 'icon', 'to', 'on-click', 'transition'],
  },
  toolbar: { kind: 'container', allowsText: true, attrs: ['id', 'title', 'width', 'padding', 'spacing'] },
  'chat-bubble': {
    kind: 'container',
    allowsText: true,
    attrs: ['id', 'bind', 'side', 'time', 'author', 'width'],
  },

  // Icons ---------------------------------------------------------------------
  icon: { kind: 'leaf', allowsText: false, required: ['name'], attrs: ['name', 'size', 'width', 'height'] },
});

/** Expected state type for components that support `bind`. */
export const BIND_TYPES = Object.freeze({
  text: 'string',
  badge: 'string',
  input: 'string',
  textarea: 'string',
  'radio-group': 'string',
  select: 'string',
  checkbox: 'boolean',
  switch: 'boolean',
  slider: 'number',
  progress: 'number',
  'list-item': 'string',
  tabs: 'string',
  'accordion-item': 'boolean',
  sidebar: 'boolean',
  'bottom-sheet': 'boolean',
  'bottom-nav': 'string',
  list: 'string',
  'chat-bubble': 'string',
});

/** Components whose value can be read/written via UI.get / UI.set. */
export const VALUE_BEARING = new Set([
  'text', 'badge', 'button', 'chip', 'input', 'textarea', 'checkbox', 'switch',
  'radio-group', 'select', 'slider', 'progress', 'list-item', 'tabs',
  'accordion-item', 'sidebar', 'bottom-sheet', 'bottom-nav', 'list',
  'chat-bubble',
]);

/** Components whose visibility is an expand/collapse state (UI.show / UI.hide). */
export const COLLAPSIBLE = new Set(['accordion-item', 'sidebar', 'bottom-sheet']);

/**
 * Identity of each row of a sortable <list>, in document order.
 * A row's own `value` attribute is its key; without one the trimmed label is.
 */
export function listOrderKeys(listNode) {
  return (listNode.children ?? [])
    .filter((child) => child.type === 'element' && child.tag === 'list-item')
    .map((item, index) => item.attrs.value ?? textContent(item) ?? `item-${index + 1}`);
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const HANDLER_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DIMENSION = /^\d+(\.\d+)?$/;
const NUMBER = /^-?\d+(\.\d+)?$/;
const POSITIVE_INTEGER = /^[1-9]\d*$/;
const BOOLEAN = /^(true|false)$/;
const DIMENSION_ATTRS = new Set(['width', 'height', 'padding', 'spacing', 'size']);
const NUMERIC_ATTRS = new Set(['min', 'max', 'value', 'step']);
const BOOLEAN_ATTRS = new Set(['checked', 'selected', 'indeterminate', 'open', 'sortable', 'disabled']);
const COLOR_ATTRS = new Set(['primary']);
const BACK_MODES = new Set(['auto', 'true', 'false']);
const BUTTON_VARIANTS = new Set(['filled', 'tonal', 'outlined', 'text', 'elevated']);
const PROGRESS_VARIANTS = new Set(['circular', 'linear']);
const BUTTON_SIZES = new Set(['xs', 's', 'm', 'l', 'xl']);
const TRANSITIONS = new Set(['smooth', 'fullscreen', 'instant']);
const CARET_MODES = new Set(['native', 'smooth']);
const BUBBLE_SIDES = new Set(['sent', 'received']);
const SCREEN_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

// Components that may only appear inside a specific parent.
const REQUIRED_PARENT = Object.freeze({
  'list-item': 'list',
  'accordion-item': 'accordion',
  tab: 'tabs',
  'fab-action': 'fab',
  radio: 'radio-group',
  'bottom-nav-item': 'bottom-nav',
  option: 'select',
});

const VALUE_LIST_PARENTS = Object.freeze({
  'bottom-nav': 'bottom-nav-item',
  tabs: 'tab',
  select: 'option',
  'radio-group': 'radio',
});

export function elementLabel(node) {
  let label = `<${node.tag}`;
  if (node.attrs && node.attrs.id) {
    label += ` id="${node.attrs.id}"`;
  } else if (node.attrs && node.attrs['on-click']) {
    label += ` on-click="${node.attrs['on-click']}"`;
  } else if (node.attrs && node.attrs['on-change']) {
    label += ` on-change="${node.attrs['on-change']}"`;
  }
  return `${label}>`;
}

/** Returns the concatenated direct text content of a node. */
export function textContent(node) {
  let text = '';
  for (const child of node.children ?? []) {
    if (child.type === 'text') text += child.value;
  }
  return text.trim();
}

/** Returns the concatenated text of a node and all of its descendants. */
export function subtreeText(node) {
  let text = '';
  const visit = (current) => {
    for (const child of current.children ?? []) {
      if (child.type === 'text') text += child.value;
      else if (child.type === 'element') visit(child);
    }
  };
  visit(node);
  return text.trim();
}

function attrError(code, message, node, attrName, base) {
  const loc = node.attrLocations?.[attrName] ?? node.location;
  return new MosaicError(code, message, {
    file: loc?.file ?? base?.file ?? null,
    line: loc?.line ?? null,
    column: loc?.column ?? null,
    element: elementLabel(node),
    attribute: attrName,
  });
}

function invalidAttr(node, attrName, message) {
  return attrError(ErrorCodes.UI_INVALID_ATTRIBUTE_VALUE, message, node, attrName);
}

/** Validates a single attribute name/value pair against the component schema. */
function validateAttributeValue(node, schema, name, value) {
  if (!schema.attrs.includes(name)) {
    throw attrError(
      ErrorCodes.UI_UNKNOWN_ATTRIBUTE,
      `Unknown attribute '${name}' on <${node.tag}>`,
      node,
      name,
    );
  }
  if (name === 'id' || name === 'bind') {
    if (!IDENTIFIER.test(value)) {
      throw invalidAttr(
        node,
        name,
        `Attribute '${name}' on <${node.tag}> must be an identifier (letters, digits, '_' or '-'), got "${value}"`,
      );
    }
  } else if (name === 'on-click' || name === 'on-change') {
    if (!HANDLER_NAME.test(value)) {
      throw invalidAttr(
        node,
        name,
        `Attribute '${name}' on <${node.tag}> must be a Wren method name, got "${value}"`,
      );
    }
  } else if (name === 'size' && node.tag === 'button') {
    if (!BUTTON_SIZES.has(value)) {
      throw invalidAttr(
        node,
        name,
        `Attribute 'size' on <button> must be "xs", "s", "m", "l" or "xl", got "${value}"`,
      );
    }
  } else if (DIMENSION_ATTRS.has(name)) {
    if (!DIMENSION.test(value)) {
      throw invalidAttr(
        node,
        name,
        `Attribute '${name}' on <${node.tag}> must be a non-negative number, got "${value}"`,
      );
    }
  } else if (NUMERIC_ATTRS.has(name) && (node.tag === 'slider' || node.tag === 'progress')) {
    if (!NUMBER.test(value)) {
      throw invalidAttr(
        node,
        name,
        `Attribute '${name}' on <${node.tag}> must be a number, got "${value}"`,
      );
    }
  } else if (name === 'columns' || name === 'rows') {
    if (!POSITIVE_INTEGER.test(value)) {
      throw invalidAttr(
        node,
        name,
        `Attribute '${name}' on <${node.tag}> must be a positive integer, got "${value}"`,
      );
    }
  } else if (BOOLEAN_ATTRS.has(name)) {
    if (!BOOLEAN.test(value)) {
      throw invalidAttr(
        node,
        name,
        `Attribute '${name}' on <${node.tag}> must be "true" or "false", got "${value}"`,
      );
    }
  } else if (COLOR_ATTRS.has(name)) {
    if (!HEX_COLOR.test(value)) {
      throw invalidAttr(
        node,
        name,
        `Attribute '${name}' on <${node.tag}> must be a hex colour (#RGB or #RRGGBB), got "${value}"`,
      );
    }
  } else if (name === 'back') {
    if (!BACK_MODES.has(value)) {
      throw invalidAttr(
        node,
        name,
        `Attribute 'back' on <${node.tag}> must be "auto", "true" or "false", got "${value}"`,
      );
    }
  } else if (name === 'variant' && node.tag === 'progress') {
    if (!PROGRESS_VARIANTS.has(value)) {
      throw invalidAttr(
        node,
        name,
        `Attribute 'variant' on <progress> must be "circular" or "linear", got "${value}"`,
      );
    }
  } else if (name === 'variant') {
    if (!BUTTON_VARIANTS.has(value)) {
      throw invalidAttr(
        node,
        name,
        `Attribute 'variant' on <${node.tag}> must be "filled", "tonal", "outlined", "text" or "elevated", got "${value}"`,
      );
    }
  } else if (name === 'transition') {
    if (!TRANSITIONS.has(value)) {
      throw invalidAttr(
        node,
        name,
        `Attribute 'transition' on <${node.tag}> must be "smooth", "fullscreen" or "instant", got "${value}"`,
      );
    }
  } else if (name === 'caret') {
    if (!CARET_MODES.has(value)) {
      throw invalidAttr(
        node,
        name,
        `Attribute 'caret' on <${node.tag}> must be "native" or "smooth", got "${value}"`,
      );
    }
  } else if (name === 'side') {
    if (!BUBBLE_SIDES.has(value)) {
      throw invalidAttr(
        node,
        name,
        `Attribute 'side' on <${node.tag}> must be "sent" or "received", got "${value}"`,
      );
    }
  } else if (name === 'name' && node.tag === 'icon') {
    if (!isIconName(value)) {
      throw invalidAttr(
        node,
        name,
        `Attribute 'name' on <icon> must be one of the ${ICON_NAMES.length} bundled 0f8 symbols, got "${value}"`,
      );
    }
  } else if (name === 'icon' || name === 'icon-end') {
    if (!isIconName(value)) {
      throw invalidAttr(
        node,
        name,
        `Attribute '${name}' on <${node.tag}> must name a bundled 0f8 symbol, got "${value}"`,
      );
    }
  } else if (name === 'to') {
    if (!SCREEN_NAME.test(value)) {
      throw invalidAttr(
        node,
        name,
        `Attribute 'to' on <${node.tag}> must be a screen name, got "${value}"`,
      );
    }
  } else if (name === 'toggle' || name === 'panel') {
    if (!IDENTIFIER.test(value)) {
      throw invalidAttr(
        node,
        name,
        `Attribute '${name}' on <${node.tag}> must be an element id, got "${value}"`,
      );
    }
  } else if (name === 'title' || name === 'label' || name === 'author'
    || (name === 'value' && node.tag === 'list-item')) {
    if (value.trim().length === 0) {
      throw invalidAttr(
        node,
        name,
        `Attribute '${name}' on <${node.tag}> must not be empty`,
      );
    }
  } else if (name === 'src' || name === 'screen') {
    if (value.trim().length === 0) {
      throw invalidAttr(
        node,
        name,
        `Attribute '${name}' on <${node.tag}> must not be empty`,
      );
    }
  }
}

function validateChildValueUniqueness(node, children = node.children ?? []) {
  const childTag = VALUE_LIST_PARENTS[node.tag];
  if (!childTag) return;
  const seen = new Map();
  for (const child of children) {
    if (child.type !== 'element' || child.tag !== childTag) continue;
    const value = child.attrs.value;
    if (value === undefined) continue;
    if (seen.has(value)) {
      throw invalidAttr(
        child,
        'value',
        `Duplicate value "${value}" in <${node.tag}>: already used at line ${seen.get(value)}`,
      );
    }
    seen.set(value, child.location?.line ?? 0);
  }
}

function validateCrossAttributes(node, children = node.children) {
  if (node.tag === 'slider') {
    const min = node.attrs.min !== undefined ? Number(node.attrs.min) : 0;
    const max = node.attrs.max !== undefined ? Number(node.attrs.max) : 100;
    if (min >= max) {
      throw invalidAttr(node, node.attrs.max !== undefined ? 'max' : 'min', `Attribute 'max' on <slider> must be greater than 'min' (${min})`);
    }
    if (node.attrs.step !== undefined && Number(node.attrs.step) <= 0) {
      throw invalidAttr(node, 'step', `Attribute 'step' on <slider> must be greater than 0`);
    }
  }
  if (node.tag === 'progress') {
    if (node.attrs.max !== undefined && Number(node.attrs.max) <= 0) {
      throw invalidAttr(node, 'max', `Attribute 'max' on <progress> must be greater than 0`);
    }
  }
  validateChildValueUniqueness(node, children);
}

function validateRequiredAttributes(node, schema) {
  for (const required of schema.required ?? []) {
    if (!Object.prototype.hasOwnProperty.call(node.attrs, required)) {
      throw attrError(
        ErrorCodes.UI_MISSING_ATTRIBUTE,
        `Component <${node.tag}> requires attribute '${required}'`,
        node,
        required,
      );
    }
  }
}

function orphanParentError(node, parentTag) {
  const requiredParent = REQUIRED_PARENT[node.tag];
  if (requiredParent !== undefined && parentTag !== requiredParent) {
    return new MosaicError(
      ErrorCodes.UI_INVALID_CHILD,
      `Component <${node.tag}> can only be used inside <${requiredParent}>`,
      {
        file: node.location?.file,
        line: node.location?.line ?? null,
        column: node.location?.column ?? null,
        element: elementLabel(node),
      },
    );
  }
  return null;
}

function createValidationContext(file) {
  return { file, seenIds: new Map(), counter: 0 };
}

/**
 * Validates one element node and its descendants. Shared by the document
 * validator and fragment validation.
 */
function visitNode(ctx, node, depth, parentNode, topParentTag, fragmentMode) {
  node.parent = parentNode ?? null;
  if (node.uid === undefined) node.uid = `e${++ctx.counter}`;
  const schema = COMPONENTS[node.tag];
  if (!schema) {
    throw new MosaicError(
      ErrorCodes.UI_UNKNOWN_COMPONENT,
      `Unknown component <${node.tag}>`,
      {
        file: node.location.file,
        line: node.location.line,
        column: node.location.column,
        element: elementLabel(node),
      },
    );
  }

  if (schema.rootOnly) {
    if (depth > 0 || fragmentMode) {
      throw new MosaicError(
        ErrorCodes.UI_INVALID_CHILD,
        `Component <${node.tag}> can only be used as the root element`,
        {
          file: node.location.file,
          line: node.location.line,
          column: node.location.column,
          element: elementLabel(node),
        },
      );
    }
  }

  const parentTag = parentNode ? parentNode.tag : topParentTag;
  const orphanError = orphanParentError(node, parentTag);
  if (orphanError) throw orphanError;

  for (const [name, value] of Object.entries(node.attrs)) {
    validateAttributeValue(node, schema, name, value);
  }
  validateCrossAttributes(node);
  validateRequiredAttributes(node, schema);

  // Children -----------------------------------------------------------------
  for (const child of node.children) {
    const childLoc = child.location ?? node.location;
    if (child.type === 'text') {
      if (!schema.allowsText) {
        const preview = child.value.length > 24 ? `${child.value.slice(0, 24)}…` : child.value;
        throw new MosaicError(
          ErrorCodes.UI_INVALID_CHILD,
          `Component <${node.tag}> cannot contain text directly: "${preview}"`,
          {
            file: childLoc.file,
            line: childLoc.line,
            column: childLoc.column,
            element: elementLabel(node),
          },
        );
      }
    } else if (child.type === 'element') {
      if (schema.kind === 'leaf') {
        throw new MosaicError(
          ErrorCodes.UI_INVALID_CHILD,
          `Component <${node.tag}> cannot contain child elements (<${child.tag}>)`,
          {
            file: childLoc.file,
            line: childLoc.line,
            column: childLoc.column,
            element: elementLabel(node),
          },
        );
      }
      if (schema.childrenOnly && !schema.childrenOnly.includes(child.tag)) {
        throw new MosaicError(
          ErrorCodes.UI_INVALID_CHILD,
          `Component <${node.tag}> only accepts ${schema.childrenOnly.map((t) => `<${t}>`).join(' / ')} children, found <${child.tag}>`,
          {
            file: childLoc.file,
            line: childLoc.line,
            column: childLoc.column,
            element: elementLabel(node),
          },
        );
      }
      visitNode(ctx, child, depth + 1, node, topParentTag, false);
    }
  }

  if (schema.childrenOnly) {
    const elementChildren = node.children.filter((c) => c.type === 'element');
    if (elementChildren.length === 0) {
      throw new MosaicError(
        ErrorCodes.UI_INVALID_CHILD,
        `Component <${node.tag}> requires at least one ${schema.childrenOnly.map((t) => `<${t}>`).join(' / ')} child`,
        {
          file: node.location.file,
          line: node.location.line,
          column: node.location.column,
          element: elementLabel(node),
        },
      );
    }
  }

  // Runtime fields -----------------------------------------------------------
  if (node.uid === undefined) node.uid = `e${++ctx.counter}`;
  node.id = node.attrs.id ?? null;
  node.bind = node.attrs.bind ?? null;
  node.handler = node.attrs['on-click'] ?? null;
  node.changeHandler = node.attrs['on-change'] ?? null;
  node.to = node.attrs.to ?? null;
  node.toggle = node.attrs.toggle ?? null;
  node.visible = !COLLAPSIBLE.has(node.tag) || node.attrs.open === 'true';
  node.transition = node.attrs.transition ?? null;
  node.selected = node.attrs.selected === 'true';
  node.disabled = node.attrs.disabled === 'true';
  node.value = '';
  node.kind = schema.kind;

  if (node.id !== null) {
    const existing = ctx.seenIds.get(node.id);
    if (existing) {
      const loc = node.attrLocations.id;
      const prevLoc = existing.attrLocations.id;
      throw new MosaicError(
        ErrorCodes.UI_DUPLICATE_ID,
        `Duplicate id '${node.id}': already used by <${existing.tag}> at line ${prevLoc.line}, column ${prevLoc.column}`,
        {
          file: loc.file,
          line: loc.line,
          column: loc.column,
          element: elementLabel(node),
          attribute: 'id',
        },
      );
    }
    ctx.seenIds.set(node.id, node);
  }
}

/**
 * Validates a parsed UI tree and annotates nodes with runtime-friendly fields:
 * uid, id, bind, handler, changeHandler, visible, value, kind, parent.
 *
 * @param {object} root parsed UI tree (root must be <window>)
 * @param {{file?: string}} [options]
 * @returns {object} the same root, annotated
 */
export function validateUiTree(root, { file = '<ui>' } = {}) {
  if (!root || root.type !== 'element') {
    throw new MosaicError(ErrorCodes.UI_INVALID_ROOT, 'UI tree must have an element as its root', { file });
  }
  if (root.tag !== 'window') {
    throw new MosaicError(
      ErrorCodes.UI_INVALID_ROOT,
      `Root component must be <window>, found <${root.tag}>`,
      {
        file: root.location?.file ?? file,
        line: root.location?.line ?? null,
        column: root.location?.column ?? null,
        element: elementLabel(root),
      },
    );
  }
  const ctx = createValidationContext(file);
  visitNode(ctx, root, 0, null, null, false);
  return root;
}

/**
 * Validates a single dynamically parsed element fragment with the document
 * rules. `parentTag` supplies the parent context for the top-level element;
 * `allowOrphans` lets DOM.create / DOM.createFromXml build a detached node
 * whose final parent is checked when it is inserted.
 */
export function validateUiFragment(root, { file = '<fragment>', parentTag = null, allowOrphans = false } = {}) {
  if (!root || root.type !== 'element') {
    throw new MosaicError(ErrorCodes.UI_PARSE_ERROR, 'UI fragment root must be an element', { file });
  }
  if (root.tag === 'window') {
    throw new MosaicError(
      ErrorCodes.UI_INVALID_CHILD,
      'Component <window> can only be used as the root element',
      {
        file: root.location?.file ?? file,
        line: root.location?.line ?? null,
        column: root.location?.column ?? null,
        element: elementLabel(root),
      },
    );
  }
  const ctx = createValidationContext(file);
  if (allowOrphans) {
    // Validate the detached node as if it already had a valid parent: the
    // orphan rule is checked again by validateInsertion on attach. Nested
    // children still follow the normal parent rules.
    visitNode(ctx, root, 0, null, REQUIRED_PARENT[root.tag] ?? null, true);
    if (root.tag === 'window') {
      // visitNode already rejected via fragmentMode + rootOnly.
    }
  } else {
    visitNode(ctx, root, 0, null, parentTag, true);
  }
  return root;
}

/**
 * Checks whether `childNode` may be added to `parentNode` (text or element).
 * Throws UI_INVALID_CHILD with the same messages as the document validator.
 */
export function validateInsertion(parentNode, childNode, { file = '<fragment>' } = {}) {
  const schema = COMPONENTS[parentNode.tag];
  if (!schema) {
    throw new MosaicError(ErrorCodes.UI_UNKNOWN_COMPONENT, `Unknown component <${parentNode.tag}>`, { file });
  }
  if (childNode.type === 'text') {
    if (!schema.allowsText) {
      const preview = childNode.value.length > 24 ? `${childNode.value.slice(0, 24)}…` : childNode.value;
      throw new MosaicError(
        ErrorCodes.UI_INVALID_CHILD,
        `Component <${parentNode.tag}> cannot contain text directly: "${preview}"`,
        {
          file: childNode.location?.file ?? file,
          line: childNode.location?.line ?? null,
          column: childNode.location?.column ?? null,
          element: elementLabel(parentNode),
        },
      );
    }
    return;
  }
  if (childNode.tag === 'window') {
    throw new MosaicError(
      ErrorCodes.UI_INVALID_CHILD,
      'Component <window> can only be used as the root element',
      { file, element: elementLabel(childNode) },
    );
  }
  if (schema.kind === 'leaf') {
    throw new MosaicError(
      ErrorCodes.UI_INVALID_CHILD,
      `Component <${parentNode.tag}> cannot contain child elements (<${childNode.tag}>)`,
      { file, element: elementLabel(parentNode) },
    );
  }
  if (schema.childrenOnly && !schema.childrenOnly.includes(childNode.tag)) {
    throw new MosaicError(
      ErrorCodes.UI_INVALID_CHILD,
      `Component <${parentNode.tag}> only accepts ${schema.childrenOnly.map((t) => `<${t}>`).join(' / ')} children, found <${childNode.tag}>`,
      { file, element: elementLabel(parentNode) },
    );
  }
  const orphanError = orphanParentError(childNode, parentNode.tag);
  if (orphanError) {
    orphanError.file = orphanError.file ?? file;
    throw orphanError;
  }
}

/**
 * Re-validates parent-level constraints after children were added/removed:
 * childrenOnly must still have at least one child and value-based widgets
 * (select / tabs / radio-group / bottom-nav) must not contain duplicate values.
 */
export function validateParentChildren(parentNode, children = parentNode.children, { file = '<fragment>' } = {}) {
  const schema = COMPONENTS[parentNode.tag];
  if (!schema) {
    throw new MosaicError(ErrorCodes.UI_UNKNOWN_COMPONENT, `Unknown component <${parentNode.tag}>`, { file });
  }
  if (schema.childrenOnly) {
    const elementChildren = children.filter((c) => c.type === 'element');
    if (elementChildren.length === 0) {
      throw new MosaicError(
        ErrorCodes.UI_INVALID_CHILD,
        `Component <${parentNode.tag}> requires at least one ${schema.childrenOnly.map((t) => `<${t}>`).join(' / ')} child`,
        {
          file: parentNode.location?.file ?? file,
          line: parentNode.location?.line ?? null,
          column: parentNode.location?.column ?? null,
          element: elementLabel(parentNode),
        },
      );
    }
  }
  validateChildValueUniqueness(parentNode, children);
}

/**
 * Validates a DOM.setAttr(id, key, value) change against the component's
 * attribute rules, cross-attribute rules and required attributes.
 */
export function validateAttrChange(node, name, value, { file = '<dom>' } = {}) {
  const schema = COMPONENTS[node.tag];
  if (!schema) {
    throw new MosaicError(ErrorCodes.UI_UNKNOWN_COMPONENT, `Unknown component <${node.tag}>`, { file });
  }
  validateAttributeValue(node, schema, name, value);
  const candidate = { ...node, attrs: { ...node.attrs, [name]: value }, attrLocations: node.attrLocations ?? {}, location: node.location ?? { file, line: null, column: null } };
  validateCrossAttributes(candidate, node.children ?? []);
  validateRequiredAttributes(candidate, schema);
}

/**
 * Validates a DOM.removeAttr(id, key) change. Removing an unknown attribute is
 * an error; removing a required attribute or breaking a cross-attribute rule
 * is rejected the same way as in a document.
 */
export function validateAttrRemoval(node, name, { file = '<dom>' } = {}) {
  const schema = COMPONENTS[node.tag];
  if (!schema) {
    throw new MosaicError(ErrorCodes.UI_UNKNOWN_COMPONENT, `Unknown component <${node.tag}>`, { file });
  }
  if (!schema.attrs.includes(name)) {
    throw attrError(
      ErrorCodes.UI_UNKNOWN_ATTRIBUTE,
      `Unknown attribute '${name}' on <${node.tag}>`,
      node,
      name,
    );
  }
  const attrs = { ...node.attrs };
  delete attrs[name];
  const candidate = { ...node, attrs, attrLocations: node.attrLocations ?? {}, location: node.location ?? { file, line: null, column: null } };
  validateCrossAttributes(candidate, node.children ?? []);
  validateRequiredAttributes(candidate, schema);
}

/** Depth-first visit of every element node. */
export function walkElements(node, visitor) {
  visitor(node);
  for (const child of node.children ?? []) {
    if (child.type === 'element') walkElements(child, visitor);
  }
}
