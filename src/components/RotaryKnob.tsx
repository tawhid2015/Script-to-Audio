import React, { useRef, useState } from "react";

interface RotaryKnobProps {
  label: string;
  valueText: string;
  min: number;
  max: number;
  step: number;
  value: number;
  enabled?: boolean;
  onChange: (next: number) => void;
  size?: number;
}

const START_ANGLE = -135;
const END_ANGLE = 135;

export const RotaryKnob: React.FC<RotaryKnobProps> = ({
  label,
  valueText,
  min,
  max,
  step,
  value,
  enabled = true,
  onChange,
  size = 64,
}) => {
  const dragStartRef = useRef<{ y: number; startValue: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const ratio = Math.max(0, Math.min(1, (value - min) / (max - min || 1)));
  const angle = START_ANGLE + ratio * (END_ANGLE - START_ANGLE);

  const clampAndStep = (raw: number) => {
    const clamped = Math.max(min, Math.min(max, raw));
    const stepped = Math.round(clamped / step) * step;
    return Number(stepped.toFixed(4));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!enabled) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartRef.current = { y: e.clientY, startValue: value };
    setDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!enabled || !dragStartRef.current) return;
    const dy = dragStartRef.current.y - e.clientY;
    const delta = (dy / 110) * (max - min);
    onChange(clampAndStep(dragStartRef.current.startValue + delta));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    dragStartRef.current = null;
    setDragging(false);
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!enabled) return;
    e.preventDefault();
    const dir = e.deltaY < 0 ? 1 : -1;
    onChange(clampAndStep(value + dir * step));
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!enabled) return;
    if (e.key === "ArrowUp" || e.key === "ArrowRight") {
      e.preventDefault();
      onChange(clampAndStep(value + step));
    } else if (e.key === "ArrowDown" || e.key === "ArrowLeft") {
      e.preventDefault();
      onChange(clampAndStep(value - step));
    }
  };

  // Generate 19 radial dial tick marks matching the vintage hardware screenshot
  const tickCount = 19;
  const ticks = [];
  const center = size / 2 + 12;
  const outerR = size / 2 + 10;
  const innerR = size / 2 + 4;
  const activeTickLimit = Math.round(ratio * (tickCount - 1));

  for (let i = 0; i < tickCount; i++) {
    const tRatio = i / (tickCount - 1);
    const deg = START_ANGLE + tRatio * (END_ANGLE - START_ANGLE) - 90;
    const rad = (deg * Math.PI) / 180;
    const x1 = center + Math.cos(rad) * innerR;
    const y1 = center + Math.sin(rad) * innerR;
    const x2 = center + Math.cos(rad) * outerR;
    const y2 = center + Math.sin(rad) * outerR;
    const isLit = enabled && i <= activeTickLimit;
    ticks.push(
      <line
        key={i}
        x1={x1}
        y1={y1}
        x2={x2}
        y2={y2}
        stroke={isLit ? "#F08214" : "currentColor"}
        strokeOpacity={isLit ? 0.95 : 0.22}
        strokeWidth={i % 6 === 0 ? 2 : 1.5}
        strokeLinecap="round"
      />
    );
  }

  const svgSize = size + 24;

  return (
    <div className="flex items-center gap-3 select-none">
      <div className="min-w-[82px]">
        <div className="text-[11px] font-semibold tracking-[0.09em] text-[#454038] dark:text-[#dcd6c9]">
          {label}
        </div>
        <div
          className={`text-[13px] font-semibold font-mono-tabular mt-0.5 ${
            enabled
              ? "text-[#c96200] dark:text-[#f7a842]"
              : "text-[#9c9589] dark:text-[#666055]"
          }`}
        >
          {enabled ? valueText : "off"}
        </div>
      </div>

      <div
        role="slider"
        tabIndex={enabled ? 0 : -1}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={valueText}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onWheel={handleWheel}
        onKeyDown={handleKeyDown}
        title={enabled ? `Drag up/down or scroll to adjust ${label}` : `${label} disabled`}
        className={`relative flex items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-[#f08214] rounded-full ${
          enabled ? (dragging ? "cursor-grabbing" : "cursor-ns-resize") : "cursor-not-allowed opacity-75"
        }`}
        style={{ width: svgSize, height: svgSize }}
      >
        <svg
          width={svgSize}
          height={svgSize}
          className="absolute inset-0 text-[#5c5548] dark:text-[#9c9486] pointer-events-none"
        >
          {ticks}
        </svg>

        <div
          className={`rounded-full relative flex items-center justify-center ${
            enabled ? "hw-knob-body" : "hw-knob-disabled"
          }`}
          style={{
            width: size,
            height: size,
            transform: `rotate(${angle}deg)`,
          }}
        >
          {/* Indicator notch */}
          <span
            className={`absolute top-2 w-[3px] h-3.5 rounded-full ${
              enabled ? "bg-[#f08214] shadow-[0_0_4px_rgba(240,130,20,0.6)]" : "bg-[#9e978a] dark:bg-[#4e4940]"
            }`}
          />
        </div>
      </div>
    </div>
  );
};
