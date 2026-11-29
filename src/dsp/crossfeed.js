// Jan Meier-style crossfeed, based on the supplied Peace APO configuration.
export const DEFAULT_CROSSFEED = Object.freeze({ enabled: false, frequency: 650, attenuation: 9.5 });
const clamp = (v, fallback, min, max) => Number.isFinite(Number(v)) && v != null ? Math.min(max, Math.max(min, Number(v))) : fallback;
export function normalizeCrossfeed(value = {}) {
  return { enabled: value?.enabled === true,
    frequency: Math.round(clamp(value?.frequency, 650, 300, 1500)),
    attenuation: Math.round(clamp(value?.attenuation, 9.5, 6, 30) * 10) / 10 };
}
export const CROSSFEED_START = /^# Neon Crossfeed v1: (on|off) (\d+) ([\d.]+)$/;
export const CROSSFEED_END = '# End Neon Crossfeed';
export function serializeCrossfeed(value) {
  const { enabled, frequency, attenuation } = normalizeCrossfeed(value);
  const lines = [`# Neon Crossfeed v1: ${enabled ? 'on' : 'off'} ${frequency} ${attenuation}`];
  if (enabled) {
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
