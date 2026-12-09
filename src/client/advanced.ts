// Advanced rules and debug (docs/GDD.md §9b): the numbers of data/tuning.json a player may change for a match, and
// the debug overlay switch. Rule changes are saved on this device and travel in the match header (`Header.tune`), so
// a match played with them still replays from its log. In a room the form edits the room's rules instead.
import {
  TUNING_KNOBS,
  cleanOverrides,
  defaultTuning,
  type TuneOverrides,
  type TuningKnob,
} from '../sim/world';
import { t, tKey, tNumber, tSeconds } from './i18n';
import { options, setOption } from './options';

const STORAGE_KEY = 'lanternfall.tuning';
const TICKS_PER_SECOND = 60;

function loadSaved(): TuneOverrides {
  try {
    return cleanOverrides(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'));
  } catch {
    return {};
  }
}

let saved: TuneOverrides = loadSaved();
/** the rules of the room this screen is in, or null outside a room */
let shared: TuneOverrides | null = null;
let locked = false;
/** called with the new overrides after the player changes a rule */
let onTuneChange: (overrides: TuneOverrides) => void = () => {};
/** puts the current values back into the mounted form */
let refreshForm: () => void = () => {};

/** The rule overrides for the next match: the room's while in one, else this device's saved ones. */
export function tuneOverrides(): TuneOverrides {
  return { ...(shared ?? saved) };
}

/** This device's saved overrides, whatever room it is in (a host offers them to its new room). */
export function savedOverrides(): TuneOverrides {
  return { ...saved };
}

/** Enter a room (its rules, as the relay sent them) or leave it (null). */
export function setRoomRules(rules: TuneOverrides | null): void {
  shared = rules === null ? null : cleanOverrides(rules);
  refreshForm();
}

/** A room's match is on: its rules cannot change until it ends. */
export function lockRules(isLocked: boolean): void {
  locked = isLocked;
  refreshForm();
}

function store(overrides: TuneOverrides): void {
  const clean = cleanOverrides(overrides);
  if (shared !== null) {
    shared = clean;
  } else {
    saved = clean;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    } catch {
      /* storage unavailable */
    }
  }
  onTuneChange(clean);
  refreshForm();
}

/** Back to the shipped rules. */
export function resetRules(): void {
  store({});
}

function valueOf(knob: TuningKnob): number {
  return tuneOverrides()[knob.key] ?? defaultTuning(knob.key);
}

function valueText(knob: TuningKnob, value: number): string {
  if (knob.unit === 'ticks') {
    return tSeconds(value / TICKS_PER_SECOND);
  }
  return tNumber(value, knob.unit === 'speed' ? 2 : 0);
}

function knobName(knob: TuningKnob): string {
  const [group, field] = knob.key.split('.');
  return tKey(`adv.${group}.${field}`);
}

/** One rule: its name with the current value (and the shipped one when changed) over a slider. */
function knobRow(form: HTMLElement, knob: TuningKnob): () => void {
  const id = `adv-${knob.key.replace('.', '-')}`;
  const label = document.createElement('label');
  label.className = 'text-sm text-mute';
  label.htmlFor = id;
  const name = document.createElement('span');
  name.textContent = knobName(knob);
  const shown = document.createElement('small');
  shown.className = 'block text-xs text-ink';
  label.append(name, shown);

  const slider = document.createElement('input');
  slider.type = 'range';
  slider.id = id;
  slider.min = String(knob.min);
  slider.max = String(knob.max);
  slider.step = String(knob.step);
  slider.className = 'w-full accent-seed';
  slider.addEventListener('input', () => {
    store({ ...tuneOverrides(), [knob.key]: Number(slider.value) });
  });
  form.append(label, slider);

  return () => {
    const value = valueOf(knob);
    const text = valueText(knob, value);
    const usual = defaultTuning(knob.key);
    slider.value = String(value);
    slider.disabled = locked;
    slider.setAttribute('aria-valuetext', text);
    shown.textContent =
      value === usual ? text : t('adv.changed', { value: text, usual: valueText(knob, usual) });
  };
}

/** The debug overlay switch (the same switch as F1). */
function debugRow(form: HTMLElement): () => void {
  const label = document.createElement('span');
  label.className = 'text-sm text-mute';
  label.id = 'lbl-adv-debug';
  label.textContent = t('adv.debug');
  const help = document.createElement('small');
  help.className = 'block text-xs text-mute/70';
  help.textContent = t('adv.debug.help');
  label.appendChild(help);

  const group = document.createElement('div');
  group.className = 'seg';
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-labelledby', label.id);
  const buttons = [false, true].map((on) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = on ? t('opt.value.on') : t('opt.value.off');
    button.setAttribute('role', 'radio');
    button.addEventListener('click', () => {
      setOption('debug', on);
      refreshForm();
    });
    group.appendChild(button);
    return { on, button };
  });
  form.append(label, group);

  return () => {
    for (const { on, button } of buttons) {
      const picked = options.debug === on;
      button.setAttribute('aria-pressed', String(picked));
      button.setAttribute('aria-checked', String(picked));
    }
  };
}

/**
 * Build the Advanced form into `form`. `onChange` gets the new overrides whenever the player changes a rule (a
 * screen in a room sends them to the relay). Call again after a language change.
 */
export function mountAdvanced(form: HTMLElement, onChange: (overrides: TuneOverrides) => void): void {
  onTuneChange = onChange;
  form.innerHTML = '';
  const refreshers = [debugRow(form), ...TUNING_KNOBS.map((knob) => knobRow(form, knob))];
  refreshForm = () => {
    for (const refresh of refreshers) {
      refresh();
    }
  };
  refreshForm();
}

/** Put the current values back into the form (the debug switch can change from F1). */
export function syncAdvanced(): void {
  refreshForm();
}
