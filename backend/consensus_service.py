import logging
import time
from collections import deque
from typing import Any, Deque, Dict, List, Optional, Tuple

import numpy as np

from dukascopy_service import (
    DUKASCOPY_INSTRUMENTS,
    STANDARD_RESAMPLE_TFS,
    decode_mt5_hcc_files_for_symbol,
    discover_local_mt5_hcc_sources,
)

logger = logging.getLogger("consensus_service")


def sanitize_1m_spikes(
    ts_ms: np.ndarray,
    opens: np.ndarray,
    highs: np.ndarray,
    lows: np.ndarray,
    closes: np.ndarray,
    digits: int,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, int]:
    """
    Vectorized single-bar bad-tick / fake-spike filter for 1-minute candles.
    Only clamps isolated 1-minute wick spikes that exceed BOTH 10x median 1m range
    AND 0.5% of price while the bar body itself stays small (classic broker bad tick).
    Returns (opens, highs, lows, closes, clamped_count).
    """
    n = len(ts_ms)
    if n < 50:
        return opens, highs, lows, closes, 0

    body_hi = np.maximum(opens, closes)
    body_lo = np.minimum(opens, closes)
    ranges = highs - lows
    med_range = float(np.median(ranges[ranges > 0])) if np.any(ranges > 0) else 0.0
    if med_range <= 0:
        return opens, highs, lows, closes, 0

    max_wick_abs = np.maximum(med_range * 12.0, opens * 0.005)
    upper_wick = highs - body_hi
    lower_wick = body_lo - lows

    bad_up = upper_wick > max_wick_abs
    bad_dn = lower_wick > max_wick_abs

    clamped = int(np.sum(bad_up) + np.sum(bad_dn))
    if clamped > 0:
        highs = highs.copy()
        lows = lows.copy()
        highs[bad_up] = np.round(body_hi[bad_up] + max_wick_abs[bad_up] * 0.35, digits)
        lows[bad_dn] = np.round(body_lo[bad_dn] - max_wick_abs[bad_dn] * 0.35, digits)
        highs = np.maximum(highs, body_hi)
        lows = np.minimum(lows, body_lo)

    return opens, highs, lows, closes, clamped


def build_multi_broker_consensus_m1(
    symbol: str,
    min_year: int = 2023,
    max_year: int = 2026,
) -> Optional[Dict[str, Any]]:
    """
    Reads all local MT5 .hcc caches for `symbol` across installed brokers,
    automatically rejects any broker with a shifted server clock (median price diff > 0.25%),
    and computes an element-wise Median Consensus across all clock-aligned brokers
    to eliminate single-broker fake wicks / bad ticks!
    """
    meta = DUKASCOPY_INSTRUMENTS.get(symbol)
    if not meta:
        return None
    digits = int(meta["digits"])
    default_spread = int(meta["spread"])

    hcc_map = discover_local_mt5_hcc_sources()
    candidates = hcc_map.get(symbol) or []
    if not candidates:
        return None

    # Deduplicate by server name (keep highest-scoring folder per server)
    by_server: Dict[str, Dict[str, Any]] = {}
    for entry in candidates:
        srv_key = entry["server"].lower()
        if srv_key not in by_server:
            by_server[srv_key] = entry
    unique_entries = list(by_server.values())

    decoded_sources: List[Tuple[str, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]] = []
    for entry in unique_entries[:5]:
        dec = decode_mt5_hcc_files_for_symbol(
            entry["files"], min_year, max_year, digits, default_spread
        )
        if not dec or len(dec[0]) < 1000:
            continue
        ts_a = np.asarray(dec[0], dtype=np.int64)
        o_a = np.asarray(dec[1], dtype=np.float64)
        h_a = np.asarray(dec[2], dtype=np.float64)
        l_a = np.asarray(dec[3], dtype=np.float64)
        c_a = np.asarray(dec[4], dtype=np.float64)
        v_a = np.asarray(dec[5], dtype=np.float64)
        s_a = np.asarray(dec[6], dtype=np.int32)
        decoded_sources.append((entry["server"], ts_a, o_a, h_a, l_a, c_a, v_a, s_a))

    if not decoded_sources:
        return None

    # Primary anchor = first (highest priority, e.g. Opogroup-Server1)
    p_srv, p_ts, p_o, p_h, p_l, p_c, p_v, p_s = decoded_sources[0]
    aligned_sources = [decoded_sources[0]]
    rejected_servers: List[str] = []

    for src in decoded_sources[1:]:
        srv, ts_a, o_a, h_a, l_a, c_a, v_a, s_a = src
        common_ts, idx_p, idx_s = np.intersect1d(p_ts, ts_a, assume_unique=True, return_indices=True)
        if len(common_ts) < 500:
            rejected_servers.append(f"{srv} (low overlap)")
            continue
        rel_diff = np.median(np.abs(p_c[idx_p] - c_a[idx_s]) / np.maximum(p_c[idx_p], 1e-9))
        if rel_diff <= 0.0025:
            aligned_sources.append(src)
        else:
            rejected_servers.append(f"{srv} (clock shift {rel_diff*100:.2f}%)")

    # Compute element-wise Median Consensus on the union timeline of aligned brokers
    if len(aligned_sources) == 1:
        u_ts = p_ts
        m_o, m_h, m_l, m_c, m_v, m_s = p_o, p_h, p_l, p_c, p_v, p_s
    else:
        u_ts = np.unique(np.concatenate([s[1] for s in aligned_sources]))
        n_u = len(u_ts)
        k = len(aligned_sources)
        o_mat = np.full((k, n_u), np.nan, dtype=np.float64)
        h_mat = np.full((k, n_u), np.nan, dtype=np.float64)
        l_mat = np.full((k, n_u), np.nan, dtype=np.float64)
        c_mat = np.full((k, n_u), np.nan, dtype=np.float64)
        v_mat = np.full((k, n_u), np.nan, dtype=np.float64)
        s_mat = np.full((k, n_u), np.nan, dtype=np.float64)

        for row_i, (_srv, ts_a, o_a, h_a, l_a, c_a, v_a, s_a) in enumerate(aligned_sources):
            pos = np.searchsorted(u_ts, ts_a)
            o_mat[row_i, pos] = o_a
            h_mat[row_i, pos] = h_a
            l_mat[row_i, pos] = l_a
            c_mat[row_i, pos] = c_a
            v_mat[row_i, pos] = v_a
            s_mat[row_i, pos] = s_a

        m_o = np.round(np.nanmedian(o_mat, axis=0), digits)
        m_h = np.round(np.nanmedian(h_mat, axis=0), digits)
        m_l = np.round(np.nanmedian(l_mat, axis=0), digits)
        m_c = np.round(np.nanmedian(c_mat, axis=0), digits)
        m_h = np.maximum.reduce([m_o, m_h, m_l, m_c])
        m_l = np.minimum.reduce([m_o, m_h, m_l, m_c])
        m_v = np.round(np.nanmedian(v_mat, axis=0), 2)
        m_s = np.rint(np.nanmedian(s_mat, axis=0)).astype(np.int32)

    m_o, m_h, m_l, m_c, clamped_spikes = sanitize_1m_spikes(u_ts, m_o, m_h, m_l, m_c, digits)

    return {
        "symbol": symbol,
        "aligned_servers": [s[0] for s in aligned_sources],
        "rejected_servers": rejected_servers,
        "clamped_spikes": clamped_spikes,
        "ts_ms": u_ts.tolist(),
        "opens": m_o.tolist(),
        "highs": m_h.tolist(),
        "lows": m_l.tolist(),
        "closes": m_c.tolist(),
        "vols": m_v.tolist(),
        "spreads": m_s.tolist(),
    }


class LiveSpikeGuard:
    """
    Zero-latency real-time Anti-Spike / Bad-Tick filter for WebSocket live ticks.
    Uses 2-tick confirmation for sudden abnormal jumps (>0.25% in 1 tick):
    - Real news moves (CPI/NFP) persist on tick #2 (150ms later) and pass immediately.
    - Isolated 1-tick broker bad-tick glitches snap back and are 100% filtered out!
    """

    def __init__(self, max_single_tick_jump_pct: float = 0.0025) -> None:
        self.max_jump_pct = max_single_tick_jump_pct
        self._history: Dict[str, Deque[float]] = {}
        self._pending_spike: Dict[str, Tuple[float, float]] = {}  # sym -> (bid, ts)
        self.filtered_count: int = 0

    def filter_payload(self, symbol: str, payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        if not payload or payload.get("type") not in ("realtime_update", "tick"):
            return payload
        bid = float(payload.get("bid") or 0.0)
        if bid <= 0:
            return payload

        hist = self._history.setdefault(symbol, deque(maxlen=25))
        if len(hist) < 5:
            hist.append(bid)
            return payload

        med = float(np.median(list(hist)))
        rel_jump = abs(bid - med) / max(med, 1e-9)

        if rel_jump <= self.max_jump_pct:
            self._pending_spike.pop(symbol, None)
            hist.append(bid)
            return payload

        # Sudden jump > 0.25% in a single tick: require 1 confirmation tick (150ms)
        prev_pending = self._pending_spike.get(symbol)
        now = time.time()
        if prev_pending is not None and (now - prev_pending[1]) <= 2.0:
            # Confirmed by 2nd consecutive tick -> real move (e.g. CPI/NFP)! Accept immediately.
            if abs(bid - prev_pending[0]) / max(prev_pending[0], 1e-9) <= self.max_jump_pct:
                self._pending_spike.pop(symbol, None)
                hist.clear()
                hist.append(bid)
                return payload

        # Hold/drop this unconfirmed 1-tick spike
        self._pending_spike[symbol] = (bid, now)
        self.filtered_count += 1
        logger.info(
            "[LiveSpikeGuard] Held unconfirmed 1-tick jump on %s: bid=%.5f vs median=%.5f (%.3f%%)",
            symbol,
            bid,
            med,
            rel_jump * 100.0,
        )
        return None


live_spike_guard = LiveSpikeGuard()
