import React, { useMemo } from "react";
import { PEAK_BUCKETS_PER_SEC } from "../lib/constants";

interface VuMeterProps {
  peaks: number[];
  bucketsPerSecond?: number;
  currentTimeSec: number;
  isPlaying: boolean;
  hasAudio: boolean;
  durationSec: number;
  darkMode: boolean;
}

const LED_SEGMENTS = 28;

export const VuMeter: React.FC<VuMeterProps> = ({
  peaks,
  bucketsPerSecond = PEAK_BUCKETS_PER_SEC,
  currentTimeSec,
  isPlaying,
  hasAudio,
  darkMode,
}) => {
  // Compute real live amplitude & track peak dB from actual PCM peak buckets
  const { instantLevel, peakDbLabel, activeSegments } = useMemo(() => {
    const totalBuckets = Math.floor(peaks.length / 2);
    if (!hasAudio || totalBuckets === 0) {
      return { instantLevel: 0, peakDbLabel: "— dB", activeSegments: 0 };
    }

    // Track overall peak
    let maxTrackAmp = 0;
    for (let i = 0; i < peaks.length; i += 2) {
      const a = Math.max(Math.abs(peaks[i]), Math.abs(peaks[i + 1]));
      if (a > maxTrackAmp) maxTrackAmp = a;
    }
    const trackPeakDb =
      maxTrackAmp > 0.0005 ? Math.min(0, 20 * Math.log10(maxTrackAmp)).toFixed(1) : "-∞";

    if (!isPlaying) {
      return {
        instantLevel: 0,
        peakDbLabel: `${trackPeakDb} dB`,
        activeSegments: 0,
      };
    }

    // Average amplitude across ~120ms window around playhead for authentic analog needle ballistics
    const centerBucket = Math.floor(currentTimeSec * bucketsPerSecond);
    const startB = Math.max(0, centerBucket - 2);
    const endB = Math.min(totalBuckets - 1, centerBucket + 1);
    let sum = 0;
    let count = 0;
    let localPeak = 0;
    for (let b = startB; b <= endB; b++) {
      const lo = Math.abs(peaks[b * 2]);
      const hi = Math.abs(peaks[b * 2 + 1]);
      const amp = Math.max(lo, hi);
      sum += amp;
      count++;
      if (amp > localPeak) localPeak = amp;
    }
    const avg = count > 0 ? sum / count : 0;
    // Map perceptual speech loudness to 0..1 VU range
    const vu = Math.min(1, Math.pow(avg * 1.65, 0.72));
    const segs = Math.min(LED_SEGMENTS, Math.round(Math.pow(localPeak * 1.35, 0.65) * LED_SEGMENTS));

    return {
      instantLevel: vu,
      peakDbLabel: `${trackPeakDb} dB`,
      activeSegments: segs,
    };
  }, [peaks, bucketsPerSecond, currentTimeSec, isPlaying, hasAudio]);

  // Needle rotates from -46 deg (far left, -20 VU) to +42 deg (far right, +3 VU)
  const needleAngle = -46 + instantLevel * 88;
  const ink = darkMode ? "#f5d78c" : "#2e2412";
  const redArc = "#b92b1d";

  return (
    <div className="flex flex-col justify-between gap-2.5 h-full min-w-[200px]">
      {/* Classic Analog Needle VU Meter */}
      <div className="amber-screen rounded-xl relative overflow-hidden h-[116px] flex items-center justify-center">
        <svg viewBox="0 0 220 120" className="w-full h-full">
          {/* Arc Scale */}
          <path
            d="M 38 78 A 88 88 0 0 1 149 48"
            fill="none"
            stroke={ink}
            strokeWidth="1.5"
            strokeOpacity="0.85"
          />
          {/* Red overload zone (0 to +3) */}
          <path
            d="M 149 48 A 88 88 0 0 1 182 74"
            fill="none"
            stroke={redArc}
            strokeWidth="3.5"
          />

          {/* Scale ticks & labels */}
          {[
            { label: "-20", deg: -44 },
            { label: "-10", deg: -26 },
            { label: "-7", deg: -15 },
            { label: "-5", deg: -5 },
            { label: "-3", deg: 6 },
            { label: "0", deg: 21 },
            { label: "+3", deg: 36, red: true },
          ].map((tick) => {
            const rad = ((tick.deg - 90) * Math.PI) / 180;
            const cx = 110;
            const cy = 116;
            const r1 = 68;
            const r2 = 76;
            const rt = 86;
            return (
              <g key={tick.label}>
                <line
                  x1={cx + Math.cos(rad) * r1}
                  y1={cy + Math.sin(rad) * r1}
                  x2={cx + Math.cos(rad) * r2}
                  y2={cy + Math.sin(rad) * r2}
                  stroke={tick.red ? redArc : ink}
                  strokeWidth={tick.label === "0" ? 1.8 : 1.2}
                />
                <text
                  x={cx + Math.cos(rad) * rt}
                  y={cy + Math.sin(rad) * rt + 3}
                  textAnchor="middle"
                  fontSize="8.5"
                  fontFamily="IBM Plex Mono, monospace"
                  fontWeight="600"
                  fill={tick.red ? redArc : ink}
                >
                  {tick.label}
                </text>
              </g>
            );
          })}

          <text
            x="110"
            y="74"
            textAnchor="middle"
            fontSize="11"
            fontFamily="Plus Jakarta Sans, sans-serif"
            fontWeight="700"
            letterSpacing="2"
            fill={ink}
            opacity="0.8"
          >
            VU
          </text>

          {/* Moving Needle */}
          <g
            transform={`rotate(${needleAngle} 110 108)`}
            style={{ transition: isPlaying ? "transform 75ms ease-out" : "transform 280ms cubic-bezier(0.16, 1, 0.3, 1)" }}
          >
            <line
              x1="110"
              y1="108"
              x2="110"
              y2="34"
              stroke={darkMode ? "#ffd97d" : "#1c1509"}
              strokeWidth="1.9"
              strokeLinecap="round"
            />
          </g>

          {/* Needle Pivot Cap */}
          <circle cx="110" cy="108" r="6.5" fill={darkMode ? "#171106" : "#1e170a"} />
          <circle cx="108.5" cy="106.5" r="2" fill={darkMode ? "#7d5b1b" : "#5e4c2a"} />
        </svg>
      </div>

      {/* Dual L / R Segmented Bargraph Peak Meter */}
      <div className="amber-screen rounded-lg px-2.5 py-2 flex flex-col gap-1">
        {["L", "R"].map((ch, rowIdx) => (
          <div key={ch} className="flex items-center gap-1.5">
            <span className="font-mono-tabular text-[9px] font-semibold text-[#5a3d0a] dark:text-[#f5c96e] w-2.5">
              {ch}
            </span>
            <div className="flex-1 flex items-center gap-[2px]">
              {Array.from({ length: LED_SEGMENTS }).map((_, i) => {
                // Slight natural stereo offset for visual realism while playing
                const segActive =
                  isPlaying && i < Math.max(0, activeSegments - (rowIdx === 1 && i > 10 ? 1 : 0));
                const isRedZone = i >= LED_SEGMENTS - 4;
                const isAmberZone = i >= LED_SEGMENTS - 10 && !isRedZone;
                let bg = darkMode ? "rgba(245, 198, 92, 0.14)" : "rgba(92, 60, 12, 0.18)";
                if (segActive) {
                  if (isRedZone) bg = "#c92a2a";
                  else if (isAmberZone) bg = "#d96b08";
                  else bg = darkMode ? "#f5be4f" : "#5c400e";
                }
                return (
                  <span
                    key={i}
                    className="h-2.5 flex-1 rounded-[1px] transition-colors duration-75"
                    style={{ backgroundColor: bg }}
                  />
                );
              })}
            </div>
          </div>
        ))}
        <div className="flex items-center justify-between pl-4 pr-0.5 text-[8.5px] font-mono-tabular text-[#61420c] dark:text-[#d9b262] leading-none pt-0.5">
          <span>-48</span>
          <span>-36</span>
          <span>-24</span>
          <span>-18</span>
          <span>-12</span>
          <span>-6</span>
          <span>0</span>
        </div>
      </div>

      {/* Live Output Peak Readout */}
      <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[#595246] dark:text-[#b2aa9c] px-0.5">
        <span>Peak {peakDbLabel}</span>
        <span>24 kHz · Mono</span>
      </div>
    </div>
  );
};
