// Structured errors shared by the parser, validator, runtime and Wren bridge.
// Every error carries enough context to find the problem: code, file, line,
// column, element/attribute and an optional cause.

export const ErrorCodes = Object.freeze({
  MANIFEST_NOT_FOUND: 'MANIFEST_NOT_FOUND',
  MANIFEST_INVALID: 'MANIFEST_INVALID',
  LOCALE_NOT_FOUND: 'LOCALE_NOT_FOUND',
  LOCALE_INVALID: 'LOCALE_INVALID',
  UI_FILE_NOT_FOUND: 'UI_FILE_NOT_FOUND',
  WREN_FILE_NOT_FOUND: 'WREN_FILE_NOT_FOUND',
  IO_ERROR: 'IO_ERROR',

  UI_PARSE_ERROR: 'UI_PARSE_ERROR',
  UI_UNKNOWN_COMPONENT: 'UI_UNKNOWN_COMPONENT',
  UI_UNKNOWN_ATTRIBUTE: 'UI_UNKNOWN_ATTRIBUTE',
  UI_INVALID_ATTRIBUTE_VALUE: 'UI_INVALID_ATTRIBUTE_VALUE',
  UI_MISSING_ATTRIBUTE: 'UI_MISSING_ATTRIBUTE',
  UI_DUPLICATE_ID: 'UI_DUPLICATE_ID',
  UI_INVALID_ROOT: 'UI_INVALID_ROOT',
  UI_INVALID_CHILD: 'UI_INVALID_CHILD',

  WREN_LOAD_ERROR: 'WREN_LOAD_ERROR',
  WREN_COMPILE_ERROR: 'WREN_COMPILE_ERROR',
  WREN_RUNTIME_ERROR: 'WREN_RUNTIME_ERROR',
  WREN_APP_NOT_FOUND: 'WREN_APP_NOT_FOUND',
  WREN_APP_INSTANTIATION_ERROR: 'WREN_APP_INSTANTIATION_ERROR',
  UI_EVENT_HANDLER_NOT_FOUND: 'UI_EVENT_HANDLER_NOT_FOUND',
  UI_EVENT_DUPLICATE: 'UI_EVENT_DUPLICATE',

  UI_ELEMENT_NOT_FOUND: 'UI_ELEMENT_NOT_FOUND',
  UI_STATE_NOT_FOUND: 'UI_STATE_NOT_FOUND',
  UI_STATE_TYPE_MISMATCH: 'UI_STATE_TYPE_MISMATCH',
  UI_ELEMENT_NOT_VALUE_BEARING: 'UI_ELEMENT_NOT_VALUE_BEARING',
  UI_SCREEN_NOT_FOUND: 'UI_SCREEN_NOT_FOUND',
  UI_NAVIGATE_FAILED: 'UI_NAVIGATE_FAILED',
  UI_HISTORY_EMPTY: 'UI_HISTORY_EMPTY',
  UI_EMBED_CYCLE: 'UI_EMBED_CYCLE',
  UI_EMBED_DEPTH: 'UI_EMBED_DEPTH',
  UI_API_ERROR: 'UI_API_ERROR',
  HTTP_ERROR: 'HTTP_ERROR',

  RENDER_ERROR: 'RENDER_ERROR',
  RUNTIME_NOT_STARTED: 'RUNTIME_NOT_STARTED',
});

export class MosaicError extends Error {
  /**
   * @param {string} code one of ErrorCodes
   * @param {string} message human readable description of the cause
   * @param {object} [details]
   * @param {string|null} [details.file]
   * @param {number|null} [details.line]
   * @param {number|null} [details.column]
   * @param {string|null} [details.element] e.g. `<button id="plus">`
   * @param {string|null} [details.attribute]
   * @param {string|object|null} [details.cause]
   * @param {Array} [details.related] extra formatted lines (e.g. Wren stack trace)
   * @param {object|null} [details.uiError] structured UI API error raised inside Wren
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'MosaicError';
    this.code = code;
    this.file = details.file ?? null;
    this.line = Number.isInteger(details.line) ? details.line : null;
    this.column = Number.isInteger(details.column) ? details.column : null;
    this.element = details.element ?? null;
    this.attribute = details.attribute ?? null;
    this.cause = details.cause ?? null;
    this.related = Array.isArray(details.related) ? details.related : [];
    this.uiError = details.uiError ?? null;
    this.details = details.details ?? details;
  }

  /** `file:line:column` when known, otherwise the file name, otherwise ''. */
  location() {
    if (!this.file) return '';
    if (this.line != null && this.column != null) return `${this.file}:${this.line}:${this.column}`;
    if (this.line != null) return `${this.file}:${this.line}`;
    return this.file;
  }

  /** Single-line summary used in logs and error panels. */
  format() {
    const parts = [`${this.code}: ${this.message}`];
    const loc = this.location();
    if (loc) parts.push(`at ${loc}`);
    if (this.element) parts.push(`element ${this.element}`);
    if (this.attribute) parts.push(`attribute '${this.attribute}'`);
    if (this.cause && typeof this.cause === 'string') parts.push(`cause: ${this.cause}`);
    else if (this.cause) parts.push(`cause: ${this.cause.message ?? String(this.cause)}`);
    let text = parts.join(' | ');
    for (const line of this.related) text += `\n  ${line}`;
    return text;
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      file: this.file,
      line: this.line,
      column: this.column,
      element: this.element,
      attribute: this.attribute,
      cause: this.cause && typeof this.cause === 'object' ? this.cause.message ?? String(this.cause) : this.cause,
      related: this.related,
      uiError: this.uiError,
    };
  }
}

export function isMosaicError(value) {
  return value instanceof MosaicError;
}

export function asMosaicError(value, fallbackCode, message, details = {}) {
  if (value instanceof MosaicError) return value;
  return new MosaicError(fallbackCode, message ?? String(value), {
    ...details,
    cause: value && value.message ? value.message : String(value),
  });
}
