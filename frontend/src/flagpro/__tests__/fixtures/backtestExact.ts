// Compare plain engine records before transport or after reading a ledger page.
// Never sort arrays or stringify inputs: both can mask differences.
const missing = Symbol('missing');
function show(v: unknown): string {
  if (v === missing) return '<missing>';
  if (Object.is(v, -0)) return '-0';
  if (v !== null && typeof v === 'object') return Array.isArray(v) ? '[array]' : '{record}';
  return typeof v === 'string' ? JSON.stringify(v) : String(v);
}

export function assertExactRows(
  expected: readonly unknown[], actual: readonly unknown[], stage: string, chunk: number,
): void {
  if (!Array.isArray(expected) || !Array.isArray(actual)) throw Error(stage + ': expected arrays');
  let row = 0;
  const fail = (path: string, a: unknown, b: unknown): never => {
    const keyOf = (v: any) => v?.nodeKey ?? v?.key ?? (typeof v === 'string' ? v : undefined);
    const key = keyOf(expected[row]) ?? keyOf(actual[row]) ?? '-';
    throw Error(`${stage} chunk=${chunk} row=${row} node=${key} path=${path} expected=${show(a)} actual=${show(b)}`);
  };
  const get = (o: any, k: string | number) =>
    Object.prototype.hasOwnProperty.call(o, k) ? o[k] : missing;
  const compare = (a: any, b: any, path: string): void => {
    if (Object.is(a, b)) return;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b))
      fail(path, a, b);
    if (Array.isArray(a) && a.length !== b.length) fail(path + '.length', a.length, b.length);
    for (const k of Object.keys(a)) compare(a[k], get(b, k), path + '.' + k);
    for (const k of Object.keys(b)) if (get(a, k) === missing) fail(path + '.' + k, missing, b[k]);
  };
  for (; row < Math.max(expected.length, actual.length); row++) {
    if (row >= expected.length || row >= actual.length) fail('length', expected.length, actual.length);
    compare(get(expected, row), get(actual, row), '[' + row + ']');
  }
}
