/**
 * Neon Equalizer - Main Application v2
 * Redesigned UI: 5-tab top navigation, fixed AutoEQ, Squiglink integration
 */

import { parseConfig, generateFilterColors } from './config/parser.js';
import { serializeConfig, createDefaultConfig } from './config/serializer.js';
import { FrequencyGraph } from './components/frequencyGraph.js';
import { ParametricEQ } from './components/parametricEQ.js';
import { GraphicEQ } from './components/graphicEQ.js';
import appPackage from '../package.json';
import * as SquigDB from './components/squiglinkDB.js';
import { AudioPlayer } from './components/audioPlayer.js';
import { devicePeq } from './components/devicePeq/index.js';
import { runAutoEQ } from './components/autoEQEngine.js';
import { runAutoEQAsync } from './workers/autoeqClient.js';
import {
  TARGET_ADJUSTMENT_DEFAULTS,
  applyTargetAdjustments,
  formatTargetAdjustmentLabel,
  isTargetAdjusted,
  normalizeTargetAdjustments,
} from './components/targetAdjustments.js';
import * as TargetLoader from './components/targetLoader.js';
import { appBus, history, createRefresher, REFRESH } from './state/store.js';
import * as Profiles from './state/profiles.js';

// ─── App State ───────────────────────────────────────────────
let appState = {
  config: createDefaultConfig(),
  configPath: null,
  apoPath: null,
  dirty: false
};

// ─── Components ──────────────────────────────────────────────
let freqGraph, parametricEQ, graphicEQ, audioPlayer;
let graphSpectrumEnabled = false;
let isApplyingConfig = false;
let currentEQMode = 'parametric';
let lastTraceCaptureContext = null;
let selectedSquigSourceId = '';
let selectedSquigSource = null;
const AUTO_APPLY_DELAY_MS = 650;
const AUTO_SNAPSHOT_DELAY_MS = 8000; // save auto-snapshot 8 s after last change
const AUTO_SNAPSHOT_MAX = 5;         // keep at most this many auto-snapshots per mode
let autoSnapshotTimer = null;
let autoApplyTimer = null;
let autoApplyInFlight = false;
let autoApplyPending = false;
let latestUpdateRelease = null;
let currentUpdaterState = null;
let apoAudioDevices = [];
// Auto-save, device-auto-switch and device presets now live in the settings
// registry / profile store (src/state/profiles.js) — see SETTINGS_REGISTRY.
const THEME_KEY = 'neon-equalizer:theme';
const HELP_MODE_KEY = 'neon-equalizer:help-mode';
const APP_VERSION = appPackage.version || '0.0.0';
const GITHUB_REPO_URL = 'https://github.com/IJustItay/Neon-Equalizer';
const GITHUB_RELEASES_API = 'https://api.github.com/repos/IJustItay/Neon-Equalizer/releases/latest';
const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const EQ_SNAPSHOT_KEY = 'neon-equalizer:eq-snapshots:v1';
const EQ_AB_KEY = 'neon-equalizer:eq-ab:v1';
const REVIEWER_NORMALIZATION_KEY = 'neon-equalizer:reviewer-normalization:v1';
const EQ_SNAPSHOT_LIMIT = 24;
// Every EQ mode gets the same snapshot / A-B / history treatment.
const EQ_MODES = ['parametric', 'graphic', 'peq'];
let graphNormalizeScope = null;
let graphNormalizeSync = null;
// ─── Target Customizer State ──────────────────────────────────
let tcState = { ...TARGET_ADJUSTMENT_DEFAULTS };
let tcBaseTargetData = null; // original target before customizer tweaks

function publishSquigSourceSelection(source, reason = 'browser') {
  selectedSquigSource = source || null;
  selectedSquigSourceId = source?.id || '';
  window.dispatchEvent(new CustomEvent('squig-source-selected', {
    detail: { sourceId: selectedSquigSourceId, source: selectedSquigSource, reason }
  }));
  if (source?.id) applyReviewerNormalization(source).catch(() => {});
  syncGraphFeatureControls();
}

// Theme and plain-language control help
const CONTROL_HELP = {
  'btn-theme-toggle': 'Switch between the neon dark theme and the brighter light theme.',
  'btn-help-mode': 'Turn help mode on or off. When it is on, click any control to learn what it does.',
  'btn-zoom-out': 'Make all app text and elements smaller (Ctrl+−).',
  'btn-zoom-in': 'Make all app text and elements larger (Ctrl++).',
  'btn-minimize': 'Hide Neon Equalizer in the taskbar without closing it.',
  'btn-maximize': 'Maximize the window or restore it to the previous size.',
  'btn-close': 'Close the Neon Equalizer window.',
  'config-path-btn': 'Choose the Equalizer APO config folder. This is where Neon Equalizer reads and writes config.txt.',
  'preamp-slider': 'Lower or raise the whole EQ level before filters. Lower it if the clipping dot warns you.',
  'clip-dot': 'Shows clipping risk. If it lights up, lower preamp or enable Auto.',
  'auto-preamp-enabled': 'Automatically lowers preamp enough to prevent clipping from boosted filters.',
  'device-select': 'Choose which Windows audio device or saved device preset the current EQ should target in Equalizer APO.',
  'btn-device-refresh': 'Reload the Windows playback device list.',
  'btn-device-save-preset': 'Save the current EQ as the preset for the selected device.',
  'device-auto-switch-enabled': 'Automatically load a saved preset when the active device changes.',
  'btn-undo': 'Undo the last EQ edit.',
  'btn-redo': 'Redo the last undone EQ edit.',
  'btn-import': 'Import an Equalizer APO config file into the app.',
  'btn-export': 'Export the current EQ config to a file.',
  'auto-save-apo-enabled': 'Save changes to Equalizer APO automatically after edits. Turn it off if you prefer manual Save to APO.',
  'btn-save': 'Write the current setup into Equalizer APO so it affects your sound.',
  'graph-show-combined': 'Show the total EQ response as one combined curve.',
  'graph-show-individual': 'Show each filter curve separately.',
  'graph-pref-bounds': 'Show headphone preference bounds when the selected data supports them.',
  'graph-delta': 'Show the difference between measurement and target.',
  'graph-spectrum': 'Show a live FFT spectrum from EQ Preview audio.',
  'graph-smoothing': 'Change how much the frequency response graph is smoothed.',
  'graph-yscale': 'Cycle the vertical dB range of the graph.',
  'graph-normalize-freq': 'Choose the frequency used to normalize measurement and target curves.',
  'graph-normalize-custom': 'Type the exact normalization frequency in Hz.',
  'graph-normalize-source': 'Shows whether graph normalization came from this reviewer or your manual override.',
  'graph-baseline-mode': 'Compare curves against a target or measurement baseline.',
  'graph-offset-curve': 'Choose which curve the Hide and Offset buttons affect.',
  'graph-curve-hide': 'Hide or show the selected curve.',
  'graph-offset-down': 'Move the selected curve down by 1 dB.',
  'graph-offset-up': 'Move the selected curve up by 1 dB.',
  'graph-offset-reset': 'Reset the selected curve offset back to 0 dB.',
  'graph-draw-eq': 'Draw a GraphicEQ curve directly on the graph with your mouse or touchscreen.',
  'graph-screenshot': 'Save the current graph as a PNG image.',
  'graph-zoom-in': 'Zoom in on the graph dB range.',
  'graph-zoom-out': 'Zoom out on the graph dB range.',
  'graph-reset': 'Reset graph zoom, offsets, and view settings.',
  'tab-eq': 'Open the Equalizer page for parametric and graphic EQ editing.',
  'tab-autoeq': 'Open AutoEQ, headphone measurements, targets, and Squiglink tools.',
  'tab-tools': 'Open VST, impulse response, loudness, channel, delay, and hardware PEQ tools.',
  'tab-advanced': 'Open presets, import/export formats, include files, and raw Equalizer APO config.',
  'tab-trace': 'Open the frequency response tracer and Squiglink capture tools.',
  'tab-about': 'Open app information, updates, backups, and the easy guide.',
  'eq-type-select': 'Switch between Parametric EQ and GraphicEQ editing.',
  'filter-preset-select': 'Load a built-in EQ shape such as bass boost, vocal, or flat reset.',
  'btn-add-filter': 'Add a new parametric EQ band.',
  'quick-preset-select': 'Load one of your saved local EQ presets.',
  'quick-preset-name': 'Type a name for a local EQ preset.',
  'btn-quick-save': 'Save the current EQ as a local preset.',
  'btn-quick-delete': 'Delete the selected local EQ preset.',
  'graphic-enabled': 'Turn the GraphicEQ section on or off.',
  'graphic-bands-select': 'Choose a common GraphicEQ band layout.',
  'graphic-frequencies-input': 'Enter custom GraphicEQ frequencies.',
  'btn-graphic-apply-frequencies': 'Apply the custom GraphicEQ frequency list.',
  'btn-graphic-add-band': 'Add another GraphicEQ band.',
  'graphic-normalize-freq': 'Choose which GraphicEQ frequency is shifted to 0 dB.',
  'btn-graphic-import': 'Import GraphicEQ values.',
  'btn-graphic-export': 'Export GraphicEQ values.',
  'btn-graphic-invert': 'Invert GraphicEQ gains above and below 0 dB.',
  'btn-graphic-normalize': 'Move GraphicEQ gains so the loudest band is near 0 dB.',
  'btn-graphic-smooth': 'Smooth neighboring GraphicEQ bands.',
  'btn-graphic-reset': 'Reset the GraphicEQ curve to flat.',
  'target-source': 'Choose where AutoEQ target data comes from.',
  'target-name': 'Choose the target curve used by AutoEQ.',
  'target-upload': 'Load a target curve from a local file.',
  'target-clear': 'Clear the current target or measurement selection.',
  'target-allow-cross-source': 'Allow using a measurement and target from different sources.',
  'tc-tilt': 'Tilt the target brighter or darker across the frequency range.',
  'tc-bass': 'Add or reduce bass in the target before AutoEQ runs.',
  'tc-treble': 'Add or reduce treble in the target before AutoEQ runs.',
  'tc-preset-select': 'Load a target adjustment preset.',
  'tc-reset': 'Reset target adjustments to neutral.',
  'aeq-use-shelf-filter': 'Allow AutoEQ to use shelf filters for broad bass or treble changes.',
  'aeq-smooth-input': 'Smooth the input measurement before generating filters.',
  'aeq-normalization': 'Choose how AutoEQ aligns measurement and target levels.',
  'aeq-max-filters': 'Limit how many parametric filters AutoEQ may create.',
  'aeq-intensity': 'Scale how strongly AutoEQ applies the calculated correction.',
  'aeq-region': 'Choose the frequency region AutoEQ is allowed to correct.',
  'aeq-freq-min': 'Lowest frequency AutoEQ is allowed to correct.',
  'aeq-freq-max': 'Highest frequency AutoEQ is allowed to correct.',
  'aeq-subbass-rolloff': 'Add a protective low-shelf cut so open-back headphones are not pushed too hard in sub bass.',
  'aeq-rolloff-freq': 'Set the corner frequency for the protective sub-bass roll-off.',
  'aeq-rolloff-gain': 'Set how much the protective sub-bass roll-off cuts.',
  'aeq-q-min': 'Minimum Q value AutoEQ may use for wide filters.',
  'aeq-q-max': 'Maximum Q value AutoEQ may use for narrow filters.',
  'aeq-gain-min': 'Largest cut AutoEQ may apply.',
  'aeq-gain-max': 'Largest boost AutoEQ may apply.',
  'btn-aeq-run': 'Generate EQ filters from the selected measurement and target.',
  'squig-search': 'Search headphone measurements in the Squiglink browser.',
  'squig-source-filter': 'Filter Squiglink results by source.',
  'squig-sig-filter': 'Filter Squiglink results by signature or compensation type.',
  'btn-squig-capture-trace': 'Capture the visible Squiglink trace into Neon Equalizer.',
  'btn-squig-close-embed': 'Close the embedded Squiglink view.',
  'btn-import-trace': 'Import frequency response trace data from a file.',
  'btn-trace-to-eq': 'Send the captured trace to AutoEQ or the EQ workflow.',
  'btn-trace-clear': 'Clear the current trace data.',
  'btn-trace-reload': 'Reload the embedded trace page.',
  'btn-trace-open-external': 'Open the trace source in your browser.',
  'trace-data-kind': 'Tell Neon Equalizer whether this trace is a measurement, target, or correction.',
  'btn-add-vst': 'Add a VST plugin line to the Equalizer APO config.',
  'btn-browse-ir': 'Choose an impulse response file for convolution.',
  'btn-remove-ir': 'Remove the selected impulse response.',
  'ir-enabled': 'Turn convolution impulse response processing on or off.',
  'loudness-enabled': 'Turn Equalizer APO loudness correction on or off.',
  'loud-ref-level': 'Set the reference listening level used by loudness correction.',
  'loud-ref-offset': 'Fine-tune the loudness correction reference offset.',
  'loud-attenuation': 'Set the current listening attenuation for loudness correction.',
  'btn-reset-loudness': 'Reset loudness correction values to defaults.',
  'btn-add-copy': 'Add a channel copy or routing rule.',
  'btn-add-delay': 'Add a delay rule for timing alignment.',
  'device-connector': 'Choose how to connect to a supported hardware PEQ device.',
  'device-network-host': 'Enter the network address of the hardware PEQ device.',
  'btn-hid-connect': 'Connect to the selected hardware PEQ device.',
  'btn-hid-disconnect': 'Disconnect from the hardware PEQ device.',
  'hid-slot-select': 'Choose which hardware PEQ slot to read or write.',
  'btn-hid-push': 'Send the current EQ to the hardware PEQ device.',
  'btn-hid-pull': 'Read EQ settings from the hardware PEQ device.',
  'effect-bass': 'Adjust a simple bass tone control.',
  'effect-treble': 'Adjust a simple treble tone control.',
  'effect-balance': 'Move volume balance left or right.',
  'effect-crossfeed-enabled': 'Blend a little left/right signal for headphone crossfeed.',
  'preset-name-input': 'Type a name for a full app preset.',
  'btn-save-new-preset': 'Save the current setup as a full preset.',
  'btn-import-squig-eq': 'Import EQ filters in Squiglink format.',
  'btn-import-wavelet-eq': 'Import EQ filters in Wavelet format.',
  'btn-export-squig-eq': 'Export filters in Squiglink format.',
  'btn-export-wavelet-eq': 'Export filters in Wavelet format.',
  'btn-add-include': 'Add an Equalizer APO Include file entry.',
  'expr-editor': 'If/EndIf and Eval lines from the loaded config (read-only, preserved on save — edit in Raw Configuration).',
  'raw-config-editor': 'View or edit the raw Equalizer APO config text.',
  'btn-parse-raw': 'Parse the raw config text into the visual editor.',
  'btn-apply-raw': 'Apply the raw config text to the current setup.',
  'btn-about-github': 'Open the Neon Equalizer GitHub repository.',
  'btn-about-releases': 'Open the GitHub releases page.',
  'btn-check-updates': 'Check GitHub for a newer version.',
  'btn-download-update': 'Download the available update inside the app.',
  'btn-install-update': 'Install the downloaded update and restart Neon Equalizer.',
  'btn-open-release': 'Open the release page for the latest version.',
  'btn-backup-data': 'Save a backup of presets, snapshots, device profiles, and settings.',
  'btn-restore-data': 'Restore app data from a previous backup.',
  'btn-open-backups': 'Open the folder where backups are stored.'
};

function initThemeSystem() {
  const stored = safeLocalStorageGet(THEME_KEY);
  const prefersLight = window.matchMedia?.('(prefers-color-scheme: light)')?.matches;
  const theme = stored === 'light' || stored === 'dark' ? stored : prefersLight ? 'light' : 'dark';
  applyAppTheme(theme);
  document.getElementById('btn-theme-toggle')?.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    applyAppTheme(next);
    safeLocalStorageSet(THEME_KEY, next);
    showToast(`${next === 'light' ? 'Light' : 'Dark'} theme enabled`, 'info');
  });
}

// ─── UI Zoom ──────────────────────────────────────────────────
const ZOOM_KEY = 'neonEqUiZoom';
const ZOOM_LEVELS = [0.90, 0.95, 1.00, 1.06, 1.12, 1.18];
const ZOOM_DEFAULT_IDX = 2;

function getZoomIdx() {
  const stored = parseFloat(safeLocalStorageGet(ZOOM_KEY));
  if (!isNaN(stored)) {
    const idx = ZOOM_LEVELS.findIndex(z => Math.abs(z - stored) < 0.001);
    if (idx >= 0) return idx;
  }
  return ZOOM_DEFAULT_IDX;
}

function applyZoom(idx) {
  idx = Math.max(0, Math.min(ZOOM_LEVELS.length - 1, idx));
  const z = ZOOM_LEVELS[idx];
  document.documentElement.style.zoom = z;
  safeLocalStorageSet(ZOOM_KEY, z);
  const label = document.getElementById('zoom-level-label');
  if (label) label.textContent = Math.round(z * 100) + '%';
  document.getElementById('btn-zoom-out').disabled = idx <= 0;
  document.getElementById('btn-zoom-in').disabled = idx >= ZOOM_LEVELS.length - 1;
  requestAnimationFrame(() => {
    syncAdaptiveLayout();
    const container = document.getElementById('graph-container');
    if (container) {
      const h = parseFloat(container.style.height) || container.offsetHeight || GRAPH_H_MIN;
      applyGraphHeight(container, h);
    }
    freqGraph?.resize?.();
  });
}

function syncAdaptiveLayout() {
  const z = getCurrentUiZoomScale();
  const effectiveWidth = window.innerWidth / z;
  document.body?.classList.toggle('ui-adaptive-zoom', z > 1.001);
  document.body?.classList.toggle('ui-compact', effectiveWidth < 920);
  document.body?.classList.toggle('ui-very-compact', effectiveWidth < 760);
}

function initZoomSystem() {
  const idx = getZoomIdx();
  applyZoom(idx);
  document.getElementById('btn-zoom-out')?.addEventListener('click', () => applyZoom(getZoomIdx() - 1));
  document.getElementById('btn-zoom-in')?.addEventListener('click', () => applyZoom(getZoomIdx() + 1));
  window.addEventListener('resize', syncAdaptiveLayout, { passive: true });
}

function applyAppTheme(theme) {
  const next = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  document.body?.classList.toggle('theme-light', next === 'light');
  const btn = document.getElementById('btn-theme-toggle');
  if (btn) {
    btn.classList.toggle('active', next === 'light');
    btn.title = next === 'light' ? 'Switch to dark theme' : 'Switch to light theme';
    const text = btn.querySelector('.titlebar-action-text');
    if (text) text.textContent = next === 'light' ? 'Dark' : 'Light';
  }
  freqGraph?.render?.();
  graphicEQ?.render?.();
}

function initHelpSystem() {
  let enabled = safeLocalStorageGet(HELP_MODE_KEY) === '1';
  const btn = document.getElementById('btn-help-mode');
  const popover = document.getElementById('help-popover');

  const syncIndicator = () => {
    document.body.classList.toggle('help-mode', enabled);
    btn?.classList.toggle('active', enabled);
    btn?.setAttribute('aria-pressed', String(enabled));
    if (btn) btn.title = enabled ? 'Help mode active — click or press Escape to exit' : 'Explain buttons';
  };

  const setEnabled = (next) => {
    enabled = Boolean(next);
    syncIndicator();
    safeLocalStorageSet(HELP_MODE_KEY, enabled ? '1' : '0');
    if (!enabled) hideControlHelp();
    showToast(enabled ? 'Help mode on: click any control for a simple explanation' : 'Help mode off', 'info');
  };

  btn?.addEventListener('click', (event) => {
    event.stopPropagation();
    setEnabled(!enabled);
    if (enabled) showControlHelp(null, popover, event);
  });

  annotateControlsWithHelp();
  syncIndicator();

  let annotateQueued = false;
  const queueAnnotate = () => {
    if (annotateQueued) return;
    annotateQueued = true;
    requestAnimationFrame(() => {
      annotateQueued = false;
      annotateControlsWithHelp();
    });
  };
  new MutationObserver(queueAnnotate).observe(document.body, { childList: true, subtree: true });

  let lastTarget;
  const updateHelp = (event) => {
    if (!enabled || !popover) return;
    const target = event.target.closest?.('[data-help]') || null;
    // Avoid rebuilding the tooltip on every pointer move.
    if (target !== lastTarget || popover.style.display === 'none') {
      showControlHelp(target, popover, event);
      lastTarget = target;
    } else {
      positionControlHelp(popover, event);
    }
  };
  document.addEventListener('pointermove', updateHelp, { passive: true });
  // The graph updates its tooltip on mousemove, after pointermove.
  document.getElementById('graph-overlay')?.addEventListener('mousemove', (event) => {
    if (enabled && popover?.style.display === 'block') positionControlHelp(popover, event);
  }, { passive: true });
  document.documentElement.addEventListener('pointerleave', () => {
    lastTarget = undefined;
    if (enabled) hideControlHelp();
  });

  document.addEventListener('click', (event) => {
    if (!enabled) return;
    const target = event.target.closest?.('[data-help]');
    if (!target || target.id === 'btn-help-mode') return;
    event.preventDefault();
    event.stopPropagation();
    showControlHelp(target, popover, event);
    lastTarget = target;
  }, true);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && enabled) {
      event.preventDefault();
      event.stopPropagation();
      setEnabled(false);
      if (document.activeElement === btn) btn.blur();
      lastTarget = undefined;
    }
  }, true);
}

function annotateControlsWithHelp(root = document) {
  const controls = root.querySelectorAll('button, input, select, textarea, label, [role="button"], [tabindex]');
  controls.forEach((el) => {
    const help = getControlHelp(el);
    if (!help) return;
    el.dataset.help = help;
    if (!el.title) el.title = help;
    if (el.tagName === 'BUTTON' && !el.getAttribute('aria-label') && !el.textContent.trim()) {
      el.setAttribute('aria-label', getControlName(el));
    }
  });
}

function getControlHelp(el) {
  if (!el) return '';
  if (el.id && CONTROL_HELP[el.id]) return CONTROL_HELP[el.id];
  const input = el.matches('label') ? el.querySelector('input, select, textarea') : null;
  if (input?.id && CONTROL_HELP[input.id]) return CONTROL_HELP[input.id];
  const action = el.dataset?.snapshotAction || el.closest?.('[data-snapshot-action]')?.dataset?.snapshotAction;
  if (action) return getSnapshotHelp(action);
  const abAction = el.dataset?.abAction || el.closest?.('[data-ab-action]')?.dataset?.abAction;
  if (abAction) return getABHelp(abAction);
  if (el.classList?.contains('filter-delete') || textIncludes(el, 'delete')) return 'Delete this item.';
  if (el.classList?.contains('filter-duplicate') || textIncludes(el, 'duplicate')) return 'Duplicate this item so you can tweak a copy.';
  if (el.classList?.contains('vst-browse')) return 'Choose a VST plugin file from disk.';
  if (el.classList?.contains('vst-remove')) return 'Remove this VST plugin row.';
  if (el.classList?.contains('ch-btn')) return 'Choose or toggle an audio channel.';
  if (el.matches('input[type="range"]')) return `${getControlName(el)}: drag to change the value.`;
  if (el.matches('input[type="checkbox"]')) return `${getControlName(el)}: turn this option on or off.`;
  if (el.matches('input[type="number"]')) return `${getControlName(el)}: enter a numeric value.`;
  if (el.matches('input[type="text"], input:not([type])')) return `${getControlName(el)}: type a value here.`;
  if (el.matches('select')) return `${getControlName(el)}: choose one option from the list.`;
  if (el.matches('textarea')) return `${getControlName(el)}: paste or edit text here.`;
  if (el.matches('button, [role="button"]')) return `${getControlName(el)}: click to run this action.`;
  return '';
}

function getSnapshotHelp(action) {
  const map = {
    save: 'Save a snapshot of the current EQ so you can return to it later.',
    restore: 'Restore the selected EQ snapshot.',
    delete: 'Delete the selected EQ snapshot.',
    clear: 'Clear saved snapshots for this EQ mode.'
  };
  return map[action] || 'Manage EQ snapshots for this EQ mode.';
}

function getABHelp(action) {
  const map = {
    storeA: 'Save the current EQ into A.',
    storeB: 'Save the current EQ into B.',
    'capture-a': 'Save the current EQ into A.',
    'capture-b': 'Save the current EQ into B.',
    loadA: 'Load the EQ saved in A.',
    loadB: 'Load the EQ saved in B.',
    toggle: 'Switch between A and B so you can compare two EQ versions quickly.',
    swap: 'Swap the saved A and B EQ settings.',
    clear: 'Clear the saved A/B comparison slots.'
  };
  return map[action] || 'Use A/B compare to test two EQ versions quickly.';
}

function showControlHelp(target, popover, event) {
  if (!popover) return;
  const name = target ? getControlName(target) : '';
  const help = target ? (target.dataset.help || getControlHelp(target)) : '';
  popover.innerHTML = `<div class="help-mode-heading">Help mode active</div>${help ? `<strong>${escapeHtml(name)}</strong>${escapeHtml(help)}` : ''}<div class="help-mode-exit">Press Esc or click ? to exit.</div>`;
  popover.style.display = 'block';
  positionControlHelp(popover, event);
}

function positionControlHelp(popover, event) {
  // Pointer and viewport coordinates are in screen CSS pixels; fixed
  // positioning inside the zoomed document uses unzoomed CSS pixels.
  const zoom = getCurrentUiZoomScale();
  const rect = popover.getBoundingClientRect();
  const gap = 14;
  const margin = 8;
  const x = event.clientX;
  const y = event.clientY;
  const clampX = (value) => Math.max(margin, Math.min(value, window.innerWidth - rect.width - margin));
  const clampY = (value) => Math.max(margin, Math.min(value, window.innerHeight - rect.height - margin));
  const right = x + gap;
  const left = x - gap - rect.width;
  const below = y + gap;
  const above = y - gap - rect.height;
  const preferredX = right + rect.width <= window.innerWidth - margin ? right : left;
  const preferredY = below + rect.height <= window.innerHeight - margin ? below : above;
  let px = clampX(preferredX);
  let py = clampY(preferredY);

  // Keep the graph's live frequency/gain tooltip unobstructed.
  const graphTooltip = document.getElementById('graph-tooltip');
  if (graphTooltip && getComputedStyle(graphTooltip).display !== 'none') {
    const graph = graphTooltip.getBoundingClientRect();
    if (graph.width && graph.height) {
      const clearance = 6;
      const overlaps = (cx, cy) => cx < graph.right + clearance
        && cx + rect.width > graph.left - clearance
        && cy < graph.bottom + clearance
        && cy + rect.height > graph.top - clearance;
      if (overlaps(px, py)) {
        const candidates = [
          [left, preferredY], [preferredX, below], [preferredX, above],
          [right, below], [left, below], [right, above], [left, above],
          [graph.left - clearance - rect.width, preferredY],
          [graph.right + clearance, preferredY],
          [preferredX, graph.bottom + clearance],
          [preferredX, graph.top - clearance - rect.height],
        ];
        const free = candidates.map(([cx, cy]) => [clampX(cx), clampY(cy)])
          .find(([cx, cy]) => !overlaps(cx, cy));
        if (free) [px, py] = free;
      }
    }
  }
  popover.style.left = `${px / zoom}px`;
  popover.style.top = `${py / zoom}px`;
}

function hideControlHelp() {
  const popover = document.getElementById('help-popover');
  if (popover) popover.style.display = 'none';
}

function getControlName(el) {
  const labelledBy = el.getAttribute?.('aria-labelledby');
  if (labelledBy) {
    const label = labelledBy.split(/\s+/).map(id => document.getElementById(id)?.textContent?.trim()).filter(Boolean).join(' ');
    if (label) return label;
  }
  const label = el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent?.trim() : '';
  if (label) return cleanControlText(label);
  const closestLabel = el.closest?.('label')?.textContent?.trim();
  if (closestLabel) return cleanControlText(closestLabel);
  const text = el.textContent?.trim();
  if (text) return cleanControlText(text);
  if (el.getAttribute?.('placeholder')) return el.getAttribute('placeholder');
  if (el.getAttribute?.('title')) return el.getAttribute('title');
  return el.id ? el.id.replace(/^btn-/, '').replace(/[-_]+/g, ' ') : 'Control';
}

function cleanControlText(text) {
  return String(text).replace(/\s+/g, ' ').trim().slice(0, 64);
}

function textIncludes(el, needle) {
  return el.textContent?.toLowerCase().includes(needle);
}

function safeLocalStorageGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function safeLocalStorageSet(key, value) {
  try { localStorage.setItem(key, value); } catch { /* ignore private storage errors */ }
}

function formatHzLabel(freq) {
  const value = Number(freq) || 0;
  if (value >= 1000) {
    const khz = value / 1000;
    return `${Number(khz.toFixed(value >= 10000 ? 0 : 1))} kHz`;
  }
  return `${Math.round(value)} Hz`;
}

function normalizeGraphNormalization(value = {}) {
  const rawMode = String(value.mode || value.type || 'hz').toLowerCase();
  const mode = rawMode === 'avg' || rawMode === 'average'
    ? 'avg'
    : rawMode === 'none' || rawMode === 'off' || rawMode === 'raw'
      ? 'none'
      : 'hz';
  const rawHz = Number(value.hz ?? value.freq ?? value.HZ_VALUE ?? 500);
  const hz = Number.isFinite(rawHz) ? Math.max(10, Math.min(24000, rawHz)) : 500;
  return { mode, hz };
}

function getReviewerNormalizationOverrides() {
  try {
    return JSON.parse(safeLocalStorageGet(REVIEWER_NORMALIZATION_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

function setReviewerNormalizationOverride(source, normalization) {
  if (!source?.id) return;
  const all = getReviewerNormalizationOverrides();
  all[source.id] = normalizeGraphNormalization(normalization);
  safeLocalStorageSet(REVIEWER_NORMALIZATION_KEY, JSON.stringify(all));
}

function getReviewerNormalizationOverride(source) {
  if (!source?.id) return null;
  const value = getReviewerNormalizationOverrides()[source.id];
  return value ? normalizeGraphNormalization(value) : null;
}

function currentGraphNormalization() {
  if (!freqGraph) return { mode: 'hz', hz: 1000 };
  return normalizeGraphNormalization({
    mode: freqGraph.normalizeMode || (freqGraph.normalizeFreq > 0 ? 'hz' : 'none'),
    hz: freqGraph.normalizeFreq || 1000,
  });
}

function describeGraphNormalization(value = currentGraphNormalization()) {
  const norm = normalizeGraphNormalization(value);
  if (norm.mode === 'none') return 'raw';
  if (norm.mode === 'avg') return 'avg 300-3k';
  return formatHzLabel(norm.hz);
}

function setGraphNormalization(normalization, options = {}) {
  if (!freqGraph) return;
  const norm = normalizeGraphNormalization(normalization);
  freqGraph.setNormalization(norm.mode, norm.hz);
  if (freqGraph.prefBoundsVisible) refreshPreferenceBounds();
  if (options.source) graphNormalizeScope = options.source;
  if (options.saveOverride && graphNormalizeScope?.id) {
    setReviewerNormalizationOverride(graphNormalizeScope, norm);
  }
  graphNormalizeSync?.(norm);
  updateGraphLegend();
  if (options.toast) {
    const name = graphNormalizeScope?.name ? `${graphNormalizeScope.name}: ` : '';
    showToast(`${name}normalization ${describeGraphNormalization(norm)}`, 'success');
  }
}

async function getReviewerNormalization(source) {
  const override = getReviewerNormalizationOverride(source);
  if (override) return override;
  const cfg = await TargetLoader.fetchReviewerConfig(source).catch(() => null);
  return normalizeGraphNormalization(cfg?.normalization || { mode: 'hz', hz: 500 });
}

async function applyReviewerNormalization(source, options = {}) {
  if (!source?.id || !freqGraph) return;
  graphNormalizeScope = source;
  const norm = await getReviewerNormalization(source);
  setGraphNormalization(norm, { source, saveOverride: false, toast: options.toast === true });
}

// ─── Init ─────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  initThemeSystem();
  initZoomSystem();
  initGraphResize();
  initPanelCollapse();
  initGraph();
  initNavigation();
  initTopBar();
  initWindowControls();
  initParametricEQ();
  initGraphicEQ();
  initEQModeSelector();
  initQuickPresets();
  initEQSnapshotHistory();
  initAutoEQPanel();
  initTargetPicker();
  initTargetCustomizer();
  initTracePanel();
  initSurroundPanel();
  initToolsPanel();
  initHIDPanel();
  initAdvancedPanel();
  initAboutPanel();
  initExternalLinks();
  initHelpSystem();
  initUpdateChecker();
  detectAPO();
  updateStatus('Ready');
});

// ═══════════════════════════════════════════════════════════
// GRAPH RESIZE
// ═══════════════════════════════════════════════════════════
const GRAPH_H_KEY = 'neonEqGraphH';
const GRAPH_H_MIN = 140;
// Reserve ~290px for topbar (42) + handle (6) + collapse-bar (22) + tab-strip (34) + minimum panel (186)
function getCurrentUiZoomScale() {
  const z = parseFloat(document.documentElement.style.zoom || '1');
  return Number.isFinite(z) && z > 0 ? z : 1;
}

function getGraphHMax() {
  return Math.max(GRAPH_H_MIN + 60, Math.floor(window.innerHeight / getCurrentUiZoomScale()) - 290);
}

function applyGraphHeight(container, h) {
  const clamped = Math.max(GRAPH_H_MIN, Math.min(getGraphHMax(), h));
  container.style.height = clamped + 'px';
  return clamped;
}

function initGraphResize() {
  const handle = document.getElementById('graph-resize-handle');
  const container = document.getElementById('graph-container');
  if (!handle || !container) return;

  const savedH = parseInt(localStorage.getItem(GRAPH_H_KEY), 10);
  if (savedH && savedH >= GRAPH_H_MIN) applyGraphHeight(container, savedH);

  // Re-clamp on window resize so the graph never overflows the viewport
  window.addEventListener('resize', () => {
    const current = container.getBoundingClientRect().height;
    const clamped = applyGraphHeight(container, current);
    localStorage.setItem(GRAPH_H_KEY, clamped);
  }, { passive: true });

  let dragging = false;
  let startY = 0;
  let startH = 0;
  let rafId = 0;

  handle.addEventListener('mousedown', (e) => {
    e.preventDefault();
    dragging = true;
    startY = e.clientY;
    startH = container.getBoundingClientRect().height;
    handle.classList.add('dragging');
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';
  });

  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      const delta = e.clientY - startY;
      applyGraphHeight(container, startH + delta);
    });
  });

  document.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    cancelAnimationFrame(rafId);
    handle.classList.remove('dragging');
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    const h = container.getBoundingClientRect().height;
    localStorage.setItem(GRAPH_H_KEY, Math.round(h));
  });
}

// ═══════════════════════════════════════════════════════════
// PANEL COLLAPSE
// ═══════════════════════════════════════════════════════════
const PANEL_COLLAPSED_KEY = 'neonEqPanelCollapsed';

function initPanelCollapse() {
  const bar = document.getElementById('panel-collapse-bar');
  if (!bar) return;
  const collapsed = localStorage.getItem(PANEL_COLLAPSED_KEY) === '1';
  if (collapsed) document.body.classList.add('panel-collapsed');

  bar.addEventListener('click', () => {
    const isNowCollapsed = document.body.classList.toggle('panel-collapsed');
    localStorage.setItem(PANEL_COLLAPSED_KEY, isNowCollapsed ? '1' : '0');
  });
}

// ═══════════════════════════════════════════════════════════
// SURROUND SOUND
// ═══════════════════════════════════════════════════════════
const SURROUND_KEY = 'neonEqSurround:v1';

// APO-valid channel IDs per layout (L/R/C/LFE/RL/RR/RC/SL/SR)
// Positions are % of room container: { left%, top% }
const SURROUND_LAYOUTS = {
  '2.0': [
    { id: 'L',   name: 'Front Left',  pct: [22, 10], sub: false },
    { id: 'R',   name: 'Front Right', pct: [78, 10], sub: false },
  ],
  '2.1': [
    { id: 'L',   name: 'Front Left',  pct: [22, 10], sub: false },
    { id: 'R',   name: 'Front Right', pct: [78, 10], sub: false },
    { id: 'LFE', name: 'Subwoofer',   pct: [50, 10], sub: true  },
  ],
  '4.0': [
    { id: 'L',   name: 'Front Left',  pct: [22, 10], sub: false },
    { id: 'R',   name: 'Front Right', pct: [78, 10], sub: false },
    { id: 'RL',  name: 'Rear Left',   pct: [22, 88], sub: false },
    { id: 'RR',  name: 'Rear Right',  pct: [78, 88], sub: false },
  ],
  '4.1': [
    { id: 'L',   name: 'Front Left',  pct: [22, 10], sub: false },
    { id: 'R',   name: 'Front Right', pct: [78, 10], sub: false },
    { id: 'LFE', name: 'Subwoofer',   pct: [8,  50], sub: true  },
    { id: 'RL',  name: 'Rear Left',   pct: [22, 88], sub: false },
    { id: 'RR',  name: 'Rear Right',  pct: [78, 88], sub: false },
  ],
  '5.1': [
    { id: 'L',   name: 'Front Left',  pct: [22, 10], sub: false },
    { id: 'C',   name: 'Center',      pct: [50,  5], sub: false },
    { id: 'R',   name: 'Front Right', pct: [78, 10], sub: false },
    { id: 'LFE', name: 'Subwoofer',   pct: [8,  50], sub: true  },
    { id: 'RL',  name: 'Rear Left',   pct: [22, 88], sub: false },
    { id: 'RR',  name: 'Rear Right',  pct: [78, 88], sub: false },
  ],
  '6.1': [
    { id: 'L',   name: 'Front Left',  pct: [22, 10], sub: false },
    { id: 'C',   name: 'Center',      pct: [50,  5], sub: false },
    { id: 'R',   name: 'Front Right', pct: [78, 10], sub: false },
    { id: 'LFE', name: 'Subwoofer',   pct: [8,  50], sub: true  },
    { id: 'RL',  name: 'Rear Left',   pct: [22, 88], sub: false },
    { id: 'RC',  name: 'Rear Center', pct: [50, 93], sub: false },
    { id: 'RR',  name: 'Rear Right',  pct: [78, 88], sub: false },
  ],
  '7.1': [
    { id: 'L',   name: 'Front Left',  pct: [22, 10], sub: false },
    { id: 'C',   name: 'Center',      pct: [50,  5], sub: false },
    { id: 'R',   name: 'Front Right', pct: [78, 10], sub: false },
    { id: 'LFE', name: 'Subwoofer',   pct: [5,  50], sub: true  },
    { id: 'SL',  name: 'Side Left',   pct: [5,  35], sub: false },
    { id: 'SR',  name: 'Side Right',  pct: [95, 35], sub: false },
    { id: 'RL',  name: 'Rear Left',   pct: [22, 88], sub: false },
    { id: 'RR',  name: 'Rear Right',  pct: [78, 88], sub: false },
  ],
};

function createDefaultSurroundState() {
  return {
    mode: 'speakers',
    layout: '5.1',
    channels: {},
    hrtfPath: '',
    hrtfPreamp: -6,
    hrtfCrossfeed: 0,
  };
}

let surroundState = createDefaultSurroundState();

function surroundLoadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(SURROUND_KEY) || '{}');
    if (saved.mode === 'speakers' || saved.mode === 'hrtf') surroundState.mode = saved.mode;
    if (saved.layout && SURROUND_LAYOUTS[saved.layout]) surroundState.layout = saved.layout;
    if (saved.channels) surroundState.channels = saved.channels;
    if (typeof saved.hrtfPath === 'string') surroundState.hrtfPath = saved.hrtfPath;
    if (Number.isFinite(Number(saved.hrtfPreamp))) surroundState.hrtfPreamp = Number(saved.hrtfPreamp);
    if (Number.isFinite(Number(saved.hrtfCrossfeed))) surroundState.hrtfCrossfeed = Number(saved.hrtfCrossfeed);
  } catch (_) {}
}

function surroundSaveState() {
  try { localStorage.setItem(SURROUND_KEY, JSON.stringify(surroundState)); } catch (_) {}
}

function surroundGetChannel(id) {
  if (!surroundState.channels[id]) surroundState.channels[id] = { gain: 0, delay: 0, muted: false };
  return surroundState.channels[id];
}

function renderSurroundRoom() {
  const room = document.getElementById('surround-room');
  if (!room) return;
  // Remove old speaker buttons
  room.querySelectorAll('.surround-spk').forEach(el => el.remove());

  const speakers = SURROUND_LAYOUTS[surroundState.layout] || [];
  for (const sp of speakers) {
    const ch = surroundGetChannel(sp.id);
    const btn = document.createElement('button');
    btn.className = `surround-spk${sp.sub ? ' sub' : ''}${ch.muted ? ' muted' : ' active'}`;
    btn.style.left = sp.pct[0] + '%';
    btn.style.top  = sp.pct[1] + '%';
    btn.textContent = sp.sub ? 'SUB' : sp.id;
    btn.title = `${sp.name} — click to ${ch.muted ? 'unmute' : 'mute'}`;
    btn.dataset.ch = sp.id;
    room.appendChild(btn);
  }

  room.querySelectorAll('.surround-spk').forEach(btn => {
    btn.addEventListener('click', () => {
      const ch = surroundGetChannel(btn.dataset.ch);
      ch.muted = !ch.muted;
      surroundSaveState();
      renderSurroundRoom();
      renderSurroundChannels();
      markDirty();
    });
  });
}

function renderSurroundChannels() {
  const container = document.getElementById('surround-channels');
  if (!container) return;
  const speakers = SURROUND_LAYOUTS[surroundState.layout] || [];

  container.innerHTML = `
    <div class="surround-ch-header">
      <span class="surround-ch-hdr" style="text-align:center">Ch</span>
      <span class="surround-ch-hdr">Speaker</span>
      <span class="surround-ch-hdr">Gain (dB)</span>
      <span class="surround-ch-hdr">Delay (ms)</span>
      <span class="surround-ch-hdr"></span>
    </div>
    ${speakers.map(sp => {
      const ch = surroundGetChannel(sp.id);
      const gainStr = (ch.gain >= 0 ? '+' : '') + ch.gain.toFixed(1);
      return `<div class="surround-channel-row${ch.muted ? ' muted' : ''}" data-ch="${sp.id}">
        <span class="surround-ch-id">${sp.id}</span>
        <span class="surround-ch-name">${sp.name}</span>
        <div class="surround-gain-cell">
          <input type="range" class="surround-gain-slider" data-ch="${sp.id}" min="-20" max="20" step="0.5" value="${ch.gain}">
          <span class="surround-gain-val">${gainStr}</span>
        </div>
        <input type="number" class="surround-delay-input" data-ch="${sp.id}" min="0" max="500" step="0.1" value="${ch.delay || ''}" placeholder="0">
        <button class="surround-mute-btn${ch.muted ? ' muted' : ''}" data-ch="${sp.id}" title="${ch.muted ? 'Unmute' : 'Mute'}">⊘</button>
      </div>`;
    }).join('')}
  `;

  container.querySelectorAll('.surround-gain-slider').forEach(slider => {
    slider.addEventListener('input', (e) => {
      const id = e.target.dataset.ch;
      const val = parseFloat(e.target.value) || 0;
      surroundGetChannel(id).gain = val;
      const cell = e.target.closest('.surround-gain-cell');
      const valEl = cell && cell.querySelector('.surround-gain-val');
      if (valEl) valEl.textContent = (val >= 0 ? '+' : '') + val.toFixed(1);
      surroundSaveState();
      markDirty();
    });
  });

  container.querySelectorAll('.surround-delay-input').forEach(input => {
    input.addEventListener('input', (e) => {
      const id = e.target.dataset.ch;
      surroundGetChannel(id).delay = parseFloat(e.target.value) || 0;
      surroundSaveState();
      markDirty();
    });
  });

  container.querySelectorAll('.surround-mute-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.ch;
      const ch = surroundGetChannel(id);
      ch.muted = !ch.muted;
      surroundSaveState();
      renderSurroundRoom();
      renderSurroundChannels();
      markDirty();
    });
  });
}

function surroundSwitchMode(mode) {
  surroundState.mode = mode;
  document.querySelectorAll('.surround-mode-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.mode === mode));
  const layoutRow = document.getElementById('surround-layout-row');
  if (layoutRow) layoutRow.style.display = mode === 'speakers' ? 'flex' : 'none';
  const speakersView = document.getElementById('surround-speakers-view');
  const hrtfView     = document.getElementById('surround-hrtf-view');
  if (speakersView) speakersView.style.display = mode === 'speakers' ? 'flex' : 'none';
  if (hrtfView)     hrtfView.style.display     = mode === 'hrtf'     ? 'flex' : 'none';
  surroundSaveState();
}

function buildHrtfConfigText() {
  const path     = surroundState.hrtfPath || '';
  const preamp   = surroundState.hrtfPreamp ?? -6;
  const crossfeed= surroundState.hrtfCrossfeed ?? 0;
  const layout   = surroundState.layout;

  if (!path) return '# No HRTF file selected\n# Browse for a HeSuVi or ASH-Toolset WAV file above.';

  const lines = [
    `# Headphone Surround Virtualization — ${layout}`,
    `# HRTF: ${path.split(/[\\/]/).pop()}`,
    '',
    'Channel: all',
  ];
  if (preamp !== 0) lines.push(`Gain: ${preamp.toFixed(1)} dB`);
  lines.push(`Convolution: "${path}"`);

  if (crossfeed > 0) {
    const cf = (crossfeed / 100).toFixed(3);
    lines.push('');
    lines.push(`# Crossfeed ${crossfeed}%`);
    lines.push(`Copy: L=L+${cf}*R R=R+${cf}*L`);
  }

  return lines.join('\n');
}

function updateHrtfPreview() {
  const el = document.getElementById('hrtf-config-preview');
  if (el) el.textContent = buildHrtfConfigText();
}

function resetSurroundPanel() {
  surroundState = createDefaultSurroundState();
  surroundSaveState();
  document.querySelectorAll('.surround-preset-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.layout === surroundState.layout);
  });
  surroundSwitchMode('speakers');
  const nameEl = document.getElementById('hrtf-file-name');
  if (nameEl) {
    nameEl.textContent = 'No file selected';
    nameEl.style.color = '';
  }
  const cfSlider = document.getElementById('hrtf-crossfeed');
  const cfVal = document.getElementById('hrtf-crossfeed-val');
  if (cfSlider) cfSlider.value = String(surroundState.hrtfCrossfeed);
  if (cfVal) cfVal.textContent = `${surroundState.hrtfCrossfeed}%`;
  const preampInput = document.getElementById('hrtf-preamp');
  if (preampInput) preampInput.value = String(surroundState.hrtfPreamp);
  renderSurroundRoom();
  renderSurroundChannels();
  updateHrtfPreview();
  markDirty();
  showToast('Surround settings reset', 'success');
}

function initSurroundPanel() {
  surroundLoadState();

  // Mode toggle
  document.querySelectorAll('.surround-mode-btn').forEach(btn => {
    btn.addEventListener('click', () => surroundSwitchMode(btn.dataset.mode));
  });
  document.getElementById('btn-surround-reset')?.addEventListener('click', resetSurroundPanel);
  surroundSwitchMode(surroundState.mode || 'speakers');

  // Layout presets
  document.querySelectorAll('.surround-preset-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.layout === surroundState.layout);
    btn.addEventListener('click', () => {
      surroundState.layout = btn.dataset.layout;
      surroundSaveState();
      document.querySelectorAll('.surround-preset-btn').forEach(b =>
        b.classList.toggle('active', b.dataset.layout === surroundState.layout));
      renderSurroundRoom();
      renderSurroundChannels();
      updateHrtfPreview();
    });
  });

  renderSurroundRoom();
  renderSurroundChannels();

  // HRTF browse
  const btnBrowse = document.getElementById('btn-hrtf-browse');
  if (btnBrowse) {
    btnBrowse.addEventListener('click', async () => {
      if (window.apoAPI) {
        const file = await window.apoAPI.selectFile({
          title: 'Select HRTF Impulse Response',
          filters: [{ name: 'HRTF WAV', extensions: ['wav'] }, { name: 'All Files', extensions: ['*'] }],
        });
        if (file) {
          surroundState.hrtfPath = file;
          surroundSaveState();
          const nameEl = document.getElementById('hrtf-file-name');
          if (nameEl) {
            nameEl.textContent = file.split(/[\\/]/).pop();
            nameEl.style.color = 'var(--text-primary)';
          }
          updateHrtfPreview();
          markDirty();
        }
      } else {
        // browser fallback
        const input = document.createElement('input');
        input.type = 'file'; input.accept = '.wav';
        input.onchange = (e) => {
          const f = e.target.files[0];
          if (!f) return;
          surroundState.hrtfPath = f.name;
          surroundSaveState();
          const nameEl = document.getElementById('hrtf-file-name');
          if (nameEl) { nameEl.textContent = f.name; nameEl.style.color = 'var(--text-primary)'; }
          updateHrtfPreview(); markDirty();
        };
        input.click();
      }
    });
  }

  // Restore HRTF file name
  if (surroundState.hrtfPath) {
    const nameEl = document.getElementById('hrtf-file-name');
    if (nameEl) { nameEl.textContent = surroundState.hrtfPath.split(/[\\/]/).pop(); nameEl.style.color = 'var(--text-primary)'; }
  }

  // Crossfeed
  const cfSlider = document.getElementById('hrtf-crossfeed');
  const cfVal    = document.getElementById('hrtf-crossfeed-val');
  if (cfSlider) {
    cfSlider.value = surroundState.hrtfCrossfeed ?? 0;
    if (cfVal) cfVal.textContent = cfSlider.value + '%';
    cfSlider.addEventListener('input', (e) => {
      surroundState.hrtfCrossfeed = parseInt(e.target.value, 10);
      if (cfVal) cfVal.textContent = e.target.value + '%';
      surroundSaveState(); updateHrtfPreview(); markDirty();
    });
  }

  // Pre-gain
  const preampInput = document.getElementById('hrtf-preamp');
  if (preampInput) {
    preampInput.value = surroundState.hrtfPreamp ?? -6;
    preampInput.addEventListener('input', (e) => {
      surroundState.hrtfPreamp = parseFloat(e.target.value) || 0;
      surroundSaveState(); updateHrtfPreview(); markDirty();
    });
  }

  // Copy config
  const btnCopy = document.getElementById('btn-hrtf-copy-config');
  if (btnCopy) {
    btnCopy.addEventListener('click', () => {
      navigator.clipboard.writeText(buildHrtfConfigText()).then(() => showToast('Config copied', 'success'));
    });
  }

  updateHrtfPreview();
}

// APO lines for both surround modes
function getSurroundApoLines() {
  const lines = [];
  const mode = surroundState.mode || 'speakers';

  if (mode === 'hrtf') {
    if (!surroundState.hrtfPath) return lines;
    const text = buildHrtfConfigText();
    lines.push(...text.split('\n'));
    return lines;
  }

  // Physical speakers mode
  const speakers = SURROUND_LAYOUTS[surroundState.layout] || [];
  for (const sp of speakers) {
    const ch = surroundGetChannel(sp.id);
    if (ch.gain === 0 && ch.delay === 0 && !ch.muted) continue;
    lines.push(`Channel: ${sp.id}`);
    if (ch.muted) {
      lines.push(`Copy: ${sp.id}=0*${sp.id}`);
    } else {
      if (ch.gain !== 0) lines.push(`Gain: ${ch.gain.toFixed(1)} dB`);
      if (ch.delay > 0)  lines.push(`Delay: ${ch.delay.toFixed(1)} ms`);
    }
    lines.push('');
  }
  return lines;
}

// ═══════════════════════════════════════════════════════════
// GRAPH
// ═══════════════════════════════════════════════════════════

function initGraphToolbarLayout() {
  const toolbar = document.querySelector('.graph-controls');
  if (!toolbar || toolbar.classList.contains('graph-toolbar-upgraded')) return;
  toolbar.classList.add('graph-toolbar-upgraded');
  toolbar.querySelectorAll('.graph-divider').forEach(el => el.remove());

  const byId = (id) => document.getElementById(id);
  const makeGroup = (name, ids) => {
    const group = document.createElement('div');
    group.className = `graph-group graph-group-${name}`;
    ids.map(byId).filter(Boolean).forEach(el => group.appendChild(el));
    return group;
  };
  const makeMenu = (label, sections) => {
    const details = document.createElement('details');
    details.className = 'graph-popover';
    const summary = document.createElement('summary');
    summary.textContent = label;
    summary.title = `${label} controls`;
    const panel = document.createElement('div');
    panel.className = 'graph-popover-panel';
    sections.forEach(section => {
      const row = document.createElement('div');
      row.className = `graph-popover-section ${section.className || ''}`.trim();
      const title = document.createElement('div');
      title.className = 'graph-popover-section-title';
      title.textContent = section.label;
      const controls = document.createElement('div');
      controls.className = 'graph-popover-controls';
      section.ids.map(byId).filter(Boolean).forEach(el => controls.appendChild(el));
      if (!controls.childElementCount) return;
      row.append(title, controls);
      panel.appendChild(row);
    });
    details.append(summary, panel);
    details.addEventListener('toggle', () => {
      if (!details.open) return;
      toolbar.querySelectorAll('details.graph-popover[open]').forEach(other => {
        if (other !== details) other.open = false;
      });
    });
    return details;
  };

  const primary = makeGroup('primary', ['graph-show-combined', 'graph-show-individual']);
  const viewMenu = makeMenu('View', [
    { label: 'Display', ids: ['graph-pref-bounds', 'graph-delta', 'graph-spectrum'] },
    { label: 'Shape', ids: ['graph-smoothing', 'graph-yscale'] },
    { label: 'Norm', ids: ['graph-normalize-freq', 'graph-normalize-custom', 'graph-normalize-source'], className: 'graph-popover-section-wide' },
    { label: 'Baseline', ids: ['graph-baseline-mode'], className: 'graph-popover-section-wide' },
    { label: 'Zoom', ids: ['graph-zoom-in', 'graph-zoom-out'] },
  ]);
  const curveMenu = makeMenu('Curve', [
    { label: 'Visible', ids: ['gcv-measurement', 'gcv-target', 'gcv-corrected', 'gcv-eq'] },
    { label: 'Offset', ids: ['graph-offset-curve', 'graph-curve-hide', 'graph-offset-down', 'graph-offset-up', 'graph-offset-reset', 'graph-offset-status'] },
  ]);
  const actions = makeGroup('actions', ['graph-draw-eq', 'graph-load-meas', 'graph-screenshot', 'graph-reset']);
  toolbar.replaceChildren(primary, viewMenu, curveMenu, actions);

  document.addEventListener('click', (event) => {
    if (toolbar.contains(event.target)) return;
    toolbar.querySelectorAll('details.graph-popover[open]').forEach(menu => { menu.open = false; });
  });
}

function initGraph() {
  const canvas  = document.getElementById('freq-graph');
  const overlay = document.getElementById('graph-overlay');
  const tooltip = document.getElementById('graph-tooltip');
  freqGraph = new FrequencyGraph(canvas, overlay, tooltip);

  freqGraph.onFilterChange = (filter) => {
    parametricEQ.updateFilterFromGraph(filter);
    freqGraph.setFilters(parametricEQ.getFilters());
    applyAutoPreamp();
    markDirty();
  };
  freqGraph.onFilterSelect = (filter) => {
    parametricEQ.selectFilter(filter.id);
  };
  freqGraph.onFilterDelete = (filter) => {
    if (!filter?.id || !parametricEQ) return;
    parametricEQ.removeFilter(filter.id);
    showToast('Band deleted', 'info');
  };

  // Graph controls
  document.getElementById('graph-show-combined').addEventListener('click', () => {
    freqGraph.showIndividual = false;
    document.getElementById('graph-show-combined').classList.add('active');
    document.getElementById('graph-show-individual').classList.remove('active');
    freqGraph.render();
  });
  document.getElementById('graph-show-individual').addEventListener('click', () => {
    freqGraph.showIndividual = true;
    document.getElementById('graph-show-individual').classList.add('active');
    document.getElementById('graph-show-combined').classList.remove('active');
    freqGraph.render();
  });
  document.getElementById('graph-zoom-in').addEventListener('click', () => {
    const r = freqGraph.dbRange;
    if (r.max - r.min > 10) { r.min += 5; r.max -= 5; freqGraph.render(); }
  });
  document.getElementById('graph-zoom-out').addEventListener('click', () => {
    freqGraph.dbRange.min = Math.max(-60, freqGraph.dbRange.min - 5);
    freqGraph.dbRange.max = Math.min(60, freqGraph.dbRange.max + 5);
    freqGraph.render();
  });
  document.getElementById('graph-reset').addEventListener('click', () => {
    resetGraphDisplayState();
  });

  document.getElementById('graph-pref-bounds').addEventListener('click', (e) => {
    const caps = getActiveGearCapabilities();
    if (!caps.preferenceBounds) {
      showToast(caps.preferenceReason, 'warning');
      return;
    }
    refreshPreferenceBounds();
    const on = freqGraph.togglePrefBounds();
    e.currentTarget.classList.toggle('active', on);
    updateGraphLegend();
  });

  // ── Delta band toggle: measurement − target ──────────────────
  document.getElementById('graph-delta').addEventListener('click', (e) => {
    const caps = getActiveGearCapabilities();
    if (!caps.delta) {
      showToast(caps.deltaReason, 'warning');
      return;
    }
    const wantOn = !freqGraph.showDelta;
    if (wantOn && freqGraph.measurementData && freqGraph.targetData) {
      const compatibility = freqGraph.getCurveCompatibility();
      if (!compatibility.ok) {
        showToast(`Delta blocked: ${compatibility.message}`, 'warning');
        e.currentTarget.classList.remove('active');
        updateGraphLegend();
        return;
      }
    }
    const on = freqGraph.setShowDelta(wantOn);
    e.currentTarget.classList.toggle('active', on);
    updateGraphLegend();
  });

  // Live FFT spectrum overlay from the EQ Preview analyser.
  const spectrumBtn = document.getElementById('graph-spectrum');
  spectrumBtn?.addEventListener('click', (e) => {
    graphSpectrumEnabled = !graphSpectrumEnabled;
    e.currentTarget.classList.toggle('active', graphSpectrumEnabled);
    syncGraphSpectrumOverlay();
    updateGraphLegend();
    if (graphSpectrumEnabled && !audioPlayer?.isPlaying) {
      showToast('Start EQ Preview playback to feed the FFT overlay', 'info');
    }
  });

  // ── Smoothing toggle (None → 1/24 → 1/12 → 1/6 → 1/3 → None) ─
  const smoothBtn = document.getElementById('graph-smoothing');
  const smoothCycle = ['none', '1/24', '1/12', '1/6', '1/3'];
  smoothBtn.addEventListener('click', () => {
    const idx = smoothCycle.indexOf(freqGraph.smoothing);
    const next = smoothCycle[(idx + 1) % smoothCycle.length];
    freqGraph.setSmoothing(next);
    smoothBtn.textContent = next === 'none' ? 'Smooth' : next;
    smoothBtn.title = `FR Smoothing: ${next === 'none' ? 'None' : next + ' octave'}`;
    smoothBtn.classList.toggle('active', next !== 'none');
  });

  // ── Y-axis scale cycle (±30 → ±20 → ±40 → ±15) ───────────────
  const yScaleBtn = document.getElementById('graph-yscale');
  yScaleBtn.addEventListener('click', () => {
    const label = freqGraph.cycleDbRange();
    yScaleBtn.title = `Y-axis: ${label}`;
  });

  // ── Normalization reference frequency ────────────────────────
  const normSel = document.getElementById('graph-normalize-freq');
  const normInput = document.getElementById('graph-normalize-custom');
  const normSource = document.getElementById('graph-normalize-source');
  const normalizeOptionValues = () => [...(normSel?.options || [])].map(o => o.value);
  const syncNormalizeControls = (normalization = currentGraphNormalization()) => {
    const norm = normalizeGraphNormalization(normalization);
    const label = describeGraphNormalization(norm);
    if (normInput) {
      normInput.value = String(Math.round(norm.hz || 1000));
      normInput.style.display = norm.mode === 'hz' && !normalizeOptionValues().includes(String(Math.round(norm.hz))) ? '' : 'none';
    }
    if (normSel) {
      if (norm.mode === 'none') normSel.value = '0';
      else if (norm.mode === 'avg') normSel.value = 'avg';
      else {
        const hzText = String(Math.round(norm.hz));
        normSel.value = normalizeOptionValues().includes(hzText) ? hzText : 'custom';
      }
      normSel.title = norm.mode === 'none' ? 'No normalization' : `Normalized at ${label}`;
    }
    if (normSource) {
      normSource.textContent = graphNormalizeScope?.name ? `${graphNormalizeScope.name}: ${label}` : `Global: ${label}`;
      normSource.title = graphNormalizeScope?.name
        ? 'Changing normalization here stores an override for this reviewer.'
        : 'Global graph normalization';
    }
  };
  graphNormalizeSync = syncNormalizeControls;
  const applyNormalizeSelection = (normalization) => setGraphNormalization(normalization, {
    source: graphNormalizeScope,
    saveOverride: !!graphNormalizeScope?.id,
    toast: !!graphNormalizeScope?.id,
  });
  normSel?.addEventListener('change', (e) => {
    const value = e.target.value;
    if (value === 'custom') {
      normInput.style.display = '';
      normInput.focus();
      normInput.select?.();
      applyNormalizeSelection({ mode: 'hz', hz: Number(normInput.value) || 1000 });
      return;
    }
    if (value === 'avg') {
      applyNormalizeSelection({ mode: 'avg', hz: Number(normInput?.value) || 500 });
      return;
    }
    const v = parseInt(value, 10) || 0;
    applyNormalizeSelection(v > 0 ? { mode: 'hz', hz: v } : { mode: 'none', hz: 0 });
  });
  normInput?.addEventListener('change', () => {
    const hz = Math.max(10, Math.min(24000, Number(normInput.value) || 1000));
    normInput.value = String(Math.round(hz));
    applyNormalizeSelection({ mode: 'hz', hz });
  });
  normInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') normInput.blur();
  });
  syncNormalizeControls(currentGraphNormalization());

  // ── Screenshot ───────────────────────────────────────────────
  const baselineSel = document.getElementById('graph-baseline-mode');
  const curveSel = document.getElementById('graph-offset-curve');
  const hideBtn = document.getElementById('graph-curve-hide');
  const offsetDown = document.getElementById('graph-offset-down');
  const offsetUp = document.getElementById('graph-offset-up');
  const offsetReset = document.getElementById('graph-offset-reset');
  const offsetStatus = document.getElementById('graph-offset-status');
  const curveLabels = {
    measurement: 'Measurement',
    target: 'Target',
    corrected: 'Corrected',
    eq: 'EQ curve',
  };
  const curveShortLabels = { measurement: 'FR', target: 'Tgt', corrected: 'Corr', eq: 'EQ' };
  const syncCurveDisplayControls = () => {
    const selectedCurve = curveSel?.value || 'measurement';
    ['measurement', 'target', 'corrected', 'eq'].forEach(curve => {
      const btn = document.getElementById(`gcv-${curve}`);
      if (btn) {
        const visible = freqGraph.curveVisibility[curve] !== false;
        btn.classList.toggle('active', visible);
        btn.classList.toggle('selected', curve === selectedCurve);
        btn.classList.toggle('is-hidden', !visible);
        btn.title = `${visible ? 'Hide' : 'Show'} ${curveLabels[curve] || curve} — click to toggle; also selects for offset`;
      }
    });
    if (curveSel) {
      const curve = selectedCurve;
      const label = curveLabels[curve] || curve;
      const offset = freqGraph.curveOffsets[curve] || 0;
      const visible = freqGraph.curveVisibility[curve] !== false;
      if (hideBtn) {
        hideBtn.textContent = visible ? 'Hide' : 'Show';
        hideBtn.classList.toggle('active', !visible);
        hideBtn.title = `${visible ? 'Hide' : 'Show'} ${label}`;
      }
      if (offsetDown) offsetDown.title = `Move ${label} down 1 dB (${offset >= 0 ? '+' : ''}${offset.toFixed(1)} dB)`;
      if (offsetUp) offsetUp.title = `Move ${label} up 1 dB (${offset >= 0 ? '+' : ''}${offset.toFixed(1)} dB)`;
      if (offsetReset) offsetReset.title = `Reset ${label} offset`;
      if (offsetStatus) offsetStatus.textContent = `${curveShortLabels[curve] || label} ${offset >= 0 ? '+' : ''}${offset.toFixed(1)}`;
    }
    baselineSel?.classList.toggle('active', freqGraph.baselineMode !== 'none');
  };
  baselineSel?.addEventListener('change', (e) => {
    freqGraph.setBaselineMode(e.target.value);
    syncCurveDisplayControls();
    updateGraphLegend();
  });
  curveSel?.addEventListener('change', syncCurveDisplayControls);
  document.querySelectorAll('.gcv-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const curve = btn.dataset.curve;
      if (curveSel) curveSel.value = curve;
      syncCurveDisplayControls();
      updateGraphLegend();
    });
  });
  hideBtn?.addEventListener('click', () => {
    const curve = curveSel?.value || 'measurement';
    const visible = freqGraph.toggleCurveVisible(curve);
    syncCurveDisplayControls();
    updateGraphLegend();
    showToast(`${curveLabels[curve] || curve} ${visible ? 'shown' : 'hidden'}`, 'info');
  });
  offsetDown?.addEventListener('click', () => {
    freqGraph.adjustCurveOffset(curveSel?.value || 'measurement', -1);
    syncCurveDisplayControls();
    updateGraphLegend();
  });
  offsetUp?.addEventListener('click', () => {
    freqGraph.adjustCurveOffset(curveSel?.value || 'measurement', 1);
    syncCurveDisplayControls();
    updateGraphLegend();
  });
  offsetReset?.addEventListener('click', () => {
    freqGraph.setCurveOffset(curveSel?.value || 'measurement', 0);
    syncCurveDisplayControls();
    updateGraphLegend();
  });

  function resetGraphDisplayState() {
    freqGraph.resetDisplayState();
    document.getElementById('graph-show-combined')?.classList.add('active');
    document.getElementById('graph-show-individual')?.classList.remove('active');
    document.getElementById('graph-pref-bounds')?.classList.remove('active');
    document.getElementById('graph-delta')?.classList.remove('active');
    document.getElementById('graph-spectrum')?.classList.remove('active');
    graphSpectrumEnabled = false;
    freqGraph.setSpectrumAnalyser(null);
    smoothBtn.textContent = 'Smooth';
    smoothBtn.title = 'FR Smoothing: None';
    smoothBtn.classList.remove('active');
    yScaleBtn.title = 'Y-axis: +/-30 dB';
    graphNormalizeScope = null;
    syncNormalizeControls({ mode: 'hz', hz: 1000 });
    if (baselineSel) baselineSel.value = 'none';
    if (curveSel) curveSel.value = 'measurement';
    freqGraph.setDrawMode(false);
    document.getElementById('graph-draw-eq')?.classList.remove('active');
    syncCurveDisplayControls();
    refreshPreferenceBounds();
    updateGraphLegend();
    showToast('Graph display reset', 'success');
  }
  syncCurveDisplayControls();

  document.getElementById('graph-screenshot').addEventListener('click', () => {
    const ok = freqGraph.saveScreenshot();
    showToast(ok ? 'Graph saved as PNG' : 'Screenshot failed', ok ? 'success' : 'error');
  });

  document.getElementById('graph-load-meas').addEventListener('click', () => {
    document.getElementById('btn-import-trace').click();
  });

  const drawBtn = document.getElementById('graph-draw-eq');

  drawBtn?.addEventListener('click', () => {
    const on = freqGraph.setDrawMode(!freqGraph.drawMode);
    drawBtn.classList.toggle('active', on);
    showToast(on ? 'Draw mode on: drag on the graph to create GraphicEQ bands' : 'Draw mode off', 'info');
  });

  freqGraph.onDrawComplete = (bands) => {
    if (!bands?.length || !graphicEQ) return;
    pushUndo();
    graphicEQ.setBands(bands, true);
    appState.config.graphicEQ = graphicEQ.getConfig();
    freqGraph.setGraphicEQ(appState.config.graphicEQ);
    syncGraphicEQControls();
    updateGraphLegend();
    markDirty();
    audioPlayer?.refreshEQ();
    openEqualizer('graphic');
    showToast(`Drawn GraphicEQ applied (${bands.length} bands)`, 'success');
  };

  initGraphToolbarLayout();
  updateGraphLegend();
}

function getActiveGearCapabilities() {
  const measurement = freqGraph?.measurementMeta || null;
  const target = freqGraph?.targetMeta || null;
  const selected = selectedSquigSource || null;
  const type = measurement?.sourceType || selected?.type || target?.sourceType || 'generic';
  const normalizedType = String(type || 'generic').toLowerCase();
  const sourceName = measurement?.sourceName || selected?.name || target?.sourceName || 'this gear';
  const isExplicitNon711 = ['5128', 'headphones', 'earbuds'].includes(normalizedType);
  const is711Like = ['iems', '711', 'generic', 'unknown'].includes(normalizedType);
  const hasMeasurement = !!freqGraph?.measurementData;
  const hasTarget = !!freqGraph?.targetData;
  const unrestricted = !!target?.allowUnsafeMatch;
  const squigDeltaReady = measurement?.source === 'squig'
    ? measurement.deltaReady === true
    : selected?.id
      ? selected.deltaReady === true
      : true;

  return {
    type,
    preferenceBounds: is711Like && !isExplicitNon711,
    preferenceReason: `Preference bounds are currently limited to 711/IEM-style targets. ${sourceName} is ${type}.`,
    delta: hasMeasurement && hasTarget && (squigDeltaReady || unrestricted),
    deltaReason: !hasMeasurement || !hasTarget
      ? 'Load a measurement and target before showing delta.'
      : `${sourceName} does not declare delta support for this gear/source. Enable Free reviewer targets to compare anyway.`,
  };
}

function syncGraphFeatureControls() {
  if (!freqGraph) return;
  const caps = getActiveGearCapabilities();
  const prefBtn = document.getElementById('graph-pref-bounds');
  const deltaBtn = document.getElementById('graph-delta');

  if (prefBtn) {
    prefBtn.style.display = caps.preferenceBounds ? '' : 'none';
    prefBtn.title = caps.preferenceBounds ? 'Toggle 711/IEM preference bounds' : caps.preferenceReason;
    if (!caps.preferenceBounds && freqGraph.prefBoundsVisible) {
      freqGraph.prefBoundsVisible = false;
      prefBtn.classList.remove('active');
      freqGraph.render();
    }
  }

  if (deltaBtn) {
    deltaBtn.style.display = caps.delta ? '' : 'none';
    deltaBtn.title = caps.delta ? 'Show delta (measurement - target)' : caps.deltaReason;
    if (!caps.delta && freqGraph.showDelta) {
      freqGraph.setShowDelta(false);
      deltaBtn.classList.remove('active');
    }
  }
}

function updateGraphLegend() {
  syncGraphFeatureControls();
  const legend = document.getElementById('graph-legend');
  if (legend) {
    const items = [];
    const visible = freqGraph.curveVisibility || {};
    const offsets = freqGraph.curveOffsets || {};
    const offsetSuffix = (key) => {
      const db = offsets[key] || 0;
      return Math.abs(db) >= 0.05 ? ` (${db >= 0 ? '+' : ''}${db.toFixed(1)} dB)` : '';
    };
    const measurementMeta = freqGraph.measurementMeta || {};
    if (freqGraph.measurementData && visible.measurement !== false) {
      items.push({
        color: freqGraph.curveColors?.measurement || measurementMeta.color || '#8ab4ff',
        label: `${measurementMeta.label || 'Measurement'}${offsetSuffix('measurement')}`,
        curveKey: 'measurement',
      });
    }
    if (freqGraph.targetData && visible.target !== false) {
      items.push({ color: freqGraph.curveColors?.target || '#34d399', label: `Target${offsetSuffix('target')}`, style: 'dashed', curveKey: 'target' });
    }
    if (freqGraph.measurementData && visible.corrected !== false && appState?.config?.filters?.some(f => f.enabled && !f.isEffect)) {
      items.push({ color: freqGraph.curveColors?.corrected || '#fb923c', label: `Corrected${offsetSuffix('corrected')}`, style: 'dotdash', curveKey: 'corrected' });
    }
    if (freqGraph.graphicEQ?.bands?.some(b => Math.abs(b.gain) > 0.001)) {
      items.push({ color: '#22d3ee', label: 'Graphic EQ', style: 'dashed' });
    }
    if (freqGraph.showDelta && freqGraph.measurementData && freqGraph.targetData) {
      const compatibility = freqGraph.getCurveCompatibility?.();
      if (compatibility?.ok) {
        items.push({ color: '#ef4444', label: 'Δ (meas − aligned target)', style: 'band' });
      } else {
        items.push({ color: '#f59e0b', label: 'Δ blocked: curve mismatch', style: 'dashed' });
      }
    }
    if (freqGraph.spectrumAnalyser) {
      items.push({ color: '#22d3ee', label: 'Live FFT', style: 'band' });
    }
    if (visible.eq !== false) items.push({ gradient: true, label: `EQ Curve${offsetSuffix('eq')}` });
    if (freqGraph.baselineMode && freqGraph.baselineMode !== 'none') {
      const label = freqGraph.baselineMode === 'target' ? 'Compensated to target' : 'Compensated to measurement';
      items.push({ color: '#a3e635', label, style: 'dashed' });
    }
    items.push({
      color: '#38bdf8',
      label: graphNormalizeScope?.name
        ? `Norm: ${graphNormalizeScope.name} ${describeGraphNormalization()}`
        : `Norm: ${describeGraphNormalization()}`,
      style: 'band',
    });
    if (freqGraph.prefBoundsVisible) items.push({ color: '#fbbf24', label: 'Pref. Bounds', style: 'dashed' });
    legend.innerHTML = items.map(i => {
      const color = escapeCssColor(i.color);
      const label = escapeHtml(i.label);
      let swatch;
      if (i.gradient) {
        swatch = '<div class="legend-line" style="background:linear-gradient(90deg,#00d4ff,#7c3aed,#ec4899);"></div>';
      } else if (i.style === 'dashed') {
        swatch = `<div class="legend-line" style="background:none;border-top:2px dashed ${color};"></div>`;
      } else if (i.style === 'dotdash') {
        swatch = `<div class="legend-line" style="background:none;border-top:2px dotted ${color};"></div>`;
      } else if (i.style === 'band') {
        swatch = `<div class="legend-line" style="background:${color}33;border-top:1px solid ${color};border-bottom:1px solid ${color};"></div>`;
      } else {
        swatch = `<div class="legend-line" style="background:${color};"></div>`;
      }
      const colorPicker = i.curveKey
        ? `<label class="legend-color-label" title="Click to change ${label} color"><input type="color" class="legend-color-input" data-curve="${escapeHtml(i.curveKey)}" value="${color}"></label>`
        : '';
      return `<div class="graph-legend-item">${swatch}${label}${colorPicker}</div>`;
    }).join('');
  }
  updateAutoEQButtonState();

  document.getElementById('graph-legend')?.addEventListener('change', (e) => {
    if (e.target.classList.contains('legend-color-input')) {
      freqGraph.setCurveColor(e.target.dataset.curve, e.target.value);
      updateGraphLegend();
    }
  });
}

// ═══════════════════════════════════════════════════════════
// NAVIGATION
// ═══════════════════════════════════════════════════════════
function initNavigation() {
  const tabs   = document.querySelectorAll('.tab');
  const panels = document.querySelectorAll('.panel');

  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.tab;
      tabs.forEach(t => t.classList.remove('active'));
      panels.forEach(p => p.classList.remove('active'));
      tab.classList.add('active');
      const panel = document.getElementById(`panel-${target}`);
      if (panel) panel.classList.add('active');
    });
  });
}

// ═══════════════════════════════════════════════════════════
// TOP BAR
// ═══════════════════════════════════════════════════════════
function initEQModeSelector() {
  const select = document.getElementById('eq-type-select');
  if (!select) return;

  select.addEventListener('change', (e) => {
    showEQMode(e.target.value);
  });
  showEQMode(select.value || currentEQMode);
}

function showEQMode(mode = 'parametric') {
  currentEQMode = mode === 'graphic' ? 'graphic' : 'parametric';

  const select = document.getElementById('eq-type-select');
  if (select) select.value = currentEQMode;

  document.getElementById('eq-parametric-view')
    ?.classList.toggle('active', currentEQMode === 'parametric');
  document.getElementById('eq-graphic-view')
    ?.classList.toggle('active', currentEQMode === 'graphic');

  if (currentEQMode === 'graphic') syncGraphicEQControls();
}

function openEqualizer(mode = currentEQMode) {
  document.querySelector('[data-tab="eq"]')?.click();
  showEQMode(mode);
}

function initTopBar() {
  const preampSlider = document.getElementById('preamp-slider');
  const preampValue  = document.getElementById('preamp-value');
  const clipDot      = document.getElementById('clip-dot');

  preampSlider.addEventListener('input', (e) => {
    if (document.getElementById('auto-preamp-enabled').checked) {
      document.getElementById('auto-preamp-enabled').checked = false;
    }
    const val = parseFloat(e.target.value);
    appState.config.preamp = val;
    preampValue.textContent = `${val >= 0 ? '+' : ''}${val.toFixed(1)} dB`;
    freqGraph.setPreamp(val);
    clipDot.className = 'clip-dot' + (val > 6 ? ' danger' : val > 0 ? ' warn' : '');
    markDirty();
  });

  document.getElementById('auto-preamp-enabled').addEventListener('change', (e) => {
    if (e.target.checked) applyAutoPreamp();
  });

  initDeviceSelector();
  initAutoSaveAPOToggle();
  document.getElementById('btn-save').addEventListener('click', saveConfig);
  document.getElementById('btn-import').addEventListener('click', importConfig);
  document.getElementById('btn-export').addEventListener('click', () => exportAdvancedEQ('apo'));
  document.getElementById('config-path-btn').addEventListener('click', changeConfigPath);
  document.getElementById('btn-undo').addEventListener('click', undo);
  document.getElementById('btn-redo').addEventListener('click', redo);

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); undo(); }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || (e.shiftKey && e.key === 'z'))) { e.preventDefault(); redo(); }
    if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); saveConfig(); }
    if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) { e.preventDefault(); applyZoom(getZoomIdx() + 1); }
    if ((e.ctrlKey || e.metaKey) && e.key === '-') { e.preventDefault(); applyZoom(getZoomIdx() - 1); }
    if ((e.ctrlKey || e.metaKey) && e.key === '0') { e.preventDefault(); applyZoom(ZOOM_DEFAULT_IDX); }
  });
}

function initAutoSaveAPOToggle() {
  const toggle = document.getElementById('auto-save-apo-enabled');
  if (!toggle) return;

  toggle.checked = getAutoSaveAPOEnabled();
  updateSaveModeLabel(toggle.checked);

  toggle.addEventListener('change', () => {
    setAutoSaveAPOEnabled(toggle.checked);
    updateSaveModeLabel(toggle.checked);

    if (toggle.checked) {
      showToast('Auto Save to APO enabled', 'info');
      if (appState.dirty) scheduleAutoApply();
    } else {
      if (autoApplyTimer) {
        clearTimeout(autoApplyTimer);
        autoApplyTimer = null;
      }
      autoApplyPending = false;
      updateStatus(appState.dirty ? 'Unsaved changes' : 'Manual save mode');
      showToast('Manual Save to APO enabled', 'info');
    }
  });
}

function getAutoSaveAPOEnabled() {
  return Profiles.getSetting('autoSaveApo') !== false;
}

function setAutoSaveAPOEnabled(enabled) {
  Profiles.setSetting('autoSaveApo', Boolean(enabled));
}

function updateSaveModeLabel(enabled) {
  const label = document.querySelector('.save-mode-text');
  if (label) label.textContent = enabled ? 'Auto Save' : 'Manual Save';
  const toggle = document.getElementById('auto-save-apo-enabled');
  if (toggle) {
    toggle.title = enabled
      ? 'Every change is saved to Equalizer APO automatically'
      : 'Changes wait until you press Save to APO';
  }
}

function initDeviceSelector() {
  const select = document.getElementById('device-select');
  if (!select) return;

  renderDeviceSelector(appState.config.device || 'all');
  renderDeviceSavedState();
  initDeviceManager();
  refreshAudioDeviceOptions({ silent: true });

  select.addEventListener('change', async () => {
    const selected = getSelectedDeviceChoice();
    const profile = Profiles.getDeviceProfile(selected.value);

    if (getDeviceAutoSwitchEnabled() && profile?.eq) {
      pushUndo();
      const summary = applyDeviceProfile(profile, selected.value);
      renderDeviceSelector(selected.value);
      renderDeviceSavedState();
      await applyDeviceSelectionToApo(profile.name || selected.label);
      showToast(`Restored ${profile.name || selected.label}: ${summary.text}`, 'success');
      return;
    }

    appState.config.device = selected.value === 'all' ? null : selected.value;
    renderDeviceSavedState();
    await applyDeviceSelectionToApo(selected.label);
  });

  document.getElementById('btn-device-save-preset')?.addEventListener('click', saveCurrentDevicePreset);
  document.getElementById('btn-device-refresh')?.addEventListener('click', () => refreshAudioDeviceOptions({ silent: false }));

  const autoToggle = document.getElementById('device-auto-switch-enabled');
  if (autoToggle) {
    autoToggle.checked = getDeviceAutoSwitchEnabled();
    autoToggle.addEventListener('change', () => {
      setDeviceAutoSwitchEnabled(autoToggle.checked);
      showToast(autoToggle.checked ? 'Device auto-switch enabled' : 'Device auto-switch disabled', 'info');
    });
  }

  navigator.mediaDevices?.addEventListener?.('devicechange', () => {
    refreshAudioDeviceOptions({ silent: true });
  });
}

// Device state is stored as full profiles (EQ + settings) via src/state/profiles.js.
// These wrappers keep the call sites in this file small and give the renderer a
// single vocabulary for "what is saved for this device".
function getDevicePresets() {
  return Profiles.getDeviceProfiles();
}

function getDeviceAutoSwitchEnabled() {
  return Profiles.getSetting('deviceAutoSwitch') === true;
}

function setDeviceAutoSwitchEnabled(enabled) {
  Profiles.setSetting('deviceAutoSwitch', Boolean(enabled));
}

async function refreshAudioDeviceOptions({ silent = true } = {}) {
  if (!window.apoAPI?.listAudioDevices) {
    if (!silent) showToast('Device listing is available in the desktop app', 'warning');
    return;
  }

  const select = document.getElementById('device-select');
  const current = select?.value || appState.config.device || 'all';
  try {
    const result = await window.apoAPI.listAudioDevices();
    apoAudioDevices = Array.isArray(result?.devices) ? result.devices : [];
    renderDeviceSelector(current);
    renderDeviceSavedState();
    if (!silent) showToast(`Found ${apoAudioDevices.length} Windows audio device${apoAudioDevices.length === 1 ? '' : 's'}`, 'success');
  } catch (err) {
    apoAudioDevices = [];
    renderDeviceSelector(current);
    if (!silent) showToast(`Device refresh failed: ${err.message}`, 'error');
  }
}

function renderDeviceSelector(preferred = null) {
  const select = document.getElementById('device-select');
  if (!select) return;

  const presets = getDevicePresets();
  const names = new Map();
  for (const [key, preset] of Object.entries(presets)) {
    if (key && key !== 'all') names.set(key, preset?.name || preset?.device || key);
  }
  if (appState.config.device && appState.config.device !== 'all') {
    const key = normalizeDevicePresetKey(appState.config.device);
    names.set(key, appState.config.device);
  }

  const target = preferred || appState.config.device || select.value || 'all';
  const targetKey = normalizeDevicePresetKey(target);
  select.innerHTML = '<option value="all">All Devices</option>';

  const groups = new Map();
  for (const device of apoAudioDevices) {
    if (!device?.apoValue) continue;
    const groupName = device.flowLabel || (device.flow === 'recording' ? 'Recording devices' : 'Playback devices');
    if (!groups.has(groupName)) groups.set(groupName, []);
    groups.get(groupName).push(device);
  }

  for (const [groupName, devices] of groups.entries()) {
    const optgroup = document.createElement('optgroup');
    optgroup.label = groupName;
    for (const device of devices.sort((a, b) => String(a.name).localeCompare(String(b.name)))) {
      const opt = document.createElement('option');
      opt.value = device.apoValue;
      opt.dataset.displayName = device.name || device.apoValue;
      opt.dataset.deviceValue = device.apoValue;
      opt.textContent = `${device.name || device.apoValue}${device.active ? '' : ' (disabled)'}`;
      opt.title = device.apoValue;
      optgroup.appendChild(opt);
      names.delete(normalizeDevicePresetKey(device.apoValue));
    }
    select.appendChild(optgroup);
  }

  const remainingProfiles = [...names.entries()]
    .filter(([key]) => key !== 'all')
    .sort((a, b) => a[1].localeCompare(b[1]));
  if (remainingProfiles.length) {
    const optgroup = document.createElement('optgroup');
    optgroup.label = 'Saved / custom devices';
    for (const [key, name] of remainingProfiles) {
      const opt = document.createElement('option');
      opt.value = presets[key]?.device || key;
      opt.dataset.displayName = name;
      opt.dataset.deviceValue = presets[key]?.device || key;
      opt.textContent = presets[key]?.eq ? `${name} • saved` : name;
      opt.title = presets[key]?.device || key;
      optgroup.appendChild(opt);
    }
    select.appendChild(optgroup);
  }

  const hasTarget = [...select.options].some(option => normalizeDevicePresetKey(option.value) === targetKey);
  if (!hasTarget && targetKey !== 'all') {
    const opt = document.createElement('option');
    opt.value = target;
    opt.dataset.displayName = target;
    opt.dataset.deviceValue = target;
    opt.textContent = `${target} • current`;
    opt.title = target;
    select.appendChild(opt);
  }

  select.value = targetKey === 'all' ? 'all' : target;
}

function saveCurrentDevicePreset() {
  const selected = getSelectedDeviceChoice();
  const isAllDevices = Profiles.deviceKey(selected.value) === 'all';

  // "All Devices" is a valid target — it stores the global default setup, so it
  // saves directly instead of demanding a name. Named devices use their own label.
  const displayName = isAllDevices ? 'All Devices' : (selected.label || selected.value);
  const deviceValue = isAllDevices ? 'all' : selected.value;
  const config = snapshotCurrentConfig();
  config.device = deviceValue;

  // Save the *whole* state for this device — EQ plus every profile-scope
  // setting — so switching devices restores the full setup, not just filters.
  const profile = Profiles.createProfile(
    displayName,
    config,
    Profiles.captureSettings('profile'),
    { device: deviceValue, eqMode: currentEQMode }
  );
  Profiles.setDeviceProfile(deviceValue, profile);

  // The config uses null (not the string 'all') for the global target.
  appState.config.device = isAllDevices ? null : deviceValue;
  renderDeviceSelector(deviceValue);
  renderDeviceSavedState();
  applyDeviceSelectionToApo(displayName).then(() => {
    const summary = Profiles.summarizeProfile(profile);
    showToast(`Saved for ${displayName}: ${summary.text}`, 'success');
  });
}

/**
 * Apply a saved device profile: EQ config first, then its settings.
 * Returns the summary so callers can tell the user what was restored.
 */
function applyDeviceProfile(profile, deviceValue) {
  const nextConfig = JSON.parse(JSON.stringify(profile.eq || {}));
  nextConfig.device = !deviceValue || deviceValue === 'all' ? null : deviceValue;
  applyConfigObject(nextConfig);

  const applied = Profiles.applySettings(profile.settings || {});
  if (applied.includes('autoSaveApo')) syncAutoSaveApoToggle();
  if (applied.includes('deviceAutoSwitch')) {
    const toggle = document.getElementById('device-auto-switch-enabled');
    if (toggle) toggle.checked = getDeviceAutoSwitchEnabled();
  }
  return Profiles.summarizeProfile(profile);
}

/** Keep the Auto/Manual save toggle in sync with stored settings. */
function syncAutoSaveApoToggle() {
  const enabled = getAutoSaveAPOEnabled();
  const toggle = document.getElementById('auto-save-apo-enabled');
  if (toggle) toggle.checked = enabled;
  updateSaveModeLabel(enabled);
}

async function applyDeviceSelectionToApo(label = '') {
  updateRawConfigEditor();
  appState.dirty = true;
  if (autoApplyTimer) {
    clearTimeout(autoApplyTimer);
    autoApplyTimer = null;
  }

  if (!window.apoAPI) {
    updateStatus('Device changed');
    return;
  }

  const saved = await saveConfig({ silent: true, skipUndo: true });
  const target = label && label !== 'all' ? label : 'all devices';
  if (saved) {
    showToast(`APO target updated: ${target}`, 'success');
  } else {
    showToast('APO target change could not be saved', 'error');
  }
}

function getSelectedDeviceChoice() {
  const select = document.getElementById('device-select');
  const option = select?.selectedOptions?.[0];
  const value = option?.dataset.deviceValue || select?.value || 'all';
  const label = option?.dataset.displayName || option?.textContent?.replace(/\s•\s.*$/, '') || value;
  return { value, label };
}

function normalizeDevicePresetKey(value) {
  return Profiles.deviceKey(value);
}

// ─── Device saved-state visibility ───────────────────────────────────────────

/** Pill next to the device selector: what is saved for the current device. */
function renderDeviceSavedState() {
  const el = document.getElementById('device-saved-state');
  if (!el) return;
  const selected = getSelectedDeviceChoice();
  const profile = Profiles.getDeviceProfile(selected.value);
  const summary = Profiles.summarizeProfile(profile);

  el.textContent = summary.exists ? `Saved: ${summary.text}` : 'Not saved';
  el.classList.toggle('is-saved', summary.exists);
  el.title = summary.exists
    ? `${selected.label} — saved ${new Date(summary.updatedAt).toLocaleString()}` +
      (summary.settings.length ? `\nSettings: ${summary.settings.join(', ')}` : '\nNo settings stored')
    : `Nothing saved for ${selected.label} yet. Press Save to store the current EQ and settings.`;
}

function initDeviceManager() {
  const backdrop = document.getElementById('device-manager');
  const list = document.getElementById('device-manager-list');
  if (!backdrop || !list) return;

  const close = () => { backdrop.style.display = 'none'; };
  const open = () => { renderDeviceManager(); backdrop.style.display = 'flex'; };

  document.getElementById('btn-device-manage')?.addEventListener('click', open);
  document.getElementById('btn-device-manager-close')?.addEventListener('click', close);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && backdrop.style.display !== 'none') close();
  });

  // Delegated actions (CSP-safe: no inline handlers).
  list.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-device-action]');
    if (!btn) return;
    const key = btn.dataset.deviceKey;
    const action = btn.dataset.deviceAction;

    if (action === 'apply') {
      const profile = Profiles.getDeviceProfile(key);
      if (!profile) return;
      pushUndo();
      const summary = applyDeviceProfile(profile, key);
      appState.config.device = key === 'all' ? null : key;
      renderDeviceSelector(key);
      renderDeviceSavedState();
      renderDeviceManager();
      markDirty();
      showToast(`Applied ${profile.name}: ${summary.text}`, 'success');
    } else if (action === 'delete') {
      Profiles.deleteDeviceProfile(key);
      renderDeviceSelector(appState.config.device || 'all');
      renderDeviceSavedState();
      renderDeviceManager();
      showToast('Removed saved device setup', 'info');
    }
  });
}

function renderDeviceManager() {
  const list = document.getElementById('device-manager-list');
  if (!list) return;

  const saved = Profiles.getDeviceProfiles();
  const currentKey = Profiles.deviceKey(getSelectedDeviceChoice().value);

  // Show every known device — those with saved state and those without — so the
  // user can see coverage at a glance, not just what happens to be stored.
  const rows = new Map();
  rows.set('all', { key: 'all', label: 'All Devices', connected: true });
  for (const device of apoAudioDevices) {
    if (!device?.apoValue) continue;
    rows.set(Profiles.deviceKey(device.apoValue), {
      key: Profiles.deviceKey(device.apoValue),
      label: device.name || device.apoValue,
      connected: device.active !== false,
      flow: device.flowLabel || '',
    });
  }
  for (const [key, profile] of Object.entries(saved)) {
    if (!rows.has(key)) {
      rows.set(key, { key, label: profile.name || key, connected: false, offline: true });
    }
  }

  list.innerHTML = [...rows.values()].map(row => {
    const summary = Profiles.summarizeProfile(saved[row.key]);
    const isCurrent = row.key === currentKey;
    const statusClass = summary.exists ? 'is-saved' : 'is-empty';
    const when = summary.exists
      ? `Updated ${new Date(summary.updatedAt).toLocaleString()}`
      : 'No EQ or settings stored for this device yet';
    const settingsLine = summary.exists && summary.settings.length
      ? `<div class="device-row-settings">Settings: ${escapeHtml(summary.settings.join(', '))}</div>`
      : (summary.exists ? '<div class="device-row-settings device-row-muted">No settings stored</div>' : '');

    return `
      <div class="device-row ${statusClass}${isCurrent ? ' is-current' : ''}">
        <div class="device-row-main">
          <div class="device-row-title">
            <span class="device-row-name">${escapeHtml(row.label)}</span>
            ${isCurrent ? '<span class="device-row-badge is-current-badge">current</span>' : ''}
            ${row.offline ? '<span class="device-row-badge">not connected</span>' : ''}
            ${!row.connected && !row.offline ? '<span class="device-row-badge">disabled</span>' : ''}
          </div>
          <div class="device-row-summary">${escapeHtml(summary.exists ? summary.text : 'Nothing saved')}</div>
          ${settingsLine}
          <div class="device-row-when">${escapeHtml(when)}</div>
        </div>
        <div class="device-row-actions">
          ${summary.exists ? `
            <button class="btn-ghost" data-device-action="apply" data-device-key="${escapeHtml(row.key)}">Apply</button>
            <button class="btn-ghost danger-soft" data-device-action="delete" data-device-key="${escapeHtml(row.key)}">Clear</button>
          ` : '<span class="device-row-hint">Select it, then press Save</span>'}
        </div>
      </div>`;
  }).join('');
}

function initWindowControls() {
  document.getElementById('btn-minimize')?.addEventListener('click', () => window.windowAPI?.minimize());
  document.getElementById('btn-maximize')?.addEventListener('click', () => window.windowAPI?.maximize());
  document.getElementById('btn-close')?.addEventListener('click', () => window.windowAPI?.close());
}

function initAboutPanel() {
  document.getElementById('about-current-version')?.replaceChildren(document.createTextNode(`v${APP_VERSION}`));
  document.getElementById('about-version-detail')?.replaceChildren(document.createTextNode(`v${APP_VERSION}`));

  document.getElementById('btn-about-github')?.addEventListener('click', () => openExternalUrl(GITHUB_REPO_URL));
  document.getElementById('btn-about-releases')?.addEventListener('click', () => openExternalUrl(`${GITHUB_REPO_URL}/releases`));
  document.getElementById('btn-check-updates')?.addEventListener('click', () => checkForUpdates({ silent: false }));
  document.getElementById('btn-download-update')?.addEventListener('click', () => downloadUpdate());
  document.getElementById('btn-install-update')?.addEventListener('click', () => installUpdate());
  document.getElementById('btn-open-release')?.addEventListener('click', () => {
    openExternalUrl(latestUpdateRelease?.html_url || `${GITHUB_REPO_URL}/releases/latest`);
  });
  document.getElementById('btn-backup-data')?.addEventListener('click', () => backupUserData());
  document.getElementById('btn-restore-data')?.addEventListener('click', () => restoreUserData());
  document.getElementById('btn-open-backups')?.addEventListener('click', () => openBackupFolder());
}

function initUpdateChecker() {
  if (window.apoAPI?.onUpdaterStatus) {
    window.apoAPI.onUpdaterStatus(applyUpdaterState);
  }
  checkForUpdates({ silent: true });
  window.setInterval(() => checkForUpdates({ silent: true }), UPDATE_CHECK_INTERVAL_MS);
}

async function checkForUpdates({ silent = false } = {}) {
  setUpdateStatus('Checking for updates...', 'Checking...', 'checking');
  try {
    if (window.apoAPI?.checkForUpdates) {
      const state = await window.apoAPI.checkForUpdates();
      applyUpdaterState(state);
      if (!silent && state?.status === 'current') showToast('Neon Equalizer is up to date', 'success');
      if (!silent && state?.status === 'available') showToast(`Update available: v${state.latestVersion}`, 'info');
      return;
    }

    const release = await fetchLatestGitHubRelease();
    latestUpdateRelease = release;
    const latestVersion = normalizeVersion(release.tag_name || release.name || '');
    const versionDelta = compareVersions(latestVersion, APP_VERSION);
    const hasUpdate = versionDelta > 0;
    const statusText = hasUpdate
      ? `Update available: v${latestVersion}. Open the release to download the installer or portable build.`
      : versionDelta < 0
        ? `This local build is newer than the latest GitHub release. Last checked ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`
      : `You are up to date. Last checked ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`;

    setUpdateStatus(statusText, latestVersion ? `v${latestVersion}` : 'Unknown', hasUpdate ? 'available' : 'current');
    setUpdateButtons({ status: hasUpdate ? 'available' : 'current', canAutoInstall: false });

    if (hasUpdate && silent) showToast(`Neon Equalizer v${latestVersion} is available`, 'info');
    if (!hasUpdate && !silent) showToast('Neon Equalizer is up to date', 'success');
    if (hasUpdate && !silent) showToast(`Update available: v${latestVersion}`, 'info');
  } catch (err) {
    setUpdateStatus(`Update check failed: ${err.message}`, 'Unavailable', 'error');
    if (!silent) showToast(`Update check failed: ${err.message}`, 'error');
  }
}

async function downloadUpdate() {
  if (!window.apoAPI?.downloadUpdate || !currentUpdaterState?.canAutoInstall) {
    openExternalUrl(latestUpdateRelease?.html_url || `${GITHUB_REPO_URL}/releases/latest`);
    return;
  }
  const state = await window.apoAPI.downloadUpdate();
  applyUpdaterState(state);
}

async function installUpdate() {
  if (!window.apoAPI?.installUpdate) return;
  const state = await window.apoAPI.installUpdate();
  applyUpdaterState(state);
}

async function backupUserData() {
  if (!window.apoAPI?.backupUserData) {
    showToast('User data backup is available in the desktop app', 'warning');
    return;
  }
  const result = await window.apoAPI.backupUserData();
  if (result?.canceled) return;
  if (result?.success) {
    setDataStatus(`Backup saved: ${result.path}`);
    showToast('User data backup saved', 'success');
  } else {
    setDataStatus(`Backup failed: ${result?.error || 'unknown error'}`);
    showToast(`Backup failed: ${result?.error || 'unknown error'}`, 'error');
  }
}

async function restoreUserData() {
  if (!window.apoAPI?.restoreUserData) {
    showToast('User data restore is available in the desktop app', 'warning');
    return;
  }
  const ok = window.confirm('Restore user data from a backup? Neon Equalizer will create a safety backup, restore the selected data, then restart.');
  if (!ok) return;
  const result = await window.apoAPI.restoreUserData();
  if (result?.canceled) return;
  if (result?.success) {
    setDataStatus('Restoring backup. The app will restart.');
    showToast('Restoring user data...', 'info');
  } else {
    setDataStatus(`Restore failed: ${result?.error || 'unknown error'}`);
    showToast(`Restore failed: ${result?.error || 'unknown error'}`, 'error');
  }
}

async function openBackupFolder() {
  const result = await window.apoAPI?.openBackupFolder?.();
  if (result?.success) {
    setDataStatus(`Backup folder: ${result.path}`);
  } else if (result?.error) {
    showToast(`Could not open backup folder: ${result.error}`, 'error');
  }
}

async function fetchLatestGitHubRelease() {
  if (window.apoAPI?.fetchText) {
    const result = await window.apoAPI.fetchText(GITHUB_RELEASES_API, {
      timeout: 10000,
      headers: { accept: 'application/vnd.github+json' },
      userAgent: `NeonEqualizer/${APP_VERSION}`
    });
    if (!result?.ok) throw new Error(result?.error || `GitHub returned ${result?.status || 'no response'}`);
    return JSON.parse(result.text);
  }

  const response = await fetch(GITHUB_RELEASES_API, {
    headers: { accept: 'application/vnd.github+json' }
  });
  if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
  return response.json();
}

function applyUpdaterState(state = {}) {
  currentUpdaterState = state;
  const latest = state.latestVersion ? `v${normalizeVersion(state.latestVersion)}` : (state.status === 'current' ? `v${APP_VERSION}` : 'Unknown');
  setUpdateStatus(state.message || 'Updater is ready.', latest, state.status);
  setUpdateButtons(state);
  setUpdateProgress(state.progress);
  if (state.status === 'available' && state.latestVersion) latestUpdateRelease = { html_url: state.releaseUrl || `${GITHUB_REPO_URL}/releases/latest` };
}

function setUpdateStatus(message, latestLabel, statusName = 'idle') {
  const latest = document.getElementById('about-latest-version');
  if (latest) latest.textContent = latestLabel;
  const status = document.getElementById('about-update-status');
  if (status) status.textContent = message;
  const pill = document.getElementById('about-update-pill');
  if (pill) {
    const labels = {
      available: 'Update ready',
      downloading: 'Downloading',
      downloaded: 'Ready to install',
      installing: 'Installing',
      checking: 'Checking',
      error: 'Needs attention',
      portable: 'Portable mode',
      manual: 'Manual mode',
      current: 'Up to date'
    };
    pill.textContent = labels[statusName] || 'Auto check enabled';
    pill.classList.toggle('update-ready', ['available', 'downloaded', 'current'].includes(statusName));
    pill.classList.toggle('update-working', ['checking', 'downloading', 'installing'].includes(statusName));
    pill.classList.toggle('update-error', ['error', 'portable', 'manual'].includes(statusName));
  }
}

function setUpdateButtons(state = {}) {
  const download = document.getElementById('btn-download-update');
  const install = document.getElementById('btn-install-update');
  const release = document.getElementById('btn-open-release');
  const hasInstallerUpdate = state.canAutoInstall && state.status === 'available';
  const hasDownloadedUpdate = state.canAutoInstall && state.status === 'downloaded';
  const showRelease = !state.canAutoInstall && ['available', 'manual', 'portable', 'error'].includes(state.status);
  if (download) {
    download.style.display = hasInstallerUpdate ? '' : 'none';
    download.disabled = state.status === 'downloading';
  }
  if (install) install.style.display = hasDownloadedUpdate ? '' : 'none';
  if (release) release.style.display = showRelease ? '' : 'none';
  document.getElementById('update-tab-badge')?.style.setProperty(
    'display',
    ['available', 'downloaded', 'error'].includes(state.status) ? '' : 'none'
  );
}

function setUpdateProgress(progress = null) {
  const wrap = document.getElementById('update-progress-wrap');
  const bar = document.getElementById('update-progress-bar');
  const label = document.getElementById('update-progress-label');
  const percent = Math.max(0, Math.min(100, Number(progress?.percent || 0)));
  if (wrap) wrap.style.display = progress ? '' : 'none';
  if (bar) bar.style.width = `${percent}%`;
  if (label) label.textContent = `${percent.toFixed(0)}%`;
}

function setDataStatus(message) {
  const el = document.getElementById('about-data-status');
  if (el) el.textContent = message;
}

function normalizeVersion(value) {
  return String(value || '').trim().replace(/^v/i, '').match(/\d+(?:\.\d+){0,3}/)?.[0] || '0.0.0';
}

function compareVersions(a, b) {
  const pa = normalizeVersion(a).split('.').map(n => parseInt(n, 10) || 0);
  const pb = normalizeVersion(b).split('.').map(n => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

async function openExternalUrl(url) {
  if (window.apoAPI?.openExternalUrl) {
    const result = await window.apoAPI.openExternalUrl(url);
    if (result?.success) return;
  }
  window.open(url, '_blank', 'noopener');
}

function initExternalLinks() {
  document.querySelectorAll('[data-external-link]').forEach(link => {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      openExternalUrl(link.href);
    });
  });
}

// ═══════════════════════════════════════════════════════════
// PARAMETRIC EQ
// ═══════════════════════════════════════════════════════════
function initParametricEQ() {
  const filterList = document.getElementById('filter-list');
  parametricEQ = new ParametricEQ(filterList, (filters) => {
    appState.config.filters = filters;
    freqGraph.setFilters(filters);
    applyAutoPreamp();
    updateFilterCount();
    markDirty();
    audioPlayer?.refreshEQ();
  });

  document.getElementById('btn-add-filter').addEventListener('click', () => {
    parametricEQ.addFilter();
  });

  document.getElementById('btn-reset-parametric')?.addEventListener('click', () => {
    pushUndo();
    appState.config.filters = [];
    appState.config.preamp = 0;
    // Only the parametric panel, graph, preamp readout and count changed.
    refresh(REFRESH.PARAMETRIC, REFRESH.GRAPH, REFRESH.PREAMP, REFRESH.COUNT);
    markDirty();
    audioPlayer?.refreshEQ();
    showToast('Parametric EQ reset', 'success');
  });

  document.getElementById('filter-preset-select').addEventListener('change', (e) => {
    if (e.target.value) {
      parametricEQ.loadPreset(e.target.value);
      e.target.value = '';
    }
  });

  // Audio Preview Player
  const apContainer = document.getElementById('audio-player-container');
  if (apContainer) {
    audioPlayer = new AudioPlayer(
      apContainer,
      () => parametricEQ.getFilters(),
      () => appState.config.preamp || 0
    );
    audioPlayer.onAnalyserChange = syncGraphSpectrumOverlay;
  }
}

function buildMeasurementMetaForPhone(phone, overrides = {}) {
  return {
    source: overrides.source || 'squig',
    label: overrides.label || 'Measurement',
    color: overrides.color || '#8ab4ff',
    width: overrides.width || 1.5,
    sourceId: phone?.sourceId || null,
    sourceName: phone?.sourceName || null,
    sourceType: phone?.sourceType || null,
    dataKind: overrides.dataKind || 'raw',
    gearName: phone?.name || null,
    deltaReady: phone?.deltaReady,
    path: phone?.files?.[0] || null,
  };
}

function buildTargetMeta(target, displayName, overrides = {}) {
  return {
    source: target.source || target.category || 'target',
    label: displayName || target.name || 'Target',
    sourceId: target.sourceId || target.source || null,
    sourceName: target.sourceName || target.category || null,
    sourceType: target.sourceType || 'generic',
    category: target.category || null,
    dataKind: 'target',
    allowCrossSource: !!(overrides.allowCrossSource || target.allowCrossSource),
    allowUnsafeMatch: !!(overrides.allowUnsafeMatch || target.allowUnsafeMatch),
    deltaReady: target.deltaReady,
    customized: !!overrides.customized,
    adjustmentLabel: overrides.adjustmentLabel || null,
    path: target.path || target.url || null,
  };
}

function sourceFromPhone(phone) {
  if (!phone?.sourceId) return null;
  return {
    id: phone.sourceId,
    name: phone.sourceName || phone.sourceId,
    type: phone.sourceType || 'unknown',
    baseUrl: phone.sourceBase || '',
    folder: phone.folder || '/',
    dataPath: phone.dataPath || '',
    color: phone.sourceColor || '#8ab4ff',
    icon: phone.sourceIcon || '',
    deltaReady: !!phone.deltaReady,
  };
}

function syncGraphSpectrumOverlay() {
  const analyser = graphSpectrumEnabled ? audioPlayer?.getAnalyserNode?.() : null;
  freqGraph?.setSpectrumAnalyser(analyser || null);
  updateGraphLegend();
}

// ═══════════════════════════════════════════════════════════
// GRAPHIC EQ
// ═══════════════════════════════════════════════════════════
function initGraphicEQ() {
  const container = document.getElementById('graphic-eq-container');
  const enabledToggle = document.getElementById('graphic-enabled');
  const bandsSelect = document.getElementById('graphic-bands-select');
  const frequenciesInput = document.getElementById('graphic-frequencies-input');
  graphicEQ = new GraphicEQ(container, (geqConfig) => {
    if (isApplyingConfig) return;
    appState.config.graphicEQ = geqConfig;
    freqGraph.setGraphicEQ(geqConfig);
    applyAutoPreamp();
    markDirty();
    syncGraphicEQControls();
  });

  enabledToggle?.addEventListener('change', (e) => {
    graphicEQ.setEnabled(e.target.checked);
  });
  bandsSelect?.addEventListener('change', (e) => {
    if (e.target.value === 'custom') {
      frequenciesInput?.focus();
      return;
    }
    graphicEQ.init(parseInt(e.target.value));
  });
  document.getElementById('btn-graphic-apply-frequencies')?.addEventListener('click', () => {
    const freqs = GraphicEQ.parseFrequencyList(frequenciesInput?.value || '');
    if (!freqs.length) {
      showToast('Type custom frequencies first, for example: 20, 60, 120, 1000', 'warning');
      return;
    }
    pushUndo();
    if (graphicEQ.setFrequencies(freqs, true)) {
      syncGraphicEQControls();
      showToast(`Applied ${graphicEQ.bands.length} custom Graphic EQ bands`, 'success');
    }
  });
  document.getElementById('btn-graphic-add-band')?.addEventListener('click', () => {
    const freqs = GraphicEQ.parseFrequencyList(frequenciesInput?.value || '');
    const fallback = graphicEQ.bands.length
      ? graphicEQ.bands[Math.floor(graphicEQ.bands.length / 2)].frequency
      : 1000;
    pushUndo();
    graphicEQ.addBand(freqs[freqs.length - 1] || fallback);
    syncGraphicEQControls();
    showToast('Graphic EQ band added', 'success');
  });
  document.getElementById('btn-graphic-smooth').addEventListener('click', () => {
    runGraphicEQAction(() => graphicEQ.smooth(), 'Graphic EQ smoothed');
  });
  document.getElementById('btn-graphic-invert')?.addEventListener('click', () => {
    runGraphicEQAction(() => graphicEQ.invert(), 'Graphic EQ inverted');
  });
  document.getElementById('btn-graphic-normalize')?.addEventListener('click', () => {
    const input = document.getElementById('graphic-normalize-freq');
    const frequency = Math.max(10, Math.min(24000, Number(input?.value) || 1000));
    if (input) input.value = String(Math.round(frequency));
    runGraphicEQAction(
      () => graphicEQ.normalizeAtFrequency(frequency, 0),
      `Graphic EQ normalized at ${formatHzLabel(frequency)}`
    );
  });
  document.getElementById('btn-graphic-reset').addEventListener('click', () => {
    runGraphicEQAction(() => graphicEQ.reset(), 'Graphic EQ reset');
  });
  document.getElementById('btn-graphic-import')?.addEventListener('click', importGraphicEQResponse);
  document.getElementById('btn-graphic-export')?.addEventListener('click', exportGraphicEQResponse);
}

function syncGraphicEQControls() {
  const enabledToggle = document.getElementById('graphic-enabled');
  if (enabledToggle && enabledToggle.checked !== graphicEQ.enabled) enabledToggle.checked = graphicEQ.enabled;
  const bandsSelect = document.getElementById('graphic-bands-select');
  if (bandsSelect) {
    const value = String(graphicEQ.bandCount);
    bandsSelect.value = [...bandsSelect.options].some(o => o.value === value) ? value : 'custom';
  }
  const frequenciesInput = document.getElementById('graphic-frequencies-input');
  if (frequenciesInput && document.activeElement !== frequenciesInput) {
    frequenciesInput.value = graphicEQ.getBands().map(b => b.frequency).join(', ');
  }
}

function runGraphicEQAction(action, message) {
  pushUndo();
  action();
  syncGraphicEQControls();
  showToast(message, 'success');
}

async function importGraphicEQResponse() {
  if (!window.apoAPI) {
    showToast('Graphic EQ import requires the desktop app', 'warning');
    return;
  }
  const file = await window.apoAPI.selectFile({
    filters: [
      { name: 'Frequency response', extensions: ['csv', 'txt', 'frd'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  });
  if (!file) return;

  const result = await window.apoAPI.readConfig(file);
  if (!result.content) {
    showToast(`Import failed: ${result.error || 'file could not be read'}`, 'error');
    return;
  }

  const bands = GraphicEQ.parseFrequencyResponse(result.content);
  if (!bands.length) {
    showToast('No frequency/gain pairs found in that file', 'warning');
    return;
  }

  pushUndo();
  graphicEQ.setBands(bands, true);
  syncGraphicEQControls();
  showToast(`Imported ${bands.length} Graphic EQ point${bands.length === 1 ? '' : 's'}`, 'success');
}

async function importAdvancedEQ(kind) {
  if (!window.apoAPI) {
    showToast('EQ import requires the desktop app', 'warning');
    return;
  }

  const file = await window.apoAPI.selectFile({
    filters: [
      { name: kind === 'wavelet' ? 'Wavelet / GraphicEQ' : 'Squig / APO EQ', extensions: ['txt', 'cfg', 'csv'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  });
  if (!file) return;

  const result = await window.apoAPI.readConfig(file);
  if (!result.content) {
    showToast(`Import failed: ${result.error || 'file could not be read'}`, 'error');
    return;
  }

  if (kind === 'wavelet') {
    const bands = GraphicEQ.parseFrequencyResponse(result.content);
    if (!bands.length) {
      showToast('No Wavelet GraphicEQ frequency/gain pairs found', 'warning');
      return;
    }
    applyImportedGraphicEQ(bands);
    return;
  }

  const imported = parseSquigEQText(result.content);
  if (imported.graphicEQ?.bands?.length && !imported.filters.length) {
    applyImportedGraphicEQ(imported.graphicEQ.bands);
    return;
  }
  if (!imported.filters.length) {
    showToast('No Squig/PEQ filters found in that file', 'warning');
    return;
  }
  applyImportedParametricEQ(imported);
}

function parseSquigEQText(text) {
  const parsed = parseConfig(text);
  if (parsed.filters.length || parsed.graphicEQ?.bands?.length) return parsed;

  const lines = String(text || '').split(/\r?\n/);
  const colors = generateFilterColors(32);
  const filters = [];
  let preamp = parsed.preamp || 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('*')) continue;

    const preampMatch = trimmed.match(/\bpreamp\b\D*([-+]?\d+(?:[.,]\d+)?)/i);
    if (preampMatch) {
      preamp = parseImportedNumber(preampMatch[1]);
      continue;
    }

    const type = normalizeImportedFilterType(trimmed);
    if (!type) continue;

    const frequency = extractImportedParam(trimmed, ['Fc', 'Freq', 'Frequency', 'Hz']);
    const gain = extractImportedParam(trimmed, ['Gain', 'dB']);
    const q = extractImportedParam(trimmed, ['Q']);
    const loose = trimmed.match(/[-+]?(?:\d+[\.,]?\d*|[\.,]\d+)(?:[eE][-+]?\d+)?/g)
      ?.map(parseImportedNumber)
      .filter(Number.isFinite) || [];

    const next = {
      id: `import_${Date.now()}_${filters.length}`,
      enabled: !/\bOFF\b/i.test(trimmed),
      type,
      frequency: frequency ?? loose[0],
      gain: gain ?? loose[1] ?? 0,
      q: q ?? loose[2] ?? 0.7,
      bw: null,
      color: colors[filters.length % colors.length],
      index: filters.length,
    };
    if (Number.isFinite(next.frequency) && next.frequency > 0) filters.push(next);
  }

  return { ...parsed, preamp, filters };
}

function normalizeImportedFilterType(line) {
  if (/\b(?:PK|PEQ|Peak|Peaking)\b/i.test(line)) return 'PK';
  if (/\b(?:LSQ|LS|Low\s*Shelf|Lowshelf)\b/i.test(line)) return 'LS';
  if (/\b(?:HSQ|HS|High\s*Shelf|Highshelf)\b/i.test(line)) return 'HS';
  return null;
}

function extractImportedParam(line, names) {
  for (const name of names) {
    const pattern = new RegExp(`\\b${name}\\b\\s*[:=]?\\s*([-+]?(?:\\d+[\\.,]?\\d*|[\\.,]\\d+)(?:[eE][-+]?\\d+)?)`, 'i');
    const match = line.match(pattern);
    if (match) return parseImportedNumber(match[1]);
  }
  return null;
}

function parseImportedNumber(value) {
  const normalized = String(value ?? '').trim().replace(',', '.');
  const number = Number(normalized);
  return Number.isFinite(number) ? number : null;
}

function applyImportedParametricEQ(imported) {
  pushUndo();
  appState.config.filters = imported.filters;
  appState.config.graphicEQ = null;
  appState.config.preamp = Number.isFinite(imported.preamp) ? imported.preamp : appState.config.preamp;
  parametricEQ.setFilters(appState.config.filters);
  freqGraph.setFilters(appState.config.filters);
  graphicEQ.reset();
  graphicEQ.setEnabled(true);
  freqGraph.setGraphicEQ(null);
  syncImportedPreamp();
  syncGraphicEQControls();
  updateFilterCount();
  updateGraphLegend();
  document.getElementById('raw-config-editor').value = serializeConfig(appState.config);
  openEqualizer('parametric');
  markDirty();
  audioPlayer?.refreshEQ();
  showToast(`Imported ${imported.filters.length} Squig PEQ filter${imported.filters.length === 1 ? '' : 's'}`, 'success');
}

function applyImportedGraphicEQ(bands) {
  pushUndo();
  graphicEQ.setBands(bands, true);
  appState.config.graphicEQ = graphicEQ.getConfig();
  freqGraph.setGraphicEQ(appState.config.graphicEQ);
  syncGraphicEQControls();
  updateGraphLegend();
  document.getElementById('raw-config-editor').value = serializeConfig(appState.config);
  openEqualizer('graphic');
  markDirty();
  audioPlayer?.refreshEQ();
  showToast(`Imported ${bands.length} Wavelet/GraphicEQ band${bands.length === 1 ? '' : 's'}`, 'success');
}

function syncImportedPreamp() {
  const preamp = appState.config.preamp || 0;
  const slider = document.getElementById('preamp-slider');
  if (slider) slider.value = preamp;
  const label = document.getElementById('preamp-value');
  if (label) label.textContent = `${preamp >= 0 ? '+' : ''}${preamp.toFixed(1)} dB`;
  freqGraph.setPreamp(preamp);
}

async function exportAdvancedEQ(kind) {
  if (kind === 'poweramp') {
    const xml = buildPowerampXML();
    if (!xml) return;
    if (window.apoAPI?.saveFile) {
      const result = await window.apoAPI.saveFile(xml, {
        title: 'Export Poweramp EQ',
        defaultPath: 'CustomEQ.pa_peq',
        filters: [{ name: 'Poweramp EQ', extensions: ['pa_peq'] }, { name: 'All Files', extensions: ['*'] }]
      });
      if (result?.success) { showToast('Poweramp EQ saved', 'success'); return; }
      if (result?.canceled) return;
    }
    const blob = new Blob([xml], { type: 'application/xml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'CustomEQ.pa_peq';
    a.click();
    URL.revokeObjectURL(a.href);
    showToast('Poweramp EQ downloaded', 'success');
    return;
  }

  if (kind === 'apo') {
    const text = serializeConfig(appState.config);
    if (window.apoAPI?.saveFile) {
      const result = await window.apoAPI.saveFile(text, {
        title: 'Export APO Config',
        defaultPath: 'config.txt',
        filters: [{ name: 'Config', extensions: ['txt', 'cfg'] }, { name: 'All Files', extensions: ['*'] }]
      });
      if (result?.success) { showToast('APO Config saved', 'success'); return; }
      if (result?.canceled) return;
    }
    try {
      await navigator.clipboard.writeText(text);
      showToast('APO Config copied to clipboard', 'success');
    } catch {
      const editor = document.getElementById('raw-config-editor');
      if (editor) editor.value = text;
      showToast('APO Config placed in Raw Configuration', 'info');
    }
    return;
  }

  const isWavelet = kind === 'wavelet';
  const text = isWavelet ? buildWaveletExportText() : buildSquigPeqExportText();
  if (!text) return;

  const defaultPath = isWavelet ? 'Wavelet-GraphicEQ.txt' : 'Squig-PEQ-Filters.txt';
  const label = isWavelet ? 'Wavelet' : 'Squig PEQ';
  if (window.apoAPI?.saveFile) {
    const result = await window.apoAPI.saveFile(text, {
      title: isWavelet ? 'Export Wavelet GraphicEQ' : 'Export Squig PEQ',
      defaultPath,
      filters: [{ name: 'Text', extensions: ['txt'] }, { name: 'All Files', extensions: ['*'] }]
    });
    if (result?.success) { showToast(`${label} export saved`, 'success'); return; }
    if (result?.canceled) return;
    showToast(`Export failed: ${result?.error || 'unknown error'}`, 'error');
    return;
  }

  try {
    await navigator.clipboard.writeText(text);
    showToast(`${label} export copied`, 'success');
  } catch {
    const editor = document.getElementById('raw-config-editor');
    if (editor) editor.value = text;
    showToast('Export text placed in Raw Configuration', 'info');
  }
}

function buildSquigPeqExportText() {
  const filters = (parametricEQ?.getFilters?.() || appState.config.filters || [])
    .filter(f => f && !f.isEffect);
  if (!filters.length) {
    showToast('No parametric filters to export', 'warning');
    return '';
  }

  const lines = [
    'Preamp: ' + formatExportNumber(appState.config.preamp || 0, 1) + ' dB',
  ];
  filters.forEach((filter, index) => {
    lines.push(formatSquigFilterLine(filter, index + 1));
  });
  return lines.join('\n') + '\n';
}

function formatSquigFilterLine(filter, number) {
  const type = normalizeExportFilterType(filter.type);
  const freq = Number(filter.frequency || 0);
  const gain = Number(filter.gain || 0);
  const q = Number(filter.q || 0.707);
  const state = filter.enabled === false ? 'OFF' : 'ON';
  return `Filter ${number}: ${state} ${type} Fc ${formatExportNumber(freq, 1)} Hz Gain ${formatExportNumber(gain, 1)} dB Q ${formatExportNumber(q, 3)}`;
}

function normalizeExportFilterType(type) {
  if (['LS', 'LSC', 'LS 6dB', 'LS 12dB'].includes(type)) return 'LSQ';
  if (['HS', 'HSC', 'HS 6dB', 'HS 12dB'].includes(type)) return 'HSQ';
  return 'PK';
}

function buildWaveletExportText() {
  const config = graphicEQ?.getConfig?.() || appState.config.graphicEQ;
  const bands = (config?.bands || [])
    .filter(b => Number.isFinite(Number(b.frequency)) && Number.isFinite(Number(b.gain)))
    .sort((a, b) => Number(a.frequency) - Number(b.frequency));
  if (!bands.length) {
    showToast('No Graphic EQ bands to export for Wavelet', 'warning');
    return '';
  }
  return `GraphicEQ: ${bands
    .map(b => `${formatExportNumber(Number(b.frequency), 2)} ${formatExportNumber(Number(b.gain), 2)}`)
    .join('; ')}\n`;
}

function formatExportNumber(value, decimals) {
  const fixed = Number(value || 0).toFixed(decimals);
  return fixed.replace(/\.?0+$/, '');
}

async function exportGraphicEQResponse() {
  const csv = graphicEQ.toCSV();
  if (window.apoAPI?.saveFile) {
    const result = await window.apoAPI.saveFile(csv, {
      title: 'Export Graphic EQ response',
      defaultPath: 'GraphicEQ.csv',
      filters: [
        { name: 'Frequency response', extensions: ['csv'] },
        { name: 'Text', extensions: ['txt'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    });
    if (result?.success) {
      showToast('Graphic EQ exported', 'success');
      return;
    }
    if (result?.canceled) return;
    showToast(`Export failed: ${result?.error || 'unknown error'}`, 'error');
    return;
  }

  try {
    await navigator.clipboard.writeText(csv);
    showToast('Graphic EQ CSV copied to clipboard', 'success');
  } catch {
    showToast('Could not export Graphic EQ', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// USER PROFILES (named saves of EQ + settings)
// ═══════════════════════════════════════════════════════════════
// Backed by src/state/profiles.js. Legacy `eqapoStudio.quickPresets.v1`
// entries are migrated automatically on first read.

function initQuickPresets() {
  document.getElementById('btn-quick-save')?.addEventListener('click', saveQuickPreset);
  document.getElementById('btn-quick-delete')?.addEventListener('click', deleteQuickPreset);
  document.getElementById('quick-preset-select')?.addEventListener('change', (e) => {
    if (e.target.value) loadQuickPreset(e.target.value);
    else renderProfileSummary();
  });
  renderQuickPresetSelect();
}

function getQuickPresets() {
  return Profiles.listProfiles();
}

function snapshotCurrentConfig() {
  const graphicConfig = graphicEQ?.getConfig?.();
  return {
    ...JSON.parse(JSON.stringify(appState.config)),
    graphicEQ: graphicConfig && graphicConfig.bands?.some(b => Math.abs(b.gain) > 0.001)
      ? graphicConfig
      : appState.config.graphicEQ
  };
}

function renderQuickPresetSelect() {
  const select = document.getElementById('quick-preset-select');
  if (!select) return;
  const presets = getQuickPresets().sort((a, b) => a.name.localeCompare(b.name));
  const current = select.value;
  select.innerHTML = '<option value="">My EQ Profiles...</option>';
  for (const preset of presets) {
    const opt = document.createElement('option');
    opt.value = preset.name;
    opt.textContent = preset.name;
    // Show exactly what this profile holds so saves are never opaque.
    opt.title = Profiles.summarizeProfile(preset).text;
    select.appendChild(opt);
  }
  select.value = presets.some(p => p.name === current) ? current : '';
  renderProfileSummary();
}

/** Show what the currently selected profile contains. */
function renderProfileSummary() {
  const el = document.getElementById('quick-preset-summary');
  if (!el) return;
  const name = document.getElementById('quick-preset-select')?.value;
  if (!name) {
    el.textContent = '';
    el.title = '';
    return;
  }
  const summary = Profiles.summarizeProfile(Profiles.getProfile(name));
  el.textContent = summary.text;
  el.title = summary.settings.length
    ? `Includes settings: ${summary.settings.join(', ')}`
    : 'No settings stored in this profile';
}

function saveQuickPreset() {
  const input = document.getElementById('quick-preset-name');
  const select = document.getElementById('quick-preset-select');
  const name = (input?.value || select?.value || '').trim();
  if (!name) {
    showToast('Name your EQ profile first', 'warning');
    input?.focus();
    return;
  }

  // A profile captures the full picture: EQ config *and* every profile-scope
  // setting, so restoring it reproduces the whole setup.
  const profile = Profiles.createProfile(
    name,
    snapshotCurrentConfig(),
    Profiles.captureSettings('profile'),
    { eqMode: currentEQMode, device: appState.config.device || 'all' }
  );
  Profiles.saveProfile(profile);

  if (input) input.value = '';
  renderQuickPresetSelect();
  if (select) select.value = name;
  renderProfileSummary();
  showToast(`Saved profile "${name}": ${Profiles.summarizeProfile(profile).text}`, 'success');
}

function loadQuickPreset(name) {
  const profile = Profiles.getProfile(name);
  if (!profile?.eq) return;
  pushUndo();
  applyConfigObject(profile.eq);

  const applied = Profiles.applySettings(profile.settings || {});
  if (applied.includes('autoSaveApo')) syncAutoSaveApoToggle();
  if (applied.includes('deviceAutoSwitch')) {
    const toggle = document.getElementById('device-auto-switch-enabled');
    if (toggle) toggle.checked = getDeviceAutoSwitchEnabled();
  }

  markDirty();
  renderProfileSummary();
  showToast(`Loaded "${name}": ${Profiles.summarizeProfile(profile).text}`, 'success');
}

function deleteQuickPreset() {
  const select = document.getElementById('quick-preset-select');
  const name = select?.value;
  if (!name) {
    showToast('Choose a profile to delete', 'warning');
    return;
  }
  Profiles.deleteProfile(name);
  renderQuickPresetSelect();
  showToast(`Deleted profile: ${name}`, 'info');
}

function initEQSnapshotHistory() {
  for (const mode of EQ_MODES) {
    document.querySelectorAll(`[data-eq-history-mode="${mode}"] [data-snapshot-action]`).forEach(btn => {
      btn.addEventListener('click', () => handleSnapshotAction(mode, btn.dataset.snapshotAction));
    });
    document.querySelectorAll(`[data-eq-history-mode="${mode}"] [data-ab-action]`).forEach(btn => {
      btn.addEventListener('click', () => handleABAction(mode, btn.dataset.abAction));
    });
    renderEQSnapshotControls(mode);
  }
}

function handleSnapshotAction(mode, action) {
  const select = document.querySelector(`[data-snapshot-select="${mode}"]`);
  if (action === 'save') saveEQSnapshot(mode);
  else if (action === 'restore') restoreEQSnapshot(mode, select?.value);
  else if (action === 'delete') deleteEQSnapshot(mode, select?.value);
}

function handleABAction(mode, action) {
  if (action === 'capture-a') saveABSlot(mode, 'a');
  else if (action === 'capture-b') saveABSlot(mode, 'b');
  else if (action === 'toggle') toggleABCompare(mode);
}

function getEQSnapshotStore() {
  const empty = () => Object.fromEntries(EQ_MODES.map(m => [m, []]));
  try {
    const parsed = JSON.parse(localStorage.getItem(EQ_SNAPSHOT_KEY) || '{}');
    return Object.fromEntries(
      EQ_MODES.map(m => [m, Array.isArray(parsed[m]) ? parsed[m] : []])
    );
  } catch {
    return empty();
  }
}

function setEQSnapshotStore(store) {
  localStorage.setItem(EQ_SNAPSHOT_KEY, JSON.stringify(
    Object.fromEntries(
      EQ_MODES.map(m => [m, (store[m] || []).slice(0, EQ_SNAPSHOT_LIMIT)])
    )
  ));
}

function getABStore() {
  const empty = () => Object.fromEntries(EQ_MODES.map(m => [m, {}]));
  try {
    const parsed = JSON.parse(localStorage.getItem(EQ_AB_KEY) || '{}');
    return Object.fromEntries(EQ_MODES.map(m => [m, parsed[m] || {}]));
  } catch {
    return empty();
  }
}

function setABStore(store) {
  localStorage.setItem(EQ_AB_KEY, JSON.stringify(store));
}

function createEQSnapshot(mode, label = '') {
  const now = new Date();
  const isGraphic = mode === 'graphic';
  return {
    id: `${mode}_${Date.now()}`,
    mode,
    name: label || `${modeLabel(mode)} ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
    createdAt: now.toISOString(),
    preamp: appState.config.preamp || 0,
    filters: isGraphic ? null : JSON.parse(JSON.stringify(appState.config.filters || [])),
    graphicEQ: isGraphic ? JSON.parse(JSON.stringify(graphicEQ?.getConfig?.() || appState.config.graphicEQ || null)) : null
  };
}

function snapshotSummary(snapshot) {
  if (!snapshot) return '';
  if (snapshot.mode === 'graphic') {
    const bands = snapshot.graphicEQ?.bands?.length || 0;
    return `${bands} band${bands === 1 ? '' : 's'}`;
  }
  const filters = snapshot.filters?.length || 0;
  return `${filters} filter${filters === 1 ? '' : 's'}`;
}

function saveEQSnapshot(mode) {
  const store = getEQSnapshotStore();
  const snapshot = createEQSnapshot(mode);
  store[mode] = [snapshot, ...(store[mode] || [])].slice(0, EQ_SNAPSHOT_LIMIT);
  setEQSnapshotStore(store);
  renderEQSnapshotControls(mode, snapshot.id);
  showToast(`Saved ${modeLabel(mode)} snapshot`, 'success');
}

function restoreEQSnapshot(mode, id) {
  const snapshot = getEQSnapshotStore()[mode]?.find(s => s.id === id);
  if (!snapshot) {
    showToast('Choose a snapshot first', 'warning');
    return;
  }
  applyEQSnapshot(mode, snapshot);
  showToast(`Restored ${snapshot.name}`, 'success');
}

function deleteEQSnapshot(mode, id) {
  if (!id) {
    showToast('Choose a snapshot to delete', 'warning');
    return;
  }
  const store = getEQSnapshotStore();
  const removed = store[mode]?.find(s => s.id === id);
  store[mode] = (store[mode] || []).filter(s => s.id !== id);
  setEQSnapshotStore(store);
  renderEQSnapshotControls(mode);
  showToast(removed ? `Deleted ${removed.name}` : 'Snapshot deleted', 'info');
}

function saveABSlot(mode, slot) {
  const store = getABStore();
  store[mode] = {
    ...(store[mode] || {}),
    [slot]: createEQSnapshot(mode, `${modeLabel(mode)} ${slot.toUpperCase()}`),
    active: slot
  };
  setABStore(store);
  renderEQSnapshotControls(mode);
  showToast(`Set ${modeLabel(mode)} ${slot.toUpperCase()}`, 'success');
}

function toggleABCompare(mode) {
  const store = getABStore();
  const state = store[mode] || {};
  if (!state.a || !state.b) {
    showToast(`Set both ${modeLabel(mode)} A and B first`, 'warning');
    return;
  }
  const nextSlot = state.active === 'a' ? 'b' : 'a';
  state.active = nextSlot;
  store[mode] = state;
  setABStore(store);
  applyEQSnapshot(mode, state[nextSlot], { fromAB: true });
  renderEQSnapshotControls(mode);
  showToast(`${modeLabel(mode)} ${nextSlot.toUpperCase()}`, 'info');
}

function applyEQSnapshot(mode, snapshot, options = {}) {
  if (!snapshot) return;
  pushUndo();
  const nextConfig = snapshotCurrentConfig();
  nextConfig.preamp = snapshot.preamp ?? nextConfig.preamp;
  if (mode === 'graphic') {
    nextConfig.graphicEQ = snapshot.graphicEQ ? JSON.parse(JSON.stringify(snapshot.graphicEQ)) : null;
  } else {
    nextConfig.filters = JSON.parse(JSON.stringify(snapshot.filters || []));
  }
  applyConfigObject(nextConfig);
  showEQMode(mode);
  markDirty();

  if (!options.fromAB) {
    const store = getABStore();
    if (store[mode]?.active) {
      store[mode].active = null;
      setABStore(store);
    }
  }
  renderEQSnapshotControls(mode);
}

function renderEQSnapshotControls(mode, selectedId = null) {
  const select = document.querySelector(`[data-snapshot-select="${mode}"]`);
  const snapshots = getEQSnapshotStore()[mode] || [];
  if (select) {
    const current = selectedId || select.value;
    select.innerHTML = '';
    if (!snapshots.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'No snapshots yet';
      select.appendChild(opt);
    } else {
      for (const snapshot of snapshots) {
        const opt = document.createElement('option');
        opt.value = snapshot.id;
        opt.textContent = `${snapshot.name} - ${snapshotSummary(snapshot)}`;
        select.appendChild(opt);
      }
      select.value = snapshots.some(s => s.id === current) ? current : snapshots[0].id;
    }
  }

  const ab = getABStore()[mode] || {};
  const status = document.querySelector(`[data-ab-status="${mode}"]`);
  if (status) {
    const parts = [];
    if (ab.a) parts.push(`A: ${snapshotSummary(ab.a)}`);
    if (ab.b) parts.push(`B: ${snapshotSummary(ab.b)}`);
    status.textContent = parts.length ? `${parts.join(' | ')}${ab.active ? ` - listening ${ab.active.toUpperCase()}` : ''}` : 'A/B slots empty';
  }
  document.querySelector(`[data-eq-history-mode="${mode}"] [data-ab-action="toggle"]`)
    ?.classList.toggle('active', !!ab.active);
}

function modeLabel(mode) {
  return mode === 'graphic' ? 'Graphic EQ' : 'Parametric EQ';
}

// ═══════════════════════════════════════════════════════════
// AUTOEQ PANEL — modernGraphTool optimizer + Squiglink browser
// ═══════════════════════════════════════════════════════════
function initAutoEQPanel() {
  initAutoEQControls();
  initSquiglinkDBPanel();
}

function initAutoEQControls() {
  const btnRun = document.getElementById('btn-aeq-run');
  const statusEl = document.getElementById('aeq-status');
  if (!btnRun) return;

  const regionRanges = {
    full: [20, 20000],
    sub: [20, 80],
    bass: [20, 250],
    mids: [250, 2000],
    presence: [2000, 6000],
    treble: [6000, 16000],
  };
  const regionSelect = document.getElementById('aeq-region');
  const freqMinEl = document.getElementById('aeq-freq-min');
  const freqMaxEl = document.getElementById('aeq-freq-max');
  const intensityEl = document.getElementById('aeq-intensity');
  const intensityVal = document.getElementById('aeq-intensity-val');

  const setAutoEQDefaults = () => {
    const values = {
      'aeq-max-filters': '10',
      'aeq-normalization': 'auto',
      'aeq-region': 'custom',
      'aeq-freq-min': '20',
      'aeq-freq-max': '16000',
      'aeq-intensity': '100',
      'aeq-rolloff-freq': '45',
      'aeq-rolloff-gain': '-6',
      'aeq-q-min': '0.4',
      'aeq-q-max': '4.0',
      'aeq-gain-min': '-16',
      'aeq-gain-max': '16',
    };
    Object.entries(values).forEach(([id, value]) => {
      const el = document.getElementById(id);
      if (el) el.value = value;
    });
    const shelves = document.getElementById('aeq-use-shelf-filter');
    const smooth = document.getElementById('aeq-smooth-input');
    const rolloff = document.getElementById('aeq-subbass-rolloff');
    if (shelves) shelves.checked = true;
    if (smooth) smooth.checked = true;
    if (rolloff) rolloff.checked = false;
    if (intensityVal) intensityVal.textContent = '100%';
    if (statusEl) statusEl.style.display = 'none';
  };

  document.getElementById('btn-aeq-reset')?.addEventListener('click', () => {
    setAutoEQDefaults();
    showToast('AutoEQ parameters reset', 'success');
  });

  regionSelect?.addEventListener('change', () => {
    const range = regionRanges[regionSelect.value];
    if (!range) return;
    if (freqMinEl) freqMinEl.value = String(range[0]);
    if (freqMaxEl) freqMaxEl.value = String(range[1]);
  });
  [freqMinEl, freqMaxEl].forEach(el => el?.addEventListener('input', () => {
    if (regionSelect) regionSelect.value = 'custom';
  }));
  intensityEl?.addEventListener('input', () => {
    if (intensityVal) intensityVal.textContent = `${Math.round(parseFloat(intensityEl.value) || 0)}%`;
  });

  const readOptions = () => {
    const num = (id, fb) => {
      const v = parseFloat(document.getElementById(id).value);
      return Number.isFinite(v) ? v : fb;
    };
    const normalizationMode = document.getElementById('aeq-normalization')?.value || 'auto';
    const freqMin = Math.max(20, Math.min(20000, num('aeq-freq-min', 20)));
    const freqMax = Math.max(freqMin + 1, Math.min(20000, num('aeq-freq-max', 16000)));
    const qMin = Math.max(0.1, Math.min(10, num('aeq-q-min', 0.4)));
    const qMax = Math.max(qMin, Math.min(10, num('aeq-q-max', 4.0)));
    const gainMin = Math.max(-40, Math.min(0, num('aeq-gain-min', -16)));
    const gainMax = Math.max(0, Math.min(40, num('aeq-gain-max', 16)));
    const rolloffEnabled = document.getElementById('aeq-subbass-rolloff')?.checked === true;
    const rolloffFreq = Math.max(20, Math.min(120, num('aeq-rolloff-freq', 45)));
    const rolloffGain = Math.max(-18, Math.min(0, num('aeq-rolloff-gain', -6)));
    return {
      maxFilters: Math.max(1, Math.min(20, Math.round(num('aeq-max-filters', 10)))),
      freqRange: [freqMin, freqMax],
      qRange: [qMin, qMax],
      gainRange: [gainMin, gainMax],
      intensity: Math.max(0, Math.min(1, num('aeq-intensity', 100) / 100)),
      subBassRollOff: rolloffEnabled ? { freq: rolloffFreq, gain: rolloffGain } : null,
      normalizationMode,
      smooth: document.getElementById('aeq-smooth-input')?.checked !== false,
      smoothingFraction: 12,
      useShelfFilter: document.getElementById('aeq-use-shelf-filter').checked,
    };
  };

  const gearFamilyFromMeta = (meta = {}) => {
    const type = String(meta.sourceType || '').trim().toLowerCase();
    if (!type) return '';
    if (type.includes('5128') || type.includes('b&k')) return '5128';
    if (type.includes('711') || type.includes('iem')) return '711';
    if (type.includes('headphone')) return 'headphones';
    if (type.includes('earbud')) return 'earbuds';
    if (type === 'generic' || type === 'unknown') return type;
    return type;
  };

  const resolveNormalization = (options) => {
    const requested = options.normalizationMode || 'auto';
    const measurementFamily = gearFamilyFromMeta(freqGraph.measurementMeta);
    const targetFamily = gearFamilyFromMeta(freqGraph.targetMeta);
    const mode = requested === 'auto'
      ? (measurementFamily === '5128' && targetFamily === '5128' ? 'midband' : 'ref')
      : requested;
    return {
      ...options,
      normalizationMode: mode,
      referenceFreq: 1000,
      alignmentRange: [300, 3000],
      measurementFamily,
      targetFamily,
    };
  };

  const alignmentLabel = (alignment) => {
    if (!alignment) return 'raw curves';
    if (alignment.mode === 'midband') {
      const [lo, hi] = alignment.range || [300, 3000];
      return `raw curves, midband aligned ${lo}-${hi} Hz`;
    }
    return 'raw curves, 1 kHz aligned';
  };

  const setStatus = (msg, type) => {
    if (!msg) { statusEl.style.display = 'none'; return; }
    statusEl.textContent = msg;
    statusEl.className = `aeq-status ${type || ''}`;
    statusEl.style.display = 'block';
  };

  // Monotonic run counter — a result is only applied if no newer run started
  // and none of the inputs changed while the worker was busy (issue #23).
  let aeqRunSeq = 0;

  const runOptimizer = async () => {
    if (!freqGraph.measurementData) {
      setStatus('Load a measurement from the Headphone Browser first.', 'error');
      showToast('Measurement not available for AutoEQ', 'warning');
      return;
    }
    const selectedTarget = freqGraph.targetData;
    if (!selectedTarget) {
      setStatus('Choose a target curve before running AutoEQ.', 'error');
      showToast('Target curve required for AutoEQ', 'warning');
      updateAutoEQButtonState();
      return;
    }
    const compatibility = freqGraph.getCurveCompatibility();
    if (!compatibility.ok) {
      setStatus(`Curve mismatch: ${compatibility.message}`, 'error');
      showToast(`AutoEQ blocked: ${compatibility.message}`, 'warning');
      updateAutoEQButtonState();
      return;
    }
    if (compatibility.warnings.length) {
      setStatus(`Warning: ${compatibility.warnings[0]}`, 'loading');
    }

    btnRun.disabled = true;
    if (!compatibility.warnings.length) setStatus('Optimizing raw curves...', 'loading');

    // Let the status message paint before heavy work — but never *gate* the
    // run on rAF: a minimized/occluded window suspends animation frames and
    // would leave AutoEQ stuck on "Optimizing..." forever.
    await new Promise(resolve => {
      const raf = requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
      const timer = setTimeout(() => { cancelAnimationFrame(raf); resolve(); }, 100);
    });

    const runToken = ++aeqRunSeq;
    try {
      const autoEQOptions = resolveNormalization(readOptions());
      const measurementForAutoEQ = freqGraph.getRawMeasurementData();
      const baseTargetForAutoEQ = tcBaseTargetData?.freq?.length
        ? tcBaseTargetData
        : freqGraph.getRawTargetData();
      const targetForAutoEQ = applyTargetAdjustments(baseTargetForAutoEQ, tcState);

      // Snapshot input identities: filters computed for these inputs must not
      // be applied if the user switches measurement/target/options mid-run.
      const inputSnapshot = {
        measurement: freqGraph.measurementData,
        target: freqGraph.targetData,
        base: tcBaseTargetData,
        tc: JSON.stringify(tcState),
        options: JSON.stringify(autoEQOptions),
      };
      const inputsUnchanged = () =>
        runToken === aeqRunSeq &&
        freqGraph.measurementData === inputSnapshot.measurement &&
        freqGraph.targetData === inputSnapshot.target &&
        tcBaseTargetData === inputSnapshot.base &&
        JSON.stringify(tcState) === inputSnapshot.tc &&
        JSON.stringify(resolveNormalization(readOptions())) === inputSnapshot.options;

      let result;
      try {
        // Run off the UI thread; report progress in the status line.
        result = await runAutoEQAsync(
          measurementForAutoEQ,
          targetForAutoEQ,
          autoEQOptions,
          {
            onProgress: (done, total, stage) => {
              if (runToken !== aeqRunSeq) return;   // stale run — ignore
              if (stage === 'refining' || stage === 'done') {
                setStatus('Refining filters…', 'loading');
              } else {
                setStatus(`Optimizing… ${done}/${total} filters`, 'loading');
              }
            },
          }
        );
      } catch (workerErr) {
        // Worker unavailable/failed — fall back to synchronous optimization.
        console.warn('AutoEQ worker failed, running on main thread:', workerErr);
        result = runAutoEQ(measurementForAutoEQ, targetForAutoEQ, autoEQOptions);
      }
      if (!inputsUnchanged()) {
        setStatus('Inputs changed during optimization — results discarded. Run again.', 'error');
        showToast('AutoEQ inputs changed mid-run — run again', 'warning');
        return;
      }
      const { filters, preamp, alignment } = result;

      pushUndo();
      appState.config.filters = appState.config.filters.filter(f => f.isEffect);
      appState.config.filters = [...filters, ...appState.config.filters];
      if (document.getElementById('auto-preamp-enabled').checked) {
        appState.config.preamp = preamp;
      }

      parametricEQ.setFilters(appState.config.filters);
      freqGraph.setFilters(appState.config.filters);
      applyAutoPreamp();
      updateFilterCount();
      updateGraphLegend();
      markDirty();
      setStatus(`${filters.length} filter${filters.length === 1 ? '' : 's'} applied (${alignmentLabel(alignment)})`, 'success');
      showToast(`AutoEQ: ${filters.length} filters applied`, 'success');
      openEqualizer('parametric');
    } catch (err) {
      console.error('AutoEQ error:', err);
      setStatus(`Error: ${err.message}`, 'error');
      showToast(`AutoEQ failed: ${err.message}`, 'error');
    } finally {
      updateAutoEQButtonState();
    }
  };

  btnRun.addEventListener('click', runOptimizer);
}

// Enable/disable the main AutoEQ Run button whenever a measurement is loaded/cleared.
function updateAutoEQButtonState() {
  const btnRun = document.getElementById('btn-aeq-run');
  if (!btnRun) return;
  const hasMeasurement = !!freqGraph?.measurementData;
  const hasTarget = !!freqGraph?.targetData;
  const compatibility = hasMeasurement && hasTarget ? freqGraph.getCurveCompatibility() : null;
  btnRun.disabled = !hasMeasurement || !hasTarget || (compatibility && !compatibility.ok);
  btnRun.title = !hasMeasurement
    ? 'Load a headphone measurement first'
    : !hasTarget
      ? 'Choose a target curve first'
      : compatibility && !compatibility.ok
        ? `Curve mismatch: ${compatibility.message}`
        : compatibility?.warnings?.length
          ? `Warning: ${compatibility.warnings[0]}`
          : 'Generate parametric filters from measurement and target';
}

// ═══════════════════════════════════════════════════════════
// SQUIGLINK PANEL
// ═══════════════════════════════════════════════════════════
function initSquiglinkDBPanel() {
  const searchInput = document.getElementById('squig-search');
  const sigFilter   = document.getElementById('squig-sig-filter');
  const sourceFilter= document.getElementById('squig-source-filter');
  const resultsEl   = document.getElementById('squig-results');
  const dbBadge     = document.getElementById('squig-db-badge');
  const embedWrap   = document.getElementById('squig-embed-wrap');
  const iframe      = document.getElementById('squig-iframe');
  const selectedName= document.getElementById('squig-selected-name');
  const btnCloseEmbed= document.getElementById('btn-squig-close-embed');
  const btnCaptureTrace= document.getElementById('btn-squig-capture-trace');
  const measurementState = document.getElementById('squig-measurement-state');
  const browserDesc = document.querySelector('#panel-autoeq .border-left .col-desc');
  if (browserDesc) {
    browserDesc.textContent = 'Browse Squig databases from the live registry. Targets can be selected freely from reviewer sources in the target picker.';
  }
  
  let dbFull = [];
  let sourcesFull = [];
  let phoneMap = new Map(); // index → phone object for click handler
  let activePreviewPhone = null;
  
  // 1. Populate source filter after dynamic discovery from squig.link registry.
  const populateSourceFilter = (sources) => {
    // Preserve the blank "All sources" option already in the markup.
    const placeholder = sourceFilter.querySelector('option[value=""]');
    sourceFilter.innerHTML = '';
    if (placeholder) {
      placeholder.textContent = 'All reviewer sources';
      sourceFilter.appendChild(placeholder);
    }

    // Group DBs by rig type (5128 / IEMs / Headphones / Earbuds)
    const groups = new Map();
    for (const src of sources) {
      const key = src.type || 'Other';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(src);
    }
    const order = ['5128', 'IEMs', 'Headphones', 'Earbuds'];
    const typeKeys = [...groups.keys()].sort(
      (a, b) => (order.indexOf(a) + 99) - (order.indexOf(b) + 99)
    );
    for (const typeKey of typeKeys) {
      const og = document.createElement('optgroup');
      og.label = typeKey;
      for (const src of groups.get(typeKey).sort((a, b) => a.name.localeCompare(b.name))) {
        const opt = document.createElement('option');
        opt.value = src.id;
        opt.textContent = `${src.icon} ${src.name}`;
        og.appendChild(opt);
      }
      sourceFilter.appendChild(og);
    }
  };

  // 2. Load — discover all sources, then fetch every phone_book in parallel.
  const onProgress = (done, total) => {
    resultsEl.innerHTML = `<div class="squig-db-loading">Loading databases… ${done}/${total}</div>`;
    dbBadge.textContent = `${done}/${total} sources`;
  };

  // Shared by the initial load and the manual "↻ Refresh" button. force=true
  // drops the persisted + in-memory caches so the DB is re-downloaded fresh.
  const loadDatabase = ({ force = false } = {}) => {
    if (force) {
      SquigDB.clearSquigCache();
      SquigDB.resetUnifiedDB();
    }
    resultsEl.innerHTML = `<div class="squig-db-loading">${force ? 'Refreshing database…' : 'Discovering squiglink sites…'}</div>`;
    dbBadge.textContent = force ? 'Refreshing…' : 'Loading…';
    return SquigDB.loadAllSources(null, onProgress).then(result => {
      dbFull = result.phones;
      sourcesFull = result.sources || [];
      populateSourceFilter(result.sources);
      const loaded = result.loadedSources;
      const total = result.totalSources;
      const cacheNote = result.fromCache ? ' · cached' : '';
      dbBadge.textContent = `${dbFull.length} items · ${loaded}/${total} sources${cacheNote}`;
      renderResults();
      if (force) {
        showToast(`Database refreshed — ${dbFull.length} items from ${loaded}/${total} sources`, 'success');
      } else if (loaded < total) {
        showToast(`Loaded ${loaded}/${total} squiglink databases (${dbFull.length} items)`, 'warning');
      } else {
        showToast(`All ${total} squiglink databases loaded (${dbFull.length} items)`, 'success');
      }
    }).catch(err => {
      dbBadge.textContent = 'Error loading';
      resultsEl.innerHTML = `<div class="result-item"><span style="color:var(--red)">Failed to load DB: ${escapeHtml(err.message)}</span></div>`;
    });
  };

  loadDatabase();

  const btnRefreshDb = document.getElementById('btn-squig-refresh');
  if (btnRefreshDb) {
    btnRefreshDb.addEventListener('click', () => {
      btnRefreshDb.disabled = true;
      loadDatabase({ force: true }).finally(() => { btnRefreshDb.disabled = false; });
    });
  }

  // 3. Render Results
  const renderResults = () => {
    const q = searchInput.value.toLowerCase().trim();
    const sig = sigFilter.value;
    const srcId = sourceFilter.value;
    
    let filtered = SquigDB.searchDB(dbFull, q, {
      sourceId: srcId || undefined,
      signature: sig || undefined,
    });
    
    if (filtered.length === 0) {
      resultsEl.innerHTML = '<div class="squig-db-loading">No matches</div>';
      phoneMap.clear();
      return;
    }

    phoneMap.clear();
    resultsEl.innerHTML = filtered.map((item, idx) => {
      phoneMap.set(idx, item);
      const sigColor = SquigDB.SIGNATURE_COLORS[item.signature] || '#888';
      let stars = '';
      if (item.reviewScore) {
        const full = Math.floor(item.reviewScore);
        for (let i = 0; i < 5; i++) stars += `<span class="squig-star ${i < full ? 'on' : ''}">★</span>`;
      }
      const variantsHint = item.files.length > 1 ? ` <span style="opacity:.5;font-size:11px">(${item.files.length} variants)</span>` : '';
      const sigBadge = item.signature
        ? `<span class="squig-sig-badge" style="color:${sigColor}">${escapeHtml(item.signature)}</span>`
        : '';
      return `
        <div class="squig-result-item" data-idx="${idx}">
          <div class="squig-sig-dot" style="background:${escapeCssColor(item.sourceColor)}" title="${escapeHtml(item.sourceName)}"></div>
          <div class="squig-item-name">
            ${escapeHtml(item.name)}${variantsHint}
            <span class="squig-source-badge" style="background:${escapeCssColor(item.sourceColor)}22;color:${escapeCssColor(item.sourceColor)};border:1px solid ${escapeCssColor(item.sourceColor)}44;font-size:10px;padding:1px 5px;border-radius:4px;margin-left:4px;">${escapeHtml(item.sourceIcon || '')} ${escapeHtml(item.sourceName || '')}</span>
            ${sigBadge}
          </div>
          <div class="squig-item-meta">
            <div class="squig-item-score">${stars}</div>
            <div class="squig-item-price">${escapeHtml(item.price || '')}</div>
          </div>
        </div>
      `;
    }).join('');
    
    // Add click listeners
    resultsEl.querySelectorAll('.squig-result-item').forEach(el => {
      el.addEventListener('click', () => {
        resultsEl.querySelectorAll('.squig-result-item').forEach(x => x.classList.remove('selected'));
        el.classList.add('selected');
        const phone = phoneMap.get(parseInt(el.dataset.idx));
        if (phone) openEmbed(phone);
      });
    });
  };

  searchInput.addEventListener('input', renderResults);
  sigFilter.addEventListener('change', renderResults);
  sourceFilter.addEventListener('change', () => {
    const src = sourcesFull.find(s => s.id === sourceFilter.value);
    if (src) publishSquigSourceSelection(src, 'browser-filter');
    renderResults();
  });

  // 4. Open Embed + Fetch Data
  const openEmbed = async (phone) => {
    activePreviewPhone = phone;
    resultsEl.style.display = 'none';
    embedWrap.style.display = 'flex';
    selectedName.textContent = `${phone.name} (${phone.sourceName})`;
    if (btnCaptureTrace) btnCaptureTrace.style.display = '';
    publishSquigSourceSelection(sourceFromPhone(phone), 'measurement');
    setMeasurementState('Loading measurement...', 'loading');
    
    // Load iframe from the correct source instance
    iframe.src = SquigDB.getEmbedUrl(phone);
    
    // Try to fetch raw measurement for AutoEQ
    try {
      const data = await SquigDB.fetchMeasurement(phone);
      if (data) {
        freqGraph.setMeasurementData(data, buildMeasurementMetaForPhone(phone));
        // Measurement is source-only; the target picker owns AutoEQ target state.
        setMeasurementState('Measurement loaded', 'ok');
        updateGraphLegend();
        updateAutoEQButtonState();
        if (freqGraph.targetData) {
          const compatibility = freqGraph.getCurveCompatibility();
          if (!compatibility.ok) setMeasurementState('Measurement loaded - target mismatch', 'warn');
        }
      } else {
        freqGraph.setMeasurementData(null);
        setMeasurementState('Data blocked - use Trace from Preview', 'error');
        updateGraphLegend();
        updateAutoEQButtonState();
      }
    } catch (e) {
      console.warn("Failed to fetch raw measurement data:", e);
      freqGraph.setMeasurementData(null);
      setMeasurementState('Data blocked - use Trace from Preview', 'error');
      updateAutoEQButtonState();
    }
  };

  btnCloseEmbed.addEventListener('click', () => {
    activePreviewPhone = null;
    embedWrap.style.display = 'none';
    resultsEl.style.display = 'flex';
    iframe.src = '';
    if (btnCaptureTrace) btnCaptureTrace.style.display = 'none';
    freqGraph.setMeasurementData(null);
    updateGraphLegend();
    updateAutoEQButtonState();
    resultsEl.querySelectorAll('.squig-result-item').forEach(x => x.classList.remove('selected'));
  });

  btnCaptureTrace?.addEventListener('click', async () => {
    if (!window.apoAPI?.captureRegionImage) {
      showToast('Preview capture requires the desktop app', 'warning');
      return;
    }
    const name = selectedName.textContent || 'squig-preview';
    btnCaptureTrace.disabled = true;
    try {
      if (!activePreviewPhone) throw new Error('no preview gear is selected');
      if (!iframe.src) throw new Error('preview is not loaded yet');
      iframe.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const rect = iframe.getBoundingClientRect();
      if (rect.width < 64 || rect.height < 64) throw new Error('preview area is too small to capture');
      const result = await window.apoAPI.captureRegionImage({
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight
      }, { name });
      if (!result?.success) throw new Error(result?.error || 'capture failed');
      lastTraceCaptureContext = buildMeasurementMetaForPhone(activePreviewPhone, {
        source: 'trace',
        label: 'Trace Measurement',
        color: '#38bdf8',
        width: 2.2,
      });
      showTraceCapture(result, name);
      document.querySelector('[data-tab="trace"]')?.click();
      showToast('Preview captured, copied to clipboard, and ready for FR Tracer', 'success');
    } catch (err) {
      showToast(`Preview capture failed: ${err.message}`, 'error');
    } finally {
      btnCaptureTrace.disabled = false;
    }
  });

  function setMeasurementState(text, type = '') {
    if (!measurementState) return;
    measurementState.textContent = text;
    measurementState.className = `data-ready-pill ${type}`;
  }
}

// ═══════════════════════════════════════════════════════════
// FR TRACER PANEL (UsyTrace)
// ═══════════════════════════════════════════════════════════
function showTraceCapture(result, label = 'Squig preview') {
  const box = document.getElementById('trace-capture-info');
  const meta = document.getElementById('trace-capture-meta');
  const preview = document.getElementById('trace-capture-preview');
  if (!box || !meta || !preview) return;

  box.style.display = 'block';
  preview.src = result.dataUrl || '';
  meta.textContent = `${label} saved to ${result.path}. The image is also copied to clipboard.`;
}

const USYTRACE_URL = 'https://usyless.uk/trace';

function describeTraceData(parsed) {
  const minF = Math.round(Math.min(...parsed.freq));
  const maxF = Math.round(Math.max(...parsed.freq));
  return {
    minF,
    maxF,
    html: `Points: <strong>${parsed.freq.length}</strong><br>Range: <strong>${minF}</strong>Hz - <strong>${maxF}</strong>Hz`
  };
}

function initTracePanel() {
  const btnImport = document.getElementById('btn-import-trace');
  const btnToEQ   = document.getElementById('btn-trace-to-eq');
  const btnClear  = document.getElementById('btn-trace-clear');
  const btnReload = document.getElementById('btn-trace-reload');
  const btnOpenExternal = document.getElementById('btn-trace-open-external');
  const statBox   = document.getElementById('trace-stat');
  const infoBox   = document.getElementById('trace-data-info');
  const traceKind = document.getElementById('trace-data-kind');
  const traceFrame = document.getElementById('usytrace-frame');
  const frameStatus = document.getElementById('trace-frame-status');
  
  let traceData = null;
  let traceLoadTimer = null;

  const setFrameStatus = (title, detail, type = '') => {
    if (!frameStatus) return;
    frameStatus.className = `trace-frame-status ${type}`.trim();
    frameStatus.innerHTML = `
      <div class="trace-frame-status-card">
        <strong>${title}</strong>
        <span>${detail}</span>
      </div>
    `;
  };

  const hideFrameStatus = () => {
    if (frameStatus) frameStatus.classList.add('hidden');
  };

  const loadUsyTrace = () => {
    if (!traceFrame) return;
    if (traceLoadTimer) clearTimeout(traceLoadTimer);
    frameStatus?.classList.remove('hidden');
    setFrameStatus('Loading UsyTrace...', 'If the embedded tracer stays blank, use Open UsyTrace in Browser.', 'loading');
    traceFrame.src = `${USYTRACE_URL}?t=${Date.now()}`;
    traceLoadTimer = setTimeout(() => {
      setFrameStatus('UsyTrace may be blocked inside the app', 'Click Reload UsyTrace, or open it in your browser and import the exported trace here.', 'error');
    }, 12000);
  };

  traceFrame?.addEventListener('load', () => {
    if (traceLoadTimer) clearTimeout(traceLoadTimer);
    setFrameStatus('UsyTrace loaded', 'Load or paste your captured graph image inside the tracer.', 'ok');
    setTimeout(hideFrameStatus, 1200);
  });

  traceFrame?.addEventListener('error', () => {
    if (traceLoadTimer) clearTimeout(traceLoadTimer);
    setFrameStatus('UsyTrace failed to load', 'Open it in your browser, export the trace, then import the .txt here.', 'error');
  });

  btnReload?.addEventListener('click', () => {
    loadUsyTrace();
    showToast('Reloading UsyTrace', 'info');
  });

  btnOpenExternal?.addEventListener('click', async () => {
    const result = await window.apoAPI?.openExternalUrl?.(USYTRACE_URL);
    if (result?.success) {
      showToast('UsyTrace opened in your browser', 'success');
    } else {
      showToast(`Could not open browser: ${result?.error || 'unknown error'}`, 'error');
    }
  });

  loadUsyTrace();

  const setTraceAsMeasurement = (parsed) => {
    const dataKind = traceKind?.value || 'raw';
    const context = lastTraceCaptureContext || {};
    freqGraph.setMeasurementData(parsed, {
      ...context,
      source: 'trace',
      label: dataKind === 'raw' ? 'Trace Measurement' : 'Trace (Compensated)',
      color: '#38bdf8',
      width: 2.2,
      dataKind,
    });
  };

  const applyTraceMeasurement = (parsed) => {
    traceData = parsed;
    setTraceAsMeasurement(traceData);
    updateGraphLegend();
    updateAutoEQButtonState();

    btnToEQ.disabled = false;
    btnClear.disabled = false;
    infoBox.style.display = 'block';
    statBox.innerHTML = describeTraceData(parsed).html;
  };

  traceKind?.addEventListener('change', () => {
    if (!traceData) return;
    setTraceAsMeasurement(traceData);
    updateGraphLegend();
    updateAutoEQButtonState();
  });

  btnImport.addEventListener('click', () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.txt,.csv,.tsv,.frd,text/plain,text/csv';
    input.onchange = (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (re) => {
        const parsed = SquigDB.parseMeasurementText(re.target.result);
        if (parsed && parsed.freq.length > 5) {
          applyTraceMeasurement(parsed);
          showToast('Trace imported successfully', 'success');
        } else {
          showToast('Invalid trace file format', 'error');
        }
      };
      reader.readAsText(file);
    };
    input.click();
  });

  btnClear.addEventListener('click', () => {
    traceData = null;
    freqGraph.setMeasurementData(null);
    updateGraphLegend();
    updateAutoEQButtonState();
    btnToEQ.disabled = true;
    btnClear.disabled = true;
    infoBox.style.display = 'none';
  });

  btnToEQ.addEventListener('click', () => {
    if (!traceData) {
      showToast('Import a UsyTrace export first', 'warning');
      return;
    }
    setTraceAsMeasurement(traceData);
    updateGraphLegend();
    document.querySelector('[data-tab="autoeq"]')?.click();
    updateAutoEQButtonState();
    showToast(
      freqGraph.targetData
        ? 'Trace loaded as measurement. Press Run AutoEQ to generate filters.'
        : 'Trace loaded. Choose a target before running AutoEQ.',
      freqGraph.targetData ? 'info' : 'warning'
    );
  });
}

// ═══════════════════════════════════════════════════════════
// TOOLS PANEL
// ═══════════════════════════════════════════════════════════
function initToolsPanel() {
  initConvolution();
  initVSTPlugins();
  initLoudnessCorrection();
  initChannelRouting();
  initDelay();
  initEffects();
}

function initConvolution() {
  document.getElementById('btn-browse-ir')?.addEventListener('click', async () => {
    const file = await selectFile({ filters: [{ name: 'Audio', extensions: ['wav','flac','ogg'] }] });
    if (file) setConvolutionFile(file);
  });
  document.getElementById('ir-drop-zone')?.addEventListener('click', async () => {
    const file = await selectFile({ filters: [{ name: 'Audio', extensions: ['wav','flac','ogg'] }] });
    if (file) setConvolutionFile(file);
  });
  document.getElementById('btn-remove-ir')?.addEventListener('click', () => {
    clearConvolutionFile();
    markDirty();
  });
  document.getElementById('btn-reset-ir')?.addEventListener('click', () => {
    pushUndo();
    clearConvolutionFile();
    markDirty();
    showToast('Impulse response cleared', 'success');
  });
  document.getElementById('ir-enabled')?.addEventListener('change', (e) => {
    if (appState.config.convolution) { appState.config.convolution.enabled = e.target.checked; markDirty(); }
  });
}

function clearConvolutionFile() {
  appState.config.convolution = null;
  const drop = document.getElementById('ir-drop-zone');
  const info = document.getElementById('ir-file-info');
  if (drop) drop.style.display = '';
  if (info) info.style.display = 'none';
}

function setConvolutionFile(filePath) {
  const fileName = filePath.split(/[/\\]/).pop();
  appState.config.convolution = { file: filePath, enabled: true };
  document.getElementById('ir-drop-zone').style.display = 'none';
  document.getElementById('ir-file-info').style.display = '';
  document.getElementById('ir-filename').textContent = fileName;
  document.getElementById('ir-filepath').textContent  = filePath;
  document.getElementById('ir-enabled').checked = true;
  markDirty();
}

function initVSTPlugins() {
  document.getElementById('btn-add-vst')?.addEventListener('click', () => {
    if (!Array.isArray(appState.config.vstPlugins)) appState.config.vstPlugins = [];
    appState.config.vstPlugins.push({ library: '', parameters: '', enabled: true });
    renderVSTPlugins();
    markDirty();
  });
  document.getElementById('btn-reset-vst')?.addEventListener('click', () => {
    pushUndo();
    appState.config.vstPlugins = [];
    renderVSTPlugins();
    markDirty();
    showToast('VST plugins reset', 'success');
  });
}

function renderVSTPlugins() {
  const container = document.getElementById('vst-plugin-list');
  if (!container) return;

  const plugins = Array.isArray(appState.config.vstPlugins) ? appState.config.vstPlugins : [];
  container.closest('.vst-tool-card')?.classList.toggle('has-vst-plugins', plugins.length > 0);
  container.innerHTML = '';

  if (plugins.length === 0) {
    container.innerHTML = '<div class="tool-empty">No VST plugins configured</div>';
    return;
  }

  for (let i = 0; i < plugins.length; i++) {
    const plugin = plugins[i];
    const row = document.createElement('div');
    row.className = 'vst-plugin-row';
    row.innerHTML = `
      <div class="vst-plugin-top">
        <div class="vst-plugin-name">Plugin ${i + 1}</div>
        <label class="toggle-label vst-enable">
          <input type="checkbox" ${plugin.enabled === false ? '' : 'checked'}>
          <span class="toggle-switch"></span>
          Active
        </label>
      </div>
      <label class="vst-field-label" for="vst-library-${i}">DLL path</label>
      <div class="vst-plugin-path-row">
        <input id="vst-library-${i}" type="text" class="filter-input vst-library" value="${escapeHtml(plugin.library || '')}" placeholder="C:\\VSTPlugins\\effect.dll">
        <button class="btn-ghost vst-browse" type="button">Browse</button>
      </div>
      <label class="vst-field-label" for="vst-parameters-${i}">Parameters</label>
      <textarea id="vst-parameters-${i}" class="filter-input vst-parameters" spellcheck="false" placeholder='Optional APO parameters, e.g. ChunkData "..."'>${escapeHtml(plugin.parameters || '')}</textarea>
      <button class="btn-ghost danger-soft vst-remove" type="button">Remove Plugin</button>
    `;

    row.querySelector('.vst-enable input').addEventListener('change', e => {
      plugin.enabled = e.target.checked;
      markDirty();
    });
    row.querySelector('.vst-library').addEventListener('input', e => {
      plugin.library = e.target.value;
      markDirty();
    });
    row.querySelector('.vst-parameters').addEventListener('input', e => {
      plugin.parameters = e.target.value;
      markDirty();
    });
    row.querySelector('.vst-browse').addEventListener('click', async () => {
      const file = await selectFile({
        filters: [
          { name: 'VST Plugins', extensions: ['dll'] },
          { name: 'All Files', extensions: ['*'] }
        ]
      });
      if (!file) return;
      plugin.library = file;
      renderVSTPlugins();
      markDirty();
    });
    row.querySelector('.vst-remove').addEventListener('click', () => {
      plugins.splice(i, 1);
      renderVSTPlugins();
      markDirty();
    });

    container.appendChild(row);
  }
}

function initLoudnessCorrection() {
  document.getElementById('loudness-enabled')?.addEventListener('change', e => {
    const loudness = ensureLoudnessCorrection(e.target.checked);
    loudness.enabled = e.target.checked;
    renderLoudnessCorrection();
    markDirty();
  });

  ['loud-ref-level', 'loud-ref-offset'].forEach(id => {
    document.getElementById(id)?.addEventListener('input', () => {
      updateLoudnessFromInputs();
    });
  });

  document.getElementById('loud-attenuation-range')?.addEventListener('input', e => {
    setLoudnessAttenuation(e.target.value);
  });
  document.getElementById('loud-attenuation')?.addEventListener('input', e => {
    setLoudnessAttenuation(e.target.value);
  });
  document.getElementById('btn-reset-loudness')?.addEventListener('click', () => {
    appState.config.loudnessCorrection = {
      enabled: true,
      referenceLevel: 75,
      referenceOffset: 0,
      attenuation: 1
    };
    renderLoudnessCorrection();
    markDirty();
  });
}

function ensureLoudnessCorrection(enabled = true) {
  if (!appState.config.loudnessCorrection) {
    appState.config.loudnessCorrection = {
      enabled,
      referenceLevel: parseInt(document.getElementById('loud-ref-level')?.value || '75', 10),
      referenceOffset: parseInt(document.getElementById('loud-ref-offset')?.value || '0', 10),
      attenuation: clamp(parseFloat(document.getElementById('loud-attenuation')?.value || '1'), 0, 1)
    };
  }
  return appState.config.loudnessCorrection;
}

function updateLoudnessFromInputs() {
  const enabled = document.getElementById('loudness-enabled')?.checked ?? true;
  const loudness = ensureLoudnessCorrection(enabled);
  loudness.enabled = enabled;
  loudness.referenceLevel = parseInt(document.getElementById('loud-ref-level')?.value || '75', 10) || 0;
  loudness.referenceOffset = parseInt(document.getElementById('loud-ref-offset')?.value || '0', 10) || 0;
  loudness.attenuation = clamp(parseFloat(document.getElementById('loud-attenuation')?.value || '1'), 0, 1);
  renderLoudnessCorrection();
  markDirty();
}

function setLoudnessAttenuation(value) {
  const enabled = document.getElementById('loudness-enabled')?.checked ?? true;
  const loudness = ensureLoudnessCorrection(enabled);
  loudness.enabled = enabled;
  loudness.attenuation = clamp(parseFloat(value), 0, 1);
  renderLoudnessCorrection();
  markDirty();
}

function renderLoudnessCorrection() {
  const loudness = appState.config.loudnessCorrection || {
    enabled: false,
    referenceLevel: 75,
    referenceOffset: 0,
    attenuation: 1
  };
  const attenuation = clamp(Number(loudness.attenuation), 0, 1);

  const enabledEl = document.getElementById('loudness-enabled');
  const refLevelEl = document.getElementById('loud-ref-level');
  const refOffsetEl = document.getElementById('loud-ref-offset');
  const attenRangeEl = document.getElementById('loud-attenuation-range');
  const attenEl = document.getElementById('loud-attenuation');
  const attenValueEl = document.getElementById('loud-attenuation-value');

  if (enabledEl) enabledEl.checked = loudness.enabled === true;
  if (refLevelEl) refLevelEl.value = Number.isFinite(Number(loudness.referenceLevel)) ? loudness.referenceLevel : 75;
  if (refOffsetEl) refOffsetEl.value = Number.isFinite(Number(loudness.referenceOffset)) ? loudness.referenceOffset : 0;
  if (attenRangeEl) attenRangeEl.value = attenuation;
  if (attenEl) attenEl.value = attenuation;
  if (attenValueEl) attenValueEl.textContent = attenuation.toFixed(2);
}

function clamp(value, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return max;
  return Math.min(max, Math.max(min, num));
}

function initChannelRouting() {
  document.querySelectorAll('#channel-buttons .ch-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const ch = btn.dataset.channel;
      if (ch === 'all') {
        document.querySelectorAll('#channel-buttons .ch-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        appState.config.channels = 'all';
      } else {
        document.querySelector('#channel-buttons .ch-btn[data-channel="all"]').classList.remove('active');
        btn.classList.toggle('active');
        const active = [...document.querySelectorAll('#channel-buttons .ch-btn.active:not([data-channel="all"])')].map(b => b.dataset.channel);
        appState.config.channels = active.length > 0 ? active.join(' ') : 'all';
        if (active.length === 0) document.querySelector('#channel-buttons .ch-btn[data-channel="all"]').classList.add('active');
      }
      markDirty();
    });
  });

  document.getElementById('btn-add-copy')?.addEventListener('click', () => {
    appState.config.copies.push({ target: 'L', expression: 'R', enabled: true });
    renderCopyRoutes();
    markDirty();
  });
  document.getElementById('btn-reset-routing')?.addEventListener('click', () => {
    pushUndo();
    appState.config.channels = 'all';
    appState.config.copies = (appState.config.copies || []).filter(c => c.isEffect);
    document.querySelectorAll('#channel-buttons .ch-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.channel === 'all');
    });
    renderCopyRoutes();
    markDirty();
    showToast('Channel routing reset', 'success');
  });
}

function renderCopyRoutes() {
  const container = document.getElementById('copy-routes-list');
  container.innerHTML = '';
  if (appState.config.copies.length === 0) {
    container.innerHTML = '<div style="font-size:11px;color:var(--text-muted);padding:4px 0;">No routes defined</div>';
    return;
  }
  for (let i = 0; i < appState.config.copies.length; i++) {
    const copy = appState.config.copies[i];
    const row = document.createElement('div');
    row.className = 'copy-route-row';
    row.innerHTML = `
      <input type="text" class="filter-input" style="width:55px;" placeholder="Target">
      <span class="copy-eq">=</span>
      <input type="text" class="filter-input" style="flex:1;" placeholder="Expression (e.g. L+0.5*R)">
      <button class="filter-delete" title="Remove">✕</button>
    `;
    row.querySelectorAll('.filter-input')[0].value = copy.target;
    row.querySelectorAll('.filter-input')[1].value = copy.expression;
    row.querySelectorAll('.filter-input')[0].addEventListener('input', e => { copy.target = e.target.value; markDirty(); });
    row.querySelectorAll('.filter-input')[1].addEventListener('input', e => { copy.expression = e.target.value; markDirty(); });
    row.querySelector('.filter-delete').addEventListener('click', () => {
      appState.config.copies.splice(i, 1); renderCopyRoutes(); markDirty();
    });
    container.appendChild(row);
  }
}

function initDelay() {
  document.getElementById('btn-add-delay')?.addEventListener('click', () => {
    appState.config.delays.push({ value: 0, unit: 'ms', enabled: true });
    renderDelays();
    markDirty();
  });
  document.getElementById('btn-reset-delay')?.addEventListener('click', () => {
    pushUndo();
    appState.config.delays = [];
    renderDelays();
    markDirty();
    showToast('Delay entries reset', 'success');
  });
}

function renderDelays() {
  const container = document.getElementById('delay-list');
  container.innerHTML = '';
  if (appState.config.delays.length === 0) {
    container.innerHTML = '<div style="font-size:11px;color:var(--text-muted);padding:4px 0;">No delays configured</div>';
    return;
  }
  for (let i = 0; i < appState.config.delays.length; i++) {
    const delay = appState.config.delays[i];
    const row = document.createElement('div');
    row.className = 'delay-row';
    row.innerHTML = `
      <input type="number" class="filter-input" style="flex:1;" min="0" step="0.1" placeholder="Value">
      <select class="select-sm" style="width:85px;">
        <option value="ms" ${delay.unit === 'ms' ? 'selected' : ''}>ms</option>
        <option value="samples" ${delay.unit === 'samples' ? 'selected' : ''}>samples</option>
      </select>
      <button class="filter-delete" title="Remove">✕</button>
    `;
    row.querySelector('input').value = delay.value;
    row.querySelector('input').addEventListener('input', e => { delay.value = parseFloat(e.target.value)||0; markDirty(); });
    row.querySelector('select').addEventListener('change', e => { delay.unit = e.target.value; markDirty(); });
    row.querySelector('.filter-delete').addEventListener('click', () => {
      appState.config.delays.splice(i, 1); renderDelays(); markDirty();
    });
    container.appendChild(row);
  }
}

function initEffects() {
  const renderEffectDefaults = () => {
    const bass = document.getElementById('effect-bass');
    const treble = document.getElementById('effect-treble');
    const balance = document.getElementById('effect-balance');
    const crossfeed = document.getElementById('effect-crossfeed-enabled');
    if (bass) bass.value = '0';
    if (treble) treble.value = '0';
    if (balance) balance.value = '0';
    if (crossfeed) crossfeed.checked = false;
    document.getElementById('effect-bass-val').textContent = '0.0 dB';
    document.getElementById('effect-treble-val').textContent = '0.0 dB';
    document.getElementById('effect-balance-val').textContent = 'Center';
  };

  const update = () => {
    const bass    = parseFloat(document.getElementById('effect-bass').value);
    const treble  = parseFloat(document.getElementById('effect-treble').value);
    const balance = parseInt(document.getElementById('effect-balance').value);
    const xfeed   = document.getElementById('effect-crossfeed-enabled').checked;

    document.getElementById('effect-bass-val').textContent    = `${bass >= 0 ? '+' : ''}${bass.toFixed(1)} dB`;
    document.getElementById('effect-treble-val').textContent  = `${treble >= 0 ? '+' : ''}${treble.toFixed(1)} dB`;
    document.getElementById('effect-balance-val').textContent = balance === 0 ? 'Center' : balance < 0 ? `L${Math.abs(balance)}` : `R${balance}`;

    appState.config.filters = appState.config.filters.filter(f => !f.isEffect);
    if (bass   !== 0) appState.config.filters.push({ isEffect:true, enabled:true, type:'LSC', frequency:105, gain:bass, q:0.71 });
    if (treble !== 0) appState.config.filters.push({ isEffect:true, enabled:true, type:'HSC', frequency:10000, gain:treble, q:0.71 });

    appState.config.copies = (appState.config.copies || []).filter(c => !c.isEffect);
    if (xfeed) {
      appState.config.copies.push({ isEffect:true, enabled:true, target:'L', expression:'L+0.2*R' });
      appState.config.copies.push({ isEffect:true, enabled:true, target:'R', expression:'R+0.2*L' });
    }
    if (balance !== 0) {
      const lG = balance > 0 ? (100-balance)/100 : 1;
      const rG = balance < 0 ? (100+balance)/100 : 1;
      appState.config.copies.push({ isEffect:true, enabled:true, target:'L', expression:`${lG}*L` });
      appState.config.copies.push({ isEffect:true, enabled:true, target:'R', expression:`${rG}*R` });
    }

    refreshUI();
    markDirty();
  };

  ['effect-bass','effect-treble','effect-balance'].forEach(id => {
    document.getElementById(id).addEventListener('input', update);
  });
  document.getElementById('effect-crossfeed-enabled').addEventListener('change', update);
  document.getElementById('btn-reset-effects')?.addEventListener('click', () => {
    pushUndo();
    renderEffectDefaults();
    appState.config.filters = appState.config.filters.filter(f => !f.isEffect);
    appState.config.copies = (appState.config.copies || []).filter(c => !c.isEffect);
    refreshUI();
    markDirty();
    audioPlayer?.refreshEQ();
    showToast('Audio effects reset', 'success');
  });
}

// ═══════════════════════════════════════════════════════════
// ADVANCED PANEL
// ═══════════════════════════════════════════════════════════
function initAdvancedPanel() {
  // Stage
  document.querySelectorAll('.stage-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.stage-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      appState.config.stage = btn.dataset.stage;
      markDirty();
    });
  });
  document.getElementById('btn-reset-stage')?.addEventListener('click', () => {
    pushUndo();
    appState.config.stage = 'post-mix';
    document.querySelectorAll('.stage-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.stage === 'post-mix');
    });
    updateRawConfigEditor();
    markDirty();
    showToast('Processing stage reset', 'success');
  });

  // Presets — the same unified profile store the toolbar uses, so a save here
  // and a save there produce identical results. APO file export is a bonus.
  document.getElementById('btn-save-new-preset').addEventListener('click', async () => {
    const nameInput = document.getElementById('preset-name-input');
    const name = nameInput?.value.trim();
    if (!name) return;
    const profile = Profiles.createProfile(
      name,
      snapshotCurrentConfig(),
      Profiles.captureSettings('profile'),
      { eqMode: currentEQMode, device: appState.config.device || 'all' }
    );
    Profiles.saveProfile(profile);
    if (window.apoAPI) await window.apoAPI.savePreset(name, serializeConfig(appState.config)).catch(() => {});
    if (nameInput) nameInput.value = '';
    loadPresetsList();
    renderQuickPresetSelect();
    showToast(`Saved profile "${name}": ${Profiles.summarizeProfile(profile).text}`, 'success');
  });
  loadPresetsList();

  // Single delegated listener for preset Load/Del — avoids inline onclick (CSP-safe)
  document.getElementById('preset-list')?.addEventListener('click', (e) => {
    const loadBtn = e.target.closest('.preset-load-btn');
    const delBtn = e.target.closest('.preset-del-btn');
    if (loadBtn) loadQuickPreset(loadBtn.dataset.presetName);
    if (delBtn) {
      Profiles.deleteProfile(delBtn.dataset.presetName);
      loadPresetsList();
      renderQuickPresetSelect();
    }
  });

  document.getElementById('btn-import-squig-eq')?.addEventListener('click', () => importAdvancedEQ('squig'));
  document.getElementById('btn-import-wavelet-eq')?.addEventListener('click', () => importAdvancedEQ('wavelet'));
  document.getElementById('btn-import-jamesdsp-eq')?.addEventListener('click', () => importAdvancedEQ('squig'));
  document.getElementById('btn-export-apo-eq')?.addEventListener('click', () => exportAdvancedEQ('apo'));
  document.getElementById('btn-export-squig-eq')?.addEventListener('click', () => exportAdvancedEQ('squig'));
  document.getElementById('btn-export-wavelet-eq')?.addEventListener('click', () => exportAdvancedEQ('wavelet'));
  document.getElementById('btn-export-jamesdsp-eq')?.addEventListener('click', () => exportAdvancedEQ('squig'));
  document.getElementById('btn-export-poweramp-eq')?.addEventListener('click', () => exportAdvancedEQ('poweramp'));

  // Include
  document.getElementById('btn-add-include')?.addEventListener('click', async () => {
    const file = await selectFile({ filters: [{ name: 'Config', extensions: ['txt','cfg'] }] });
    if (file) { appState.config.includes.push({ file, enabled: true }); renderIncludes(); markDirty(); }
  });
  document.getElementById('btn-reset-includes')?.addEventListener('click', () => {
    pushUndo();
    appState.config.includes = [];
    renderIncludes();
    updateRawConfigEditor();
    markDirty();
    showToast('Include files reset', 'success');
  });

  // Raw editor
  document.getElementById('btn-reset-raw')?.addEventListener('click', () => {
    updateRawConfigEditor();
    showToast('Raw text regenerated from GUI', 'success');
  });
  document.getElementById('btn-parse-raw')?.addEventListener('click', () => {
    const raw = document.getElementById('raw-config-editor').value;
    if (raw.trim()) { loadConfigFromText(raw); showToast('Parsed to GUI', 'success'); }
  });
  document.getElementById('btn-apply-raw')?.addEventListener('click', () => {
    writeConfig(document.getElementById('raw-config-editor').value);
  });
}

function loadPresetsList() {
  const container = document.getElementById('preset-list');
  if (!container) return;
  const presets = getQuickPresets().sort((a, b) => a.name.localeCompare(b.name));
  if (presets.length === 0) {
    container.innerHTML = '<div style="font-size:11px;color:var(--text-muted);">No presets saved yet</div>';
    return;
  }
  container.innerHTML = presets.map(p => {
    const summary = Profiles.summarizeProfile(p);
    return `
    <div class="preset-row">
      <span class="preset-row-info">
        <span class="preset-row-name">${escapeHtml(p.name)}</span>
        <span class="preset-row-summary">${escapeHtml(summary.text)}</span>
      </span>
      <div style="display:flex;gap:4px;">
        <button class="btn-ghost preset-load-btn" style="padding:3px 8px;font-size:11px;" data-preset-name="${escapeHtml(p.name)}">Load</button>
        <button class="btn-ghost preset-del-btn" style="padding:3px 8px;font-size:11px;" data-preset-name="${escapeHtml(p.name)}">Del</button>
      </div>
    </div>
  `;
  }).join('');
}

function renderIncludes() {
  const container = document.getElementById('include-list');
  container.innerHTML = '';
  for (let i = 0; i < appState.config.includes.length; i++) {
    const inc = appState.config.includes[i];
    const row = document.createElement('div');
    row.className = 'include-row';
    row.innerHTML = `
      <label class="toggle-label">
        <input type="checkbox" ${inc.enabled ? 'checked' : ''}>
        <span class="toggle-switch"></span>
      </label>
      <span class="include-path" title="${escapeHtml(inc.file)}">${escapeHtml(inc.file)}</span>
      <button class="filter-delete" title="Remove">✕</button>
    `;
    row.querySelector('input').addEventListener('change', e => { inc.enabled = e.target.checked; markDirty(); });
    row.querySelector('.filter-delete').addEventListener('click', () => {
      appState.config.includes.splice(i, 1); renderIncludes(); markDirty();
    });
    container.appendChild(row);
  }
}

// ═══════════════════════════════════════════════════════════
// APO DETECTION
// ═══════════════════════════════════════════════════════════
async function detectAPO() {
  try {
    if (window.apoAPI) {
      const apoPath = await window.apoAPI.getAPOPath();
      if (apoPath) {
        appState.apoPath = apoPath;
        document.getElementById('config-path-text').textContent = apoPath;
        updateStatus('APO detected');
        const result = await window.apoAPI.readConfig();
        if (result.content) {
          appState.configPath = result.path;
          loadConfigFromText(result.content);
          showToast('Config loaded from APO', 'success');
        }
      } else {
        document.getElementById('config-path-text').textContent = 'APO not found — click to set';
        updateStatus('APO not found', true);
      }
    } else {
      document.getElementById('config-path-text').textContent = 'Browser mode';
      updateStatus('Dev mode');
      loadDemoConfig();
    }
  } catch (e) {
    console.error('Failed to detect APO:', e);
    updateStatus('Error', true);
  }
}

async function changeConfigPath() {
  if (!window.apoAPI) return;
  const dir = await window.apoAPI.selectConfigDir();
  if (dir) {
    appState.apoPath = dir;
    document.getElementById('config-path-text').textContent = dir;
    const result = await window.apoAPI.readConfig(dir + '\\config.txt');
    if (result.content) { appState.configPath = result.path; loadConfigFromText(result.content); }
  }
}

// ═══════════════════════════════════════════════════════════
// CONFIG LOADING
// ═══════════════════════════════════════════════════════════
function loadConfigFromText(text) {
  const config = parseConfig(text);
  applyConfigObject(config, text);
}

function applyConfigObject(config, rawText = null) {
  isApplyingConfig = true;
  appState.config = {
    ...createDefaultConfig(),
    ...config,
    filters: Array.isArray(config.filters) ? config.filters : [],
    graphicEQ: config.graphicEQ || null,
    vstPlugins: Array.isArray(config.vstPlugins) ? config.vstPlugins : [],
    loudnessCorrection: config.loudnessCorrection || null
  };

  try {
    parametricEQ.setFilters(appState.config.filters);
    freqGraph.setFilters(appState.config.filters);
    freqGraph.setPreamp(appState.config.preamp || 0);

    const slider = document.getElementById('preamp-slider');
    slider.value = appState.config.preamp || 0;
    document.getElementById('preamp-value').textContent =
      `${(appState.config.preamp||0) >= 0 ? '+' : ''}${(appState.config.preamp||0).toFixed(1)} dB`;

    if (appState.config.graphicEQ) {
      graphicEQ.setBands(appState.config.graphicEQ.bands, appState.config.graphicEQ.enabled);
      freqGraph.setGraphicEQ(graphicEQ.getConfig());
    } else {
      graphicEQ.reset();
      graphicEQ.setEnabled(true);
      freqGraph.setGraphicEQ(null);
    }
    syncGraphicEQControls();
  } finally {
    isApplyingConfig = false;
  }

  if (appState.config.convolution) setConvolutionFile(appState.config.convolution.file);

  // Channel selection
  if (appState.config.channels && appState.config.channels !== 'all') {
    const chs = appState.config.channels.split(/\s+/);
    document.querySelectorAll('#channel-buttons .ch-btn').forEach(btn => {
      btn.classList.toggle('active', chs.includes(btn.dataset.channel));
    });
  }

  // Stage
  document.querySelectorAll('.stage-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.stage === appState.config.stage);
  });

  renderIncludes();
  renderCopyRoutes();
  renderDelays();
  renderVSTPlugins();
  renderLoudnessCorrection();
  renderDeviceSelector(appState.config.device || 'all');

  document.getElementById('raw-config-editor').value = rawText || serializeConfig(appState.config);

  // Expression viewer — shows preserved If/EndIf blocks and Eval lines.
  // Read-only: these regions round-trip verbatim (see parser conditionalBlocks)
  // and are edited through the Raw Config editor. Always assigned so stale
  // text from a previously loaded config never lingers (issue #18).
  const exprParts = [];
  for (const block of appState.config.conditionalBlocks || []) {
    exprParts.push(...(block.lines || []));
  }
  for (const c of appState.config.conditionals || []) {
    if (c.type === 'if') exprParts.push(`If: ${c.expr}`);
    else if (c.type === 'elseif') exprParts.push(`ElseIf: ${c.expr}`);
    else if (c.type === 'else') exprParts.push('Else:');
    else if (c.type === 'endif') exprParts.push('EndIf:');
  }
  for (const ev of appState.config.evals || []) exprParts.push(`Eval: ${ev.expr}`);
  const exprEditor = document.getElementById('expr-editor');
  if (exprEditor) {
    exprEditor.value = exprParts.join('\n');
    exprEditor.readOnly = true;
    exprEditor.placeholder = 'If/EndIf blocks and Eval lines from the loaded config appear here.\nEdit them in the Raw Config editor — they are preserved exactly as written on save.';
  }

  updateGraphLegend();
  updateFilterCount();
  appState.dirty = false;
}

function loadDemoConfig() {
  loadConfigFromText([
    '# Neon Equalizer Demo',
    'Preamp: -3.0 dB',
    'Filter 1: ON PK Fc 60 Hz Gain 4.0 dB Q 1.200',
    'Filter 2: ON PK Fc 250 Hz Gain -2.5 dB Q 1.800',
    'Filter 3: ON PK Fc 1000 Hz Gain 1.5 dB Q 2.000',
    'Filter 4: ON PK Fc 4000 Hz Gain -1.0 dB Q 1.500',
    'Filter 5: ON HS Fc 8000 Hz Gain 3.0 dB Q 0.707',
    'Filter 6: ON HP Fc 30 Hz',
  ].join('\n'));
}

// ═══════════════════════════════════════════════════════════
// CONFIG I/O
// ═══════════════════════════════════════════════════════════
async function saveConfig(options = {}) {
  const { silent = false, skipUndo = false } = options;
  if (!skipUndo) pushUndo();
  let text = serializeConfig(appState.config);
  const surroundLines = getSurroundApoLines();
  if (surroundLines.length > 0) {
    text += '\n# Surround Sound — per-channel gain/delay\n' + surroundLines.join('\n');
  }
  const rawEditor = document.getElementById('raw-config-editor');
  if (rawEditor) rawEditor.value = text;
  if (window.apoAPI) {
    const result = await window.apoAPI.writeConfig(appState.configPath, text);
    if (result.success) {
      if (result.path) appState.configPath = result.path;
      appState.dirty = false;
      updateStatus(silent ? 'Auto-applied to APO' : 'Saved');
      if (!silent) showToast('Saved to APO', 'success');
      return true;
    } else {
      updateStatus(silent ? 'Auto-apply failed' : 'Save failed', true);
      if (!silent) showToast(`Save failed: ${result.error}`, 'error');
      return false;
    }
  } else {
    if (!silent) showToast('Config generated (browser mode)', 'info');
    return true;
  }
}

async function writeConfig(text) {
  if (window.apoAPI) {
    const r = await window.apoAPI.writeConfig(appState.configPath, text);
    r.success ? showToast('Applied', 'success') : showToast(`Failed: ${r.error}`, 'error');
  } else {
    showToast('Cannot write in browser mode', 'warning');
  }
}

async function importConfig() {
  if (!window.apoAPI) return;
  const file = await window.apoAPI.selectFile({ filters: [{ name: 'Config', extensions: ['txt','cfg'] }] });
  if (file) {
    const r = await window.apoAPI.readConfig(file);
    if (r.content) { pushUndo(); loadConfigFromText(r.content); showToast('Imported', 'success'); }
  }
}


function buildPowerampXML() {
  const filters = (parametricEQ?.getFilters?.() || appState.config.filters || [])
    .filter(f => f && f.enabled !== false && !f.isEffect);
  if (!filters.length) {
    showToast('No parametric filters to export', 'warning');
    return '';
  }
  const typeMap = {
    PK: 'peaking', PEQ: 'peaking', Modal: 'peaking',
    LS: 'lowShelf', LSC: 'lowShelf', 'LS 6dB': 'lowShelf', 'LS 12dB': 'lowShelf',
    HS: 'highShelf', HSC: 'highShelf', 'HS 6dB': 'highShelf', 'HS 12dB': 'highShelf',
    LP: 'lowPass', LPQ: 'lowPass', HP: 'highPass', HPQ: 'highPass',
    NO: 'notch', AP: 'allPass', BP: 'bandPass',
  };
  const bands = filters.map(f =>
    `  <band freq="${Number(f.frequency||0).toFixed(1)}" gain="${Number(f.gain||0).toFixed(1)}" q="${Number(f.q||0.707).toFixed(3)}" type="${typeMap[f.type] || 'peaking'}"/>`
  ).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<poweramp_eq version="5" enabled="true" name="Custom EQ">\n${bands}\n</poweramp_eq>\n`;
}

async function selectFile(options) {
  return window.apoAPI ? await window.apoAPI.selectFile(options) : null;
}

// ═══════════════════════════════════════════════════════════
// UNDO / REDO
// ═══════════════════════════════════════════════════════════
function pushUndo() {
  history.push(JSON.stringify(appState.config));
  appBus.emit('history');
}
function undo() {
  const snapshot = history.undo(JSON.stringify(appState.config));
  if (snapshot === undefined) return;
  appState.config = JSON.parse(snapshot);
  refreshUI();
  appBus.emit('history');
  showToast('Undo', 'info');
}
function redo() {
  const snapshot = history.redo(JSON.stringify(appState.config));
  if (snapshot === undefined) return;
  appState.config = JSON.parse(snapshot);
  refreshUI();
  appBus.emit('history');
  showToast('Redo', 'info');
}

// ═══════════════════════════════════════════════════════════
// AUTO PREAMP
// ═══════════════════════════════════════════════════════════
function applyAutoPreamp() {
  if (!document.getElementById('auto-preamp-enabled').checked) return;
  const peak = freqGraph.getPeakGain ? freqGraph.getPeakGain() : 0;
  const preamp = peak > 0 ? parseFloat((-peak).toFixed(1)) : 0;
  appState.config.preamp = preamp;
  document.getElementById('preamp-slider').value = preamp;
  document.getElementById('preamp-value').textContent =
    `${preamp >= 0 ? '+' : ''}${preamp.toFixed(1)} dB`;
  freqGraph.setPreamp(preamp);
}

// ═══════════════════════════════════════════════════════════
// REFRESH UI
// ═══════════════════════════════════════════════════════════
// Per-scope renderers. Each entry redraws exactly one part of the UI so callers
// can do a surgical refresh (e.g. refresh('parametric','graph','count')) instead
// of re-rendering everything on every edit. Defined in the same order the old
// monolithic refreshUI() ran them, so refresh('all') is behavior-identical.
const REFRESHERS = {
  [REFRESH.PARAMETRIC]: () => parametricEQ.setFilters(appState.config.filters),
  [REFRESH.GRAPH]: () => {
    freqGraph.setFilters(appState.config.filters);
    freqGraph.setPreamp(appState.config.preamp || 0);
    updateGraphLegend();
  },
  [REFRESH.DEVICE]: () => renderDeviceSelector(appState.config.device || 'all'),
  [REFRESH.PREAMP]: () => {
    const preamp = appState.config.preamp || 0;
    document.getElementById('preamp-slider').value = preamp;
    document.getElementById('preamp-value').textContent =
      `${preamp >= 0 ? '+' : ''}${preamp.toFixed(1)} dB`;
  },
  [REFRESH.GRAPHIC]: () => {
    if (appState.config.graphicEQ) {
      graphicEQ.setBands(appState.config.graphicEQ.bands, appState.config.graphicEQ.enabled);
      freqGraph.setGraphicEQ(graphicEQ.getConfig());
    } else {
      freqGraph.setGraphicEQ(null);
    }
    syncGraphicEQControls();
  },
  [REFRESH.ROUTING]: () => {
    renderCopyRoutes();
    renderDelays();
  },
  [REFRESH.EFFECTS]: () => {
    renderVSTPlugins();
    renderLoudnessCorrection();
  },
  [REFRESH.INCLUDES]: () => renderIncludes(),
  [REFRESH.COUNT]: () => updateFilterCount(),
  [REFRESH.RAW]: () => updateRawConfigEditor(),
};

// Scoped dispatcher: refresh('parametric','graph') or refresh('all') / refresh().
const refresh = createRefresher(REFRESHERS, appBus);

// Full re-render (config replaced wholesale — load, undo/redo, reset).
function refreshUI() {
  refresh(REFRESH.ALL);
}

// ═══════════════════════════════════════════════════════════
// UTILITIES
// ═══════════════════════════════════════════════════════════
function markDirty() {
  appState.dirty = true;
  appBus.emit('dirty', true);
  if (getAutoSaveAPOEnabled()) {
    scheduleAutoApply();
  } else {
    if (autoApplyTimer) {
      clearTimeout(autoApplyTimer);
      autoApplyTimer = null;
    }
    updateStatus('Unsaved changes');
  }
  scheduleAutoSnapshot();
}

function scheduleAutoSnapshot() {
  if (autoSnapshotTimer) clearTimeout(autoSnapshotTimer);
  autoSnapshotTimer = setTimeout(() => {
    autoSnapshotTimer = null;
    saveAutoSnapshot(currentEQMode);
  }, AUTO_SNAPSHOT_DELAY_MS);
}

function saveAutoSnapshot(mode) {
  const store = getEQSnapshotStore();
  const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const snapshot = createEQSnapshot(mode, `🔄 Auto ${time}`);
  const existing = store[mode] || [];
  // Keep manual snapshots; cap auto-snapshots at AUTO_SNAPSHOT_MAX
  const manual = existing.filter(s => !s.name?.startsWith('🔄 Auto'));
  const autos  = existing.filter(s =>  s.name?.startsWith('🔄 Auto'));
  autos.unshift(snapshot);
  store[mode] = [...manual, ...autos.slice(0, AUTO_SNAPSHOT_MAX)];
  setEQSnapshotStore(store);
  renderEQSnapshotControls(mode);
}

function updateRawConfigEditor() {
  const editor = document.getElementById('raw-config-editor');
  if (editor) editor.value = serializeConfig(appState.config);
}

function scheduleAutoApply() {
  if (isApplyingConfig) return;
  if (!getAutoSaveAPOEnabled()) return;
  if (autoApplyTimer) clearTimeout(autoApplyTimer);
  autoApplyTimer = setTimeout(() => {
    autoApplyTimer = null;
    autoApplyConfig();
  }, AUTO_APPLY_DELAY_MS);
}

async function autoApplyConfig() {
  if (!getAutoSaveAPOEnabled()) return;
  if (!appState.dirty || isApplyingConfig) return;
  if (autoApplyInFlight) {
    autoApplyPending = true;
    return;
  }

  autoApplyInFlight = true;
  try {
    await saveConfig({ silent: true, skipUndo: true });
  } catch (err) {
    console.error('Auto-apply failed:', err);
    updateStatus('Auto-apply failed', true);
  } finally {
    autoApplyInFlight = false;
    if (autoApplyPending) {
      autoApplyPending = false;
      scheduleAutoApply();
    }
  }
}

function updateFilterCount() {
  const n = appState.config.filters.filter(f => !f.isEffect).length;
  const txt = `${n} filter${n !== 1 ? 's' : ''}`;
  const badge = document.getElementById('filter-count-badge');
  if (badge) badge.textContent = txt;
  const sfb = document.getElementById('status-filter-count');
  if (sfb) sfb.textContent = txt;
}

function updateStatus(text, isError = false) {
  const dot  = document.querySelector('.status-dot');
  const span = document.getElementById('status-text');
  if (dot)  dot.className  = `status-dot${isError ? ' error' : ''}`;
  if (span) span.textContent = text;
}

function showToast(message, type = 'success') {
  const icons = {
    success: '<svg class="toast-icon" viewBox="0 0 24 24"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" fill="#10b981"/></svg>',
    error:   '<svg class="toast-icon" viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z" fill="#ef4444"/></svg>',
    warning: '<svg class="toast-icon" viewBox="0 0 24 24"><path d="M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z" fill="#f59e0b"/></svg>',
    info:    '<svg class="toast-icon" viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z" fill="#00d4ff"/></svg>',
  };
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = icons[type] || icons.success;
  const text = document.createElement('span');
  text.textContent = message;
  el.appendChild(text);
  container.appendChild(el);
  setTimeout(() => { el.classList.add('fade-out'); setTimeout(() => el.remove(), 260); }, 3200);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g,'&amp;')
    .replace(/</g,'&lt;')
    .replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;');
}

/**
 * Sanitize a remote-supplied color for inline style interpolation. Accepts
 * #hex or simple rgb()/hsl()/named tokens; anything else falls back to a
 * neutral gray so registry data can never break out of the style attribute.
 */
function escapeCssColor(color) {
  const c = String(color || '').trim();
  if (/^#[0-9a-fA-F]{3,8}$/.test(c)) return c;
  if (/^[a-zA-Z]{3,20}$/.test(c)) return c;
  if (/^(?:rgb|rgba|hsl|hsla)\([\d\s.,%\/-]{1,40}\)$/.test(c)) return c;
  return '#888';
}

// ═══════════════════════════════════════════════════════════
// TARGET PICKER — Bundled / Squig / Upload / Custom
// ═══════════════════════════════════════════════════════════
function initTargetPicker() {
  const sourceSel   = document.getElementById('target-source');
  const nameSel     = document.getElementById('target-name');
  const upload      = document.getElementById('target-upload');
  const uploadWrap  = document.getElementById('target-upload-wrap');
  const customBar   = document.getElementById('target-customizer-bar');
  const allowCrossSource = document.getElementById('target-allow-cross-source');
  const clearBtn    = document.getElementById('target-clear');
  const targetHint  = document.getElementById('tp-hint');
  if (!sourceSel || !nameSel) return;

  // Squig DB source list is cached after first discovery.
  let squigSources = null;
  let activeSquigSourceId = selectedSquigSourceId;
  let activeSquigSource = selectedSquigSource;
  // Parsed reviewer config per source — keyed by source.id.
  const reviewerCfgCache = new Map();   // sourceId → {dir, groups}
  let reviewerLoadSeq = 0;
  let targetLoadSeq = 0;

  const defaultTargetHint = targetHint?.innerHTML || '';

  const setTargetHint = (message, type = '') => {
    if (!targetHint) return;
    targetHint.textContent = message;
    targetHint.className = `tp-hint${type ? ` ${type}` : ''}`;
  };

  const restoreTargetHint = () => {
    if (!targetHint) return;
    targetHint.innerHTML = defaultTargetHint;
    targetHint.className = 'tp-hint';
  };

  const ensureSquigSources = async () => {
    if (!squigSources) squigSources = await SquigDB.getSources().catch(() => []);
    return squigSources || [];
  };

  const getBrowserSourceId = () => {
    const browserFilter = document.getElementById('squig-source-filter');
    return browserFilter?.value || selectedSquigSourceId || freqGraph?.measurementMeta?.sourceId || '';
  };

  const setSquigTargetUnavailable = (message, type = 'warn') => {
    clearTarget();
    nameSel.innerHTML = `<option value="">${escapeHtml(message)}</option>`;
    nameSel.disabled = true;
    setTargetHint(message, type);
  };

  const setActiveSquigSource = async (sourceOrId, reason = 'picker') => {
    const sources = await ensureSquigSources();
    const id = typeof sourceOrId === 'string' ? sourceOrId : sourceOrId?.id;
    activeSquigSource = sourceOrId && typeof sourceOrId === 'object'
      ? sourceOrId
      : sources.find(s => s.id === id) || null;
    activeSquigSourceId = activeSquigSource?.id || '';
    if (activeSquigSource) {
      selectedSquigSource = activeSquigSource;
      selectedSquigSourceId = activeSquigSourceId;
      applyReviewerNormalization(activeSquigSource).catch(() => {});
    }
    if (sourceSel.value === 'squig') {
      if (allowCrossSource?.checked) await populateAllReviewerTargets(reason);
      else if (activeSquigSource) await populateReviewerTargets(activeSquigSource, reason);
      else setSquigTargetUnavailable('Choose a reviewer source in the Headphone Browser first.');
    }
  };

  const describeTarget = (target, displayName) => {
    const points = target.points || target.freq?.length || 0;
    const first = target.freq?.[0];
    const last = target.freq?.[target.freq.length - 1];
    const range = Number.isFinite(first) && Number.isFinite(last)
      ? `${Math.round(first)}-${Math.round(last)} Hz`
      : 'unknown range';
    const source = target.sourceName || target.category || 'target';
    return `${displayName} loaded from ${source}: ${points} points, ${range}. Graph normalization: ${describeGraphNormalization()}.`;
  };

  const applyTarget = (target, displayName) => {
    if (!target || !target.freq || !target.spl) return;
    // Pass through freqGraph so it is shown (NOT applied as EQ) — filters are
    // only created when the user presses "Run AutoEQ".
    const freeTargets = !!allowCrossSource?.checked;
    const targetMeta = buildTargetMeta(target, displayName, {
      allowCrossSource: freeTargets,
      allowUnsafeMatch: freeTargets,
    });
    tcBaseTargetData = { freq: target.freq.slice(), spl: target.spl.slice(), meta: targetMeta };
    freqGraph.setTargetData({ freq: target.freq, spl: target.spl }, targetMeta);
    rebuildCustomTarget();
    if (freqGraph.prefBoundsVisible) refreshPreferenceBounds();
    updateGraphLegend();
    updateAutoEQButtonState();
    setTargetHint(describeTarget(target, displayName), 'ok');
    if (freqGraph.measurementData) {
      const compatibility = freqGraph.getCurveCompatibility();
      if (!compatibility.ok) setTargetHint(`Curve mismatch: ${compatibility.message}`, 'error');
      else if (compatibility.warnings.length) setTargetHint(`${describeTarget(target, displayName)} Warning: ${compatibility.warnings[0]}`, 'warn');
    }
    showToast(`Target: ${displayName}`, 'info');
  };

  const clearTarget = () => {
    tcBaseTargetData = null;
    freqGraph.setTargetData(null);
    restoreTargetHint();
    updateGraphLegend();
    updateAutoEQButtonState();
  };

  // ── Populate the name dropdown based on the selected source ────
  const populateBundled = async () => {
    const list = await TargetLoader.loadBundledIndex();
    nameSel.innerHTML = '';
    if (!list.length) {
      nameSel.innerHTML = '<option value="">(no bundled targets)</option>';
      return;
    }
    const groups = {};
    for (const t of list) {
      const cat = t.category || 'other';
      (groups[cat] = groups[cat] || []).push(t);
    }
    const order = ['harman', 'neutral', 'diffuse-field', 'reviewer', 'custom', 'other'];
    for (const cat of order) {
      if (!groups[cat]) continue;
      const og = document.createElement('optgroup');
      og.label = ({
        harman: 'Harman', neutral: 'Neutral', 'diffuse-field': 'Diffuse Field',
        reviewer: 'Reviewer', custom: 'Custom', other: 'Other'
      })[cat] || cat;
      for (const t of groups[cat]) {
        const opt = document.createElement('option');
        opt.value = t.name;
        opt.textContent = t.name;
        og.appendChild(opt);
      }
      nameSel.appendChild(og);
    }
    // Default to Harman IE 2019v2 when available
    const preferred = list.find(t => t.name === 'Harman IE 2019v2') || list[0];
    if (preferred) nameSel.value = preferred.name;
  };

  // Squig flow is two-step: first pick a reviewer, then pick ONE of the
  // targets *that reviewer themselves ships* in their config.js. Never
  // mix targets across reviewers — each list is siloed.
  const populateSquigReviewers = async (seq) => {
    if (reviewerSel) reviewerSel.innerHTML = '<option value="">Loading sites…</option>';
    nameSel.innerHTML = '<option value="">Select a reviewer first…</option>';
    nameSel.disabled = true;
    if (!squigSources) {
      squigSources = await SquigDB.getSources().catch(() => []);
    }
    if (seq !== reviewerLoadSeq || sourceSel.value !== 'squig') return false;
    if (!reviewerSel) return;
    reviewerSel.innerHTML = '';
    if (!squigSources.length) {
      reviewerSel.innerHTML = '<option value="">(no squig sites reachable)</option>';
      return false;
    }
    // Sort A→Z for easier scanning.
    const sorted = squigSources.slice().sort((a, b) => a.name.localeCompare(b.name));
    for (const src of sorted) {
      const opt = document.createElement('option');
      opt.value = src.id;
      opt.textContent = `${src.icon || '🎧'} ${src.name} (${src.type})`;
      reviewerSel.appendChild(opt);
    }
    reviewerSel.value = '';
    return true;
  };

  const reviewerTargetValue = (sourceId, file) => `reviewer::${sourceId}::${encodeURIComponent(file)}`;

  const parseReviewerTargetValue = (value) => {
    if (!value?.startsWith('reviewer::')) return null;
    const parts = value.split('::');
    if (parts.length < 3) return null;
    return {
      sourceId: parts[1],
      file: decodeURIComponent(parts.slice(2).join('::')),
    };
  };

  const appendReviewerTargetOptions = (source, cfg, includeSourceName = false) => {
    if (!source || !cfg?.groups?.length) return 0;
    let count = 0;
    for (const g of cfg.groups) {
      const og = document.createElement('optgroup');
      og.label = includeSourceName
        ? `${source.icon || ''} ${source.name} (${source.type || 'source'}) - ${g.type || 'Targets'}`
        : (g.type || 'Targets');
      for (const f of g.files) {
        const opt = document.createElement('option');
        opt.value = includeSourceName ? reviewerTargetValue(source.id, f.file) : f.file;
        opt.textContent = f.name || f.file;
        opt.dataset.sourceId = source.id;
        opt.dataset.group = g.type || 'Targets';
        og.appendChild(opt);
        count++;
      }
      nameSel.appendChild(og);
    }
    return count;
  };

  const loadReviewerConfigCached = async (source) => {
    let cfg = reviewerCfgCache.get(source.id);
    if (!cfg) {
      cfg = await TargetLoader.fetchReviewerConfig(source).catch((err) => {
        console.warn(`[targetPicker] ${source.name} config load failed:`, err.message);
        return null;
      });
      if (cfg) reviewerCfgCache.set(source.id, cfg);
    }
    return cfg;
  };

  const populateAllReviewerTargets = async (reason = 'free-targets') => {
    const seq = ++reviewerLoadSeq;
    clearTarget();
    delete nameSel.dataset.autoTarget;
    nameSel.disabled = true;
    nameSel.innerHTML = '<option value="">Loading all reviewer targets...</option>';
    setTargetHint('Loading targets from all reviewer sources. This may take a moment...');

    const sources = (await ensureSquigSources()).slice().sort((a, b) => a.name.localeCompare(b.name));
    if (!sources.length) {
      setSquigTargetUnavailable('No squig reviewer sources are reachable.');
      return false;
    }

    const activeId = activeSquigSourceId || getBrowserSourceId();
    const orderedSources = [
      ...sources.filter(s => s.id === activeId),
      ...sources.filter(s => s.id !== activeId),
    ];

    const loaded = await Promise.allSettled(orderedSources.map(async source => {
      const cfg = await loadReviewerConfigCached(source);
      return { source, cfg };
    }));
    if (seq !== reviewerLoadSeq || sourceSel.value !== 'squig' || !allowCrossSource?.checked) return false;

    nameSel.innerHTML = '';
    let count = 0;
    let reviewerCount = 0;
    for (const result of loaded) {
      if (result.status !== 'fulfilled') continue;
      const { source, cfg } = result.value || {};
      if (!cfg?.groups?.length) continue;
      const added = appendReviewerTargetOptions(source, cfg, true);
      if (added) {
        count += added;
        reviewerCount++;
      }
    }

    if (!count) {
      setSquigTargetUnavailable('No reviewer target lists were reachable from the browser.', 'warn');
      return false;
    }

    nameSel.disabled = false;
    nameSel.selectedIndex = 0;
    setTargetHint(`Free reviewer targets enabled: ${count} targets from ${reviewerCount} reviewers are available for any gear.`, 'ok');
    onNameChange();
    return true;
  };

  // Populate #target-name from THIS reviewer's config.js only.
  const populateReviewerTargets = async (source) => {
    const seq = ++reviewerLoadSeq;
    activeSquigSource = source;
    activeSquigSourceId = source.id;
    clearTarget();
    nameSel.disabled = true;
    nameSel.innerHTML = '<option value="">Loading reviewer targets…</option>';
    setTargetHint(`Loading targets declared by ${source.name} only...`);
    const cfg = await loadReviewerConfigCached(source);
    if (seq !== reviewerLoadSeq || sourceSel.value !== 'squig' || activeSquigSourceId !== source.id) {
      return false;
    }
    nameSel.innerHTML = '';

    if (!cfg || !cfg.groups.length) {
      // Fallback 1: probe well-known target paths on this exact source.
      const guess = await TargetLoader.autoDiscoverSquigTarget(source).catch(() => null);
      if (seq !== reviewerLoadSeq || sourceSel.value !== 'squig' || activeSquigSourceId !== source.id) {
        return false;
      }
      if (guess) {
        const opt = document.createElement('option');
        opt.value = `__auto__::${guess.name}`;
        opt.textContent = guess.name.replace(/^.*·\s*/, '');
        nameSel.appendChild(opt);
        nameSel.dataset.autoTarget = JSON.stringify(guess);
        nameSel.disabled = false;
        setTargetHint(`${source.name} did not declare targets in config.js; using an isolated fallback target.`, 'warn');
        return true;
      }

      // Fallback 2: look for a sibling source (same baseUrl + same gear type, folder "/")
      // that DOES have a config.js. Handles e.g. reviewers whose headphone measurements
      // live under /headphones/ but whose targets are declared in the root source.
      if (source.folder && source.folder !== '/') {
        const allSources = await ensureSquigSources();
        const sibling = allSources.find(s =>
          s.id !== source.id &&
          s.baseUrl === source.baseUrl &&
          s.type === source.type &&
          (s.folder === '/' || s.folder === '')
        );
        if (sibling) {
          const sibCfg = await loadReviewerConfigCached(sibling);
          if (seq !== reviewerLoadSeq || sourceSel.value !== 'squig' || activeSquigSourceId !== source.id) {
            return false;
          }
          if (sibCfg?.groups?.length) {
            delete nameSel.dataset.autoTarget;
            appendReviewerTargetOptions(sibling, sibCfg, false);
            nameSel.disabled = false;
            if (nameSel.options.length) nameSel.selectedIndex = 0;
            const count = [...nameSel.options].filter(o => o.value).length;
            setTargetHint(`${source.name} has no own targets — showing ${sibling.name} targets (same site, same rig).`, 'warn');
            onNameChange();
            return true;
          }
        }
      }

      nameSel.innerHTML = '<option value="">(no targets declared by this reviewer)</option>';
      setTargetHint(`${source.name} has no parseable reviewer-specific targets.`, 'warn');
      return true;
    }

    delete nameSel.dataset.autoTarget;
    // Group by the reviewer's own `type` labels (e.g. Δ / Preference / Neutral).
    appendReviewerTargetOptions(source, cfg, false);
    nameSel.disabled = false;
    // Auto-select first option in first group so onNameChange can fire.
    if (nameSel.options.length) nameSel.selectedIndex = 0;
    const count = [...nameSel.options].filter(o => o.value).length;
    setTargetHint(`${source.name} targets loaded from its own config.js only (${count} targets).`, 'ok');
    return true;
  };

  const populateUpload = () => {
    nameSel.innerHTML = '<option value="">Pick a .txt file on the right ➤</option>';
    nameSel.disabled = true;
  };

  const populateCustom = () => {
    // Synthetic target: start from a flat baseline, customizer sliders shape it.
    nameSel.innerHTML = '<option value="flat">Flat (shape with sliders)</option>';
    nameSel.disabled = true;
  };

  // ── Reactively swap out the name dropdown when the source changes ─
  const createSyntheticTarget = () => {
    const freqs = [];
    for (let i = 0; i < 512; i++) freqs.push(20 * Math.pow(1000, i / 511));
    return {
      name: 'Synthetic Custom Target',
      category: 'custom',
      source: 'synthetic',
      sourceName: 'Synthetic',
      sourceType: freqGraph?.measurementMeta?.sourceType || 'generic',
      freq: freqs,
      spl: freqs.map(() => 0),
    };
  };

  const onSourceChange = async () => {
    const seq = ++reviewerLoadSeq;
    ++targetLoadSeq;
    nameSel.disabled = false;
    uploadWrap.style.display = 'none';
    // Advanced target shaping is available for every target source.
    // ships reviewer-tuned targets) — users can tilt/bass/treble any target.
    customBar.style.display = '';
    const src = sourceSel.value;
    if (src !== 'bundled') clearTarget();
    if (src === 'bundled') {
      await populateBundled();
      if (seq !== reviewerLoadSeq || sourceSel.value !== src) return;
      onNameChange();
    } else if (src === 'squig') {
      await ensureSquigSources();
      if (seq !== reviewerLoadSeq || sourceSel.value !== src) return;
      if (allowCrossSource?.checked) {
        await populateAllReviewerTargets('target-source');
      } else {
        const srcId = activeSquigSourceId || getBrowserSourceId();
        if (!srcId) {
          setSquigTargetUnavailable('Choose a reviewer source in the Headphone Browser first.');
          return;
        }
        await setActiveSquigSource(srcId, 'target-source');
      }
    } else if (src === 'upload') {
      populateUpload();
      uploadWrap.style.display = '';
    } else if (src === 'custom') {
      populateCustom();
      // Build a flat baseline across the audio band
      const freqs = [];
      for (let i = 0; i < 512; i++) {
        freqs.push(20 * Math.pow(1000, i / 511));   // 20 … 20000 Hz log-spaced
      }
      applyTarget(createSyntheticTarget(), 'Synthetic Custom Target');
    }
  };

  const onNameChange = async () => {
    const seq = ++targetLoadSeq;
    const src = sourceSel.value;
    const value = nameSel.value;
    if (!value) return;

    if (src === 'bundled') {
      try {
        const t = await TargetLoader.loadBundledTarget(value);
        if (seq !== targetLoadSeq || sourceSel.value !== src || nameSel.value !== value) return;
        applyTarget(t, t.name);
      } catch (err) {
        showToast(`Target load failed: ${err.message}`, 'error');
      }
    } else if (src === 'squig') {
      const parsedReviewerTarget = parseReviewerTargetValue(value);
      const targetSourceId = parsedReviewerTarget?.sourceId || activeSquigSourceId;
      const site = (squigSources || []).find(s => s.id === targetSourceId) || activeSquigSource;
      if (!site) return;
      // Fallback target (autoDiscover) is serialised into a data-attr.
      if (value.startsWith('__auto__::') && nameSel.dataset.autoTarget) {
        try {
          const t = JSON.parse(nameSel.dataset.autoTarget);
          applyTarget(t, t.name);
        } catch { /* ignore */ }
        return;
      }
      try {
        const targetFile = parsedReviewerTarget?.file || value;
        const t = await TargetLoader.loadReviewerTarget(site, targetFile);
        await applyReviewerNormalization(site);
        if (
          seq !== targetLoadSeq ||
          sourceSel.value !== src ||
          nameSel.value !== value
        ) return;
        applyTarget(t, t.shortName ? `${site.name} · ${t.shortName}` : t.name);
      } catch (err) {
        showToast(`Target load failed: ${err.message}`, 'error');
        setTargetHint(`${site.name}: ${err.message}`, 'error');
      }
    }
  };

  sourceSel.addEventListener('change', onSourceChange);
  [...sourceSel.options].forEach(opt => {
    if (!['bundled', 'squig', 'upload', 'custom'].includes(opt.value)) opt.remove();
  });
  nameSel.addEventListener('change', onNameChange);
  const updateTargetMatchOptions = () => {
    const freeTargets = !!allowCrossSource?.checked;
    if (tcBaseTargetData?.meta) {
      tcBaseTargetData.meta.allowCrossSource = freeTargets;
      tcBaseTargetData.meta.allowUnsafeMatch = freeTargets;
    }
    if (freqGraph?.targetData) {
      if (tcBaseTargetData?.meta) {
        rebuildCustomTarget();
      } else {
        freqGraph.setTargetData(freqGraph.getRawTargetData() || freqGraph.targetData, {
          ...(freqGraph.targetMeta || {}),
          allowCrossSource: freeTargets,
          allowUnsafeMatch: freeTargets,
        });
      }
      syncGraphFeatureControls();
      updateAutoEQButtonState();
    }
    if (sourceSel.value === 'squig') onSourceChange();
  };
  allowCrossSource?.addEventListener('change', updateTargetMatchOptions);
  window.addEventListener('squig-source-selected', (event) => {
    const detail = event.detail || {};
    const nextSource = detail.source || detail.sourceId;
    if (detail.source) {
      activeSquigSource = detail.source;
      activeSquigSourceId = detail.source.id;
    }
    if (sourceSel.value === 'squig' && nextSource) setActiveSquigSource(nextSource, detail.reason || 'shared');
  });

  upload.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const t = await TargetLoader.loadUploadedTarget(file);
      applyTarget(t, t.name);
    } catch (err) {
      showToast(`Upload failed: ${err.message}`, 'error');
    }
  });

  clearBtn.addEventListener('click', () => {
    clearTarget();
    nameSel.value = '';
    showToast('Target cleared', 'info');
  });

  // Initial load: bundled targets, Harman IE 2019v2 preselected — but do NOT
  // auto-apply so the user sees an empty graph until they pick.
  onSourceChange();
}

// ═══════════════════════════════════════════════════════════
// TARGET CUSTOMIZER
// ═══════════════════════════════════════════════════════════
function initTargetCustomizer() {
  const tiltSlider    = document.getElementById('tc-tilt');
  const bassSlider    = document.getElementById('tc-bass');
  const trebleSlider  = document.getElementById('tc-treble');
  const earGainSlider = document.getElementById('tc-ear-gain');
  const tiltVal       = document.getElementById('tc-tilt-val');
  const bassVal       = document.getElementById('tc-bass-val');
  const trebleVal     = document.getElementById('tc-treble-val');
  const earGainVal    = document.getElementById('tc-ear-gain-val');
  const presetSel     = document.getElementById('tc-preset-select');
  const resetBtn      = document.getElementById('tc-reset');

  if (!tiltSlider) return;

  const applyTC = () => {
    tcState.tilt    = parseFloat(tiltSlider.value);
    tcState.bass    = parseFloat(bassSlider.value);
    tcState.treble  = parseFloat(trebleSlider.value);
    tcState.earGain = earGainSlider ? parseFloat(earGainSlider.value) : 0;

    tiltVal.textContent   = `${tcState.tilt >= 0 ? '+' : ''}${tcState.tilt.toFixed(1)} dB/oct`;
    bassVal.textContent   = `${tcState.bass >= 0 ? '+' : ''}${tcState.bass.toFixed(1)} dB`;
    trebleVal.textContent = `${tcState.treble >= 0 ? '+' : ''}${tcState.treble.toFixed(1)} dB`;
    if (earGainVal) earGainVal.textContent = `${tcState.earGain >= 0 ? '+' : ''}${tcState.earGain.toFixed(1)} dB`;

    rebuildCustomTarget();
  };

  tiltSlider.addEventListener('input', applyTC);
  bassSlider.addEventListener('input', applyTC);
  trebleSlider.addEventListener('input', applyTC);
  earGainSlider?.addEventListener('input', applyTC);

  presetSel.addEventListener('change', (e) => {
    const p = e.target.value;
    if (!p) return;
    const presets = {
      neutral: { tilt: 0,    bass: 0,  treble: 0,  earGain: 0 },
      harman:  { tilt: 0,    bass: 6,  treble: -2, earGain: 0 },
      warm:    { tilt: -0.5, bass: 3,  treble: -3, earGain: 0 },
      bright:  { tilt: 0.5,  bass: -2, treble: 3,  earGain: 0 },
    };
    const vals = presets[p];
    if (!vals) return;
    tcState = { ...vals };
    tiltSlider.value   = vals.tilt;
    bassSlider.value   = vals.bass;
    trebleSlider.value = vals.treble;
    if (earGainSlider) earGainSlider.value = vals.earGain;
    applyTC();
    e.target.value = '';
  });

  resetBtn.addEventListener('click', () => {
    tcState = { ...TARGET_ADJUSTMENT_DEFAULTS };
    tiltSlider.value   = 0;
    bassSlider.value   = 0;
    trebleSlider.value = 0;
    if (earGainSlider) earGainSlider.value = 0;
    applyTC();
  });
}

// Rebuild the target curve in the graph using tcState adjustments
function rebuildCustomTarget() {
  // Work from the last-loaded base target data (before customization)
  const base = tcBaseTargetData || freqGraph.targetData;
  if (!base || !base.freq.length) return;

  tcState = normalizeTargetAdjustments(tcState);
  const adjustedTarget = applyTargetAdjustments(base, tcState);
  const adjusted = isTargetAdjusted(tcState);
  const adjustmentLabel = formatTargetAdjustmentLabel(tcState);
  freqGraph.setTargetData(adjustedTarget, {
    ...(base.meta || freqGraph.targetMeta || {}),
    customized: adjusted,
    adjustmentLabel,
    targetAdjustments: { ...tcState },
  });
  if (freqGraph.prefBoundsVisible) refreshPreferenceBounds();
  updateGraphLegend();
  updateAutoEQButtonState();
}

// ═══════════════════════════════════════════════════════════
// PREFERENCE BOUNDS (Harman-inspired)
// ═══════════════════════════════════════════════════════════
function refreshPreferenceBounds() {
  if (!freqGraph) return;
  freqGraph.setPrefBounds(buildPreferenceBounds());
}

function buildPreferenceBounds() {
  const base = freqGraph?.targetData?.freq?.length ? freqGraph.targetData : null;
  if (!base) return buildHarmanPrefBounds();

  const freqs = [];
  const upper = [];
  const lower = [];
  const count = 180;
  for (let i = 0; i <= count; i++) {
    const f = 20 * Math.pow(1000, i / count);
    const center = freqGraph._interpolateSplAt(base, f);
    const tolerance = preferenceToleranceDb(f);
    freqs.push(f);
    upper.push(center + tolerance.upper);
    lower.push(center - tolerance.lower);
  }
  return {
    upper: { freq: freqs, spl: upper },
    lower: { freq: freqs, spl: lower },
  };
}

function preferenceToleranceDb(freq) {
  if (freq < 60) return { upper: 4.5, lower: 5.5 };
  if (freq < 200) return { upper: 3.5, lower: 4.5 };
  if (freq < 1000) return { upper: 2.0, lower: 2.5 };
  if (freq < 4000) return { upper: 2.5, lower: 2.5 };
  if (freq < 8000) return { upper: 3.5, lower: 4.0 };
  if (freq < 12000) return { upper: 5.0, lower: 6.0 };
  return { upper: 7.0, lower: 9.0 };
}

function buildHarmanPrefBounds() {
  // Simplified Harman-inspired preference bounds
  // Upper: slightly boosted bass + gentle treble roll-off
  // Lower: flatter bass + more treble roll-off
  // All values relative to 1 kHz (0 dB)
  const points = [
    // [freq, upperBound, lowerBound]
    [20,    8,   2],
    [30,    7,   1],
    [50,    6,   0],
    [80,    5,   -1],
    [120,   4,   -1],
    [200,   2,   -1],
    [500,   1,   -1],
    [1000,  0,    0],
    [2000,  0,   -1],
    [3000,  1,   -1],
    [4000,  2,   -2],
    [6000,  1,   -4],
    [8000, -1,   -7],
    [10000,-2,   -9],
    [12000,-3,  -11],
    [16000,-5,  -14],
    [20000,-7,  -17],
  ];

  return {
    upper: { freq: points.map(p => p[0]), spl: points.map(p => p[1]) },
    lower: { freq: points.map(p => p[0]), spl: points.map(p => p[2]) },
  };
}

// ═══════════════════════════════════════════════════════════
// HID DEVICE PANEL
// ═══════════════════════════════════════════════════════════
function initHIDPanel() {
  const disconnectedState = document.getElementById('hid-disconnected-state');
  const connectedState    = document.getElementById('hid-connected-state');
  const btnConnect        = document.getElementById('btn-hid-connect');
  const btnDisconnect     = document.getElementById('btn-hid-disconnect');
  const btnPush           = document.getElementById('btn-hid-push');
  const btnPull           = document.getElementById('btn-hid-pull');
  const deviceName        = document.getElementById('hid-device-name');
  const deviceSub         = document.getElementById('hid-device-sub');
  const slotSelect        = document.getElementById('hid-slot-select');
  const statusMsg         = document.getElementById('hid-status-msg');
  const connectorSel      = document.getElementById('device-connector');
  const networkRow        = document.getElementById('hid-network-row');
  const networkHost       = document.getElementById('device-network-host');

  if (!btnConnect) return; // panel not in DOM

  function refreshConnectorAvailability() {
    if (!connectorSel) return;
    const connectors = devicePeq.listConnectors();
    for (const meta of connectors) {
      const opt = connectorSel.querySelector(`option[value="${meta.key}"]`);
      if (!opt) continue;
      opt.textContent = meta.label;
      opt.title = meta.available ? meta.label : `${meta.label} is not available in this app session`;
      opt.disabled = !meta.available;
    }
    if (connectorSel.selectedOptions[0]?.disabled) {
      const firstAvailable = connectors.find(meta => meta.available);
      if (firstAvailable) connectorSel.value = firstAvailable.key;
    }
  }

  function showHIDStatus(msg, type = 'info') {
    statusMsg.textContent = msg;
    statusMsg.className   = `hid-status-msg ${type}`;
    statusMsg.style.display = 'block';
  }
  function hideHIDStatus() {
    statusMsg.style.display = 'none';
  }

  function setConnectedUI(device) {
    disconnectedState.style.display = 'none';
    connectedState.style.display    = '';

    deviceName.textContent = device.model || 'Unknown Device';
    deviceSub.textContent  = `${device.manufacturer || ''} · ${device.modelConfig?.maxFilters || 10} bands max · ${device.protocol || 'usb-hid'}`;

    slotSelect.innerHTML = '';
    for (const slot of (devicePeq.getAvailableSlots() || [])) {
      const opt = document.createElement('option');
      opt.value       = slot.id;
      opt.textContent = slot.name;
      slotSelect.appendChild(opt);
    }

    // Try to pre-select the current slot
    devicePeq.getCurrentSlot().then(slotId => {
      if (slotId != null) slotSelect.value = slotId;
    }).catch(() => {});

    hideHIDStatus();
  }

  function setDisconnectedUI() {
    connectedState.style.display    = 'none';
    disconnectedState.style.display = '';
    hideHIDStatus();
  }

  // ── Connector dropdown: swap UI hint and show network host input ──
  if (connectorSel) {
    refreshConnectorAvailability();
    const onConnectorChange = () => {
      const isNet = connectorSel.value === 'network';
      if (networkRow) networkRow.style.display = isNet ? '' : 'none';
    };
    connectorSel.addEventListener('change', onConnectorChange);
    onConnectorChange();
  }

  // ── Connect ────────────────────────────────────────────────
  btnConnect.addEventListener('click', async () => {
    btnConnect.disabled = true;
    btnConnect.textContent = 'Connecting…';
    try {
      const key = connectorSel?.value || 'hid';
      const opts = key === 'network' ? { host: (networkHost?.value || '').trim() } : {};
      const device = await devicePeq.connect(key, opts);
      if (device) {
        setConnectedUI(device);
        showToast(`Connected: ${device.model}`, 'success');
      } else {
        showToast('No device selected', 'warning');
      }
    } catch (err) {
      showToast(`Connect error: ${err.message}`, 'error');
    } finally {
      btnConnect.disabled = false;
      btnConnect.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none"><path d="M10.5 20H6a2 2 0 01-2-2V6a2 2 0 012-2h12a2 2 0 012 2v5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M15 15l2 2 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg> Connect Device`;
    }
  });

  // ── Disconnect ─────────────────────────────────────────────
  btnDisconnect.addEventListener('click', async () => {
    await devicePeq.disconnect();
    setDisconnectedUI();
    showToast('Device disconnected', 'info');
  });

  // ── Push EQ ───────────────────────────────────────────────
  btnPush.addEventListener('click', async () => {
    if (!devicePeq.isConnected()) return;

    const filters = parametricEQ.getFilters().filter(f => f.enabled !== false);
    const preamp  = appState.config.preamp || 0;
    const slot    = parseInt(slotSelect.value, 10);

    btnPush.disabled    = true;
    btnPull.disabled    = true;
    showHIDStatus('Pushing EQ to device…', 'info');

    try {
      const disconnected = await devicePeq.push(filters, preamp, slot);
      if (disconnected) {
        setDisconnectedUI();
        showToast('EQ pushed — device disconnected after save (normal for this model)', 'success');
      } else {
        showHIDStatus('EQ pushed successfully!', 'success');
        showToast('EQ pushed to device', 'success');
      }
    } catch (err) {
      showHIDStatus(`Push failed: ${err.message}`, 'error');
      showToast(`Push failed: ${err.message}`, 'error');
      if (err.message.includes('disconnected')) setDisconnectedUI();
    } finally {
      btnPush.disabled = false;
      btnPull.disabled = false;
    }
  });

  // ── Pull EQ ───────────────────────────────────────────────
  btnPull.addEventListener('click', async () => {
    if (!devicePeq.isConnected()) return;

    btnPush.disabled = true;
    btnPull.disabled = true;
    showHIDStatus('Reading EQ from device…', 'info');

    try {
      const { filters, globalGain } = await devicePeq.pull();

      if (!filters || filters.length === 0) {
        showHIDStatus('No filters returned from device', 'error');
        return;
      }

      pushUndo();
      appState.config.filters = filters;
      appState.config.preamp  = globalGain - (devicePeq.getDevice()?.modelConfig?.maxGain || 12);

      parametricEQ.setFilters(appState.config.filters);
      freqGraph.setFilters(appState.config.filters);

      const preampEl = document.getElementById('preamp-slider');
      const preampVal = document.getElementById('preamp-value');
      if (preampEl) {
        preampEl.value     = appState.config.preamp;
        preampVal.textContent = `${appState.config.preamp >= 0 ? '+' : ''}${appState.config.preamp.toFixed(1)} dB`;
        freqGraph.setPreamp(appState.config.preamp);
      }

      markDirty();
      updateFilterCount();
      showHIDStatus(`Pulled ${filters.length} filters from device`, 'success');
      showToast(`Pulled ${filters.length} filters from device`, 'success');
      openEqualizer('parametric');
    } catch (err) {
      showHIDStatus(`Pull failed: ${err.message}`, 'error');
      showToast(`Pull failed: ${err.message}`, 'error');
      if (err.message.includes('disconnected')) setDisconnectedUI();
    } finally {
      btnPush.disabled = false;
      btnPull.disabled = false;
    }
  });
}

window.neonEqualizerApplyConfigText = (text, message = 'EQ changed from Windows') => {
  if (!text) return false;
  loadConfigFromText(text);
  updateStatus(message);
  showToast(message, 'info');
  return true;
};
