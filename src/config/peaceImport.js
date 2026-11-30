import { parseConfig } from './parser.js';
import { normalizeBalance } from '../dsp/balance.js';

// Peace stores sliders in sparse, numbered INI sections.
// Do not execute arbitrary Peace commands or infer undocumented filter types.
export function parsePeaceProfile(text) {
  const sections = new Map();
  let section;
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^[;#]/.test(line)) continue;
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      const name = header[1].toLowerCase();
      if (sections.has(name)) throw new Error(`Duplicate section: ${name}`);
      section = new Map(); sections.set(name, section); continue;
    }
    const i = line.indexOf('=');
    if (!section || i < 1) throw new Error('Invalid Peace INI line');
    section.set(line.slice(0,i).trim().toLowerCase(), line.slice(i+1).trim());
  }
  const get = (s,k) => sections.get(s)?.get(k);
  const num = (v, fallback) => {
    if (v === undefined && fallback !== undefined) return fallback;
    if (!/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(v ?? '')) throw new Error(`Invalid numeric value: ${v}`);
    const n = Number(v.replace(',', '.'));
    if (!Number.isFinite(n)) throw new Error('Invalid number');
    return n;
  };
  if (!sections.has('frequencies')) throw new Error('Missing Peace Frequencies section');
  const warnings = [];
  for (const name of sections.keys()) {
    if (!/^(frequencies|gains|qualities|filters|disabled)\d*$|^(general|speakers|configuration)$/.test(name)) {
      // Unknown filter types must not silently become peak filters.
      if (/filter|type|slope|bandwidth/i.test(name)) throw new Error(`Unsupported Peace filter section: ${name}`);
      warnings.push(`Ignored section: ${name}`);
    }
  }
  for (const key of sections.get('general')?.keys() || []) {
    if (!['description','configuration icon','preamp','stereo balance'].includes(key)) warnings.push(`Ignored setting: ${key}`);
  }
  const preamp = num(get('general','preamp'), 0);
  if (preamp < -30 || preamp > 15) warnings.push('Preamp outside Neon slider range');
  const commands = ['Device: all', `Preamp: ${preamp} dB`];
  for (const [name, values] of sections) {
    const match = /^frequencies(\d*)$/.exec(name);
    if (!match) continue;
    const suffix = match[1];
    const gains = sections.get(`gains${suffix}`);
    const types = sections.get(`filters${suffix}`);
    const disabled = sections.get(`disabled${suffix}`);
    // Numbered sections without any overrides are default speaker templates.
    if (suffix && !gains?.size && !types?.size && !disabled?.size) continue;
    const target = suffix ? get('speakers',`speakertargets${suffix}`) : 'all';
    const channel = target?.replace(/\bSUB\b/gi,'LFE');
    if (!channel || !/^(?:all|(?:L|R|C|LFE|RL|RR|SL|SR)(?:\s+(?:L|R|C|LFE|RL|RR|SL|SR))*)$/i.test(channel)) throw new Error('Unsupported Peace speaker target');
    commands.push(`Channel: ${channel}`);
    for (const [key, value] of values) {
      const band = /^frequency(\d+)$/.exec(key);
      if (!band) continue;
      const n = band[1];
      const frequency = num(value), gain = num(gains?.get(`gain${n}`),0), q = num(get(`qualities${suffix}`,`quality${n}`),1.41);
      if (frequency <= 0 || q <= 0) throw new Error('Invalid frequency or Q');
      const code = num(types?.get(`filter${n}`), 0);
      const off = num(disabled?.get(`disabled${n}`), 0) !== 0;
      const state = off ? 'OFF' : 'ON';
      const emit = (type, params = '') => commands.push(`Filter: ${state} ${type} Fc ${frequency} Hz${params ? ' ' + params : ''}`);
      const gainParam = `Gain ${gain} dB`;
      const qParam = `Q ${q}`;
      if (!Number.isInteger(code) || code < 0 || code > 17) throw new Error(`Unsupported Peace filter ID: ${code}`);
      // A zero-gain speaker-specific peak/shelf is a no-op, not a default pass filter.
      if (suffix && gain === 0 && [0,4,5,8,9,14,15,16,17].includes(code) && !off) continue;
      switch (code) {
        case 0: emit('PK', `${gainParam} ${qParam}`); break;
        case 1: case 2: case 3: case 6: case 7:
          emit({1:'LPQ',2:'HPQ',3:'BP',6:'NO',7:'AP'}[code], qParam); break;
        case 4: case 5: emit(code === 4 ? 'LS' : 'HS', gainParam); break;
        case 8: case 9: {
          // APO shelf slope S = dB/oct / 12. Convert the same RBJ alpha to Q.
          const A = Math.pow(10, gain / 40);
          const convertedQ = 1 / Math.sqrt((A + 1/A) * (12/q - 1) + 2);
          if (!Number.isFinite(convertedQ) || convertedQ <= 0) throw new Error(`Invalid shelf slope: ${q}`);
          emit(code === 8 ? 'LSC' : 'HSC', `${gainParam} Q ${convertedQ}`); break;
        }
        case 10: case 11: case 12: case 13: {
          const lr = code >= 12;
          const order = lr ? q / 2 : q;
          if (!Number.isInteger(order) || order < 2 || order > 32 || order % 2) throw new Error(`Unsupported crossover order: ${q}`);
          for (let repeat = 0; repeat < (lr ? 2 : 1); repeat++) {
            for (let k = 0; k < order / 2; k++) {
              const sectionQ = 1 / (2 * Math.sin((2*k+1)*Math.PI/(2*order)));
              emit(code % 2 === 0 ? 'LPQ' : 'HPQ', `Q ${sectionQ}`);
            }
          }
          break;
        }
        case 14: case 15:
          emit(code === 14 ? 'LSC' : 'HSC', `${gainParam} ${qParam}`); break;
        case 16: case 17:
          // No active reference command for corner-frequency shelves yet.
          if (gain !== 0) throw new Error(`Unsupported active corner-frequency shelf: ${code}`);
          warnings.push(`Skipped zero-gain corner-frequency shelf: ${n}`);
          break;
      }
    }
    for (const [entries, prefix] of [[gains,'gain'],[types,'filter'],[disabled,'disabled']]) {
      for (const key of entries?.keys() || []) if (!values.has(key.replace(new RegExp(`^${prefix}`),'frequency'))) throw new Error(`Band setting without frequency: ${key}`);
    }
  }
  const config = parseConfig(commands.join('\n'));
  const peaceBalance = num(get('general', 'stereo balance'), 0);
  if (Math.abs(peaceBalance) > 0.5) throw new Error('Peace stereo balance outside supported range');
  if (peaceBalance !== 0) {
    const gain = 1 - 2 * Math.abs(peaceBalance);
    const attenuation = gain === 0 ? Infinity : -20 * Math.log10(gain);
    config.balance = normalizeBalance(Math.sign(peaceBalance) * Math.min(12, attenuation));
    warnings.push('Peace stereo balance converted to Neon attenuation only; channel mixing is not imported');
    if (attenuation > 12) warnings.push('Peace stereo balance exceeds Neon range; limited to 12 dB');
  } else {
    config.balance = 0;
  }
  if (!config.filters.length) throw new Error('No Peace filters found');
  return { config, warnings };
}
