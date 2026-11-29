// Jan Meier-style crossfeed, based on the supplied Peace APO configuration.
export const DEFAULT_CROSSFEED = Object.freeze({ enabled: false, frequency: 650, attenuation: 9.5, mode: "off", chuFrequency: 700, chuAttenuation: 6 });
const clamp = (v, fallback, min, max) => Number.isFinite(Number(v)) && v != null ? Math.min(max, Math.max(min, Number(v))) : fallback;
export function normalizeCrossfeed(value = {}) {
  const mode = ["off", "meier", "chu"].includes(value?.mode) ? value.mode : value?.enabled === true ? "meier" : "off";
  return { enabled: mode !== "off", mode,
    frequency: Math.round(clamp(value?.frequency, 650, 300, 1500)),
    attenuation: Math.round(clamp(value?.attenuation, 9.5, 0, 30) * 10) / 10,
    chuFrequency: Math.round(clamp(value?.chuFrequency, 700, 300, 1500)),
    chuAttenuation: Math.round(clamp(value?.chuAttenuation, 6, 0, 30) * 10) / 10 };
}
export const CROSSFEED_START = /^# Neon Crossfeed v1: (on|off) (\d+) ([\d.]+)$/;
export const CROSSFEED_V2_START = /^# Neon Crossfeed v2: (off|meier|chu) (\d+) ([\d.]+) (\d+) ([\d.]+)$/;
export function setCrossfeedMode(value, mode, checked) {
  const cf = normalizeCrossfeed(value);
  if (!['meier', 'chu'].includes(mode)) return cf;
  return normalizeCrossfeed({ ...cf, mode: checked ? mode : cf.mode === mode ? 'off' : cf.mode });
}
export function chuMix(attenuation) {
  // 6 dB is the reference setting: direct 0.5, each cross band 0.25.
  // Preserve the sum of coefficients while varying relative feed strength.
  const ratio = 10 ** ((6 - attenuation) / 20);
  const direct = 1 / (1 + ratio);
  return { direct, cross: (1 - direct) / 2 };
}
export const CROSSFEED_END = '# End Neon Crossfeed';
export function serializeCrossfeed(value) {
  const { mode, frequency, attenuation, chuFrequency, chuAttenuation } = normalizeCrossfeed(value);
  const lines = [`# Neon Crossfeed v2: ${mode} ${frequency} ${attenuation} ${chuFrequency} ${chuAttenuation}`];
  if (mode === 'chu') {
    const { direct, cross } = chuMix(chuAttenuation);
    const d = Number(direct.toFixed(8)), c = Number(cross.toFixed(8));
    lines.push('Channel: all', 'Copy: L2=L R2=R', 'Channel: L2 R2',
      `Filter: ON LP Fc ${chuFrequency} Hz`, 'Delay: 0.35 ms',
      'Copy: L3=L R3=R', 'Channel: L3 R3',
      `Filter: ON HP Fc ${chuFrequency} Hz`, 'Delay: 0.2 ms',
      `Copy: L=${d}*L+${c}*R2+${c}*R3 R=${d}*R+${c}*L2+${c}*L3`,
      'Channel: L R', `Filter: ON HS 12 dB Fc ${chuFrequency} Hz Gain 2 dB`, 'Channel: all');
  } else if (mode === 'meier') {
    lines.push('Channel: all');
    for (const ch of ['R', 'L']) {
      for (const band of ['LOW', 'HIGH', 'NORMAL']) lines.push(`Copy: ${ch}${band}=${ch}`);
      for (const [band, delay, gain] of [['LOW', 0.32, -30], ['HIGH', 0.16, 2]]) {
        lines.push(`Channel: ${ch}${band}`, `Delay: ${delay} ms`, `Preamp: -${attenuation} dB`, `Filter 1: ON HS Fc ${frequency} Hz Gain ${gain} dB`);
      }
      lines.push(`Channel: ${ch}NORMAL`, `Filter 1: ON LS Fc ${frequency} Hz Gain -3 dB`);
    }
    lines.push('Copy: L=LNORMAL+RLOW+RHIGH', 'Copy: R=RNORMAL+LLOW+LHIGH', 'Channel: all');
  }
  lines.push(CROSSFEED_END);
  return lines;
}
