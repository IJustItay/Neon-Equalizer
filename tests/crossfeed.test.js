import { describe, it, expect } from 'vitest';
import { parseConfig } from '../src/config/parser.js';
import { serializeConfig, createDefaultConfig } from '../src/config/serializer.js';
import { serializeCrossfeed } from '../src/dsp/crossfeed.js';
describe('Jan Meier crossfeed', () => {
  it('keeps crossfeed out of ordinary EQ and routing and preserves order', () => {
    const config = parseConfig('Device: all\nPreamp: -6 dB\nFilter: ON PK Fc 1000 Hz Gain 3 dB Q 1\n');
    config.crossfeed = { enabled: true, frequency: 650, attenuation: 9.5 };
    const text = serializeConfig(config);
    expect(text.indexOf('Copy: L=LNORMAL+RLOW+RHIGH')).toBeLessThan(text.indexOf('Filter: ON PK'));
    const parsed = parseConfig(text);
    expect(parsed.crossfeed).toEqual(config.crossfeed);
    expect(parsed.filters).toHaveLength(1);
    expect(parsed.copies).toHaveLength(0);
    expect(parsed.delays).toHaveLength(0);
    expect(parsed.preamp).toBe(-6);
    expect(serializeConfig(parsed)).toBe(text);
  });
  it('remembers disabled settings without active commands', () => {
    const config = createDefaultConfig();
    config.crossfeed = { enabled: false, frequency: 800, attenuation: 12 };
    const text = serializeConfig(config);
    expect(text).not.toContain('Copy:');
    expect(parseConfig(text).crossfeed).toEqual(config.crossfeed);
  });
  it('updates all six shelves and four cross-channel gains', () => {
    const lines = serializeCrossfeed({ enabled: true, frequency: 800, attenuation: 12 });
    expect(lines.filter(s => s.includes('Fc 800 Hz'))).toHaveLength(6);
    expect(lines.filter(s => s === 'Preamp: -12 dB')).toHaveLength(4);
  });
});
