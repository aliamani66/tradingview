import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  UserCheck,
  Trash2,
  RefreshCw,
  KeyRound,
  Server,
  Shield,
  Search,
  Eye,
  EyeOff,
  Plus,
  Check,
  Laptop,
  Trophy,
  Database,
  Download,
  Globe,
  StopCircle,
  Sparkles,
  AlertTriangle,
} from 'lucide-react';
import { api } from '../services/api';
import { useChartStore } from '../store/useChartStore';
import { DukascopyStatus, MT5BrokerInfo, SavedMT5Account } from '../types/chart';
import { formatAccountMoney } from '../utils/calcProfit';

type ModalMainTab = 'DUKASCOPY' | 'MT5';
type BrokerCatFilter = 'ALL' | 'LOCAL' | 'FOREX' | 'PROP';
type ServerTypeFilter = 'ALL' | 'LIVE' | 'DEMO';

const AVATAR_COLORS = [
  '#2962ff',
  '#089981',
  '#f59e0b',
  '#8b5cf6',
  '#06b6d4',
  '#ec4899',
  '#10b981',
];

const DEFAULT_DUKA_SYMBOLS = [
  'XAUUSD',
  'EURUSD',
  'GBPUSD',
  'USDJPY',
  'AUDUSD',
  'USDCAD',
  'USDCHF',
  'NZDUSD',
  'GBPJPY',
  'EURJPY',
  'XAGUSD',
  'US30',
  'NAS100',
  'BTCUSD',
];

function getAvatarColor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

function isDemoServer(srv: string): boolean {
  return /demo|trial|practice/i.test(srv);
}

function formatIsoDate(tsMs: number | null): string {
  if (!tsMs) return '—';
  const d = new Date(tsMs);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toISOString().slice(0, 10);
}

export const AccountLoginModal: React.FC = () => {
  const {
    accountModalOpen,
    setAccountModalOpen,
    account,
    mt5Status,
    setMt5Status,
    symbol,
    setSymbol,
    watchlistSymbols,
    setWatchlistSymbols,
    refreshTradeState,
    showToast,
  } = useChartStore();

  const [mainTab, setMainTab] = useState<ModalMainTab>('DUKASCOPY');

  // --- Dukascopy Tab State ---
  const [dukaStatus, setDukaStatus] = useState<DukascopyStatus | null>(null);
  const [dukaProvider, setDukaProvider] = useState<'auto' | 'local_hcc' | 'direct' | 'dukascopy'>('auto');
  const [selectedDukaSymbols, setSelectedDukaSymbols] = useState<string[]>(['XAUUSD', 'EURUSD']);
  const [startDate, setStartDate] = useState<string>('2024-10-01');
  const [endDate, setEndDate] = useState<string>('2025-01-31');
  const [proxyUrl, setProxyUrl] = useState<string>('');
  const [proxyInitialized, setProxyInitialized] = useState<boolean>(false);
  const [startingDuka, setStartingDuka] = useState<boolean>(false);

  // --- MT5 Broker Login Tab State ---
  const [savedAccounts, setSavedAccounts] = useState<SavedMT5Account[]>([]);
  const [brokers, setBrokers] = useState<MT5BrokerInfo[]>([]);
  const [brokerSearch, setBrokerSearch] = useState('');
  const [catFilter, setCatFilter] = useState<BrokerCatFilter>('ALL');
  const [selectedBroker, setSelectedBroker] = useState<MT5BrokerInfo | null>(null);

  const [serverTypeFilter, setServerTypeFilter] = useState<ServerTypeFilter>('ALL');
  const [serverFilterText, setServerFilterText] = useState('');
  const [serverInput, setServerInput] = useState(account?.server || 'ICMarketsSC-MT5-2');
  const [showCustomServer, setShowCustomServer] = useState(false);
  const [customServerDraft, setCustomServerDraft] = useState('');

  const [loginInput, setLoginInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [saveAccount, setSaveAccount] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const refreshGlobalStatusAndChart = async (targetSym?: string) => {
    try {
      const st = await api.getStatus();
      setMt5Status(st);
    } catch {}
    if (targetSym && targetSym !== symbol) {
      setSymbol(targetSym);
    } else {
      useChartStore.setState((s) => ({ symbolReloadNonce: s.symbolReloadNonce + 1 }));
    }
  };

  const loadDukaStatus = async () => {
    try {
      const st = await api.getDukascopyStatus();
      setDukaStatus(st);
      if (!proxyInitialized) {
        if (st.saved_proxy) {
          setProxyUrl(st.saved_proxy);
        }
        setProxyInitialized(true);
      }
      return st;
    } catch {
      return null;
    }
  };

  const loadSaved = () => {
    api
      .getSavedAccounts()
      .then((res) => setSavedAccounts(res.accounts || []))
      .catch(() => {});
  };

  const loadBrokers = (q = '') => {
    api
      .getBrokers(q)
      .then((list) => setBrokers(list))
      .catch(() => {});
  };

  useEffect(() => {
    if (!accountModalOpen) return;
    loadDukaStatus();
    loadSaved();
    if (account?.server) setServerInput(account.server);
  }, [accountModalOpen, account?.server]);

  // Poll Dukascopy download progress while running
  useEffect(() => {
    if (!accountModalOpen) return;
    if (!dukaStatus?.running) return;
    let wasRunning = true;
    const timer = window.setInterval(async () => {
      const st = await loadDukaStatus();
      if (st && !st.running && wasRunning) {
        wasRunning = false;
        if (!st.error && st.bars_imported > 0) {
          showToast('success', st.message);
          await refreshGlobalStatusAndChart();
        } else if (st.error) {
          showToast('error', st.error);
        }
      }
    }, 600);
    return () => window.clearInterval(timer);
  }, [accountModalOpen, dukaStatus?.running]);

  useEffect(() => {
    if (!accountModalOpen || mainTab !== 'MT5') return;
    const t = window.setTimeout(() => loadBrokers(brokerSearch), 120);
    return () => window.clearTimeout(t);
  }, [accountModalOpen, mainTab, brokerSearch]);

  const filteredBrokers = useMemo(() => {
    return brokers.filter((b) => {
      if (catFilter === 'LOCAL') return b.is_installed_locally;
      if (catFilter === 'PROP') return b.category === 'Prop Firm';
      if (catFilter === 'FOREX')
        return b.category === 'ECN Broker' || b.category === 'Market Maker';
      return true;
    });
  }, [brokers, catFilter]);

  const filteredServers = useMemo(() => {
    if (!selectedBroker) return [];
    return selectedBroker.servers.filter((srv) => {
      if (serverTypeFilter === 'LIVE' && isDemoServer(srv)) return false;
      if (serverTypeFilter === 'DEMO' && !isDemoServer(srv)) return false;
      if (
        serverFilterText.trim() &&
        !srv.toLowerCase().includes(serverFilterText.trim().toLowerCase())
      ) {
        return false;
      }
      return true;
    });
  }, [selectedBroker, serverTypeFilter, serverFilterText]);

  if (!accountModalOpen) return null;

  const toggleDukaSymbol = (sym: string) => {
    setSelectedDukaSymbols((prev) =>
      prev.includes(sym) ? prev.filter((s) => s !== sym) : [...prev, sym]
    );
  };

  const applyDatePreset = (preset: '2025_Q1' | '2024_FULL' | '2024_H2' | '2025_FULL' | 'RECENT_30D' | 'RECENT_90D') => {
    const now = new Date();
    const realCapYear = now.getUTCFullYear() > 2025 ? 2025 : now.getUTCFullYear();
    if (preset === '2024_FULL') {
      setStartDate('2024-01-01');
      setEndDate('2024-12-31');
    } else if (preset === '2024_H2') {
      setStartDate('2024-07-01');
      setEndDate('2024-12-31');
    } else if (preset === '2025_Q1') {
      setStartDate('2025-01-01');
      setEndDate('2025-03-31');
    } else if (preset === '2025_FULL') {
      setStartDate('2025-01-01');
      setEndDate('2025-12-31');
    } else if (preset === 'RECENT_30D') {
      const end = now.getUTCFullYear() > 2025 ? new Date('2025-03-01T00:00:00Z') : now;
      const start = new Date(end.getTime() - 30 * 86400_000);
      setStartDate(start.toISOString().slice(0, 10));
      setEndDate(end.toISOString().slice(0, 10));
      void realCapYear;
    } else if (preset === 'RECENT_90D') {
      const end = now.getUTCFullYear() > 2025 ? new Date('2025-03-01T00:00:00Z') : now;
      const start = new Date(end.getTime() - 90 * 86400_000);
      setStartDate(start.toISOString().slice(0, 10));
      setEndDate(end.toISOString().slice(0, 10));
    }
  };

  const handleStartDukascopy = async () => {
    if (selectedDukaSymbols.length === 0) {
      showToast('error', 'Select at least one symbol (e.g. XAUUSD).');
      return;
    }
    setStartingDuka(true);
    try {
      const res = await api.startDukascopyDownload({
        symbols: selectedDukaSymbols,
        start_date: startDate,
        end_date: endDate,
        proxy_url: proxyUrl.trim() || undefined,
        auto_activate: true,
        provider: dukaProvider,
      });
      if (!res.started) {
        showToast('error', res.message);
      } else {
        showToast('info', res.message);
        await loadDukaStatus();
      }
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to start Dukascopy download');
    } finally {
      setStartingDuka(false);
    }
  };

  const handleCancelDukascopy = async () => {
    await api.cancelDukascopyDownload().catch(() => {});
    await loadDukaStatus();
  };

  const handleSetFeedMode = async (mode: 'dukascopy' | 'auto') => {
    try {
      await api.setDukascopyMode(mode);
      await loadDukaStatus();
      await refreshGlobalStatusAndChart();
      showToast(
        'success',
        mode === 'dukascopy'
          ? 'Switched chart feed to Dukascopy Bank historical data!'
          : 'Switched chart feed back to MT5 / Simulated mode.'
      );
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to change feed mode');
    }
  };

  const handleClearSymbolCache = async (sym?: string) => {
    try {
      const res = await api.clearDukascopyCache(sym);
      showToast('info', `Cleared ${res.deleted_bars.toLocaleString()} cached bars (${res.symbol}).`);
      await loadDukaStatus();
      await refreshGlobalStatusAndChart();
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to clear cache');
    }
  };

  const handleSelectBroker = (b: MT5BrokerInfo) => {
    setSelectedBroker(b);
    setServerTypeFilter('ALL');
    setServerFilterText('');
    setShowCustomServer(false);
    if (b.installed_servers.length > 0) {
      setServerInput(b.installed_servers[0]);
    } else if (b.servers.length > 0) {
      setServerInput(b.servers[0]);
    }
  };

  const handleAddCustomServer = async () => {
    const srv = customServerDraft.trim();
    if (!srv) return;
    const brokerName = selectedBroker?.broker_name || 'Custom Broker';
    await api.addCustomBrokerServer(brokerName, srv).catch(() => {});
    setServerInput(srv);
    setCustomServerDraft('');
    setShowCustomServer(false);
    loadBrokers(brokerSearch);
    showToast('info', `Custom server '${srv}' selected & saved.`);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const loginNum = parseInt(loginInput.trim(), 10);
    if (Number.isNaN(loginNum) || !serverInput.trim()) return;
    setSubmitting(true);
    try {
      const res = await api.loginMt5Account({
        login: loginNum,
        password: passwordInput || undefined,
        server: serverInput.trim(),
        save_account: saveAccount,
        current_symbol: symbol,
        watchlist: watchlistSymbols,
      });
      showToast(res.success ? 'success' : 'error', res.message);
      if (res.success) {
        setPasswordInput('');
        if (res.resolved_watchlist && res.resolved_watchlist.length > 0) {
          setWatchlistSymbols(res.resolved_watchlist);
        }
        if (res.resolved_symbol) {
          setSymbol(res.resolved_symbol);
        }
        await refreshTradeState();
        await refreshGlobalStatusAndChart(res.resolved_symbol || symbol);
        loadSaved();
      }
    } catch (err: any) {
      showToast('error', err?.message || 'Login failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickSwitch = async (acc: SavedMT5Account) => {
    setSubmitting(true);
    try {
      const res = await api.loginMt5Account({
        login: acc.login,
        server: acc.server,
        save_account: true,
        current_symbol: symbol,
        watchlist: watchlistSymbols,
      });
      showToast(res.success ? 'success' : 'error', res.message);
      if (res.success) {
        if (res.resolved_watchlist && res.resolved_watchlist.length > 0) {
          setWatchlistSymbols(res.resolved_watchlist);
        }
        if (res.resolved_symbol) {
          setSymbol(res.resolved_symbol);
        }
        await refreshTradeState();
        await refreshGlobalStatusAndChart(res.resolved_symbol || symbol);
        loadSaved();
      }
    } catch (err: any) {
      showToast('error', err?.message || 'Switch failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteSaved = async (login: number) => {
    await api.deleteSavedAccount(login).catch(() => {});
    loadSaved();
  };

  const isDukaActive = mt5Status?.mode === 'dukascopy' || dukaStatus?.feed_mode === 'dukascopy';
  const symbolCatalog =
    dukaStatus?.supported_symbols?.map((s) => s.symbol) || DEFAULT_DUKA_SYMBOLS;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4"
      onClick={() => setAccountModalOpen(false)}
    >
      <div
        className="w-full max-w-[680px] bg-[#1e222d] border border-[#2a2e39] rounded-lg shadow-tv overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-[#2a2e39] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-[#38bdf8]" />
            <h2 className="text-[15px] font-semibold text-[#d1d4dc]">
              Market Data Source &amp; Broker Connection
            </h2>
          </div>
          <button
            onClick={() => setAccountModalOpen(false)}
            className="p-1 rounded text-[#787b86] hover:bg-[#2a2e39] hover:text-[#d1d4dc] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Segmented Source Tabs */}
        <div className="px-4 pt-3 shrink-0">
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-[#131722] border border-[#2a2e39]">
            <button
              type="button"
              onClick={() => setMainTab('DUKASCOPY')}
              className={`flex items-center justify-center gap-2 py-2 px-3 rounded-md text-[12.5px] font-semibold transition-all cursor-pointer ${
                mainTab === 'DUKASCOPY'
                  ? 'bg-[#2962ff] text-white shadow'
                  : 'text-[#787b86] hover:text-[#d1d4dc]'
              }`}
            >
              <Globe className="w-4 h-4" />
              <span>Dukascopy Bank Data (Free)</span>
            </button>
            <button
              type="button"
              onClick={() => setMainTab('MT5')}
              className={`flex items-center justify-center gap-2 py-2 px-3 rounded-md text-[12.5px] font-semibold transition-all cursor-pointer ${
                mainTab === 'MT5'
                  ? 'bg-[#2962ff] text-white shadow'
                  : 'text-[#787b86] hover:text-[#d1d4dc]'
              }`}
            >
              <Shield className="w-4 h-4" />
              <span>MT5 Broker Account Login</span>
            </button>
          </div>
        </div>

        <div className="p-4 space-y-4 overflow-y-auto">
          {mainTab === 'DUKASCOPY' ? (
            <>
              {/* Active Mode Banner */}
              <div className="p-3 rounded-lg bg-[#131722] border border-[#2a2e39] flex items-center justify-between gap-3 flex-wrap">
                <div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`w-2 h-2 rounded-full ${
                        isDukaActive ? 'bg-[#38bdf8]' : 'bg-[#f59e0b]'
                      }`}
                    />
                    <span className="text-[12.5px] font-semibold text-white">
                      {isDukaActive
                        ? 'Active Feed: Dukascopy Swiss Bank (Local DuckDB)'
                        : mt5Status?.connected
                        ? `Active Feed: MT5 Live (${mt5Status.server})`
                        : 'Active Feed: Simulated Demo Mode'}
                    </span>
                  </div>
                  <div className="text-[11.5px] text-[#787b86] mt-0.5">
                    Institutional 99.9% clean M1 candles — automatically builds M5, M15, M30, H1, H4, D1 &amp; W1 for offline Bar Replay.
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {isDukaActive ? (
                    <button
                      type="button"
                      onClick={() => handleSetFeedMode('auto')}
                      className="px-3 py-1.5 rounded bg-[#2a2e39] hover:bg-[#363c4e] text-[#d1d4dc] text-[11.5px] font-medium cursor-pointer"
                    >
                      Switch to MT5 / Sim
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleSetFeedMode('dukascopy')}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#089981] hover:bg-[#07826e] text-white text-[11.5px] font-semibold cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>Use Dukascopy Feed</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Provider Mode Selector (Works With OR Without VPN!) */}
              <div className="space-y-1.5">
                <span className="text-[11px] uppercase tracking-wider text-[#d1d4dc] font-semibold">
                  Data Source Engine (100% Gap-Free &amp; Works Offline!)
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                  {[
                    {
                      id: 'auto' as const,
                      title: 'Auto (Recommended)',
                      sub: 'Local MT5 .hcc + Direct Global',
                    },
                    {
                      id: 'local_hcc' as const,
                      title: 'Local MT5 .hcc Cache',
                      sub: '100% Offline · Exact Broker M1',
                    },
                    {
                      id: 'dukascopy' as const,
                      title: 'Dukascopy Swiss Bank',
                      sub: 'Direct CDN · Requires VPN',
                    },
                  ].map((opt) => {
                    const active = dukaProvider === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setDukaProvider(opt.id)}
                        className={`p-2 rounded border text-left transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#2962ff]/15 border-[#2962ff] text-white'
                            : 'bg-[#131722] border-[#2a2e39] text-[#787b86] hover:text-[#d1d4dc]'
                        }`}
                      >
                        <div className="text-[11.5px] font-semibold flex items-center justify-between">
                          <span>{opt.title}</span>
                          {active && <Check className="w-3.5 h-3.5 text-[#38bdf8]" />}
                        </div>
                        <div className="text-[10px] text-[#787b86] mt-0.5">{opt.sub}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Step 1: Select Symbols */}
              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <span className="text-[11px] uppercase tracking-wider text-[#d1d4dc] font-semibold">
                    1. Select Instruments to Download
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setSelectedDukaSymbols(['XAUUSD'])}
                      className="px-2 py-0.5 rounded bg-[#131722] border border-[#2a2e39] hover:border-[#2962ff] text-[10.5px] text-[#d1d4dc] cursor-pointer"
                    >
                      Gold Only
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedDukaSymbols(['XAUUSD', 'EURUSD', 'GBPUSD', 'USDJPY'])
                      }
                      className="px-2 py-0.5 rounded bg-[#131722] border border-[#2a2e39] hover:border-[#2962ff] text-[10.5px] text-[#d1d4dc] cursor-pointer"
                    >
                      Gold + Majors
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedDukaSymbols([...symbolCatalog])}
                      className="px-2 py-0.5 rounded bg-[#131722] border border-[#2a2e39] hover:border-[#2962ff] text-[10.5px] text-[#d1d4dc] cursor-pointer"
                    >
                      Select All
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5 p-2.5 rounded bg-[#131722]/80 border border-[#2a2e39]">
                  {symbolCatalog.map((sym) => {
                    const active = selectedDukaSymbols.includes(sym);
                    return (
                      <button
                        key={sym}
                        type="button"
                        onClick={() => toggleDukaSymbol(sym)}
                        className={`flex items-center gap-1 px-2.5 py-1 rounded text-[11.5px] font-mono-num border transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#2962ff] border-[#2962ff] text-white font-semibold'
                            : 'bg-[#1e222d] border-[#2a2e39] text-[#787b86] hover:text-[#d1d4dc] hover:border-[#2962ff]/60'
                        }`}
                      >
                        {active && <Check className="w-3 h-3" />}
                        <span>{sym}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Step 2: Date Range */}
              <div className="space-y-2 pt-2 border-t border-[#2a2e39]">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <span className="text-[11px] uppercase tracking-wider text-[#d1d4dc] font-semibold">
                    2. Historical Date Range (UTC)
                  </span>
                  <div className="flex items-center gap-1 flex-wrap">
                    {[
                      { id: 'RECENT_30D' as const, label: '30 Days' },
                      { id: 'RECENT_90D' as const, label: '90 Days' },
                      { id: '2025_Q1' as const, label: '2025 Q1' },
                      { id: '2025_FULL' as const, label: 'Full 2025' },
                      { id: '2024_H2' as const, label: '2024 H2' },
                      { id: '2024_FULL' as const, label: 'Full 2024' },
                    ].map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => applyDatePreset(p.id)}
                        className="px-2 py-0.5 rounded bg-[#131722] border border-[#2a2e39] hover:border-[#2962ff] text-[10.5px] text-[#d1d4dc] cursor-pointer"
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-[#787b86] mb-1">From Date</label>
                    <input
                      type="date"
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded bg-[#131722] border border-[#2a2e39] text-[12px] font-mono-num text-white outline-none focus:border-[#2962ff]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#787b86] mb-1">To Date</label>
                    <input
                      type="date"
                      value={endDate}
                      onChange={(e) => setEndDate(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded bg-[#131722] border border-[#2a2e39] text-[12px] font-mono-num text-white outline-none focus:border-[#2962ff]"
                    />
                  </div>
                </div>
              </div>

              {/* Step 3: Optional VPN / Proxy */}
              <div className="space-y-1.5 pt-2 border-t border-[#2a2e39]">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] uppercase tracking-wider text-[#d1d4dc] font-semibold">
                    3. VPN / Local Proxy (Optional — Needed if Direct IP is Blocked)
                  </label>
                  {dukaStatus?.windows_proxy_hint && proxyUrl !== dukaStatus.windows_proxy_hint && (
                    <button
                      type="button"
                      onClick={() => setProxyUrl(dukaStatus.windows_proxy_hint)}
                      className="text-[10.5px] text-[#38bdf8] hover:underline cursor-pointer"
                    >
                      Use Windows Proxy ({dukaStatus.windows_proxy_hint})
                    </button>
                  )}
                </div>
                <input
                  type="text"
                  value={proxyUrl}
                  onChange={(e) => setProxyUrl(e.target.value)}
                  placeholder="Leave empty if using TUN VPN, or enter proxy e.g. http://127.0.0.1:2080"
                  className="w-full px-2.5 py-1.5 rounded bg-[#131722] border border-[#2a2e39] text-[12px] font-mono-num text-white placeholder-[#787b86] outline-none focus:border-[#2962ff]"
                />
              </div>

              {/* Download Button & Live Progress */}
              <div className="space-y-2.5 pt-1">
                {dukaStatus?.running ? (
                  <div className="p-3 rounded-lg bg-[#131722] border border-[#2962ff]/50 space-y-2">
                    <div className="flex items-center justify-between text-[12px]">
                      <span className="text-white font-medium truncate pr-2">
                        {dukaStatus.message}
                      </span>
                      <span className="font-mono-num text-[#38bdf8] font-bold shrink-0">
                        {dukaStatus.progress_pct.toFixed(1)}%
                      </span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-[#2a2e39] overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-[#2962ff] to-[#38bdf8] transition-all duration-300"
                        style={{ width: `${Math.min(100, Math.max(3, dukaStatus.progress_pct))}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-[#787b86]">
                      <span>
                        Days: {dukaStatus.completed_days}/{dukaStatus.total_days} · Saved:{' '}
                        <strong className="text-[#d1d4dc]">
                          {dukaStatus.bars_imported.toLocaleString()}
                        </strong>{' '}
                        M1 bars
                      </span>
                      <button
                        type="button"
                        onClick={handleCancelDukascopy}
                        className="flex items-center gap-1 text-[#f23645] hover:underline font-medium cursor-pointer"
                      >
                        <StopCircle className="w-3.5 h-3.5" />
                        <span>Cancel</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={startingDuka}
                    onClick={handleStartDukascopy}
                    className="w-full py-2.5 rounded-lg bg-[#2962ff] hover:bg-[#1e53e5] disabled:opacity-50 text-white text-[13px] font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer shadow"
                  >
                    <Download className="w-4 h-4" />
                    <span>
                      {startingDuka
                        ? 'Starting Dukascopy Importer...'
                        : `Download from Dukascopy (${selectedDukaSymbols.length} Symbol${
                            selectedDukaSymbols.length === 1 ? '' : 's'
                          })`}
                    </span>
                  </button>
                )}

                {dukaStatus?.error && !dukaStatus.running && (
                  <div className="p-2.5 rounded bg-[#f23645]/15 border border-[#f23645]/40 flex items-start gap-2 text-[11.5px] text-[#fca5a5]">
                    <AlertTriangle className="w-4 h-4 text-[#f23645] shrink-0 mt-0.5" />
                    <span>{dukaStatus.error}</span>
                  </div>
                )}
              </div>

              {/* Downloaded Local DuckDB Inventory */}
              <div className="space-y-2 pt-2 border-t border-[#2a2e39]">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] uppercase tracking-wider text-[#787b86] font-semibold">
                    Cached Data in Local DuckDB ({(mt5Status?.cached_candles_total ?? 0).toLocaleString()} total bars)
                  </span>
                  {(dukaStatus?.inventory?.length ?? 0) > 0 && (
                    <button
                      type="button"
                      onClick={() => handleClearSymbolCache()}
                      className="text-[10.5px] text-[#f23645] hover:underline cursor-pointer"
                    >
                      Clear All Cache
                    </button>
                  )}
                </div>

                {!dukaStatus?.inventory || dukaStatus.inventory.length === 0 ? (
                  <div className="py-4 text-center text-[11.5px] text-[#787b86] rounded bg-[#131722]/60 border border-[#2a2e39]">
                    No historical candles cached yet. Choose your symbols &amp; date range above and click Download!
                  </div>
                ) : (
                  <div className="max-h-[160px] overflow-y-auto rounded border border-[#2a2e39] bg-[#131722]/70 divide-y divide-[#2a2e39]/60">
                    {dukaStatus.inventory.map((item) => (
                      <div
                        key={item.symbol}
                        className="px-3 py-2 flex items-center justify-between text-[11.5px]"
                      >
                        <div className="flex items-center gap-2.5">
                          <button
                            type="button"
                            onClick={async () => {
                              await handleSetFeedMode('dukascopy');
                              setSymbol(item.symbol);
                              setAccountModalOpen(false);
                            }}
                            className="font-mono-num font-bold text-[#38bdf8] hover:underline cursor-pointer"
                            title="Open symbol on chart"
                          >
                            {item.symbol}
                          </button>
                          <span className="text-[#787b86] font-mono-num text-[11px]">
                            {formatIsoDate(item.min_ts)} → {formatIsoDate(item.max_ts)}
                          </span>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="font-mono-num text-[#d1d4dc]">
                            {item.m1_bars.toLocaleString()} M1 ({item.total_bars.toLocaleString()} all TFs)
                          </span>
                          <button
                            type="button"
                            onClick={() => handleClearSymbolCache(item.symbol)}
                            title={`Delete cached ${item.symbol} bars`}
                            className="p-1 text-[#787b86] hover:text-[#f23645] cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              {/* Current Active Account Card */}
              <div className="p-3 rounded bg-[#131722] border border-[#2a2e39] flex items-center justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[10.5px] uppercase tracking-wider text-[#089981] font-semibold">
                      Active MT5 Account
                    </span>
                    <span className="font-mono-num text-[12.5px] text-white font-bold">
                      #{account?.login || 0}
                    </span>
                  </div>
                  <div className="text-[12px] text-[#787b86] mt-0.5">
                    {account?.server || 'Disconnected'} · Leverage 1:{account?.leverage || 100}
                  </div>
                </div>
                <div className="text-right font-mono-num">
                  <div className="text-[12px] text-[#d1d4dc]">
                    Bal:{' '}
                    <span className="text-white font-semibold">
                      {formatAccountMoney(account?.balance ?? 0, account?.currency)}
                    </span>
                  </div>
                  <div className="text-[11px] text-[#787b86]">
                    Eq: {formatAccountMoney(account?.equity ?? 0, account?.currency)}
                  </div>
                </div>
              </div>

              {/* Saved Accounts - 1-Click Switch */}
              {savedAccounts.length > 0 && (
                <div>
                  <div className="text-[10.5px] uppercase tracking-wider text-[#787b86] mb-1.5">
                    Saved Accounts (1-Click Switch)
                  </div>
                  <div className="space-y-1.5">
                    {savedAccounts.map((sa) => {
                      const isCurrent = sa.login === account?.login;
                      return (
                        <div
                          key={sa.login}
                          className={`px-3 py-2 rounded border flex items-center justify-between ${
                            isCurrent
                              ? 'bg-[#2962ff]/10 border-[#2962ff]/50'
                              : 'bg-[#131722]/70 border-[#2a2e39]'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-mono-num text-[12.5px] font-semibold text-[#d1d4dc]">
                                #{sa.login}
                              </span>
                              <span className="text-[11.5px] text-[#787b86] truncate">
                                {sa.server}
                              </span>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {isCurrent ? (
                              <span className="px-2 py-0.5 rounded bg-[#089981]/20 text-[#089981] text-[10.5px] font-semibold">
                                Connected
                              </span>
                            ) : (
                              <button
                                onClick={() => handleQuickSwitch(sa)}
                                disabled={submitting}
                                className="flex items-center gap-1 px-2.5 py-1 rounded bg-[#2962ff] hover:bg-[#1e53e5] text-white text-[11px] font-medium disabled:opacity-50"
                              >
                                <RefreshCw className="w-3 h-3" />
                                Switch
                              </button>
                            )}
                            <button
                              onClick={() => handleDeleteSaved(sa.login)}
                              title="Remove saved account"
                              className="p-1 rounded text-[#787b86] hover:text-[#f23645]"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* STEP 1: Interactive Broker Directory Search */}
              <div className="space-y-2.5 pt-2 border-t border-[#2a2e39]">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] uppercase tracking-wider text-[#d1d4dc] font-semibold">
                    1. Find Your Broker / Prop Firm
                  </span>
                  <span className="text-[10.5px] text-[#787b86]">
                    {filteredBrokers.length} brokers available
                  </span>
                </div>

                <div className="flex items-center gap-2 px-2.5 py-1.5 rounded bg-[#131722] border border-[#2a2e39] focus-within:border-[#2962ff]">
                  <Search className="w-4 h-4 text-[#787b86]" />
                  <input
                    type="text"
                    value={brokerSearch}
                    onChange={(e) => setBrokerSearch(e.target.value)}
                    placeholder="Search broker or server (e.g. Exness, IC Markets, FTMO, Pepperstone, XM)..."
                    className="flex-1 bg-transparent text-[12.5px] text-white placeholder-[#787b86] outline-none"
                  />
                  {brokerSearch && (
                    <button
                      onClick={() => setBrokerSearch('')}
                      className="text-[#787b86] hover:text-[#d1d4dc]"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                  {[
                    { id: 'ALL' as const, label: 'All' },
                    {
                      id: 'LOCAL' as const,
                      label: 'Installed on PC',
                      icon: <Laptop className="w-3 h-3" />,
                    },
                    { id: 'FOREX' as const, label: 'ECN / Forex' },
                    { id: 'PROP' as const, label: 'Prop Firms', icon: <Trophy className="w-3 h-3" /> },
                  ].map((pill) => (
                    <button
                      key={pill.id}
                      type="button"
                      onClick={() => setCatFilter(pill.id)}
                      className={`flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors ${
                        catFilter === pill.id
                          ? 'bg-[#2962ff] text-white'
                          : 'bg-[#131722] text-[#787b86] hover:text-[#d1d4dc] hover:bg-[#2a2e39]'
                      }`}
                    >
                      {pill.icon}
                      <span>{pill.label}</span>
                    </button>
                  ))}
                </div>

                <div className="max-h-[185px] overflow-y-auto rounded border border-[#2a2e39] bg-[#131722]/70 divide-y divide-[#2a2e39]/50">
                  {filteredBrokers.length === 0 ? (
                    <div className="py-6 text-center text-[12px] text-[#787b86]">
                      No broker matched &ldquo;{brokerSearch}&rdquo;. Use &ldquo;+ Custom Server&rdquo; below.
                    </div>
                  ) : (
                    filteredBrokers.map((b) => {
                      const isSel = selectedBroker?.id === b.id;
                      return (
                        <div
                          key={b.id}
                          onClick={() => handleSelectBroker(b)}
                          className={`px-3 py-2 flex items-center justify-between cursor-pointer transition-colors ${
                            isSel
                              ? 'bg-[#2962ff]/15 border-l-2 border-l-[#2962ff]'
                              : 'hover:bg-[#1e222d]'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div
                              className="w-7 h-7 rounded flex items-center justify-center text-[11px] font-bold text-white shrink-0"
                              style={{ backgroundColor: getAvatarColor(b.id) }}
                            >
                              {b.short_code}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="text-[12.5px] font-semibold text-[#d1d4dc] truncate">
                                  {b.broker_name}
                                </span>
                                {b.is_installed_locally && (
                                  <span className="px-1.5 py-0.5 rounded bg-[#089981]/20 text-[#089981] text-[9.5px] font-semibold shrink-0">
                                    Installed on PC
                                  </span>
                                )}
                              </div>
                              <div className="text-[10.5px] text-[#787b86]">
                                {b.category} {b.website ? `· ${b.website}` : ''}
                              </div>
                            </div>
                          </div>
                          <span className="text-[11px] font-mono-num text-[#787b86] shrink-0 ml-2">
                            {b.servers.length} servers
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* STEP 2: Server Picker Pills */}
              <div className="space-y-2 pt-2 border-t border-[#2a2e39]">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-[11px] uppercase tracking-wider text-[#d1d4dc] font-semibold">
                    2. Select Server {selectedBroker ? `(${selectedBroker.broker_name})` : ''}
                  </span>

                  <div className="flex items-center gap-1">
                    {selectedBroker && (
                      <>
                        {(['ALL', 'LIVE', 'DEMO'] as const).map((t) => (
                          <button
                            key={t}
                            type="button"
                            onClick={() => setServerTypeFilter(t)}
                            className={`px-2 py-0.5 rounded text-[10.5px] font-medium ${
                              serverTypeFilter === t
                                ? 'bg-[#2962ff]/20 text-[#2962ff]'
                                : 'text-[#787b86] hover:text-[#d1d4dc]'
                            }`}
                          >
                            {t === 'ALL' ? 'All' : t === 'LIVE' ? 'Live / Real' : 'Demo / Trial'}
                          </button>
                        ))}
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowCustomServer((v) => !v)}
                      className="flex items-center gap-0.5 px-2 py-0.5 rounded bg-[#131722] border border-[#2a2e39] hover:border-[#2962ff] text-[10.5px] text-[#d1d4dc]"
                    >
                      <Plus className="w-3 h-3" />
                      Custom Server
                    </button>
                  </div>
                </div>

                {selectedBroker && selectedBroker.servers.length > 8 && (
                  <input
                    type="text"
                    value={serverFilterText}
                    onChange={(e) => setServerFilterText(e.target.value)}
                    placeholder={`Filter ${selectedBroker.servers.length} servers (e.g. Real8, Trial2)...`}
                    className="w-full px-2.5 py-1 rounded bg-[#131722] border border-[#2a2e39] text-[11.5px] text-white placeholder-[#787b86] outline-none focus:border-[#2962ff]"
                  />
                )}

                {selectedBroker && (
                  <div className="flex flex-wrap gap-1.5 max-h-[96px] overflow-y-auto p-2 rounded bg-[#131722]/60 border border-[#2a2e39]">
                    {filteredServers.map((srv) => {
                      const isPicked = serverInput === srv;
                      const isLocal = selectedBroker.installed_servers.includes(srv);
                      return (
                        <button
                          key={srv}
                          type="button"
                          onClick={() => setServerInput(srv)}
                          className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-mono-num border transition-colors ${
                            isPicked
                              ? 'bg-[#2962ff] border-[#2962ff] text-white font-semibold'
                              : 'bg-[#1e222d] border-[#2a2e39] text-[#d1d4dc] hover:border-[#2962ff]'
                          }`}
                        >
                          {isLocal && (
                            <span
                              title="Installed locally on this PC"
                              className="w-1.5 h-1.5 rounded-full bg-[#089981]"
                            />
                          )}
                          <span>{srv}</span>
                          {isPicked && <Check className="w-3 h-3" />}
                        </button>
                      );
                    })}
                  </div>
                )}

                {showCustomServer && (
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={customServerDraft}
                      onChange={(e) => setCustomServerDraft(e.target.value)}
                      placeholder="Enter exact MT5 server name (e.g. MyBroker-Live01)"
                      className="flex-1 px-2.5 py-1.5 rounded bg-[#131722] border border-[#2a2e39] text-[12px] font-mono-num text-white outline-none focus:border-[#2962ff]"
                    />
                    <button
                      type="button"
                      onClick={handleAddCustomServer}
                      className="px-3 py-1.5 rounded bg-[#089981] hover:bg-[#07826e] text-white text-[11.5px] font-semibold"
                    >
                      Save &amp; Use
                    </button>
                  </div>
                )}
              </div>

              {/* STEP 3: Credentials Form */}
              <form onSubmit={handleLogin} className="space-y-3 pt-2 border-t border-[#2a2e39]">
                <div className="text-[11px] uppercase tracking-wider text-[#d1d4dc] font-semibold">
                  3. Enter MT5 Account Credentials
                </div>

                <div>
                  <label className="block text-[11px] text-[#787b86] mb-1">Selected Server</label>
                  <div className="flex items-center bg-[#131722] border border-[#2a2e39] rounded px-2">
                    <Server className="w-3.5 h-3.5 text-[#2962ff] mr-1.5" />
                    <input
                      required
                      value={serverInput}
                      onChange={(e) => setServerInput(e.target.value)}
                      placeholder="Select a broker server above or type exact server name"
                      className="w-full py-1.5 bg-transparent text-[12px] font-mono-num text-white outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-[#787b86] mb-1">
                      Account Login (ID)
                    </label>
                    <div className="flex items-center bg-[#131722] border border-[#2a2e39] rounded px-2 focus-within:border-[#2962ff]">
                      <UserCheck className="w-3.5 h-3.5 text-[#787b86] mr-1.5" />
                      <input
                        type="number"
                        required
                        value={loginInput}
                        onChange={(e) => setLoginInput(e.target.value)}
                        placeholder="e.g. 7360004"
                        className="no-spinner w-full py-1.5 bg-transparent text-[12px] font-mono-num text-white outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] text-[#787b86] mb-1">Password</label>
                    <div className="flex items-center bg-[#131722] border border-[#2a2e39] rounded px-2 focus-within:border-[#2962ff]">
                      <KeyRound className="w-3.5 h-3.5 text-[#787b86] mr-1.5" />
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required
                        value={passwordInput}
                        onChange={(e) => setPasswordInput(e.target.value)}
                        placeholder="Master / Investor password"
                        className="w-full py-1.5 bg-transparent text-[12px] text-white outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        title={showPassword ? 'Hide password' : 'Show password'}
                        className="p-1 text-[#787b86] hover:text-[#d1d4dc]"
                      >
                        {showPassword ? (
                          <EyeOff className="w-3.5 h-3.5" />
                        ) : (
                          <Eye className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>

                <label className="flex items-center gap-2 text-[12px] text-[#d1d4dc] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={saveAccount}
                    onChange={(e) => setSaveAccount(e.target.checked)}
                    className="accent-[#2962ff]"
                  />
                  Save account locally in DuckDB for 1-click switching
                </label>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2 rounded bg-[#2962ff] hover:bg-[#1e53e5] disabled:opacity-50 text-white text-[12.5px] font-semibold transition-colors"
                >
                  {submitting
                    ? 'Connecting to MT5 Broker...'
                    : `Connect & Switch to ${serverInput || 'MT5'}`}
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
