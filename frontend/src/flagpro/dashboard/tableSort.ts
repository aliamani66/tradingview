import { useMemo, useState } from 'react';

export interface TableSortState {
  key: string;
  desc: boolean;
}

export function useTableSort<T>(
  rows: T[],
  getValue: (row: T, key: string) => string | number | null | undefined,
  defaultKey = '',
  defaultDesc = true
) {
  const [sort, setSort] = useState<TableSortState | null>(
    defaultKey ? { key: defaultKey, desc: defaultDesc } : null
  );

  const sortedRows = useMemo(() => {
    if (!sort || !sort.key) return rows;
    const { key, desc } = sort;
    return [...rows].sort((a, b) => {
      const av = getValue(a, key);
      const bv = getValue(b, key);
      if (av === bv) return 0;
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      if (typeof av === 'number' && typeof bv === 'number') {
        return desc ? bv - av : av - bv;
      }
      const cmp = String(av).localeCompare(String(bv));
      return desc ? -cmp : cmp;
    });
  }, [rows, sort, getValue]);

  const toggleSort = (key: string) => {
    setSort((prev) =>
      prev && prev.key === key ? { key, desc: !prev.desc } : { key, desc: true }
    );
  };

  const arrow = (key: string) =>
    sort && sort.key === key ? (sort.desc ? ' ↓' : ' ↑') : '';

  return { sortedRows, toggleSort, arrow, sort };
}

export function sortByKey<T>(
  rows: T[],
  sort: TableSortState | undefined,
  getValue: (row: T, key: string) => string | number | null | undefined
): T[] {
  if (!sort || !sort.key) return rows;
  const { key, desc } = sort;
  return [...rows].sort((a, b) => {
    const av = getValue(a, key);
    const bv = getValue(b, key);
    if (av === bv) return 0;
    if (av === null || av === undefined) return 1;
    if (bv === null || bv === undefined) return -1;
    if (typeof av === 'number' && typeof bv === 'number') {
      return desc ? bv - av : av - bv;
    }
    const cmp = String(av).localeCompare(String(bv));
    return desc ? -cmp : cmp;
  });
}
