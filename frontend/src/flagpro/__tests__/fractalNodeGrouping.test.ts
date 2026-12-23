import { describe, expect, it } from 'vitest';
import type { FlagBoxItem, SimulatedTradeSetup, ZoneLockSettings } from '../types';
import {
  formatPureGenusKey,
  formatScaleGenusKey,
  type NodeIdentity,
} from '../engine/nodeIdentity';
import { nodeGroupKeyOf } from '../dashboard/nodeTypeTable';
import { boxAllowedByZoneLock, tradeAllowedByZoneLock } from '../engine/zoneLock';

describe('P2-16: 3-mode fractal node grouping (pure_genus & scale_genus)', () => {
  const idM5: NodeIdentity = {
    tf: '5m',
    tfTag: 'M5',
    roles: ['Origin', 'Swap', 'Mouth'],
    lsRefTfTag: '',
    originRefTfTag: 'M15',
    dpRefTfTag: '',
    mouthParentTfTag: 'H1',
    mouthRxParentTfTag: '',
    rtpRefTfTag: '',
    engRefTfTag: '',
    engIsPure: false,
    swapSourceRole: 'Origin',
    swapGeneration: 2,
    isBullish: true,
  };

  const idM1: NodeIdentity = {
    tf: '1m',
    tfTag: 'M1',
    roles: ['Origin', 'Swap', 'Mouth'],
    lsRefTfTag: '',
    originRefTfTag: 'M5',
    dpRefTfTag: '',
    mouthParentTfTag: 'M15',
    mouthRxParentTfTag: '',
    rtpRefTfTag: '',
    engRefTfTag: '',
    engIsPure: false,
    swapSourceRole: 'Origin',
    swapGeneration: 2,
    isBullish: true,
  };

  it('produces identical pure_genus and scale_genus keys from NodeIdentity for M5 and M1 fractals', () => {
    expect(formatPureGenusKey(idM5)).toBe('▲ Origin/Swap2[Origin]/Mouth');
    expect(formatPureGenusKey(idM1)).toBe('▲ Origin/Swap2[Origin]/Mouth');

    expect(formatScaleGenusKey(idM5)).toBe(
      'Scale3 ▲ Origin(Scale2)/Swap2[Origin]/Mouth(Scale1)'
    );
    expect(formatScaleGenusKey(idM1)).toBe(
      'Scale3 ▲ Origin(Scale2)/Swap2[Origin]/Mouth(Scale1)'
    );
  });

  it('produces identical pure_genus and scale_genus keys via nodeGroupKeyOf both with identity and with legacy SQLite string-only nodeTypeKey', () => {
    const setupM5WithId = {
      tf: '5m',
      tfTag: 'M5',
      conciseRole: 'Origin-BU',
      nodeTypeKey: 'M5 ▲ Origin(M15)/Swap2[Origin]/Mouth(H1)',
      identity: idM5,
      isBuy: true,
    } as unknown as SimulatedTradeSetup;

    const setupM1StringOnly = {
      tf: '1m',
      tfTag: 'M1',
      conciseRole: 'Origin-BU',
      nodeTypeKey: 'M1 ▲ Origin(M5)/Swap2[Origin]/Mouth(M15)',
      identity: undefined,
      isBuy: true,
    } as unknown as SimulatedTradeSetup;

    expect(nodeGroupKeyOf(setupM5WithId, 'pure_genus')).toBe('▲ Origin/Swap2[Origin]/Mouth');
    expect(nodeGroupKeyOf(setupM1StringOnly, 'pure_genus')).toBe('▲ Origin/Swap2[Origin]/Mouth');

    expect(nodeGroupKeyOf(setupM5WithId, 'scale_genus')).toBe(
      'Scale3 ▲ Origin(Scale2)/Swap2[Origin]/Mouth(Scale1)'
    );
    expect(nodeGroupKeyOf(setupM1StringOnly, 'scale_genus')).toBe(
      'Scale3 ▲ Origin(Scale2)/Swap2[Origin]/Mouth(Scale1)'
    );
  });
});

describe('P2-17: ZoneLock matching for pure_genus and scale_genus across chart boxes & trades', () => {
  const idM5: NodeIdentity = {
    tf: '5m',
    tfTag: 'M5',
    roles: ['Origin', 'Swap', 'Mouth'],
    lsRefTfTag: '',
    originRefTfTag: 'M15',
    dpRefTfTag: '',
    mouthParentTfTag: 'H1',
    mouthRxParentTfTag: '',
    rtpRefTfTag: '',
    engRefTfTag: '',
    engIsPure: false,
    swapSourceRole: 'Origin',
    swapGeneration: 2,
    isBullish: true,
  };

  const idM1: NodeIdentity = {
    tf: '1m',
    tfTag: 'M1',
    roles: ['Origin', 'Swap', 'Mouth'],
    lsRefTfTag: '',
    originRefTfTag: 'M5',
    dpRefTfTag: '',
    mouthParentTfTag: 'M15',
    mouthRxParentTfTag: '',
    rtpRefTfTag: '',
    engRefTfTag: '',
    engIsPure: false,
    swapSourceRole: 'Origin',
    swapGeneration: 2,
    isBullish: true,
  };

  const idOther: NodeIdentity = {
    tf: '5m',
    tfTag: 'M5',
    roles: ['Origin'],
    lsRefTfTag: '',
    originRefTfTag: 'H1',
    dpRefTfTag: '',
    mouthParentTfTag: '',
    mouthRxParentTfTag: '',
    rtpRefTfTag: '',
    engRefTfTag: '',
    engIsPure: false,
    swapSourceRole: '',
    swapGeneration: 0,
    isBullish: true,
  };

  it('matches both M5 and M1 fractal trades and boxes for a scale_genus ZoneLock key and rejects non-matching nodes', () => {
    const lock: ZoneLockSettings = {
      allowedTfs: ['M5', 'M1'],
      allowedHours: Array.from({ length: 24 }, (_, i) => i),
      side: 'ALL',
      selectedZoneKeys: ['Scale3 ▲ Origin(Scale2)/Swap2[Origin]/Mouth(Scale1)'],
      grouping: 'scale_genus',
      exitModel: 'scale_out_be',
      appliedAtMs: 1_000_000,
    };

    const mkTrade = (tfTag: string, key: string, identity: NodeIdentity) =>
      ({
        tf: tfTag === 'M1' ? '1m' : '5m',
        tfTag,
        conciseRole: 'Origin-BU',
        nodeTypeKey: key,
        identity,
        isBuy: true,
        entryTimeMs: 3_600_000 * 10,
      }) as unknown as SimulatedTradeSetup;

    const mkBox = (tfTag: string, key: string, identity: NodeIdentity) =>
      ({
        tf: tfTag === 'M1' ? '1m' : '5m',
        tfTag,
        conciseRoleTag: 'Origin-BU',
        nodeTypeKey: key,
        identity,
        isBullish: true,
      }) as unknown as FlagBoxItem;

    const m5Trade = mkTrade('M5', 'M5 ▲ Origin(M15)/Swap2[Origin]/Mouth(H1)', idM5);
    const m1Trade = mkTrade('M1', 'M1 ▲ Origin(M5)/Swap2[Origin]/Mouth(M15)', idM1);
    const otherTrade = mkTrade('M5', 'M5 ▲ Origin(H1)', idOther);

    expect(tradeAllowedByZoneLock(m5Trade, lock)).toBe(true);
    expect(tradeAllowedByZoneLock(m1Trade, lock)).toBe(true);
    expect(tradeAllowedByZoneLock(otherTrade, lock)).toBe(false);

    const m5Box = mkBox('M5', 'M5 ▲ Origin(M15)/Swap2[Origin]/Mouth(H1)', idM5);
    const m1Box = mkBox('M1', 'M1 ▲ Origin(M5)/Swap2[Origin]/Mouth(M15)', idM1);
    const otherBox = mkBox('M5', 'M5 ▲ Origin(H1)', idOther);

    expect(boxAllowedByZoneLock(m5Box, lock)).toBe(true);
    expect(boxAllowedByZoneLock(m1Box, lock)).toBe(true);
    expect(boxAllowedByZoneLock(otherBox, lock)).toBe(false);
  });
});
