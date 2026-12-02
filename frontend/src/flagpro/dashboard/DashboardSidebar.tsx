import React from 'react';
import {
  Activity,
  AlertTriangle,
  Calendar,
  Clock,
  Crown,
  FileText,
  GitBranch,
  History,
  Layers,
  PanelRightClose,
  PanelRightOpen,
  Shield,
  Sparkles,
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
      { id: 'backtest', label: 'بک‌تست عمیق', icon: <History className="w-4 h-4 text-[#38bdf8] shrink-0" /> },
      { id: 'analyzer', label: 'تحلیلگر هوشمند نواحی', icon: <Sparkles className="w-4 h-4 text-amber-400 shrink-0" /> },
    ],
  },
  {
    title: 'عملکرد و الگوها',
    items: [
      { id: 'equity', label: 'نمودار رشد و اکوئیتی', icon: <TrendingUp className="w-4 h-4 text-emerald-400 shrink-0" /> },
      { id: 'chains', label: 'زنجیره‌ها و شناسنامه گره‌ها', icon: <GitBranch className="w-4 h-4 text-teal-400 shrink-0" /> },
      { id: 'kings', label: 'سلاطین برگزیده الگوها', icon: <Crown className="w-4 h-4 text-amber-400 shrink-0" /> },
    ],
  },
  {
    title: 'ریسک و بهینه‌سازی',
    items: [
      { id: 'scaleout', label: 'خروج پلکانی', icon: <Layers className="w-4 h-4 text-cyan-400 shrink-0" /> },
      { id: 'sl_battle', label: 'نبرد ۴ مدل استاپ‌لاس', icon: <Swords className="w-4 h-4 text-purple-400 shrink-0" /> },
      { id: 'timeframes', label: 'تایم‌فریم‌ها و انتظار ورود', icon: <Clock className="w-4 h-4 text-emerald-400 shrink-0" /> },
    ],
  },
  {
    title: 'پایش و گزارش',
    items: [
      { id: 'weekly', label: 'کارنامه هفته به هفته', icon: <Calendar className="w-4 h-4 text-sky-400 shrink-0" /> },
      { id: 'filters', label: 'دقت فیلترهای ضد استاپ', icon: <Shield className="w-4 h-4 text-indigo-400 shrink-0" /> },
      { id: 'loss_intel', label: 'هوش باخت‌ها و استاپ‌ها', icon: <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" /> },
      { id: 'journal', label: 'ژورنال جامع معاملات', icon: <FileText className="w-4 h-4 text-slate-300 shrink-0" /> },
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
 * Grouped trading terminal sidebar supporting full drawer mode and a compact 60px mini-rail.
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
      className={`shrink-0 bg-[#080d18] border-l border-[rgba(148,163,184,0.14)] flex flex-col h-full transition-[width] duration-200 ${
        sidebarOpen ? 'w-[236px]' : 'w-[60px]'
      }`}
    >
      {/* Studio Brand / Toggle */}
      <div
        className={`h-13 border-b border-[rgba(148,163,184,0.14)] bg-[#060911] flex items-center shrink-0 ${
          sidebarOpen ? 'px-3 justify-between' : 'px-2 justify-center'
        }`}
      >
        {sidebarOpen ? (
          <>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <Activity className="w-4 h-4 text-[#38bdf8] shrink-0" />
                <span dir="ltr" className="text-[13.5px] font-extrabold text-[#38bdf8] tracking-tight truncate">
                  FlagPro Terminal
                </span>
              </div>
              <div className="text-[10px] text-slate-400 truncate mt-0.5">
                آزمایشگاه بک‌تست و بهینه‌ساز
              </div>
            </div>
            <button
              type="button"
              onClick={onToggleSidebar}
              title="جمع‌کردن سایدبار (Mini-Rail)"
              className="p-1.5 rounded-lg bg-[#111a2e] hover:bg-slate-800 text-slate-300 border border-slate-700/60 cursor-pointer shrink-0"
            >
              <PanelRightClose className="w-3.5 h-3.5" />
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={onToggleSidebar}
            title="بازکردن منوی کامل"
            className="p-2 rounded-lg bg-[#111a2e] hover:bg-slate-800 text-[#38bdf8] border border-slate-700/60 cursor-pointer"
          >
            <PanelRightOpen className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Grouped Navigation */}
      <nav className="flex-1 overflow-y-auto py-2 px-1.5 space-y-2.5">
        {NAV_GROUPS.map((grp, gIdx) => (
          <div key={grp.title} className="space-y-0.5">
            {sidebarOpen ? (
              <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                {grp.title}
              </div>
            ) : (
              gIdx > 0 && <div className="mx-2 my-1 border-t border-slate-800/80" />
            )}

            {grp.items.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectTab(item.id)}
                  title={item.label}
                  className={`w-full flex items-center rounded-lg text-[11.5px] font-semibold transition-colors cursor-pointer ${
                    sidebarOpen ? 'gap-2.5 px-2.5 py-1.5' : 'justify-center py-2 px-1'
                  } ${
                    active
                      ? 'bg-[#38bdf8]/15 text-white border border-[#38bdf8]/45 shadow-sm'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-[#111a2e]/80 border border-transparent'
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
      <div className="p-2.5 border-t border-[rgba(148,163,184,0.14)] bg-[#060911] text-[10px]">
        {sidebarOpen ? (
          <div className="space-y-0.5">
            <div className="flex items-center gap-1.5 text-emerald-400 font-bold">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              <span>همگام‌سازی زنده + SQLite</span>
            </div>
            <div dir="ltr" className="text-slate-500 fp-num text-right">
              {new Date(syncPulseAt).toLocaleTimeString()}
            </div>
          </div>
        ) : (
          <div
            className="flex justify-center"
            title={`همگام زنده — آخرین دریافت: ${new Date(syncPulseAt).toLocaleTimeString()}`}
          >
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
          </div>
        )}
      </div>
    </aside>
  );
};
