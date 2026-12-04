import React from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';

/**
 * Computes the next stepped number safely without IEEE-754 float drift
 * (e.g. 0.04 + 0.01 = 0.05 instead of 0.05000000000000001).
 */
export function stepNumericInputValue(
  current: number | string,
  direction: 1 | -1,
  step = 1,
  min?: number,
  max?: number
): number {
  const raw = String(current).trim();
  const validStep = Number.isFinite(step) && step > 0 ? step : 1;
  if (raw === '') {
    if (min !== undefined && Number.isFinite(min)) return min;
    return direction > 0 ? validStep : 0;
  }
  const base = Number(raw);
  const start = Number.isFinite(base) ? base : min ?? 0;

  const stepStr = String(validStep);
  const decimals = stepStr.includes('.') ? stepStr.split('.')[1].length : 0;
  const factor = Math.pow(10, Math.min(6, decimals));

  let next = Math.round((start + direction * validStep) * factor) / factor;
  if (min !== undefined && Number.isFinite(min)) next = Math.max(min, next);
  if (max !== undefined && Number.isFinite(max)) next = Math.min(max, next);
  return next;
}

export interface FpNumberFieldProps {
  value: number | string;
  onChange: (nextVal: string) => void;
  onStep?: (nextVal: string) => void;
  onBlur?: () => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  min?: number;
  max?: number;
  step?: number | 'any';
  widthClass?: string;
  inputClassName?: string;
  ariaLabel?: string;
}

/**
 * Theme-aware numeric input with sleek custom stepper chevrons replacing ugly native OS spin arrows.
 */
export const FpNumberField: React.FC<FpNumberFieldProps> = ({
  value,
  onChange,
  onStep,
  onBlur,
  onKeyDown,
  min,
  max,
  step = 1,
  widthClass = 'w-20',
  inputClassName = '',
  ariaLabel,
}) => {
  const numericStep = step === 'any' ? 0.01 : step;

  const handleStep = (dir: 1 | -1) => {
    const next = stepNumericInputValue(value, dir, numericStep, min, max);
    const nextStr = String(next);
    onChange(nextStr);
    onStep?.(nextStr);
  };

  return (
    <div dir="ltr" className={`fp-stepper ${widthClass}`}>
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
        className={`fp-stepper-input fp-num ${inputClassName}`}
      />
      <div className="fp-stepper-arrows">
        <button
          type="button"
          tabIndex={-1}
          aria-label="افزایش"
          onClick={() => handleStep(1)}
          className="fp-stepper-btn"
        >
          <ChevronUp className="w-2.5 h-2.5" />
        </button>
        <button
          type="button"
          tabIndex={-1}
          aria-label="کاهش"
          onClick={() => handleStep(-1)}
          className="fp-stepper-btn"
        >
          <ChevronDown className="w-2.5 h-2.5" />
        </button>
      </div>
    </div>
  );
};
