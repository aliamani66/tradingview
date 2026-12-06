import React from 'react';
import {
  Activity,
  AlertTriangle,
  Calendar,
  Clock,
  FileText,
  Crosshair,
  GitBranch,
  History,
  Layers,
  PanelRightClose,
  PanelRightOpen,
  Shield,
  Sparkles,
  ShieldCheck,
  Swords,
  TrendingUp,
} from 'lucide-react';
import { DashboardTabId } from './dashboardTypes';

interface NavGroup {
  title: string;
  items: Array<{
    id: DashboardTabId;
    label: string;
    icon: React.ReactNode;
  }>;
}

const NAV_GROUPS: NavGroup[] = [
  {
    title: 'اجرا و داده',
    items: [
      { id: 'backtest', label: 'بک‌تست عمیق', icon: <History className="w-4 h-4 fp-accent shrink-0" /> },
      { id: 'analyzer', label: 'تحلیلگر هوشمند نواحی', icon: <Sparkles className="w-4 h-4 fp-warn shrink-0" /> },
      { id: 'validation', label: 'آزمون اعتبارسنجی', icon: <ShieldCheck className="w-4 h-4 fp-cyan shrink-0" /> },
    ],
  },
  {
    title: 'عملکرد و الگوها',
    items: [
      { id: 'equity', label: 'نمودار رشد و اکوئیتی', icon: <TrendingUp className="w-4 h-4 fp-profit shrink-0" /> },
      { id: 'chains', label: 'زنجیره‌ها و شناسنامه گره‌ها', icon: <GitBranch className="w-4 h-4 fp-cyan shrink-0" /> },
      { id: 'kings', label: 'تحلیل گره‌ها و دهانه', icon: <Layers className="w-4 h-4 fp-warn shrink-0" /> },
      { id: 'reaction', label: 'احتمال واکنش گره‌ها', icon: <Crosshair className="w-4 h-4 fp-profit shrink-0" /> },
    ],
  },
  {
    title: 'ریسک و بهینه‌سازی',
    items: [
      { id: 'scaleout', label: 'خروج پلکانی', icon: <Layers className="w-4 h-4 fp-cyan shrink-0" /> },
      { id: 'sl_battle', label: 'نبرد ۴ مدل استاپ‌لاس', icon: <Swords className="w-4 h-4 fp-violet shrink-0" /> },
      { id: 'timeframes', label: 'تایم‌فریم‌ها و انتظار ورود', icon: <Clock className="w-4 h-4 fp-profit shrink-0" /> },
    ],
  },
  {
    title: 'پایش و گزارش',
    items: [
      { id: 'weekly', label: 'کارنامه هفته به هفته', icon: <Calendar className="w-4 h-4 fp-accent shrink-0" /> },
      { id: 'filters', label: 'دقت فیلترهای ضد استاپ', icon: <Shield className="w-4 h-4 fp-violet shrink-0" /> },
      { id: 'loss_intel', label: 'هوش باخت‌ها و استاپ‌ها', icon: <AlertTriangle className="w-4 h-4 fp-loss shrink-0" /> },
      { id: 'journal', label: 'ژورنال جامع معاملات', icon: <FileText className="w-4 h-4 fp-text-secondary shrink-0" /> },
    ],
  },
];

export interface DashboardSidebarProps {
  activeTab: DashboardTabId;
  onSelectTab: (tab: DashboardTabId) => void;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  syncPulseAt: number;
}

/**
 * Theme-aware trading terminal sidebar supporting full drawer mode and a compact 60px mini-rail.
 */
export const DashboardSidebar: React.FC<DashboardSidebarProps> = ({
  activeTab,
  onSelectTab,
  sidebarOpen,
  onToggleSidebar,
  syncPulseAt,
}) => {
  return (
    <aside
      className={`fp-sidebar shrink-0 border-l flex flex-col h-full transition-[width] duration-200 ${
        sidebarOpen ? 'w-[236px]' : 'w-[60px]'
      }`}
    >
      {/* Studio Brand / Toggle */}
      <div
        className={`fp-sidebar-chrome h-13 border-b flex items-center shrink-0 py-2.5 ${
          sidebarOpen ? 'px-3 justify-between' : 'px-2 justify-center'
        }`}
      >
        {sidebarOpen ? (
          <>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <Activity className="w-4 h-4 shrink-0 fp-sidebar-title" style={{ color: 'var(--fp-sidebar-active-accent)' }} />
                <span
                  dir="ltr"
                  className="fp-sidebar-title text-[13.5px] font-extrabold tracking-tight truncate"
                >
                  FlagPro Terminal
                </span>
              </div>
              <div className="fp-sidebar-sub text-[10px] fp-muted truncate mt-0.5">
                آزمایشگاه بک‌تست و بهینه‌ساز
              </div>
            </div>
            <button
              type="button"
              onClick={onToggleSidebar}
              title="جمع‌کردن سایدبار (Mini-Rail)"
              className="fp-btn-secondary p-1.5 rounded-lg cursor-pointer shrink-0"
            >
              <PanelRightClose className="w-3.5 h-3.5" />
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={onToggleSidebar}
            title="بازکردن منوی کامل"
            className="fp-btn-secondary p-2 rounded-lg cursor-pointer fp-accent"
          >
            <PanelRightOpen className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Grouped Navigation */}
      <nav className="flex-1 overflow-y-auto py-2.5 px-1.5 space-y-3">
        {NAV_GROUPS.map((grp, gIdx) => (
          <div key={grp.title} className="space-y-0.5">
            {sidebarOpen ? (
              <div className="fp-sidebar-group-label px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider fp-soft">
                {grp.title}
              </div>
            ) : (
              gIdx > 0 && (
                <div
                  className="mx-2 my-1 border-t"
                  style={{ borderColor: 'var(--fp-sidebar-border)' }}
                />
              )
            )}

            {grp.items.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectTab(item.id)}
                  title={item.label}
                  data-active={active}
                  className={`fp-sidebar-nav-btn w-full flex items-center text-[11.5px] font-semibold transition-colors cursor-pointer border ${
                    sidebarOpen ? 'gap-2.5 px-2.5 py-1.5' : 'justify-center py-2 px-1'
                  }`}
                >
                  {item.icon}
                  {sidebarOpen && <span className="truncate">{item.label}</span>}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      {/* Live Sync Footer */}
      <div className="fp-sidebar-chrome p-2.5 border-t text-[10px]">
        {sidebarOpen ? (
          <div className="space-y-0.5">
            <div className="fp-sidebar-footer-live flex items-center gap-1.5 fp-profit font-bold">
              <span
                className="fp-sidebar-footer-dot w-1.5 h-1.5 rounded-full animate-pulse"
                style={{ backgroundColor: 'var(--fp-profit)' }}
              />
              <span>همگام‌سازی زنده + SQLite</span>
            </div>
            <div dir="ltr" className="fp-sidebar-sub fp-soft fp-num text-right">
              {new Date(syncPulseAt).toLocaleTimeString()}
            </div>
          </div>
        ) : (
          <div
            className="flex justify-center"
            title={`همگام زنده — آخرین دریافت: ${new Date(syncPulseAt).toLocaleTimeString()}`}
          >
            <span
              className="fp-sidebar-footer-dot w-2 h-2 rounded-full animate-pulse"
              style={{ backgroundColor: 'var(--fp-profit)' }}
            />
          </div>
        )}
      </div>
    </aside>
  );
};
