/** Signed dB balance: negative favors L, positive favors R. */
export function normalizeBalance(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(Math.max(-12, Math.min(12, n)) * 2) / 2 || 0 : 0;
}

export function formatBalance(value) {
  const db = normalizeBalance(value);
  return db === 0 ? 'Center' : `${Math.abs(db).toFixed(1)} dB ${db < 0 ? 'L' : 'R'}`;
}

/** A single Copy command changes only the quieter channel, independent of Channel selection. */
export function balanceLines(value) {
  const db = normalizeBalance(value);
  if (!db) return [];
  const channel = db > 0 ? 'L' : 'R';
  const gain = (10 ** (-Math.abs(db) / 20)).toFixed(9);
  return [`# Neon Balance v1: ${db.toFixed(1)}`, `Copy: ${channel}=${gain}*${channel}`];
}

/** Recognize only intact generated blocks; arbitrary raw routing is not swallowed. */
export function readBalanceBlock(line, nextLine) {
  const match = /^# Neon Balance v1: (-?\d+(?:\.\d+)?)$/.exec(line.trim());
  if (!match) return null;
  const db = normalizeBalance(match[1]);
  const expected = balanceLines(db);
  return expected.length && expected[1] === nextLine?.trim() ? db : null;
}
