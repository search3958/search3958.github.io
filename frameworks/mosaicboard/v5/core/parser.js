// Hand-written parser for the mosaicboard UI markup language.
//
// Grammar (informal):
//   document  := comment* element comment*
//   element   := '<' name attribute* ('/>' | '>' content* '</' name '>')
//   attribute := name '=' ('"' value '"' | "'" value "'")
//   content   := element | comment | text
//
// The parser produces a plain UI tree (AST). Renderers never read .ui files.

import { MosaicError, ErrorCodes } from './errors.js';

const NAME_START = /[A-Za-z]/;
const NAME_CHAR = /[A-Za-z0-9_-]/;
const WHITESPACE = new Set([' ', '\t', '\n', '\r']);

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);/g, (match, body) => {
    if (body[0] === '#') {
      const codePoint = body[1] === 'x' || body[1] === 'X'
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      if (Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff) {
        try { return String.fromCodePoint(codePoint); } catch { return match; }
      }
      return match;
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, body) ? NAMED_ENTITIES[body] : match;
  });
}

class UiParser {
  constructor(source, file) {
    // Normalize line endings so line/column numbers match what editors show.
    this.src = source.replace(/\r\n?/g, '\n');
    this.file = file;
    this.index = 0;
    this.line = 1;
    this.column = 1;
  }

  eof() {
    return this.index >= this.src.length;
  }

  peek(offset = 0) {
    return this.src[this.index + offset];
  }

  startsWith(text) {
    return this.src.startsWith(text, this.index);
  }

  loc() {
    return { file: this.file, line: this.line, column: this.column };
  }

  advance() {
    const ch = this.src[this.index];
    this.index += 1;
    if (ch === '\n') {
      this.line += 1;
      this.column = 1;
    } else {
      this.column += 1;
    }
    return ch;
  }

  error(message, loc = this.loc(), details = {}) {
    throw new MosaicError(ErrorCodes.UI_PARSE_ERROR, message, {
      file: loc.file,
      line: loc.line,
      column: loc.column,
      ...details,
    });
  }

  skipWhitespace() {
    while (!this.eof() && WHITESPACE.has(this.peek())) this.advance();
  }

  skipComment() {
    const start = this.loc();
    // Caller checked for "<!--".
    for (let i = 0; i < 4; i += 1) this.advance();
    while (!this.eof() && !this.startsWith('-->')) this.advance();
    if (this.eof()) this.error('Unterminated comment: expected "-->"', start);
    this.advance();
    this.advance();
    this.advance();
  }

  skipWhitespaceAndComments() {
    for (;;) {
      this.skipWhitespace();
      if (this.startsWith('<!--')) this.skipComment();
      else return;
    }
  }

  readName(kind, context) {
    if (this.eof() || !NAME_START.test(this.peek())) return null;
    let name = '';
    name += this.advance();
    while (!this.eof() && NAME_CHAR.test(this.peek())) name += this.advance();
    return name;
  }

  parseDocument() {
    this.skipWhitespaceAndComments();
    if (this.eof()) {
      this.error('UI document is empty: expected a <window> root element');
    }
    if (this.peek() === '<' && this.peek(1) === '/') {
      this.error('Unexpected closing tag before any element was opened');
    }
    const root = this.parseElement();
    this.skipWhitespaceAndComments();
    if (!this.eof()) {
      const loc = this.loc();
      if (this.peek() === '<' && this.peek(1) !== '!') {
        this.error(`Multiple root elements are not allowed: unexpected content after <${root.tag}>`, loc, {
          element: `<${root.tag}>`,
        });
      }
      this.error(`Unexpected content after root element <${root.tag}>`, loc, {
        element: `<${root.tag}>`,
      });
    }
    return root;
  }

  parseFragment() {
    const nodes = [];
    for (;;) {
      this.skipWhitespaceAndComments();
      if (this.eof()) break;
      if (this.peek() === '<') {
        if (this.peek(1) === '/') {
          this.error('Unexpected closing tag in UI fragment');
        }
        nodes.push(this.parseElement());
      } else {
        const textLoc = this.loc();
        let raw = '';
        while (!this.eof() && this.peek() !== '<') raw += this.advance();
        const value = decodeEntities(raw).trim();
        if (value.length > 0) nodes.push({ type: 'text', value, location: textLoc });
      }
    }
    return nodes;
  }

  parseElement() {
    const startLoc = this.loc();
    // Caller ensures peek() === '<' and it is not a closing tag or comment.
    this.advance(); // '<'

    const nameLoc = this.loc();
    const tag = this.readName('tag');
    if (tag === null) {
      const found = this.eof() ? 'end of file' : `'${this.peek()}'`;
      this.error(`Expected a component name after '<', found ${found}`, nameLoc);
    }

    const attrs = {};
    const attrLocations = {};
    let selfClosing = false;

    for (;;) {
      this.skipWhitespace();
      if (this.eof()) {
        this.error(`Unexpected end of file inside start tag <${tag}>`, startLoc, { element: `<${tag}>` });
      }
      if (this.peek() === '/') {
        this.advance();
        if (this.peek() !== '>') {
          this.error(`Expected '>' after '/' in self-closing tag <${tag}>`, this.loc(), { element: `<${tag}>` });
        }
        this.advance();
        selfClosing = true;
        break;
      }
      if (this.peek() === '>') {
        this.advance();
        break;
      }

      const attrLoc = this.loc();
      const attrName = this.readName('attribute', tag);
      if (attrName === null) {
        this.error(`Unexpected character '${this.peek()}' in start tag <${tag}>`, attrLoc, { element: `<${tag}>` });
      }
      this.skipWhitespace();
      if (this.peek() !== '=') {
        this.error(`Attribute '${attrName}' on <${tag}> is missing '=' and a value`, attrLoc, {
          element: `<${tag}>`,
          attribute: attrName,
        });
      }
      this.advance(); // '='
      this.skipWhitespace();
      const quote = this.peek();
      if (quote !== '"' && quote !== "'") {
        this.error(`Attribute '${attrName}' on <${tag}> must have a quoted value`, this.loc(), {
          element: `<${tag}>`,
          attribute: attrName,
        });
      }
      const valueLoc = this.loc();
      this.advance(); // opening quote
      let rawValue = '';
      while (!this.eof() && this.peek() !== quote) rawValue += this.advance();
      if (this.eof()) {
        this.error(`Unterminated value for attribute '${attrName}' on <${tag}>`, valueLoc, {
          element: `<${tag}>`,
          attribute: attrName,
        });
      }
      this.advance(); // closing quote

      if (Object.prototype.hasOwnProperty.call(attrs, attrName)) {
        this.error(`Duplicate attribute '${attrName}' on <${tag}>`, attrLoc, {
          element: `<${tag}>`,
          attribute: attrName,
        });
      }
      attrs[attrName] = decodeEntities(rawValue);
      attrLocations[attrName] = attrLoc;
    }

    const node = {
      type: 'element',
      tag,
      attrs,
      attrLocations,
      children: [],
      location: startLoc,
    };
    if (selfClosing) return node;

    for (;;) {
      if (this.eof()) {
        this.error(`Unclosed tag <${tag}>: expected </${tag}> before end of file`, startLoc, {
          element: `<${tag}>`,
        });
      }
      if (this.peek() !== '<') {
        const textLoc = this.loc();
        let raw = '';
        while (!this.eof() && this.peek() !== '<') raw += this.advance();
        const value = decodeEntities(raw).trim();
        if (value.length > 0) {
          node.children.push({ type: 'text', value, location: textLoc });
        }
        continue;
      }
      if (this.startsWith('<!--')) {
        this.skipComment();
        continue;
      }
      if (this.peek(1) === '/') {
        const closeLoc = this.loc();
        this.advance(); // '<'
        this.advance(); // '/'
        const closeNameLoc = this.loc();
        const closeName = this.readName('tag');
        if (closeName === null) {
          this.error(`Expected a component name in closing tag </${tag}>`, closeNameLoc, { element: `<${tag}>` });
        }
        this.skipWhitespace();
        if (this.peek() !== '>') {
          this.error(`Expected '>' in closing tag </${closeName}>`, this.loc(), { element: `<${closeName}>` });
        }
        this.advance();
        if (closeName !== tag) {
          this.error(
            `Mismatched closing tag </${closeName}>: expected </${tag}> (opened at line ${startLoc.line}, column ${startLoc.column})`,
            closeLoc,
            { element: `</${closeName}>` },
          );
        }
        return node;
      }
      node.children.push(this.parseElement());
    }
  }
}

/**
 * Parses a .ui document into a UI tree.
 * @param {string} source
 * @param {{file?: string}} [options]
 */
export function parseUi(source, { file = '<ui>' } = {}) {
  if (typeof source !== 'string') {
    throw new MosaicError(ErrorCodes.UI_PARSE_ERROR, 'UI source must be a string', { file });
  }
  return new UiParser(source, file).parseDocument();
}

/**
 * Parses an XML fragment (zero or more sibling elements / text nodes). Used
 * by the DOM API (DOM.createFromXml / append / setContent / replace).
 * Returns an array of raw nodes; validation happens in validator.js.
 * @param {string} source
 * @param {{file?: string}} [options]
 */
export function parseUiFragment(source, { file = '<fragment>' } = {}) {
  if (typeof source !== 'string') {
    throw new MosaicError(ErrorCodes.UI_PARSE_ERROR, 'UI fragment source must be a string', { file });
  }
  return new UiParser(source, file).parseFragment();
}
