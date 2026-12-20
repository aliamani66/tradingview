import { StopLossMode } from '../types';

export type DashboardTabId =
  | 'backtest'
  | 'analyzer'
  | 'validation'
  | 'truth_scan'
  | 'pattern_lab'
  | 'monthly_screener'
  | 'equity'
  | 'kings'
  | 'reaction'
  | 'scaleout'
  | 'sl_battle'
  | 'timeframes'
  | 'weekly'
  | 'journal';

export type DatasetScopeMode = 'chart_filtered' | 'raw_unfiltered';
export type AnalyzerSubTabId = 'output' | 'zones' | 'settings';

export const SL_BATTLE_COLORS: Record<StopLossMode, string> = {
  fixed_pips: '#f59e0b',
  atr_buffer: '#38bdf8',
  pure_atr: '#a855f7',
  box_percent: '#10b981',
};
