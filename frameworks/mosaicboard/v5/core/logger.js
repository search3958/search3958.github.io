// Small leveled logger. No dependencies; the sink defaults to console.

export const LogLevels = Object.freeze({ debug: 0, info: 1, warn: 2, error: 3 });

export function isLogLevel(value) {
  return Object.prototype.hasOwnProperty.call(LogLevels, value);
}

export class Logger {
  /**
   * @param {object} [options]
   * @param {'debug'|'info'|'warn'|'error'} [options.level]
   * @param {(entry: {level: string, scope: string, message: string, meta: any}) => void} [options.sink]
   * @param {string} [options.scope]
   */
  constructor({ level = 'info', sink = null, scope = 'mosaicboard' } = {}) {
    if (!isLogLevel(level)) throw new Error(`Unknown log level: ${level}`);
    this.level = level;
    this.sink = sink ?? defaultSink;
    this.scope = scope;
  }

  setLevel(level) {
    if (!isLogLevel(level)) throw new Error(`Unknown log level: ${level}`);
    this.level = level;
  }

  child(scope) {
    const logger = new Logger({ level: this.level, sink: this.sink, scope: `${this.scope}:${scope}` });
    logger._parent = this;
    return logger;
  }

  _log(level, message, meta) {
    if (LogLevels[level] < LogLevels[this.level]) return;
    this.sink({ level, scope: this.scope, message: String(message), meta });
  }

  debug(message, meta) { this._log('debug', message, meta); }
  info(message, meta) { this._log('info', message, meta); }
  warn(message, meta) { this._log('warn', message, meta); }
  error(message, meta) { this._log('error', message, meta); }
}

function defaultSink({ level, scope, message, meta }) {
  const line = `[${level}] ${scope}: ${message}`;
  if (level === 'error') console.error(line, meta ?? '');
  else if (level === 'warn') console.warn(line, meta ?? '');
  else console.log(line, meta ?? '');
}
