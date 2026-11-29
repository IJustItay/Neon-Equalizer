import { describe, it, expect } from 'vitest';
import { parseConfig } from '../src/config/parser.js';
import { serializeConfig, createDefaultConfig } from '../src/config/serializer.js';
import { serializeCrossfeed, normalizeCrossfeed, setCrossfeedMode, chuMix } from '../src/dsp/crossfeed.js';
describe('Jan Meier crossfeed', () => {
  it('keeps crossfeed out of ordinary EQ and routing and preserves order', () => {
    const config = parseConfig('Device: all\nPreamp: -6 dB\nFilter: ON PK Fc 1000 Hz Gain 3 dB Q 1\n');
    config.crossfeed = { enabled: true, frequency: 650, attenuation: 9.5 };
    const text = serializeConfig(config);
    expect(text.indexOf('Copy: L=LNORMAL+RLOW+RHIGH')).toBeLessThan(text.indexOf('Filter: ON PK'));
    const parsed = parseConfig(text);
    expect(parsed.crossfeed).toEqual(normalizeCrossfeed(config.crossfeed));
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
    expect(parseConfig(text).crossfeed).toEqual(normalizeCrossfeed(config.crossfeed));
  });
  it('updates all six shelves and four cross-channel gains', () => {
    const lines = serializeCrossfeed({ enabled: true, frequency: 800, attenuation: 12 });
    expect(lines.filter(s => s.includes('Fc 800 Hz'))).toHaveLength(6);
    expect(lines.filter(s => s === 'Preamp: -12 dB')).toHaveLength(4);
  });
});

describe('Crossfeed v2', () => {
  it('migrates a v1 config', () => {
    const parsed = parseConfig('# Neon Crossfeed v1: on 800 12\n# End Neon Crossfeed');
    expect(parsed.crossfeed).toEqual(normalizeCrossfeed({ enabled: true, frequency: 800, attenuation: 12 }));
  });
  it('switches exclusively and remembers both parameter sets', () => {
    let cf = normalizeCrossfeed({ mode: 'meier', frequency: 850, attenuation: 0, chuFrequency: 950, chuAttenuation: 8 });
    cf = setCrossfeedMode(cf, 'chu', true);
    expect(setCrossfeedMode(cf, 'meier', false)).toEqual(cf);
    expect(setCrossfeedMode(cf, 'chu', false).mode).toBe('off');
    expect(setCrossfeedMode(cf, 'meier', true).frequency).toBe(850);
    const config = createDefaultConfig(); config.crossfeed = cf;
    const text = serializeConfig(config);
    expect(text).toContain('Filter: ON LP Fc 950 Hz');
    expect(text).toContain('Filter: ON HP Fc 950 Hz');
    expect(text).not.toContain('RNORMAL');
    expect(parseConfig(text).crossfeed).toEqual(cf);
    expect(serializeConfig(parseConfig(text))).toBe(text);
  });
  it('uses the reference Chu weights and valid pass filters', () => {
    expect(chuMix(6)).toEqual({ direct: 0.5, cross: 0.25 });
    const lines = serializeCrossfeed({ mode: 'chu' });
    expect(lines).toContain('Copy: L=0.5*L+0.25*R2+0.25*R3 R=0.5*R+0.25*L2+0.25*L3');
    expect(chuMix(0).cross).toBeGreaterThan(0.25);
    expect(chuMix(30).cross).toBeLessThan(0.25);
  });
});
