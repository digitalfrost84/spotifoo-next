import { describe, expect, it } from 'vitest';
import {
  OVERFLOW_TOLERANCE_PX,
  isRedundantTooltip,
  isTooltipControlKind,
  isVisuallyTruncated,
  normalizeTooltipText,
  overflowTooltipProps,
  resolveTooltipDecision,
  tooltipProps,
  validateControlTooltip,
} from '../src/domain/tooltipPolicy';

describe('tooltipPolicy', () => {
  it('builds canonical attributes per control category', () => {
    expect(tooltipProps('icon-control', 'Settings (Ctrl+,)')).toEqual({
      'data-tooltip-kind': 'icon-control',
      'data-tooltip': 'Settings (Ctrl+,)',
    });

    expect(tooltipProps('labeled-extra', 'Reset to 100% (Ctrl + 0)')).toEqual({
      'data-tooltip-kind': 'labeled-extra',
      'data-tooltip': 'Reset to 100% (Ctrl + 0)',
    });

    expect(tooltipProps('labeled-extra', '   ')).toEqual({
      'data-tooltip-kind': 'labeled-extra',
    });

    expect(tooltipProps('labeled-plain')).toEqual({
      'data-tooltip-kind': 'labeled-plain',
    });
  });

  it('recognizes valid tooltip control kinds', () => {
    expect(isTooltipControlKind('icon-control')).toBe(true);
    expect(isTooltipControlKind('labeled-extra')).toBe(true);
    expect(isTooltipControlKind('labeled-plain')).toBe(true);
    expect(isTooltipControlKind('other')).toBe(false);
    expect(isTooltipControlKind(null)).toBe(false);
  });

  it('normalizes and detects redundant tooltips that only repeat visible labels', () => {
    expect(normalizeTooltipText('  Close… ')).toBe('close');
    expect(isRedundantTooltip('Close', 'Close')).toBe(true);
    expect(isRedundantTooltip('Close', 'close...')).toBe(true);
    expect(isRedundantTooltip('Reset', 'Reset to 100% (Ctrl + 0)')).toBe(false);
    expect(isRedundantTooltip('', 'Settings')).toBe(false);
  });

  it('validates icon-control buttons', () => {
    expect(
      validateControlTooltip({
        kind: 'icon-control',
        visibleLabel: '',
        tooltip: 'Queue (Ctrl+Shift+Q)',
        nativeTitle: null,
        ariaLabel: 'Playback queue',
      }),
    ).toEqual({ ok: true });

    // Compact symbol/readout icon-controls like "Aa 100%" or "−"
    expect(
      validateControlTooltip({
        kind: 'icon-control',
        visibleLabel: 'Aa 100%',
        tooltip: 'Display scale · UI 100% · Font 100%',
        nativeTitle: null,
        ariaLabel: 'Display scale',
      }),
    ).toEqual({ ok: true });

    expect(
      validateControlTooltip({
        kind: 'icon-control',
        visibleLabel: '',
        tooltip: '',
        nativeTitle: null,
        ariaLabel: 'Settings',
      }).ok,
    ).toBe(false);

    expect(
      validateControlTooltip({
        kind: 'icon-control',
        visibleLabel: '',
        tooltip: 'Settings',
        nativeTitle: null,
        ariaLabel: '',
      }).ok,
    ).toBe(false);
  });

  it('validates labeled-extra buttons and rejects redundant tooltips', () => {
    expect(
      validateControlTooltip({
        kind: 'labeled-extra',
        visibleLabel: 'Albums',
        tooltip: 'Group by album, all collapsed',
        nativeTitle: null,
      }),
    ).toEqual({ ok: true });

    expect(
      validateControlTooltip({
        kind: 'labeled-extra',
        visibleLabel: 'Albums',
        tooltip: 'Albums',
        nativeTitle: null,
      }).ok,
    ).toBe(false);

    expect(
      validateControlTooltip({
        kind: 'labeled-extra',
        visibleLabel: '',
        tooltip: 'Something',
        nativeTitle: null,
      }).ok,
    ).toBe(false);
  });

  it('validates labeled-plain buttons and rejects tooltips or icon-only usage', () => {
    expect(
      validateControlTooltip({
        kind: 'labeled-plain',
        visibleLabel: 'Close',
        tooltip: null,
        nativeTitle: null,
      }),
    ).toEqual({ ok: true });

    expect(
      validateControlTooltip({
        kind: 'labeled-plain',
        visibleLabel: 'Close',
        tooltip: 'Close dialog',
        nativeTitle: null,
      }).ok,
    ).toBe(false);

    expect(
      validateControlTooltip({
        kind: 'labeled-plain',
        visibleLabel: '',
        tooltip: null,
        nativeTitle: null,
      }).ok,
    ).toBe(false);
  });

  it('forbids raw HTML title attributes on buttons regardless of category', () => {
    expect(
      validateControlTooltip({
        kind: 'icon-control',
        visibleLabel: '',
        tooltip: 'Settings',
        nativeTitle: 'Settings',
        ariaLabel: 'Settings',
      }).ok,
    ).toBe(false);

    expect(
      validateControlTooltip({
        kind: 'labeled-plain',
        visibleLabel: 'Close',
        tooltip: null,
        nativeTitle: 'Close',
      }).ok,
    ).toBe(false);
  });

  it('detects visual truncation strictly beyond fractional-DPI subpixel tolerance', () => {
    expect(OVERFLOW_TOLERANCE_PX).toBe(1);
    expect(isVisuallyTruncated(200, 200)).toBe(false);
    expect(isVisuallyTruncated(201, 200)).toBe(false); // +1px Windows 125%/150% DPI rounding jitter
    expect(isVisuallyTruncated(202, 200)).toBe(true);
    expect(isVisuallyTruncated(320, 180)).toBe(true);
    expect(isVisuallyTruncated(100, 0)).toBe(false);
    expect(isVisuallyTruncated(Number.NaN, 200)).toBe(false);
  });

  it('emits canonical overflowTooltipProps and resolves overflow vs control triggers coherently', () => {
    expect(overflowTooltipProps()).toEqual({ 'data-tooltip-overflow': 'true' });

    // Non-truncated passive data cell emits nothing (no redundant echo)
    expect(
      resolveTooltipDecision({
        explicitTooltip: null,
        overflowOnly: true,
        textContent: 'Money',
        scrollWidth: 200,
        clientWidth: 200,
      }),
    ).toEqual({
      mode: 'none',
      text: '',
      allowWarmHandoff: false,
      allowAriaDescribedBy: false,
    });

    // +1px subpixel jitter still emits nothing
    expect(
      resolveTooltipDecision({
        explicitTooltip: null,
        overflowOnly: true,
        textContent: 'Money',
        scrollWidth: 201,
        clientWidth: 200,
      }).mode,
    ).toBe('none');

    // Genuinely truncated data cell reveals full text with cold dwell only & zero ARIA echo
    expect(
      resolveTooltipDecision({
        explicitTooltip: null,
        overflowOnly: true,
        textContent: '  Shine On You Crazy Diamond   (Parts I–V)  ',
        scrollWidth: 340,
        clientWidth: 180,
      }),
    ).toEqual({
      mode: 'overflow',
      text: 'Shine On You Crazy Diamond (Parts I–V)',
      allowWarmHandoff: false,
      allowAriaDescribedBy: false,
    });

    // Interactive control allows warm handoff and conditional aria-describedby
    expect(
      resolveTooltipDecision({
        explicitTooltip: '  Settings (Ctrl+,) ',
        overflowOnly: false,
        textContent: '',
        scrollWidth: 32,
        clientWidth: 32,
      }),
    ).toEqual({
      mode: 'control',
      text: 'Settings (Ctrl+,)',
      allowWarmHandoff: true,
      allowAriaDescribedBy: true,
    });

    // Active overlay suppression (e.g. playback-order HUD or fanout/popover open) blocks tooltips
    expect(
      resolveTooltipDecision({
        explicitTooltip: 'Order: Shuffle (tracks)',
        overflowOnly: false,
        textContent: '',
        scrollWidth: 32,
        clientWidth: 32,
        suppressed: true,
      }),
    ).toEqual({
      mode: 'none',
      text: '',
      allowWarmHandoff: false,
      allowAriaDescribedBy: false,
    });
  });
});
