import { describe, it, expect } from 'vitest';
import { normalizeBalance, formatBalance, balanceLines } from '../src/dsp/balance.js';
import { parseConfig } from '../src/config/parser.js';
import { serializeConfig, createDefaultConfig } from '../src/config/serializer.js';

describe('output balance', () => {
  it('clamps and rounds signed dB values', () => {
    expect(normalizeBalance(20)).toBe(12);
    expect(normalizeBalance(-20)).toBe(-12);
    expect(normalizeBalance(2.3)).toBe(2.5);
    expect(normalizeBalance(NaN)).toBe(0);
    expect(formatBalance(-2.5)).toBe('2.5 dB L');
  });
  it('attenuates only the opposite channel and bypasses at center', () => {
    expect(balanceLines(0)).toEqual([]);
    expect(balanceLines(6)[1]).toBe('Copy: L=0.501187234*L');
    expect(balanceLines(-6)[1]).toBe('Copy: R=0.501187234*R');
  });
  it('round trips all slider values without changing other DSP', () => {
    const config = parseConfig('Preamp: -3 dB\nFilter: ON PK Fc 1000 Hz Gain 2 dB Q 1\nCopy: L=R R=L');
    for (let db = -12; db <= 12; db += 0.5) {
      const raw = serializeConfig({ ...config, balance: db });
      const restored = parseConfig(raw);
      expect(restored.balance).toBe(db);
      expect(restored.preamp).toBe(-3);
      expect(restored.filters).toHaveLength(1);
      expect(restored.copies).toHaveLength(2);
      if (db) expect(raw.lastIndexOf('# Neon Balance')).toBeGreaterThan(raw.indexOf('Copy: L=R R=L'));
    }
  });
  it('does not consume raw routing if the generated block is edited', () => {
    const parsed = parseConfig('# Neon Balance v1: 6.0\nCopy: R=0.25*R');
    expect(parsed.balance).toBe(0);
    expect(parsed.copies).toHaveLength(1);
    expect(parsed.comments).toHaveLength(1);
  });
  it('defaults old configurations to center', () => {
    expect(parseConfig('Preamp: -2 dB').balance).toBe(0);
    expect(createDefaultConfig().balance).toBe(0);
  });
});
