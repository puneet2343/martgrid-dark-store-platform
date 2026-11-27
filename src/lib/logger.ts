/**
 * Structured JSON logs, one line per entry. Vercel and most log pipelines index JSON fields,
 * so every entry carries `level`, `msg` and whatever context was attached (requestId, route...).
 */

type Level = "debug" | "info" | "warn" | "error";
type Fields = Record<string, unknown>;

const SILENT = process.env.LOG_LEVEL === "silent" || process.env.VITEST === "true";

function write(level: Level, msg: string, fields: Fields) {
  if (SILENT) return;
  const line = JSON.stringify({ ts: new Date().toISOString(), level, msg, ...fields });
  if (level === "error" || level === "warn") console.error(line);
  else console.log(line);
}

export interface Logger {
  debug(msg: string, fields?: Fields): void;
  info(msg: string, fields?: Fields): void;
  warn(msg: string, fields?: Fields): void;
  error(msg: string, fields?: Fields): void;
  child(fields: Fields): Logger;
}

export function createLogger(base: Fields = {}): Logger {
  return {
    debug: (msg, f = {}) => write("debug", msg, { ...base, ...f }),
    info: (msg, f = {}) => write("info", msg, { ...base, ...f }),
    warn: (msg, f = {}) => write("warn", msg, { ...base, ...f }),
    error: (msg, f = {}) => write("error", msg, { ...base, ...f }),
    child: (f) => createLogger({ ...base, ...f }),
  };
}

export const logger = createLogger({ service: "martgrid" });
