import { SimulatedTradeSetup } from '../types';
import { classifyOutcome, type EvaluatedMoneyTrade } from './analyticsEngine';
import { isTradeStillOpen } from './nodeTypeTable';

type MaybeBacktestFields = {
  isOpen?: boolean;
  dpBreakDir?: 'up' | 'down' | null;
  mouthBreakDir?: 'up' | 'down' | null;
  mouthParentTfTag?: string;
};

export type MouthDpGroup =
  | 'mouth'
  | 'not_mouth'
  | 'mouth_with_break'
  | 'mouth_against_break'
  | 'dp'
  | 'not_dp';

export interface MouthDpRow {
  group: MouthDpGroup;
  parentTfTag: string;
  total: number;
  open: number;
  winRate: number | null;
  profitFactor: number | null;
  netMoney: number;
}

interface BucketAcc {
  total: number;
  open: number;
  wins: number;
  losses: number;
  gp: number;
  gl: number;
  netMoney: number;
}

const GROUP_ORDER: MouthDpGroup[] = [
  'mouth',
  'not_mouth',
  'mouth_with_break',
  'mouth_against_break',
  'dp',
  'not_dp',
];

const PARENT_SPLIT_GROUPS = new Set<MouthDpGroup>([
  'mouth',
  'mouth_with_break',
  'mouth_against_break',
  'dp',
]);

const TF_TAG_RANK: Record<string, number> = {
  W1: 1,
  '1W': 1,
  D1: 2,
  '1D': 2,
  H4: 3,
  '4h': 3,
  H1: 4,
  '1h': 4,
  M30: 5,
  '30m': 5,
  M15: 6,
  '15m': 6,
  M5: 7,
  '5m': 7,
  M1: 8,
  '1m': 8,
};

function createAcc(): BucketAcc {
  return {
    total: 0,
    open: 0,
    wins: 0,
    losses: 0,
    gp: 0,
    gl: 0,
    netMoney: 0,
  };
}

function addTrade(acc: BucketAcc, t: EvaluatedMoneyTrade, isOpen: boolean): void {
  if (isOpen) {
    acc.open += 1;
    return;
  }
  acc.total += 1;
  const outcome = classifyOutcome(t.netMoney, t.effectiveR);
  if (outcome === 'win') acc.wins += 1;
  else if (outcome === 'loss') acc.losses += 1;

  if (t.netMoney >= 0) acc.gp += t.netMoney;
  else acc.gl += Math.abs(t.netMoney);

  acc.netMoney += t.netMoney;
}

function toRow(group: MouthDpGroup, parentTfTag: string, acc: BucketAcc): MouthDpRow {
  const decided = acc.wins + acc.losses;
  return {
    group,
    parentTfTag,
    total: acc.total,
    open: acc.open,
    winRate: decided === 0 ? null : Number(((acc.wins / decided) * 100).toFixed(1)),
    profitFactor:
      acc.total === 0
        ? null
        : acc.gl > 0
        ? Number((acc.gp / acc.gl).toFixed(2))
        : acc.gp > 0
        ? 99.9
        : 0,
    netMoney: Number(acc.netMoney.toFixed(2)),
  };
}

function compareParentTags(a: string, b: string): number {
  const ra = TF_TAG_RANK[a] ?? 99;
  const rb = TF_TAG_RANK[b] ?? 99;
  return ra !== rb ? ra - rb : a.localeCompare(b);
}

export function buildMouthDpTable(trades: EvaluatedMoneyTrade[]): MouthDpRow[] {
  const totals = new Map<MouthDpGroup, BucketAcc>();
  const byParent = new Map<MouthDpGroup, Map<string, BucketAcc>>();

  for (const g of GROUP_ORDER) {
    totals.set(g, createAcc());
    if (PARENT_SPLIT_GROUPS.has(g)) {
      byParent.set(g, new Map<string, BucketAcc>());
    }
  }

  const recordInGroup = (
    group: MouthDpGroup,
    parentTag: string,
    t: EvaluatedMoneyTrade,
    isOpen: boolean
  ) => {
    addTrade(totals.get(group)!, t, isOpen);
    if (parentTag && PARENT_SPLIT_GROUPS.has(group)) {
      const pMap = byParent.get(group)!;
      let pAcc = pMap.get(parentTag);
      if (!pAcc) {
        pAcc = createAcc();
        pMap.set(parentTag, pAcc);
      }
      addTrade(pAcc, t, isOpen);
    }
  };

  for (let i = 0; i < trades.length; i++) {
    const t = trades[i];
    const setup = t.setup as SimulatedTradeSetup & MaybeBacktestFields;
    const isOpen = isTradeStillOpen(t);
    const roles = setup.identity?.roles;

    const isMouth = Boolean(roles && roles.includes('Mouth'));
    if (isMouth) {
      const mouthParentTag =
        setup.mouthParentTfTag || setup.identity?.mouthParentTfTag || '';
      const mouthBreakDir =
        setup.mouthBreakDir ?? setup.passport?.mouthLinks?.[0]?.breakDir ?? null;

      recordInGroup('mouth', mouthParentTag, t, isOpen);
      // Unknown break direction: only the total mouth row, no with/against split.
      if (mouthBreakDir === 'up' || mouthBreakDir === 'down') {
        const withBreak = (mouthBreakDir === 'up') === setup.isBuy;
        recordInGroup(
          withBreak ? 'mouth_with_break' : 'mouth_against_break',
          mouthParentTag,
          t,
          isOpen
        );
      }
    } else {
      recordInGroup('not_mouth', '', t, isOpen);
    }

    const isDp = Boolean(roles && roles.includes('DP'));
    if (isDp) {
      const dpParentTag = setup.identity?.dpRefTfTag || '';
      recordInGroup('dp', dpParentTag, t, isOpen);
    } else {
      recordInGroup('not_dp', '', t, isOpen);
    }
  }

  const rows: MouthDpRow[] = [];
  for (const group of GROUP_ORDER) {
    rows.push(toRow(group, '', totals.get(group)!));
    const pMap = byParent.get(group);
    if (pMap && pMap.size > 0) {
      const sortedParents = [...pMap.keys()].sort(compareParentTags);
      for (const pTag of sortedParents) {
        rows.push(toRow(group, pTag, pMap.get(pTag)!));
      }
    }
  }

  return rows;
}
