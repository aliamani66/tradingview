import { describe, expect, it } from 'vitest';
import {
  DASHBOARD_THEMES,
  DEFAULT_DASHBOARD_THEME,
  getDashboardTheme,
  isValidDashboardThemeId,
  resolveStoredDashboardTheme,
} from '../dashboard/dashboardThemes';
import { stepNumericInputValue } from '../dashboard/FpNumberField';

describe('dashboardThemes & FpNumberField stepping', () => {
  it('provides dashdark_x, nalika, elegant, and dracula themes with distinct canvas palettes', () => {
    const ids = DASHBOARD_THEMES.map((t) => t.id);
    expect(ids).toEqual(['dashdark_x', 'nalika', 'elegant', 'dracula']);
    expect(DEFAULT_DASHBOARD_THEME).toBe('dashdark_x');
    expect(isValidDashboardThemeId('dashdark_x')).toBe(true);
    expect(isValidDashboardThemeId('nalika')).toBe(true);
    expect(isValidDashboardThemeId('elegant')).toBe(true);
    expect(isValidDashboardThemeId('dracula')).toBe(true);
    expect(isValidDashboardThemeId('tv_dark')).toBe(false);
    expect(isValidDashboardThemeId('unknown')).toBe(false);

    const dashdark = getDashboardTheme('dashdark_x');
    const nalika = getDashboardTheme('nalika');
    const elegant = getDashboardTheme('elegant');
    const dracula = getDashboardTheme('dracula');

    expect(dashdark.isLight).toBe(false);
    expect(nalika.isLight).toBe(false);
    expect(elegant.isLight).toBe(true);
    expect(dracula.isLight).toBe(false);

    expect(dashdark.canvas.bg).toBe('#0b1739');
    expect(dashdark.canvas.growthLine).toBe('#cb3cff');
    expect(nalika.canvas.bg).toBe('#1b2a47');
    expect(nalika.canvas.growthLine).toBe('#00c292');
    expect(elegant.canvas.bg).toBe('#ffffff');
    expect(elegant.canvas.growthLine).toBe('#5f2eea');
    expect(dracula.canvas.growthLine).toBe('#50fa7b');
    expect(getDashboardTheme('bogus').id).toBe('dashdark_x');

    expect(resolveStoredDashboardTheme('tv_dark')).toBe('dashdark_x');
    expect(resolveStoredDashboardTheme('oled')).toBe('nalika');
    expect(resolveStoredDashboardTheme('light')).toBe('elegant');
    expect(resolveStoredDashboardTheme('dracula')).toBe('dracula');
  });

  it('steps decimal lot/stop values cleanly without IEEE-754 drift and respects bounds', () => {
    expect(stepNumericInputValue(0.04, 1, 0.01, 0.01)).toBe(0.05);
    expect(stepNumericInputValue(0.04, -1, 0.01, 0.01)).toBe(0.03);
    expect(stepNumericInputValue(0.01, -1, 0.01, 0.01)).toBe(0.01);
    expect(stepNumericInputValue(2.2, 1, 0.1, 0)).toBe(2.3);
    expect(stepNumericInputValue(8, 1, 1, 0, 8)).toBe(8);
    expect(stepNumericInputValue('', 1, 1, 2)).toBe(2);
    expect(stepNumericInputValue('', 1, 0.5)).toBe(0.5);
  });
});
