// journal.js — append-only event log + console logger.
// Every tick the agent sees and every decision it makes is recorded here as one
// JSON object per line, so we can A/B the strategies offline (see analyze.js).
import fs from 'fs';
import { cfg } from './config.js';

const ts = () => new Date().toISOString();

// Structured journal line. Never let logging throw inside the trading loop.
export function event(type, data = {}) {
  try {
    fs.appendFileSync(cfg.journalFile, JSON.stringify({ t: ts(), type, ...data }) + '\n');
  } catch { /* ignore */ }
}

// Human console logger with a HH:MM:SS prefix.
export const log = (...a) => console.log(`[${ts().slice(11, 19)}]`, ...a);
