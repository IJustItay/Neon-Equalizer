import { describe, it, expect } from 'vitest';
import { parsePeaceProfile } from '../src/config/peaceImport.js';
import { parseConfig } from '../src/config/parser.js';
import { serializeConfig } from '../src/config/serializer.js';

const sample = `[Frequencies]
Frequency1=100
Frequency2=2000
[Gains]
Gain2=-3.5
[Qualities]
Quality1=1.41
Quality2=2
[Frequencies1]
Frequency1=1000
[Qualities1]
Quality1=1.41
[Speakers]
SpeakerTargets1=L
[General]
PreAmp=0.7
Stereo Balance=-0.25`;

describe('Peace peak filter profile import', () => {
  it('preserves sparse gain, Q and preamp; ignores inactive speaker templates', () => {
    const { config, warnings } = parsePeaceProfile('\uFEFF' + sample);
    expect(config.preamp).toBe(0.7);
    expect(config.filters.map(f => [f.frequency,f.gain,f.q,f.channel])).toEqual([[100,0,1.41,'all'],[2000,-3.5,2,'all']]);
    expect(warnings).toContain('Ignored setting: stereo balance');
    const round = parseConfig(serializeConfig(config));
    expect(round.filters.map(f => [f.frequency,f.gain,f.q,f.channel])).toEqual(config.filters.map(f => [f.frequency,f.gain,f.q,f.channel]));
  });
  it('imports explicit channel gains', () => {
    const { config } = parsePeaceProfile(sample + '\n[Gains1]\nGain1=2');
    expect(config.filters.at(-1)).toMatchObject({ channel:'L', frequency:1000, gain:2 });
  });
  it('rejects unknown filter types and invalid numbers', () => {
    expect(() => parsePeaceProfile(sample + '\n[Filters]\nFilter1=99')).toThrow();
    expect(() => parsePeaceProfile(sample.replace('100\n','oops\n'))).toThrow();
  });
});

// Slope conversion and crossover expansion are tested with synthetic data.
it('imports typed filters, disabled filters and crossover sections', () => {
  const {config} = parsePeaceProfile(`[Frequencies]\nFrequency1=100\nFrequency2=8000\nFrequency3=2000\n[Gains]\nGain1=2\nGain3=-0.4\n[Qualities]\nQuality1=1.41\nQuality2=2\nQuality3=1.41\n[Filters]\nFilter1=14\nFilter2=10\nFilter3=8\n[Disabled]\nDisabled1=1`);
  expect(config.filters[0]).toMatchObject({type:'LSC', enabled:false, q:1.41});
  expect(config.filters[1]).toMatchObject({type:'LPQ'});
  expect(config.filters[1].q).toBeCloseTo(Math.SQRT1_2, 9);
  expect(config.filters[2].type).toBe('LSC');
  expect(parseConfig(serializeConfig(config)).filters[2].q).toBeCloseTo(config.filters[2].q, 8);
});
