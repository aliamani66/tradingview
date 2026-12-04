export type DashboardThemeId = 'dashdark_x' | 'nalika' | 'elegant' | 'dracula';

export const DASHBOARD_THEME_STORAGE_KEY = 'flagpro_dashboard_theme_v1';
export const DEFAULT_DASHBOARD_THEME: DashboardThemeId = 'dashdark_x';

export interface DashboardCanvasPalette {
  bg: string;
  grid: string;
  axisLine: string;
  axisText: string;
  baseline: string;
  divider: string;
  growthLine: string;
  growthFillTop: string;
  growthFillBottom: string;
  floatingLine: string;
  floatingBand: string;
  ddFloatingBar: string;
  ddRealizedBar: string;
  hwmLine: string;
  crosshair: string;
  badgeBg: string;
  badgeText: string;
  dotStroke: string;
  tooltipBg: string;
  tooltipBorder: string;
  tooltipTitle: string;
  tooltipText: string;
  tooltipMuted: string;
  seriesPalette: [string, string, string, string];
}

export interface DashboardThemeDef {
  id: DashboardThemeId;
  labelFa: string;
  shortFa: string;
  isLight: boolean;
  swatches: [string, string, string];
  canvas: DashboardCanvasPalette;
}

export const DASHBOARD_THEMES: ReadonlyArray<DashboardThemeDef> = [
  {
    id: 'dashdark_x',
    labelFa: 'تم Dashdark X',
    shortFa: 'Dashdark X',
    isLight: false,
    swatches: ['#081028', '#cb3cff', '#00c2ff'],
    canvas: {
      bg: '#0b1739',
      grid: 'rgba(33, 44, 77, 0.90)',
      axisLine: '#343b4f',
      axisText: '#aeb9e1',
      baseline: 'rgba(174, 185, 225, 0.42)',
      divider: '#212c4d',
      growthLine: '#cb3cff',
      growthFillTop: 'rgba(0, 56, 255, 0.24)',
      growthFillBottom: 'rgba(0, 56, 255, 0.00)',
      floatingLine: 'rgba(255, 90, 101, 0.78)',
      floatingBand: 'rgba(255, 90, 101, 0.10)',
      ddFloatingBar: 'rgba(255, 90, 101, 0.42)',
      ddRealizedBar: 'rgba(255, 90, 101, 0.88)',
      hwmLine: 'rgba(0, 194, 255, 0.55)',
      crosshair: 'rgba(217, 225, 250, 0.45)',
      badgeBg: '#cb3cff',
      badgeText: '#ffffff',
      dotStroke: '#0b1739',
      tooltipBg: 'rgba(11, 23, 57, 0.95)',
      tooltipBorder: '#343b4f',
      tooltipTitle: '#cb3cff',
      tooltipText: '#ffffff',
      tooltipMuted: '#aeb9e1',
      seriesPalette: ['#cb3cff', '#00c2ff', '#14ca74', '#fdb52a'],
    },
  },
  {
    id: 'nalika',
    labelFa: 'تم Nalika',
    shortFa: 'Nalika',
    isLight: false,
    swatches: ['#152036', '#00c292', '#ab8ce4'],
    canvas: {
      bg: '#1b2a47',
      grid: '#1e3154',
      axisLine: '#253a5c',
      axisText: '#93a3b8',
      baseline: 'rgba(196, 206, 220, 0.35)',
      divider: '#253a5c',
      growthLine: '#00c292',
      growthFillTop: 'rgba(0, 194, 146, 0.34)',
      growthFillBottom: 'rgba(0, 194, 146, 0.02)',
      floatingLine: 'rgba(236, 68, 69, 0.80)',
      floatingBand: 'rgba(236, 68, 69, 0.10)',
      ddFloatingBar: 'rgba(236, 68, 69, 0.42)',
      ddRealizedBar: 'rgba(236, 68, 69, 0.85)',
      hwmLine: 'rgba(171, 140, 228, 0.60)',
      crosshair: 'rgba(255, 255, 255, 0.40)',
      badgeBg: '#00c292',
      badgeText: '#ffffff',
      dotStroke: '#1b2a47',
      tooltipBg: 'rgba(15, 24, 41, 0.96)',
      tooltipBorder: '#253a5c',
      tooltipTitle: '#24caa1',
      tooltipText: '#ffffff',
      tooltipMuted: '#c4cedc',
      seriesPalette: ['#00c292', '#ab8ce4', '#03a9f4', '#ec4445'],
    },
  },
  {
    id: 'elegant',
    labelFa: 'تم روشن Elegant',
    shortFa: 'Elegant',
    isLight: true,
    swatches: ['#f0f2fa', '#0061f7', '#5f2eea'],
    canvas: {
      bg: '#ffffff',
      grid: '#eeeeee',
      axisLine: '#dadbe4',
      axisText: '#767676',
      baseline: 'rgba(118, 118, 118, 0.40)',
      divider: '#eeeeee',
      growthLine: '#5f2eea',
      growthFillTop: 'rgba(95, 46, 234, 0.15)',
      growthFillBottom: 'rgba(95, 46, 234, 0.00)',
      floatingLine: 'rgba(242, 100, 100, 0.72)',
      floatingBand: 'rgba(242, 100, 100, 0.09)',
      ddFloatingBar: 'rgba(242, 100, 100, 0.38)',
      ddRealizedBar: 'rgba(242, 100, 100, 0.80)',
      hwmLine: 'rgba(75, 222, 151, 0.75)',
      crosshair: 'rgba(23, 23, 23, 0.30)',
      badgeBg: '#2f49d1',
      badgeText: '#ffffff',
      dotStroke: '#ffffff',
      tooltipBg: 'rgba(255, 255, 255, 0.98)',
      tooltipBorder: '#dadbe4',
      tooltipTitle: '#5f2eea',
      tooltipText: '#171717',
      tooltipMuted: '#767676',
      seriesPalette: ['#5f2eea', '#4bde97', '#2f49d1', '#ffb648'],
    },
  },
  {
    id: 'dracula',
    labelFa: 'تم دراکولا',
    shortFa: 'دراکولا',
    isLight: false,
    swatches: ['#282a36', '#bd93f9', '#50fa7b'],
    canvas: {
      bg: '#1e1f29',
      grid: 'rgba(98, 114, 164, 0.16)',
      axisLine: 'rgba(98, 114, 164, 0.34)',
      axisText: '#9aa5ce',
      baseline: 'rgba(98, 114, 164, 0.52)',
      divider: 'rgba(98, 114, 164, 0.25)',
      growthLine: '#50fa7b',
      growthFillTop: 'rgba(80, 250, 123, 0.18)',
      growthFillBottom: 'rgba(80, 250, 123, 0.00)',
      floatingLine: 'rgba(255, 85, 85, 0.70)',
      floatingBand: 'rgba(255, 85, 85, 0.09)',
      ddFloatingBar: 'rgba(255, 85, 85, 0.40)',
      ddRealizedBar: 'rgba(255, 85, 85, 0.84)',
      hwmLine: 'rgba(189, 147, 249, 0.52)',
      crosshair: 'rgba(248, 248, 242, 0.42)',
      badgeBg: '#9b6df5',
      badgeText: '#ffffff',
      dotStroke: '#282a36',
      tooltipBg: 'rgba(40, 42, 54, 0.97)',
      tooltipBorder: 'rgba(189, 147, 249, 0.60)',
      tooltipTitle: '#bd93f9',
      tooltipText: '#f8f8f2',
      tooltipMuted: '#9aa5ce',
      seriesPalette: ['#ffb86c', '#8be9fd', '#bd93f9', '#50fa7b'],
    },
  },
];

const VALID_THEME_IDS = new Set<string>(DASHBOARD_THEMES.map((t) => t.id));

const LEGACY_THEME_UPGRADE: Record<string, DashboardThemeId> = {
  tv_dark: 'dashdark_x',
  oled: 'nalika',
  light: 'elegant',
};

export function isValidDashboardThemeId(v: unknown): v is DashboardThemeId {
  return typeof v === 'string' && VALID_THEME_IDS.has(v);
}

export function resolveStoredDashboardTheme(raw: unknown): DashboardThemeId {
  if (isValidDashboardThemeId(raw)) return raw;
  if (typeof raw === 'string' && raw in LEGACY_THEME_UPGRADE) {
    return LEGACY_THEME_UPGRADE[raw];
  }
  return DEFAULT_DASHBOARD_THEME;
}

export function getDashboardTheme(id?: string | null): DashboardThemeDef {
  const found = DASHBOARD_THEMES.find((t) => t.id === id);
  return found ?? DASHBOARD_THEMES[0];
}

export function loadDashboardTheme(): DashboardThemeId {
  try {
    const raw = localStorage.getItem(DASHBOARD_THEME_STORAGE_KEY);
    return resolveStoredDashboardTheme(raw);
  } catch {}
  return DEFAULT_DASHBOARD_THEME;
}

export function saveDashboardTheme(id: DashboardThemeId): void {
  try {
    localStorage.setItem(DASHBOARD_THEME_STORAGE_KEY, id);
  } catch {}
}
