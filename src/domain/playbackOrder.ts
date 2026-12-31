import type { PlaybackOrder } from './types';

/**
 * Pure, framework-free Playback Order domain model & interaction state machine.
 */

export type PlaybackOrderGroup = 'neutral' | 'repeat' | 'shuffle';
export type PlaybackOrderGlyph = 'repeat' | 'shuffle';
export type PlaybackOrderBadge = '1' | 'A' | 'F' | '?' | null;

export interface PlaybackOrderMeta {
  readonly group: PlaybackOrderGroup;
  readonly glyph: PlaybackOrderGlyph;
  readonly badge: PlaybackOrderBadge;
  /** Single-key quick-select label shown as `<kbd>` inside the open fanout picker. */
  readonly fanoutKey: string;
  /** Lowercase `KeyboardEvent.key` values that select this mode while the fanout is open. */
  readonly fanoutKeys: readonly string[];
  readonly active: boolean;
}

/**
 * Symmetric-Hub Ring across all 7 native foobar2000 playback orders:
 *   - From `default` (Normal):
 *       1× Left-click  (+1) -> `repeat-playlist` (primary Repeat mode)
 *       2× Left-click  (+2) -> `repeat-track`
 *       1× Right-click (-1) -> `shuffle-tracks`  (primary Shuffle mode)
 *       2× Right-click (-2) -> `shuffle-albums`
 *       3× Right-click (-3) -> `shuffle-folders`
 *       ±3/4                -> `random` (bridges Repeat and Shuffle at the antipode)
 *   - Exact bidirectional inverse: prev(next(m)) === m && next(prev(m)) === m.
 *   - Maximum click distance between any two modes: floor(7 / 2) = 3.
 */
export const PLAYBACK_ORDER_RING: readonly PlaybackOrder[] = [
  'default',
  'repeat-playlist',
  'repeat-track',
  'random',
  'shuffle-folders',
  'shuffle-albums',
  'shuffle-tracks',
];

export const PLAYBACK_ORDER_META: Record<PlaybackOrder, PlaybackOrderMeta> = {
  default: {
    group: 'neutral',
    glyph: 'repeat',
    badge: null,
    fanoutKey: 'D',
    fanoutKeys: ['d', '0'],
    active: false,
  },
  'repeat-playlist': {
    group: 'repeat',
    glyph: 'repeat',
    badge: null,
    fanoutKey: 'P',
    fanoutKeys: ['p'],
    active: true,
  },
  'repeat-track': {
    group: 'repeat',
    glyph: 'repeat',
    badge: '1',
    fanoutKey: '1',
    fanoutKeys: ['1'],
    active: true,
  },
  'shuffle-tracks': {
    group: 'shuffle',
    glyph: 'shuffle',
    badge: null,
    fanoutKey: 'T',
    fanoutKeys: ['t'],
    active: true,
  },
  'shuffle-albums': {
    group: 'shuffle',
    glyph: 'shuffle',
    badge: 'A',
    fanoutKey: 'A',
    fanoutKeys: ['a'],
    active: true,
  },
  'shuffle-folders': {
    group: 'shuffle',
    glyph: 'shuffle',
    badge: 'F',
    fanoutKey: 'F',
    fanoutKeys: ['f'],
    active: true,
  },
  random: {
    group: 'shuffle',
    glyph: 'shuffle',
    badge: '?',
    fanoutKey: '?',
    fanoutKeys: ['?', 'r'],
    active: true,
  },
};

/**
 * Resolves a single-character `KeyboardEvent.key` pressed while the Playback Order
 * fanout picker is open (`fanout-open`) to its unique target `PlaybackOrder`, or `null`.
 */
export function matchFanoutOrderKey(key: string): PlaybackOrder | null {
  if (!key || key.length !== 1) return null;
  const lower = key.toLowerCase();
  for (const mode of PLAYBACK_ORDER_RING) {
    if (PLAYBACK_ORDER_META[mode].fanoutKeys.includes(lower)) {
      return mode;
    }
  }
  return null;
}

export const FANOUT_REPEAT_MODES: readonly PlaybackOrder[] = [
  'repeat-playlist',
  'repeat-track',
];

export const FANOUT_SHUFFLE_MODES: readonly PlaybackOrder[] = [
  'shuffle-tracks',
  'shuffle-albums',
  'shuffle-folders',
  'random',
];

export const FANOUT_NEUTRAL_MODE: PlaybackOrder = 'default';

export const ORDER_TO_FB2K_INDEX: Record<PlaybackOrder, number> = {
  default: 0,
  'repeat-playlist': 1,
  'repeat-track': 2,
  random: 3,
  'shuffle-tracks': 4,
  'shuffle-albums': 5,
  'shuffle-folders': 6,
};

export function fb2kIndexToOrder(idx: number): PlaybackOrder {
  switch (idx) {
    case 1:
      return 'repeat-playlist';
    case 2:
      return 'repeat-track';
    case 3:
      return 'random';
    case 4:
      return 'shuffle-tracks';
    case 5:
      return 'shuffle-albums';
    case 6:
      return 'shuffle-folders';
    default:
      return 'default';
  }
}

export function stepPlaybackOrder(current: PlaybackOrder, delta: 1 | -1): PlaybackOrder {
  const idx = PLAYBACK_ORDER_RING.indexOf(current);
  const base = idx >= 0 ? idx : 0;
  const n = PLAYBACK_ORDER_RING.length;
  return PLAYBACK_ORDER_RING[(base + delta + n) % n]!;
}

export function isShuffleFamilyOrder(order: PlaybackOrder): boolean {
  return PLAYBACK_ORDER_META[order].group === 'shuffle';
}

/** Visual signature tuple injective across all 7 playback modes. */
export function getPlaybackOrderVisualSignature(order: PlaybackOrder): string {
  const m = PLAYBACK_ORDER_META[order];
  return `${m.glyph}:${m.badge ?? 'none'}:${m.active ? '1' : '0'}`;
}

// ── Order Control State Machine ──────────────────────────────────────────────

export const LONG_PRESS_DELAY_MS = 350;
export const HUD_DURATION_MS = 1500;

export type OrderUiState = 'idle' | 'arming' | 'fanout-held' | 'fanout-open';
export type OrderPointerTarget = 'none' | 'trigger' | 'option' | 'outside';

export interface OrderControlState {
  readonly uiState: OrderUiState;
  readonly pointerDown: boolean;
  readonly pointerTarget: OrderPointerTarget;
  readonly hoveredOption: PlaybackOrder | null;
  readonly timerArmed: boolean;
  readonly suppressNextClick: boolean;
  readonly hudVisible: boolean;
}

export const INITIAL_ORDER_CONTROL_STATE: OrderControlState = {
  uiState: 'idle',
  pointerDown: false,
  pointerTarget: 'none',
  hoveredOption: null,
  timerArmed: false,
  suppressNextClick: false,
  hudVisible: false,
};

export type OrderControlEvent =
  | { type: 'pointer-down-left-trigger' }
  | { type: 'pointer-move'; target: Exclude<OrderPointerTarget, 'none'>; option?: PlaybackOrder | null }
  | { type: 'long-press-fire' }
  | { type: 'pointer-up'; target?: OrderPointerTarget; option?: PlaybackOrder | null }
  | { type: 'synthetic-click-trigger' }
  | { type: 'pointer-cancel-or-blur' }
  | { type: 'right-click-trigger' }
  | { type: 'click-option'; order: PlaybackOrder }
  | { type: 'dismiss-fanout' }
  | { type: 'keyboard-cycle'; delta: 1 | -1 }
  | { type: 'keyboard-open-fanout' }
  | { type: 'hud-timeout' };

export type OrderControlEffect =
  | { type: 'none' }
  | { type: 'cycle'; delta: 1 | -1 }
  | { type: 'set-order'; order: PlaybackOrder };

export interface OrderControlTransition {
  readonly state: OrderControlState;
  readonly effect: OrderControlEffect;
}

/**
 * Pure state-machine reducer for the playback-order button & fanout menu.
 *
 * Guarantees:
 *  - No double-fire or unintended order change from browser synthetic `click`
 *  - No premature fanout close when releasing on trigger after long-press
 *  - No orphan long-press timer after pointer leave, blur, cancel, or chorded right-click
 *  - No stuck `arming` / `fanout-held` state when `pointerDown === false`
 *  - Mutual exclusion between transient status HUD and open fanout
 */
export function reduceOrderControl(
  state: OrderControlState,
  event: OrderControlEvent,
): OrderControlTransition {
  switch (event.type) {
    case 'pointer-down-left-trigger': {
      if (state.pointerDown) {
        return { state, effect: { type: 'none' } };
      }
      if (state.uiState === 'idle') {
        return {
          state: {
            uiState: 'arming',
            pointerDown: true,
            pointerTarget: 'trigger',
            hoveredOption: null,
            timerArmed: true,
            suppressNextClick: false,
            hudVisible: false,
          },
          effect: { type: 'none' },
        };
      }
      if (state.uiState === 'fanout-open') {
        return {
          state: {
            uiState: 'idle',
            pointerDown: false,
            pointerTarget: 'none',
            hoveredOption: null,
            timerArmed: false,
            suppressNextClick: true,
            hudVisible: false,
          },
          effect: { type: 'none' },
        };
      }
      return { state, effect: { type: 'none' } };
    }

    case 'pointer-move': {
      if (!state.pointerDown) {
        return { state, effect: { type: 'none' } };
      }
      if (state.uiState === 'arming' && event.target !== 'trigger') {
        return {
          state: {
            ...state,
            uiState: 'idle',
            pointerTarget: event.target,
            hoveredOption: null,
            timerArmed: false,
          },
          effect: { type: 'none' },
        };
      }
      if (state.uiState === 'fanout-held') {
        return {
          state: {
            ...state,
            pointerTarget: event.target,
            hoveredOption: event.target === 'option' ? (event.option ?? null) : null,
          },
          effect: { type: 'none' },
        };
      }
      return {
        state: {
          ...state,
          pointerTarget: event.target,
          hoveredOption: null,
        },
        effect: { type: 'none' },
      };
    }

    case 'long-press-fire': {
      if (!state.timerArmed) {
        return { state, effect: { type: 'none' } };
      }
      if (state.uiState === 'arming' && state.pointerDown && state.pointerTarget === 'trigger') {
        return {
          state: {
            ...state,
            uiState: 'fanout-held',
            timerArmed: false,
            suppressNextClick: true,
            hudVisible: false,
            hoveredOption: null,
          },
          effect: { type: 'none' },
        };
      }
      return {
        state: {
          ...state,
          timerArmed: false,
        },
        effect: { type: 'none' },
      };
    }

    case 'pointer-up': {
      if (!state.pointerDown) {
        return { state, effect: { type: 'none' } };
      }
      const target = event.target ?? state.pointerTarget;
      const option = event.option !== undefined ? event.option : state.hoveredOption;

      if (state.uiState === 'arming' && target === 'trigger') {
        return {
          state: {
            uiState: 'idle',
            pointerDown: false,
            pointerTarget: 'none',
            hoveredOption: null,
            timerArmed: false,
            suppressNextClick: true,
            hudVisible: true,
          },
          effect: { type: 'cycle', delta: 1 },
        };
      }

      if (state.uiState === 'fanout-held' && target === 'option' && option) {
        return {
          state: {
            uiState: 'idle',
            pointerDown: false,
            pointerTarget: 'none',
            hoveredOption: null,
            timerArmed: false,
            suppressNextClick: false,
            hudVisible: false,
          },
          effect: { type: 'set-order', order: option },
        };
      }

      if (state.uiState === 'fanout-held' && target === 'trigger') {
        return {
          state: {
            uiState: 'fanout-open',
            pointerDown: false,
            pointerTarget: 'none',
            hoveredOption: null,
            timerArmed: false,
            suppressNextClick: true,
            hudVisible: false,
          },
          effect: { type: 'none' },
        };
      }

      return {
        state: {
          uiState: 'idle',
          pointerDown: false,
          pointerTarget: 'none',
          hoveredOption: null,
          timerArmed: false,
          suppressNextClick: false,
          hudVisible: false,
        },
        effect: { type: 'none' },
      };
    }

    case 'synthetic-click-trigger': {
      if (state.suppressNextClick) {
        return {
          state: { ...state, suppressNextClick: false },
          effect: { type: 'none' },
        };
      }
      return { state, effect: { type: 'none' } };
    }

    case 'pointer-cancel-or-blur': {
      return {
        state: {
          uiState: 'idle',
          pointerDown: false,
          pointerTarget: 'none',
          hoveredOption: null,
          timerArmed: false,
          suppressNextClick: false,
          hudVisible: false,
        },
        effect: { type: 'none' },
      };
    }

    case 'right-click-trigger': {
      if (state.uiState === 'idle' && !state.pointerDown) {
        return {
          state: {
            ...state,
            hudVisible: true,
          },
          effect: { type: 'cycle', delta: -1 },
        };
      }
      if (state.uiState === 'arming') {
        return {
          state: {
            ...state,
            uiState: 'idle',
            timerArmed: false,
            hoveredOption: null,
          },
          effect: { type: 'none' },
        };
      }
      if (state.uiState === 'fanout-open' || state.uiState === 'fanout-held') {
        return {
          state: {
            ...state,
            uiState: 'idle',
            timerArmed: false,
            hoveredOption: null,
            hudVisible: false,
          },
          effect: { type: 'none' },
        };
      }
      return { state, effect: { type: 'none' } };
    }

    case 'click-option': {
      if (state.uiState !== 'fanout-open') {
        return { state, effect: { type: 'none' } };
      }
      return {
        state: {
          uiState: 'idle',
          pointerDown: false,
          pointerTarget: 'none',
          hoveredOption: null,
          timerArmed: false,
          suppressNextClick: false,
          hudVisible: false,
        },
        effect: { type: 'set-order', order: event.order },
      };
    }

    case 'dismiss-fanout': {
      if (state.uiState !== 'fanout-open') {
        return { state, effect: { type: 'none' } };
      }
      return {
        state: {
          ...state,
          uiState: 'idle',
          hoveredOption: null,
          hudVisible: false,
        },
        effect: { type: 'none' },
      };
    }

    case 'keyboard-cycle': {
      if (state.uiState !== 'idle' || state.pointerDown) {
        return { state, effect: { type: 'none' } };
      }
      return {
        state: {
          ...state,
          hudVisible: true,
        },
        effect: { type: 'cycle', delta: event.delta },
      };
    }

    case 'keyboard-open-fanout': {
      if (state.uiState !== 'idle' || state.pointerDown) {
        return { state, effect: { type: 'none' } };
      }
      return {
        state: {
          ...state,
          uiState: 'fanout-open',
          hoveredOption: null,
          hudVisible: false,
        },
        effect: { type: 'none' },
      };
    }

    case 'hud-timeout': {
      if (!state.hudVisible) {
        return { state, effect: { type: 'none' } };
      }
      return {
        state: { ...state, hudVisible: false },
        effect: { type: 'none' },
      };
    }
  }
}
