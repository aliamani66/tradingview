import type { ResearchInput } from './research';
import { STOP_LOSS_MODES_ORDER, type SimulatedTradeSetup } from '../../types';

// Preserve sparse tracks and nulls. NaN in the shared numeric columns denotes an
// absent field, never an unknown return converted to zero. Nonfinite source
// numbers stay on the original sparse objects.
const fields = ['riskPrice', 'riskPips', 'slPrice', 'standardR', 'hitTP', 'exitTimeMs', 'exitPrice',
  'scaleOutAvgR', 'scaleOutHitTP', 'scaleOutExitTimeMs', 'beOnlyExitTimeMs', 'maeR', 'mfeR'] as const;
const stride = fields.length * STOP_LOSS_MODES_ORDER.length;
export function packResearch(input: ResearchInput) {
  const values = new Float64Array(input.rows.length * stride).fill(NaN);
  const rows = input.rows.map((row, i) => {
    if (row.entryTimeMs >= input.cutoffMs || row.entryTimeMs < input.originMs)
      throw new Error('ورود خارج از بازهٔ پژوهش');
    const slModes = { ...row.slModes };
    STOP_LOSS_MODES_ORDER.forEach((mode, j) => {
      const original = row.slModes?.[mode];
      if (!original) return;
      const track = { ...original };
      fields.forEach((field, k) => {
        const value = original[field];
        if (typeof value === 'number' && Number.isFinite(value)) {
          values[i * stride + j * fields.length + k] = value;
          delete (track as Partial<typeof track>)[field];
        }
      });
      slModes[mode] = track;
    });
    return { ...row, slModes };
  });
  return { input: { ...input, rows }, values };
}
export function unpackResearch(packet: { input: ResearchInput; values: Float64Array }): ResearchInput {
  const { input, values } = packet;
  if (values.length !== input.rows.length * stride) throw new Error('بستهٔ داده ناقص است.');
  const rows: SimulatedTradeSetup[] = input.rows.map((row, i) => {
    STOP_LOSS_MODES_ORDER.forEach((mode, j) => {
      const track = row.slModes?.[mode];
      if (!track) return;
      fields.forEach((field, k) => {
        const value = values[i * stride + j * fields.length + k];
        if (!Number.isNaN(value)) Object.assign(track, { [field]: value });
      });
    });
    return row;
  });
  return { ...input, rows };
}

// Give input and cancellation events a turn while preparing larger histories.
export async function packResearchAsync(input: ResearchInput, signal: AbortSignal, onBatch?: (fraction: number) => void) {
  const values = new Float64Array(input.rows.length * stride);
  const rows: SimulatedTradeSetup[] = [];
  const batchSize = 1024;
  for (let offset = 0; offset < input.rows.length; offset += batchSize) {
    if (signal.aborted) throw new Error('لغو شد');
    const part = packResearch({ ...input, rows: input.rows.slice(offset, offset + batchSize) });
    values.set(part.values, offset * stride);
    rows.push(...part.input.rows);
    onBatch?.(rows.length / input.rows.length);
    if (offset + batchSize < input.rows.length) await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  return { input: { ...input, rows }, values };
}
