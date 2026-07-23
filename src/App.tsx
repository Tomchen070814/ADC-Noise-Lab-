"use client";

import {
  ChangeEvent,
  DragEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
  WheelEvent as ReactWheelEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { API_CONTRACT_VERSION } from "./lib/api-adapter";
import {
  dataSetFromText,
  valuesForColumn,
  type DataSet,
} from "./lib/csv-parser";

type UnitKey = "V" | "mV" | "µV" | "nV";
type TabKey = "time" | "histogram" | "spectrum";
type SpectrumMode = "dbfs" | "asd";
type WindowKey = "hann" | "hamming" | "blackman-harris" | "rectangular";

type Stats = {
  mean: number;
  std: number;
  rms: number;
  peakToPeak: number;
  min: number;
  max: number;
  median: number;
  outliers: number;
};

type SpectrumPoint = {
  frequency: number;
  amplitude: number;
  dbfs: number;
  asd: number;
  psd: number;
};

type SpectrumResult = {
  points: SpectrumPoint[];
  segmentSize: number;
  segments: number;
  resolution: number;
  enbw: number;
};

type PeakPoint = SpectrumPoint & {
  rank: number;
};

type Marker = {
  id: number;
  frequency: number;
};

type ZoomRange = {
  start: number;
  end: number;
};

type HoverPosition = {
  xRatio: number;
};

const UNIT_TO_VOLTS: Record<UnitKey, number> = {
  V: 1,
  mV: 1e-3,
  "µV": 1e-6,
  nV: 1e-9,
};

const WINDOW_LABELS: Record<WindowKey, string> = {
  hann: "Hann",
  hamming: "Hamming",
  "blackman-harris": "Blackman–Harris",
  rectangular: "Rectangular",
};

const SEGMENT_OPTIONS = [256, 512, 1024, 2048, 4096, 8192];
const DEFAULT_RATE = 500;
const DEFAULT_RANGE = 10;
const DEFAULT_SEGMENT = 2048;
const MAX_FFT_SIZE = 8192;

function seededNoise(count: number, variant = 0) {
  let state = variant ? 0x2f6e2b1d : 0x6d2b79f5;
  const random = () => {
    state = Math.imul(state ^ (state >>> 15), state | 1);
    state ^= state + Math.imul(state ^ (state >>> 7), state | 61);
    return ((state ^ (state >>> 14)) >>> 0) / 4294967296;
  };

  const values: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const u1 = Math.max(random(), 1e-12);
    const u2 = random();
    const gaussian =
      Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    const t = index / DEFAULT_RATE;
    const hum50 =
      (variant ? 0.028 : 0.015) * Math.sin(2 * Math.PI * 50 * t);
    const hum60 =
      (variant ? 0.003 : 0.007) *
      Math.sin(2 * Math.PI * 60 * t + 0.8);
    const slowDrift =
      (variant ? 0.02 : 0.012) * Math.sin(2 * Math.PI * 0.18 * t);
    const whiteNoise = gaussian * (variant ? 0.152 : 0.126);
    values.push((variant ? 0.014 : 0.003) + whiteNoise + hum50 + hum60 + slowDrift);
  }
  return values;
}

function createDemoData(variant = 0): DataSet {
  const values = seededNoise(10000, variant);
  return {
    name: variant
      ? "comparison-demo.csv"
      : "internal-short-demo.csv",
    values,
    headers: ["sample", "voltage_mV"],
    rows: values.map((value, index) => [String(index), value.toFixed(8)]),
    signalColumn: 1,
    droppedRows: 0,
  };
}

function calculateStats(values: number[]): Stats {
  if (!values.length) {
    return {
      mean: 0,
      std: 0,
      rms: 0,
      peakToPeak: 0,
      min: 0,
      max: 0,
      median: 0,
      outliers: 0,
    };
  }

  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance =
    values.length > 1
      ? values.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
        (values.length - 1)
      : 0;
  const rms = Math.sqrt(
    values.reduce((sum, value) => sum + value ** 2, 0) / values.length,
  );
  const sorted = [...values].sort((a, b) => a - b);
  const midpoint = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2
      ? sorted[midpoint]
      : (sorted[midpoint - 1] + sorted[midpoint]) / 2;
  const std = Math.sqrt(variance);
  const outliers = std
    ? values.filter((value) => Math.abs(value - mean) > 4 * std).length
    : 0;

  return {
    mean,
    std,
    rms,
    peakToPeak: sorted[sorted.length - 1] - sorted[0],
    min: sorted[0],
    max: sorted[sorted.length - 1],
    median,
    outliers,
  };
}

function largestPowerOfTwo(value: number) {
  return 2 ** Math.floor(Math.log2(Math.max(2, value)));
}

function fftInPlace(real: number[], imaginary: number[]) {
  const size = real.length;
  for (let index = 1, reversed = 0; index < size; index += 1) {
    let bit = size >> 1;
    while (reversed & bit) {
      reversed ^= bit;
      bit >>= 1;
    }
    reversed ^= bit;
    if (index < reversed) {
      [real[index], real[reversed]] = [real[reversed], real[index]];
      [imaginary[index], imaginary[reversed]] = [
        imaginary[reversed],
        imaginary[index],
      ];
    }
  }

  for (let length = 2; length <= size; length <<= 1) {
    const angle = (-2 * Math.PI) / length;
    const wLengthReal = Math.cos(angle);
    const wLengthImaginary = Math.sin(angle);
    for (let start = 0; start < size; start += length) {
      let wReal = 1;
      let wImaginary = 0;
      for (let offset = 0; offset < length / 2; offset += 1) {
        const even = start + offset;
        const odd = even + length / 2;
        const oddReal =
          real[odd] * wReal - imaginary[odd] * wImaginary;
        const oddImaginary =
          real[odd] * wImaginary + imaginary[odd] * wReal;
        real[odd] = real[even] - oddReal;
        imaginary[odd] = imaginary[even] - oddImaginary;
        real[even] += oddReal;
        imaginary[even] += oddImaginary;
        const nextWReal =
          wReal * wLengthReal - wImaginary * wLengthImaginary;
        wImaginary =
          wReal * wLengthImaginary + wImaginary * wLengthReal;
        wReal = nextWReal;
      }
    }
  }
}

function makeWindow(kind: WindowKey, size: number) {
  return Array.from({ length: size }, (_, index) => {
    const phase = size > 1 ? (2 * Math.PI * index) / (size - 1) : 0;
    if (kind === "hamming") return 0.54 - 0.46 * Math.cos(phase);
    if (kind === "blackman-harris") {
      return (
        0.35875 -
        0.48829 * Math.cos(phase) +
        0.14128 * Math.cos(2 * phase) -
        0.01168 * Math.cos(3 * phase)
      );
    }
    if (kind === "rectangular") return 1;
    return 0.5 - 0.5 * Math.cos(phase);
  });
}

function resolveSegmentSize(valuesLength: number, requested: number) {
  return Math.max(
    8,
    Math.min(
      MAX_FFT_SIZE,
      requested,
      largestPowerOfTwo(Math.max(8, valuesLength)),
    ),
  );
}

function createWelchSpectrum(
  values: number[],
  sampleRate: number,
  inputUnit: UnitKey,
  spectralUnit: UnitKey,
  fullScale: number,
  windowKind: WindowKey,
  requestedSegmentSize: number,
): SpectrumResult {
  if (values.length < 8 || sampleRate <= 0) {
    return {
      points: [],
      segmentSize: 0,
      segments: 0,
      resolution: 0,
      enbw: 0,
    };
  }

  const segmentSize = resolveSegmentSize(values.length, requestedSegmentSize);
  const hop = Math.max(1, Math.floor(segmentSize / 2));
  const starts: number[] = [];
  for (
    let start = 0;
    start + segmentSize <= values.length;
    start += hop
  ) {
    starts.push(start);
  }
  if (!starts.length) starts.push(0);

  const windowValues = makeWindow(windowKind, segmentSize);
  const windowPower = windowValues.reduce(
    (sum, windowValue) => sum + windowValue ** 2,
    0,
  );
  const windowSum = windowValues.reduce(
    (sum, windowValue) => sum + windowValue,
    0,
  );
  const conversion = UNIT_TO_VOLTS[inputUnit] / UNIT_TO_VOLTS[spectralUnit];
  const fullScaleInSpectralUnit = fullScale / UNIT_TO_VOLTS[spectralUnit];
  const accumulatedPsd = new Array(segmentSize / 2 + 1).fill(0);

  starts.forEach((start) => {
    const segment = values
      .slice(start, start + segmentSize)
      .map((value) => value * conversion);
    const mean =
      segment.reduce((sum, value) => sum + value, 0) / segment.length;
    const real = segment.map(
      (value, index) => (value - mean) * windowValues[index],
    );
    const imaginary = new Array(segmentSize).fill(0);
    fftInPlace(real, imaginary);

    for (let bin = 0; bin <= segmentSize / 2; bin += 1) {
      const edge = bin === 0 || bin === segmentSize / 2;
      const oneSidedFactor = edge ? 1 : 2;
      accumulatedPsd[bin] +=
        (oneSidedFactor *
          (real[bin] ** 2 + imaginary[bin] ** 2)) /
        (sampleRate * windowPower);
    }
  });

  const resolution = sampleRate / segmentSize;
  const enbw = (sampleRate * windowPower) / windowSum ** 2;
  const points = accumulatedPsd.map((totalPsd, index) => {
    const psd = totalPsd / starts.length;
    const asd = Math.sqrt(Math.max(psd, 0));
    const amplitude = Math.sqrt(Math.max(2 * psd * enbw, 0));
    return {
      frequency: index * resolution,
      amplitude,
      dbfs:
        20 *
        Math.log10(
          Math.max(amplitude / Math.max(fullScaleInSpectralUnit, 1e-30), 1e-15),
        ),
      asd,
      psd,
    };
  });

  return {
    points,
    segmentSize,
    segments: starts.length,
    resolution,
    enbw,
  };
}

function spectrumMetric(point: SpectrumPoint, mode: SpectrumMode) {
  if (mode === "asd") return point.asd;
  return point.dbfs;
}

function detectPeaks(
  result: SpectrumResult,
  mode: SpectrumMode,
  limit = 5,
) {
  const candidates: SpectrumPoint[] = [];
  for (let index = 2; index < result.points.length - 1; index += 1) {
    const point = result.points[index];
    const value = spectrumMetric(point, mode);
    if (
      point.frequency >= Math.max(0.5, result.resolution * 2) &&
      value > spectrumMetric(result.points[index - 1], mode) &&
      value >= spectrumMetric(result.points[index + 1], mode)
    ) {
      candidates.push(point);
    }
  }

  const selected: SpectrumPoint[] = [];
  candidates
    .sort((a, b) => spectrumMetric(b, mode) - spectrumMetric(a, mode))
    .forEach((candidate) => {
      if (
        selected.length < limit &&
        selected.every(
          (point) =>
            Math.abs(point.frequency - candidate.frequency) >=
            result.resolution * 4,
        )
      ) {
        selected.push(candidate);
      }
    });

  return selected.map((point, index) => ({
    ...point,
    rank: index + 1,
  })) as PeakPoint[];
}

function findMainsPeak(result: SpectrumResult) {
  if (
    !result.points.length ||
    result.resolution > 2 ||
    result.points[result.points.length - 1].frequency < 50
  ) {
    return null;
  }
  const tolerance = Math.max(result.resolution * 1.5, 0.5);
  const around = (frequency: number) =>
    frequency <= result.points[result.points.length - 1].frequency
      ? result.points
          .filter(
            (point) => Math.abs(point.frequency - frequency) <= tolerance,
          )
          .sort((a, b) => b.asd - a.asd)[0]
      : undefined;
  const peak50 = around(50);
  const peak60 = around(60);
  if (!peak50 && !peak60) return null;
  return !peak60 || (peak50?.asd ?? 0) > peak60.asd
    ? { target: 50, point: peak50 }
    : { target: 60, point: peak60 };
}

function nearestSpectrumPoint(
  result: SpectrumResult | undefined,
  frequency: number,
) {
  if (!result?.points.length || !result.resolution) return undefined;
  const index = Math.min(
    result.points.length - 1,
    Math.max(0, Math.round(frequency / result.resolution)),
  );
  return result.points[index];
}

function formatValue(value: number, digits = 4) {
  if (!Number.isFinite(value)) return "—";
  const absolute = Math.abs(value);
  if (absolute !== 0 && (absolute >= 1e5 || absolute < 1e-3)) {
    return value.toExponential(3);
  }
  return value.toLocaleString("en-US", {
    minimumFractionDigits: Math.min(digits, absolute >= 100 ? 1 : digits),
    maximumFractionDigits: digits,
  });
}

function formatSpectrumValue(
  point: SpectrumPoint,
  mode: SpectrumMode,
  unit: UnitKey,
) {
  if (mode === "asd") return `${formatValue(point.asd, 3)} ${unit}/√Hz`;
  return `${point.dbfs.toFixed(1)} dBFS`;
}

function downloadText(filename: string, text: string) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 250);
}

function drawCanvas(
  canvas: HTMLCanvasElement,
  draw: (
    context: CanvasRenderingContext2D,
    width: number,
    height: number,
  ) => void,
) {
  const rectangle = canvas.getBoundingClientRect();
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.max(1, Math.floor(rectangle.width * ratio));
  canvas.height = Math.max(1, Math.floor(rectangle.height * ratio));
  const context = canvas.getContext("2d");
  if (!context) return;
  context.scale(ratio, ratio);
  context.clearRect(0, 0, rectangle.width, rectangle.height);
  draw(context, rectangle.width, rectangle.height);
}

function plotFrame(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  xLabel: string,
  yLabel: string,
) {
  const margin = { left: 72, right: 20, top: 22, bottom: 40 };
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;
  context.strokeStyle = "rgba(132,153,154,.16)";
  context.lineWidth = 1;
  context.setLineDash([3, 5]);
  for (let index = 0; index <= 5; index += 1) {
    const y = margin.top + (plotHeight * index) / 5;
    context.beginPath();
    context.moveTo(margin.left, y);
    context.lineTo(width - margin.right, y);
    context.stroke();
  }
  for (let index = 0; index <= 8; index += 1) {
    const x = margin.left + (plotWidth * index) / 8;
    context.beginPath();
    context.moveTo(x, margin.top);
    context.lineTo(x, height - margin.bottom);
    context.stroke();
  }
  context.setLineDash([]);
  context.fillStyle = "#84999A";
  context.font = "12px Inter, sans-serif";
  context.fillText(yLabel, 12, 16);
  const xWidth = context.measureText(xLabel).width;
  context.fillText(xLabel, width - margin.right - xWidth, height - 10);
  return { ...margin, plotWidth, plotHeight };
}

function drawTrace(
  context: CanvasRenderingContext2D,
  points: SpectrumPoint[],
  frequencyStart: number,
  frequencyEnd: number,
  frame: ReturnType<typeof plotFrame>,
  toY: (point: SpectrumPoint) => number,
  color: string,
  fillColor?: string,
) {
  if (!points.length) return;
  context.beginPath();
  points.forEach((point, index) => {
    const x =
      frame.left +
      ((point.frequency - frequencyStart) /
        Math.max(frequencyEnd - frequencyStart, 1e-30)) *
        frame.plotWidth;
    const y = toY(point);
    if (index === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  });
  if (fillColor) {
    context.lineTo(
      frame.left + frame.plotWidth,
      frame.top + frame.plotHeight,
    );
    context.lineTo(frame.left, frame.top + frame.plotHeight);
    context.closePath();
    context.fillStyle = fillColor;
    context.fill();
  }
  context.strokeStyle = color;
  context.lineWidth = 1.25;
  context.stroke();
}

function drawCrosshair(
  context: CanvasRenderingContext2D,
  frame: ReturnType<typeof plotFrame>,
  x: number,
  y: number,
  title: string,
  primaryValue: string,
  comparisonValue?: string,
) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  const clampedX = Math.min(
    frame.left + frame.plotWidth,
    Math.max(frame.left, x),
  );
  const clampedY = Math.min(
    frame.top + frame.plotHeight,
    Math.max(frame.top, y),
  );
  const lines = [
    { text: title, color: "#B8C9C8" },
    { text: primaryValue, color: "#8BE9DA" },
    ...(comparisonValue
      ? [{ text: comparisonValue, color: "#F2A93B" }]
      : []),
  ];

  context.save();
  context.strokeStyle = "rgba(234,247,244,.56)";
  context.lineWidth = 1;
  context.setLineDash([4, 4]);
  context.beginPath();
  context.moveTo(clampedX, frame.top);
  context.lineTo(clampedX, frame.top + frame.plotHeight);
  context.moveTo(frame.left, clampedY);
  context.lineTo(frame.left + frame.plotWidth, clampedY);
  context.stroke();
  context.setLineDash([]);
  context.fillStyle = "#EAF7F4";
  context.beginPath();
  context.arc(clampedX, clampedY, 3.5, 0, 2 * Math.PI);
  context.fill();

  context.font = "10px IBM Plex Mono, monospace";
  const labelWidth =
    Math.max(...lines.map((line) => context.measureText(line.text).width)) + 18;
  const labelHeight = 10 + lines.length * 15;
  let labelX = clampedX + 12;
  if (labelX + labelWidth > frame.left + frame.plotWidth) {
    labelX = clampedX - labelWidth - 12;
  }
  labelX = Math.max(
    frame.left + 4,
    Math.min(frame.left + frame.plotWidth - labelWidth - 4, labelX),
  );
  let labelY = clampedY - labelHeight - 12;
  if (labelY < frame.top + 4) labelY = clampedY + 12;
  labelY = Math.max(
    frame.top + 4,
    Math.min(frame.top + frame.plotHeight - labelHeight - 4, labelY),
  );

  context.fillStyle = "rgba(5,9,11,.96)";
  context.fillRect(labelX, labelY, labelWidth, labelHeight);
  context.strokeStyle = "rgba(139,233,218,.72)";
  context.strokeRect(labelX, labelY, labelWidth, labelHeight);
  lines.forEach((line, index) => {
    context.fillStyle = line.color;
    context.fillText(line.text, labelX + 9, labelY + 15 + index * 15);
  });
  context.restore();
}

function drawPeakLabels(
  context: CanvasRenderingContext2D,
  peaks: PeakPoint[],
  frequencyStart: number,
  frequencyEnd: number,
  frame: ReturnType<typeof plotFrame>,
  toY: (point: SpectrumPoint) => number,
  color: string,
) {
  context.font = "10px IBM Plex Mono, monospace";
  peaks.slice(0, 3).forEach((peak, index) => {
    const x =
      frame.left +
      ((peak.frequency - frequencyStart) /
        Math.max(frequencyEnd - frequencyStart, 1e-30)) *
        frame.plotWidth;
    const y = toY(peak);
    context.fillStyle = color;
    context.beginPath();
    context.arc(x, y, 3.5, 0, 2 * Math.PI);
    context.fill();
    const label = `${peak.frequency.toFixed(
      peak.frequency < 100 ? 2 : 1,
    )} Hz`;
    const labelWidth = context.measureText(label).width + 10;
    const labelX = Math.min(
      frame.left + frame.plotWidth - labelWidth,
      Math.max(frame.left, x + (index % 2 ? -labelWidth - 7 : 7)),
    );
    const labelY = Math.max(frame.top + 13, y - 10 - index * 12);
    context.fillStyle = "rgba(5,9,11,.9)";
    context.fillRect(labelX, labelY - 11, labelWidth, 15);
    context.strokeStyle = color;
    context.strokeRect(labelX, labelY - 11, labelWidth, 15);
    context.fillStyle = color;
    context.fillText(label, labelX + 5, labelY);
  });
}

function drawMarkers(
  context: CanvasRenderingContext2D,
  markers: Marker[],
  points: SpectrumPoint[],
  frequencyStart: number,
  frequencyEnd: number,
  frame: ReturnType<typeof plotFrame>,
  toY: (point: SpectrumPoint) => number,
  spectrumMode: SpectrumMode,
  spectralUnit: UnitKey,
) {
  if (points.length < 2) return;
  const resolution = points[1].frequency - points[0].frequency;
  markers
    .filter(
      (marker) =>
        marker.frequency >= frequencyStart &&
        marker.frequency <= frequencyEnd,
    )
    .forEach((marker, index) => {
      const pointIndex = Math.min(
        points.length - 1,
        Math.max(0, Math.round(marker.frequency / resolution)),
      );
      const point = points[pointIndex];
      const x =
        frame.left +
        ((point.frequency - frequencyStart) /
          Math.max(frequencyEnd - frequencyStart, 1e-30)) *
          frame.plotWidth;
      const y = toY(point);
      context.save();
      context.strokeStyle = "rgba(234,247,244,.52)";
      context.lineWidth = 1;
      context.setLineDash([3, 4]);
      context.beginPath();
      context.moveTo(x, frame.top);
      context.lineTo(x, frame.top + frame.plotHeight);
      context.stroke();
      context.setLineDash([]);
      context.fillStyle = "#EAF7F4";
      context.beginPath();
      context.arc(x, y, 4, 0, 2 * Math.PI);
      context.fill();
      const frequencyLabel = `${point.frequency.toFixed(4)} Hz`;
      const valueLabel = formatSpectrumValue(
        point,
        spectrumMode,
        spectralUnit,
      );
      context.font = "10px IBM Plex Mono, monospace";
      const labelWidth =
        Math.max(
          context.measureText(frequencyLabel).width,
          context.measureText(valueLabel).width,
        ) + 16;
      const labelHeight = 34;
      let labelX = x + 8;
      if (labelX + labelWidth > frame.left + frame.plotWidth) {
        labelX = x - labelWidth - 8;
      }
      labelX = Math.max(
        frame.left + 4,
        Math.min(frame.left + frame.plotWidth - labelWidth - 4, labelX),
      );
      const labelY = Math.max(
        frame.top + 4,
        Math.min(
          frame.top + frame.plotHeight - labelHeight - 4,
          y - labelHeight - 9 - (index % 2) * 38,
        ),
      );
      context.fillStyle = "rgba(5,9,11,.96)";
      context.fillRect(labelX, labelY, labelWidth, labelHeight);
      context.strokeStyle = "rgba(234,247,244,.72)";
      context.strokeRect(labelX, labelY, labelWidth, labelHeight);
      context.fillStyle = "#EAF7F4";
      context.fillText(frequencyLabel, labelX + 8, labelY + 13);
      context.fillStyle = "#8BE9DA";
      context.fillText(valueLabel, labelX + 8, labelY + 27);
      context.restore();
    });
}

function Chart({
  tab,
  values,
  stats,
  comparisonValues,
  comparisonStats,
  sampleRate,
  inputUnit,
  spectralUnit,
  spectrum,
  comparisonSpectrum,
  spectrumMode,
  peaks,
  zoom,
  markerMode,
  markers,
  onAddMarker,
  onZoomChange,
}: {
  tab: TabKey;
  values: number[];
  stats: Stats;
  comparisonValues?: number[];
  comparisonStats?: Stats;
  sampleRate: number;
  inputUnit: UnitKey;
  spectralUnit: UnitKey;
  spectrum: SpectrumResult;
  comparisonSpectrum?: SpectrumResult;
  spectrumMode: SpectrumMode;
  peaks: PeakPoint[];
  zoom: ZoomRange;
  markerMode: boolean;
  markers: Marker[];
  onAddMarker: (frequency: number) => void;
  onZoomChange: (zoom: ZoomRange) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hoverPosition, setHoverPosition] = useState<HoverPosition | null>(
    null,
  );
  const nyquist = sampleRate / 2;
  const frequencyStart = zoom.start * nyquist;
  const frequencyEnd = zoom.end * nyquist;

  const handleCanvasClick = useCallback(
    (event: ReactMouseEvent<HTMLCanvasElement>) => {
      if (tab !== "spectrum" || !markerMode) return;
      const rectangle = event.currentTarget.getBoundingClientRect();
      const plotLeft = 72;
      const plotRight = 20;
      const plotWidth = rectangle.width - plotLeft - plotRight;
      const ratio = Math.min(
        1,
        Math.max(0, (event.clientX - rectangle.left - plotLeft) / plotWidth),
      );
      onAddMarker(
        frequencyStart + ratio * (frequencyEnd - frequencyStart),
      );
    },
    [
      frequencyEnd,
      frequencyStart,
      markerMode,
      onAddMarker,
      tab,
    ],
  );

  const handleCanvasWheel = useCallback(
    (event: ReactWheelEvent<HTMLCanvasElement>) => {
      if (tab !== "spectrum") return;
      event.preventDefault();
      const currentSpan = zoom.end - zoom.start;
      if (event.shiftKey) {
        const direction = event.deltaY > 0 ? 1 : -1;
        const shift = currentSpan * 0.12 * direction;
        const nextStart = Math.min(
          1 - currentSpan,
          Math.max(0, zoom.start + shift),
        );
        onZoomChange({
          start: nextStart,
          end: nextStart + currentSpan,
        });
        return;
      }
      const rectangle = event.currentTarget.getBoundingClientRect();
      const plotLeft = 72;
      const plotRight = 20;
      const plotWidth = rectangle.width - plotLeft - plotRight;
      const cursor = Math.min(
        1,
        Math.max(0, (event.clientX - rectangle.left - plotLeft) / plotWidth),
      );
      const center = zoom.start + cursor * currentSpan;
      const minimumSpan = Math.max(
        0.004,
        spectrum.points.length
          ? 6 / Math.max(spectrum.points.length - 1, 1)
          : 0.004,
      );
      const requestedSpan =
        event.deltaY < 0 ? currentSpan * 0.72 : currentSpan * 1.38;
      const nextSpan = Math.min(1, Math.max(minimumSpan, requestedSpan));
      let nextStart = center - cursor * nextSpan;
      nextStart = Math.max(0, Math.min(1 - nextSpan, nextStart));
      onZoomChange({ start: nextStart, end: nextStart + nextSpan });
    },
    [onZoomChange, spectrum.points.length, tab, zoom],
  );

  const handleCanvasMove = useCallback(
    (event: ReactMouseEvent<HTMLCanvasElement>) => {
      const rectangle = event.currentTarget.getBoundingClientRect();
      const plotLeft = 72;
      const plotRight = 20;
      const plotTop = 22;
      const plotBottom = 40;
      const plotWidth = rectangle.width - plotLeft - plotRight;
      const plotHeight = rectangle.height - plotTop - plotBottom;
      const x = event.clientX - rectangle.left;
      const y = event.clientY - rectangle.top;
      if (
        x < plotLeft ||
        x > plotLeft + plotWidth ||
        y < plotTop ||
        y > plotTop + plotHeight
      ) {
        setHoverPosition(null);
        return;
      }
      setHoverPosition({
        xRatio: Math.min(1, Math.max(0, (x - plotLeft) / plotWidth)),
      });
    },
    [],
  );

  const paint = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    drawCanvas(canvas, (context, width, height) => {
      if (tab === "time") {
        const frame = plotFrame(
          context,
          width,
          height,
          `time · ${sampleRate.toLocaleString()} SPS`,
          inputUnit,
        );
        const allMins = [stats.min, comparisonStats?.min].filter(
          (value): value is number => value !== undefined,
        );
        const allMaxes = [stats.max, comparisonStats?.max].filter(
          (value): value is number => value !== undefined,
        );
        const min = Math.min(...allMins);
        const max = Math.max(...allMaxes);
        const padding = Math.max(
          (max - min) * 0.12,
          Math.abs(max) * 0.02,
          1e-9,
        );
        const lower = min - padding;
        const upper = max + padding;
        const drawTimeSeries = (series: number[], color: string) => {
          const visibleCount = Math.min(
            series.length,
            Math.floor(frame.plotWidth * 2),
          );
          const step = series.length / Math.max(1, visibleCount);
          context.strokeStyle = color;
          context.lineWidth = 1.15;
          context.beginPath();
          for (let index = 0; index < visibleCount; index += 1) {
            const sourceIndex = Math.min(
              series.length - 1,
              Math.floor(index * step),
            );
            const x =
              frame.left +
              (index / Math.max(1, visibleCount - 1)) * frame.plotWidth;
            const y =
              frame.top +
              ((upper - series[sourceIndex]) / (upper - lower)) *
                frame.plotHeight;
            if (index === 0) context.moveTo(x, y);
            else context.lineTo(x, y);
          }
          context.stroke();
        };
        if (comparisonValues?.length) {
          drawTimeSeries(comparisonValues, "rgba(242,169,59,.7)");
        }
        context.shadowColor = "rgba(57,227,192,.25)";
        context.shadowBlur = 5;
        drawTimeSeries(values, "#39E3C0");
        context.shadowBlur = 0;

        context.fillStyle = "#84999A";
        context.font = "12px IBM Plex Mono, monospace";
        for (let index = 0; index <= 5; index += 1) {
          const value = upper - ((upper - lower) * index) / 5;
          context.fillText(
            formatValue(value, 3),
            8,
            frame.top + (frame.plotHeight * index) / 5 + 4,
          );
        }
        for (let index = 0; index <= 8; index += 2) {
          const sample = Math.round((values.length * index) / 8);
          context.fillText(
            String(sample),
            frame.left + (frame.plotWidth * index) / 8 - 8,
            height - 14,
          );
        }
        if (hoverPosition && values.length) {
          const sampleIndex = Math.min(
            values.length - 1,
            Math.max(
              0,
              Math.round(hoverPosition.xRatio * (values.length - 1)),
            ),
          );
          const value = values[sampleIndex];
          const x =
            frame.left +
            (sampleIndex / Math.max(1, values.length - 1)) * frame.plotWidth;
          const y =
            frame.top +
            ((upper - value) / Math.max(upper - lower, 1e-30)) *
              frame.plotHeight;
          const comparedValue = comparisonValues?.[
            Math.min(comparisonValues.length - 1, sampleIndex)
          ];
          drawCrosshair(
            context,
            frame,
            x,
            y,
            `${(sampleIndex / sampleRate).toFixed(6)} s · sample ${sampleIndex}`,
            `Primary ${formatValue(value, 6)} ${inputUnit}`,
            comparedValue === undefined
              ? undefined
              : `Comparison ${formatValue(comparedValue, 6)} ${inputUnit}`,
          );
        }
      }

      if (tab === "histogram") {
        const frame = plotFrame(
          context,
          width,
          height,
          `signal amplitude · ${inputUnit}`,
          "normalized count",
        );
        const sharedMin = Math.min(stats.min, comparisonStats?.min ?? stats.min);
        const sharedMax = Math.max(stats.max, comparisonStats?.max ?? stats.max);
        const span = sharedMax - sharedMin || 1;
        const binCount = Math.max(
          20,
          Math.min(80, Math.round(Math.sqrt(values.length))),
        );
        const makeBins = (series: number[]) => {
          const bins = new Array(binCount).fill(0);
          series.forEach((value) => {
            const index = Math.min(
              binCount - 1,
              Math.max(
                0,
                Math.floor(((value - sharedMin) / span) * binCount),
              ),
            );
            bins[index] += 1;
          });
          const maximum = Math.max(...bins, 1);
          return bins.map((count) => count / maximum);
        };
        const primaryBins = makeBins(values);
        const comparisonBins = comparisonValues?.length
          ? makeBins(comparisonValues)
          : null;
        const barWidth = frame.plotWidth / binCount;
        primaryBins.forEach((normalized, index) => {
          const barHeight = normalized * frame.plotHeight;
          context.fillStyle =
            index % 2
              ? "rgba(57,227,192,.42)"
              : "rgba(57,227,192,.67)";
          context.fillRect(
            frame.left + index * barWidth + 1,
            frame.top + frame.plotHeight - barHeight,
            Math.max(1, barWidth - 2),
            barHeight,
          );
        });
        if (comparisonBins) {
          context.strokeStyle = "rgba(242,169,59,.9)";
          context.lineWidth = 1.2;
          context.beginPath();
          comparisonBins.forEach((normalized, index) => {
            const x = frame.left + (index + 0.5) * barWidth;
            const y =
              frame.top + frame.plotHeight - normalized * frame.plotHeight;
            if (index === 0) context.moveTo(x, y);
            else context.lineTo(x, y);
          });
          context.stroke();
        }
        context.fillStyle = "#84999A";
        context.font = "12px IBM Plex Mono, monospace";
        context.fillText(formatValue(sharedMin, 3), frame.left, height - 14);
        context.fillText(
          formatValue(sharedMax, 3),
          width - frame.right - 58,
          height - 14,
        );
        if (hoverPosition) {
          const binIndex = Math.min(
            binCount - 1,
            Math.max(0, Math.floor(hoverPosition.xRatio * binCount)),
          );
          const normalized = primaryBins[binIndex];
          const amplitude =
            sharedMin + ((binIndex + 0.5) / binCount) * span;
          const x = frame.left + (binIndex + 0.5) * barWidth;
          const y =
            frame.top + frame.plotHeight - normalized * frame.plotHeight;
          drawCrosshair(
            context,
            frame,
            x,
            y,
            `Amplitude ${formatValue(amplitude, 6)} ${inputUnit}`,
            `Primary normalized ${formatValue(normalized, 4)}`,
            comparisonBins
              ? `Comparison normalized ${formatValue(comparisonBins[binIndex], 4)}`
              : undefined,
          );
        }
      }

      if (tab === "spectrum") {
        const yLabel =
          spectrumMode === "asd"
            ? `${spectralUnit}/√Hz`
            : "dBFS";
        const frame = plotFrame(
          context,
          width,
          height,
          "frequency · Hz",
          yLabel,
        );
        const primaryPoints = spectrum.points.filter(
          (point) =>
            point.frequency >= Math.max(spectrum.resolution, frequencyStart) &&
            point.frequency <= frequencyEnd,
        );
        const comparisonPoints =
          comparisonSpectrum?.points.filter(
            (point) =>
              point.frequency >=
                Math.max(comparisonSpectrum.resolution, frequencyStart) &&
              point.frequency <= frequencyEnd,
          ) ?? [];
        const visiblePeaks = peaks.filter(
          (peak) =>
            peak.frequency >= frequencyStart &&
            peak.frequency <= frequencyEnd,
        );
        const allPoints = [...primaryPoints, ...comparisonPoints];
        const drawSpectrumCrosshair = (
          toY: (point: SpectrumPoint) => number,
        ) => {
          if (!hoverPosition) return;
          const requestedFrequency =
            frequencyStart +
            hoverPosition.xRatio * (frequencyEnd - frequencyStart);
          const point = nearestSpectrumPoint(
            spectrum,
            Math.max(spectrum.resolution, requestedFrequency),
          );
          if (
            !point ||
            point.frequency < frequencyStart ||
            point.frequency > frequencyEnd
          ) {
            return;
          }
          const compared = nearestSpectrumPoint(
            comparisonSpectrum,
            point.frequency,
          );
          const x =
            frame.left +
            ((point.frequency - frequencyStart) /
              Math.max(frequencyEnd - frequencyStart, 1e-30)) *
              frame.plotWidth;
          drawCrosshair(
            context,
            frame,
            x,
            toY(point),
            `${point.frequency.toFixed(6)} Hz`,
            `Primary ${formatSpectrumValue(point, spectrumMode, spectralUnit)}`,
            compared
              ? `Comparison ${formatSpectrumValue(compared, spectrumMode, spectralUnit)}`
              : undefined,
          );
        };

        if (spectrumMode === "dbfs") {
          const floor = -180;
          const maximum = Math.max(
            ...allPoints.map((point) => point.dbfs),
            -40,
          );
          const ceiling = Math.min(
            0,
            Math.ceil((maximum + 5) / 10) * 10,
          );
          const toY = (point: SpectrumPoint) =>
            frame.top +
            ((ceiling - Math.max(point.dbfs, floor)) / (ceiling - floor)) *
              frame.plotHeight;
          if (comparisonPoints.length) {
            drawTrace(
              context,
              comparisonPoints,
              frequencyStart,
              frequencyEnd,
              frame,
              toY,
              "rgba(242,169,59,.82)",
            );
          }
          drawTrace(
            context,
            primaryPoints,
            frequencyStart,
            frequencyEnd,
            frame,
            toY,
            "#39E3C0",
            "rgba(57,227,192,.055)",
          );
          drawPeakLabels(
            context,
            visiblePeaks,
            frequencyStart,
            frequencyEnd,
            frame,
            toY,
            "#8BE9DA",
          );
          drawMarkers(
            context,
            markers,
            spectrum.points,
            frequencyStart,
            frequencyEnd,
            frame,
            toY,
            spectrumMode,
            spectralUnit,
          );
          drawSpectrumCrosshair(toY);
          context.fillStyle = "#84999A";
          context.font = "12px IBM Plex Mono, monospace";
          for (let index = 0; index <= 5; index += 1) {
            const value = ceiling - ((ceiling - floor) * index) / 5;
            context.fillText(
              value.toFixed(0),
              24,
              frame.top + (frame.plotHeight * index) / 5 + 4,
            );
          }
        } else {
          const metric = (point: SpectrumPoint) => point.asd;
          const positive = allPoints
            .map(metric)
            .filter((value) => value > 0 && Number.isFinite(value));
          const maximum = Math.max(...positive, 1e-30);
          const maximumDb = 20 * Math.log10(maximum);
          const ceilingDb = Math.ceil(maximumDb / 10) * 10;
          const floorDb = ceilingDb - 100;
          const toDb = (point: SpectrumPoint) =>
            20 * Math.log10(Math.max(point.asd, 1e-30));
          const toY = (point: SpectrumPoint) =>
            frame.top +
            ((ceilingDb - Math.max(toDb(point), floorDb)) /
              (ceilingDb - floorDb)) *
              frame.plotHeight;
          if (comparisonPoints.length) {
            drawTrace(
              context,
              comparisonPoints,
              frequencyStart,
              frequencyEnd,
              frame,
              toY,
              "rgba(242,169,59,.82)",
            );
          }
          drawTrace(
            context,
            primaryPoints,
            frequencyStart,
            frequencyEnd,
            frame,
            toY,
            "#39E3C0",
            "rgba(57,227,192,.055)",
          );
          drawPeakLabels(
            context,
            visiblePeaks,
            frequencyStart,
            frequencyEnd,
            frame,
            toY,
            "#8BE9DA",
          );
          drawMarkers(
            context,
            markers,
            spectrum.points,
            frequencyStart,
            frequencyEnd,
            frame,
            toY,
            spectrumMode,
            spectralUnit,
          );
          drawSpectrumCrosshair(toY);
          context.fillStyle = "#84999A";
          context.font = "11px IBM Plex Mono, monospace";
          for (let index = 0; index <= 5; index += 1) {
            const db = ceilingDb - ((ceilingDb - floorDb) * index) / 5;
            const linear = 10 ** (db / 20);
            context.fillText(
              formatValue(linear, 2),
              7,
              frame.top + (frame.plotHeight * index) / 5 + 4,
            );
          }
        }

        context.fillStyle = "#84999A";
        context.font = "12px IBM Plex Mono, monospace";
        for (let index = 0; index <= 8; index += 2) {
          context.fillText(
            (
              frequencyStart +
              (frequencyEnd - frequencyStart) * (index / 8)
            ).toFixed(frequencyEnd - frequencyStart < 10 ? 2 : 0),
            frame.left + (frame.plotWidth * index) / 8 - 8,
            height - 14,
          );
        }
      }
    });
  }, [
    comparisonSpectrum,
    comparisonStats,
    comparisonValues,
    frequencyEnd,
    frequencyStart,
    hoverPosition,
    inputUnit,
    markers,
    peaks,
    sampleRate,
    spectralUnit,
    spectrum,
    spectrumMode,
    stats,
    tab,
    values,
  ]);

  useEffect(() => {
    paint();
    const observer = new ResizeObserver(paint);
    if (canvasRef.current) observer.observe(canvasRef.current);
    return () => observer.disconnect();
  }, [paint]);

  return (
    <canvas
      ref={canvasRef}
      className={`chart-canvas${markerMode && tab === "spectrum" ? " marker-mode" : ""}`}
      role="img"
      onClick={handleCanvasClick}
      onMouseLeave={() => setHoverPosition(null)}
      onMouseMove={handleCanvasMove}
      onWheel={handleCanvasWheel}
      aria-label={
        tab === "time"
          ? `Time-domain waveform with ${values.length} samples, minimum ${formatValue(stats.min)} ${inputUnit}, maximum ${formatValue(stats.max)} ${inputUnit}, and mean ${formatValue(stats.mean)} ${inputUnit}.`
          : tab === "histogram"
            ? `Normalized histogram of ${values.length} samples.`
            : `Welch spectrum with ${spectrum.segments} ${spectrum.segments === 1 ? "average" : "averages"} from ${frequencyStart} to ${frequencyEnd} hertz. Click to add a marker when marker mode is active.`
      }
    />
  );
}

function MetricCard({
  label,
  value,
  unit,
  icon,
  warning,
}: {
  label: string;
  value: string;
  unit?: string;
  icon: ReactNode;
  warning?: boolean;
}) {
  return (
    <article className={`metric-card${warning ? " metric-warning" : ""}`}>
      <div className="metric-topline">
        <span>{label}</span>
        <span className="metric-icon" aria-hidden="true">
          {icon}
        </span>
      </div>
      <strong>{value}</strong>
      <small>{unit ?? "\u00A0"}</small>
    </article>
  );
}

function Legend({ comparison }: { comparison: DataSet | null }) {
  return (
    <div className="chart-legend" aria-label="Chart legend">
      <span>
        <i className="legend-line primary-line" aria-hidden="true" />
        Primary
      </span>
      {comparison ? (
        <span>
          <i className="legend-line compare-line" aria-hidden="true" />
          Comparison
        </span>
      ) : null}
    </div>
  );
}

export default function Home() {
  const [data, setData] = useState<DataSet>(() => createDemoData());
  const [comparison, setComparison] = useState<DataSet | null>(null);
  const [sampleRate, setSampleRate] = useState(DEFAULT_RATE);
  const [inputUnit, setInputUnit] = useState<UnitKey>("mV");
  const [spectralUnit, setSpectralUnit] = useState<UnitKey>("µV");
  const [fullScale, setFullScale] = useState(DEFAULT_RANGE);
  const [tab, setTab] = useState<TabKey>("time");
  const [spectrumMode, setSpectrumMode] =
    useState<SpectrumMode>("asd");
  const [windowKind, setWindowKind] = useState<WindowKey>("hann");
  const [segmentSize, setSegmentSize] = useState(DEFAULT_SEGMENT);
  const [zoom, setZoom] = useState<ZoomRange>({ start: 0, end: 1 });
  const [markerMode, setMarkerMode] = useState(false);
  const [markers, setMarkers] = useState<Marker[]>([]);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(
    "Demo data loaded · simulated internal short",
  );
  const inputRef = useRef<HTMLInputElement>(null);
  const comparisonInputRef = useRef<HTMLInputElement>(null);
  const nextMarkerIdRef = useRef(1);

  const stats = useMemo(() => calculateStats(data.values), [data.values]);
  const comparisonStats = useMemo(
    () => (comparison ? calculateStats(comparison.values) : undefined),
    [comparison],
  );
  const spectrum = useMemo(
    () =>
      createWelchSpectrum(
        data.values,
        sampleRate,
        inputUnit,
        spectralUnit,
        fullScale,
        windowKind,
        segmentSize,
      ),
    [
      data.values,
      fullScale,
      inputUnit,
      sampleRate,
      segmentSize,
      spectralUnit,
      windowKind,
    ],
  );
  const comparisonSpectrum = useMemo(
    () =>
      comparison
        ? createWelchSpectrum(
            comparison.values,
            sampleRate,
            inputUnit,
            spectralUnit,
            fullScale,
            windowKind,
            segmentSize,
          )
        : undefined,
    [
      comparison,
      fullScale,
      inputUnit,
      sampleRate,
      segmentSize,
      spectralUnit,
      windowKind,
    ],
  );
  const peaks = useMemo(
    () => detectPeaks(spectrum, spectrumMode),
    [spectrum, spectrumMode],
  );
  const mainsPeak = useMemo(() => findMainsPeak(spectrum), [spectrum]);
  const stdVolts = stats.std * UNIT_TO_VOLTS[inputUnit];
  const estimatedEnob =
    stdVolts > 0 && fullScale > 0
      ? Math.log2(fullScale / (Math.sqrt(12) * stdVolts))
      : 0;
  const clippingThreshold = fullScale / UNIT_TO_VOLTS[inputUnit] / 2;
  const clipping = data.values.some(
    (value) => Math.abs(value) >= clippingThreshold * 0.995,
  );
  const visibleFrequencyStart = zoom.start * (sampleRate / 2);
  const visibleFrequencyEnd = zoom.end * (sampleRate / 2);

  const addMarkerAtFrequency = useCallback(
    (frequency: number) => {
      const point = nearestSpectrumPoint(spectrum, frequency);
      if (!point) return;
      setMarkers((current) => {
        const duplicate = current.some(
          (marker) =>
            Math.abs(marker.frequency - point.frequency) <
            spectrum.resolution * 0.5,
        );
        if (duplicate) return current;
        const marker = {
          id: nextMarkerIdRef.current,
          frequency: point.frequency,
        };
        nextMarkerIdRef.current += 1;
        return [...current.slice(-7), marker];
      });
      setNotice(`Marker placed at ${point.frequency.toFixed(4)} Hz`);
    },
    [spectrum],
  );

  const zoomBy = useCallback(
    (factor: number) => {
      setZoom((current) => {
        const currentSpan = current.end - current.start;
        const minimumSpan = Math.max(
          0.004,
          spectrum.points.length
            ? 6 / Math.max(spectrum.points.length - 1, 1)
            : 0.004,
        );
        const nextSpan = Math.min(
          1,
          Math.max(minimumSpan, currentSpan * factor),
        );
        const center = (current.start + current.end) / 2;
        let start = center - nextSpan / 2;
        start = Math.max(0, Math.min(1 - nextSpan, start));
        return { start, end: start + nextSpan };
      });
    },
    [spectrum.points.length],
  );

  const markerReadouts = useMemo(
    () =>
      markers.map((marker) => ({
        marker,
        primary: nearestSpectrumPoint(spectrum, marker.frequency),
        comparison: nearestSpectrumPoint(
          comparisonSpectrum,
          marker.frequency,
        ),
      })),
    [comparisonSpectrum, markers, spectrum],
  );

  const loadFile = async (file: File, target: "primary" | "comparison") => {
    setError("");
    if (file.size > 25 * 1024 * 1024) {
      setError("This demo accepts CSV or TSV files up to 25 MB.");
      return;
    }
    try {
      const parsed = dataSetFromText(await file.text(), file.name);
      if (target === "comparison") {
        setComparison(parsed);
        setNotice(
          `Comparison loaded · ${parsed.values.length.toLocaleString()} samples`,
        );
      } else {
        setData(parsed);
        setZoom({ start: 0, end: 1 });
        setMarkers([]);
        nextMarkerIdRef.current = 1;
        setNotice(
          `${parsed.values.length.toLocaleString()} samples loaded · ${parsed.headers[parsed.signalColumn]}`,
        );
      }
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "The file could not be read.",
      );
    }
  };

  const onFileChange = (
    event: ChangeEvent<HTMLInputElement>,
    target: "primary" | "comparison",
  ) => {
    const file = event.target.files?.[0];
    if (file) void loadFile(file, target);
    event.target.value = "";
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) void loadFile(file, "primary");
  };

  const selectSignalColumn = (
    column: number,
    target: "primary" | "comparison",
  ) => {
    const targetData = target === "primary" ? data : comparison;
    if (!targetData) return;
    const selected = valuesForColumn(targetData, column);
    if (selected.values.length < 8) {
      setError("That column contains fewer than 8 numeric samples.");
      return;
    }
    const updated = {
      ...targetData,
      values: selected.values,
      signalColumn: column,
      droppedRows: selected.droppedRows,
    };
    setError("");
    if (target === "primary") setData(updated);
    else setComparison(updated);
    setNotice(
      `${target === "primary" ? "Primary" : "Comparison"} column · ${targetData.headers[column]}`,
    );
  };

  const copySummary = async () => {
    const summary = [
      `ADC Noise Lab — ${data.name}`,
      `Samples: ${data.values.length}`,
      `Sampling rate: ${sampleRate} SPS`,
      `Input unit: ${inputUnit}`,
      `Mean: ${stats.mean} ${inputUnit}`,
      `Standard deviation: ${stats.std} ${inputUnit} RMS`,
      `RMS: ${stats.rms} ${inputUnit}`,
      `Peak-to-peak: ${stats.peakToPeak} ${inputUnit}`,
      `Estimated noise ENOB: ${estimatedEnob.toFixed(2)} bits`,
      `Welch: ${spectrum.segmentSize} points, ${spectrum.segments} ${spectrum.segments === 1 ? "average" : "averages"}, ${WINDOW_LABELS[windowKind]} window`,
      `Resolution: ${spectrum.resolution.toFixed(6)} Hz`,
      `Square-root PSD (ASD) unit: ${spectralUnit}/√Hz`,
      ...peaks.slice(0, 3).map(
        (peak, index) =>
          `Peak ${index + 1}: ${peak.frequency.toFixed(4)} Hz, ${formatSpectrumValue(peak, spectrumMode, spectralUnit)}`,
      ),
    ].join("\n");
    await navigator.clipboard.writeText(summary);
    setNotice("Analysis summary copied");
  };

  const exportReport = () => {
    const report = [
      "ADC Noise Lab report",
      `File,${data.name}`,
      `Comparison file,${comparison?.name ?? "None"}`,
      `Signal column,${data.headers[data.signalColumn]}`,
      `Samples,${data.values.length}`,
      `Sampling rate (SPS),${sampleRate}`,
      `Input unit,${inputUnit}`,
      `Spectral unit,${spectralUnit}`,
      `Full-scale span (V),${fullScale}`,
      `Mean (${inputUnit}),${stats.mean}`,
      `Standard deviation (${inputUnit} RMS),${stats.std}`,
      `RMS (${inputUnit}),${stats.rms}`,
      `Peak-to-peak (${inputUnit}),${stats.peakToPeak}`,
      `Minimum (${inputUnit}),${stats.min}`,
      `Maximum (${inputUnit}),${stats.max}`,
      `Median (${inputUnit}),${stats.median}`,
      `Estimated noise ENOB (bits),${estimatedEnob}`,
      `Dropped rows,${data.droppedRows}`,
      `Outliers (>4 sigma),${stats.outliers}`,
      `Window,${WINDOW_LABELS[windowKind]}`,
      `Welch segment size,${spectrum.segmentSize}`,
      `Welch averages,${spectrum.segments}`,
      `Frequency resolution (Hz),${spectrum.resolution}`,
      `Equivalent noise bandwidth (Hz),${spectrum.enbw}`,
      "",
      "Dominant spectral peaks",
      `Rank,Frequency (Hz),Amplitude (${spectralUnit}),dBFS,Sqrt PSD - ASD (${spectralUnit}/sqrtHz)`,
      ...peaks.map(
        (point) =>
          `${point.rank},${point.frequency},${point.amplitude},${point.dbfs},${point.asd}`,
      ),
      "",
      "Welch spectrum",
      `Frequency (Hz),Amplitude (${spectralUnit}),dBFS,Sqrt PSD - ASD (${spectralUnit}/sqrtHz)`,
      ...spectrum.points.map(
        (point) =>
          `${point.frequency},${point.amplitude},${point.dbfs},${point.asd}`,
      ),
    ].join("\n");
    downloadText(
      `${data.name.replace(/\.[^.]+$/, "") || "adc-noise"}-spectral-report.csv`,
      report,
    );
    setNotice("Spectral report downloaded");
  };

  return (
    <main>
      <header className="topbar">
        <a className="brand" href="#top" aria-label="ADC Noise Lab home">
          <span className="brand-mark" aria-hidden="true">
            ∿
          </span>
          ADC Noise Lab
        </a>
        <div className="privacy">
          <span className="status-dot" aria-hidden="true" />
          Offline analysis <span>·</span> Data stays on this computer
        </div>
      </header>

      <div className="shell" id="top">
        <section className="hero-row">
          <div>
            <p className="eyebrow">Precision acquisition diagnostics</p>
            <h1>
              Measure what your ADC
              <br /> is really doing.
            </h1>
          </div>
          <div className="dataset-status" aria-live="polite">
            <span>ACTIVE DATASET</span>
            <strong>{data.name}</strong>
            <small>{notice}</small>
          </div>
        </section>

        <section className="workspace" aria-label="Data input and configuration">
          <div className="upload-panel panel">
            <div
              className={`drop-zone${dragging ? " dragging" : ""}`}
              onDragEnter={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragOver={(event) => event.preventDefault()}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node)) {
                  setDragging(false);
                }
              }}
              onDrop={onDrop}
              onClick={() => inputRef.current?.click()}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  inputRef.current?.click();
                }
              }}
              role="button"
              tabIndex={0}
              aria-label="Upload a primary CSV or TSV file"
            >
              <div className="file-icon" aria-hidden="true">
                <span>CSV</span>
              </div>
              <strong>
                {dragging ? "Drop CSV to analyze" : "Drag and drop a CSV file"}
              </strong>
              <small>CSV, TSV, or semicolon-delimited · up to 25 MB</small>
            </div>
            <div className="upload-actions three-actions">
              <button
                className="button primary"
                type="button"
                onClick={() => inputRef.current?.click()}
              >
                Choose primary
              </button>
              <button
                className="button compare-button"
                type="button"
                onClick={() => comparisonInputRef.current?.click()}
              >
                Add comparison
              </button>
              <button
                className="button secondary"
                type="button"
                onClick={() => {
                  setData(createDemoData());
                  setComparison(null);
                  setSampleRate(DEFAULT_RATE);
                  setInputUnit("mV");
                  setSpectralUnit("µV");
                  setZoom({ start: 0, end: 1 });
                  setMarkers([]);
                  setMarkerMode(false);
                  nextMarkerIdRef.current = 1;
                  setError("");
                  setNotice("Demo data loaded · simulated internal short");
                }}
              >
                Reset demo
              </button>
              <input
                ref={inputRef}
                className="visually-hidden"
                type="file"
                accept=".csv,.tsv,text/csv,text/tab-separated-values,text/plain"
                onChange={(event) => onFileChange(event, "primary")}
              />
              <input
                ref={comparisonInputRef}
                className="visually-hidden"
                type="file"
                accept=".csv,.tsv,text/csv,text/tab-separated-values,text/plain"
                onChange={(event) => onFileChange(event, "comparison")}
              />
            </div>
            {comparison ? (
              <div className="comparison-strip">
                <span className="compare-dot" aria-hidden="true" />
                <div>
                  <small>COMPARISON</small>
                  <strong title={comparison.name}>{comparison.name}</strong>
                </div>
                <select
                  aria-label="Comparison signal column"
                  value={comparison.signalColumn}
                  onChange={(event) =>
                    selectSignalColumn(
                      Number(event.target.value),
                      "comparison",
                    )
                  }
                >
                  {comparison.headers.map((header, index) => (
                    <option key={`${header}-${index}`} value={index}>
                      {header}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    setComparison(null);
                    setNotice("Comparison removed");
                  }}
                  aria-label="Remove comparison dataset"
                >
                  ×
                </button>
              </div>
            ) : null}
            {error ? (
              <p className="inline-message error" role="alert">
                <span aria-hidden="true">!</span>
                {error}
              </p>
            ) : data.droppedRows ? (
              <p className="inline-message warning">
                <span aria-hidden="true">!</span>
                {data.droppedRows} non-numeric or empty row
                {data.droppedRows === 1 ? "" : "s"} excluded
              </p>
            ) : (
              <p className="inline-message ok">
                <span aria-hidden="true">✓</span>
                Auto-detected {data.headers[data.signalColumn]} with no missing
                samples
              </p>
            )}
          </div>

          <div className="config-panel panel">
            <div className="panel-heading">
              <span>Configuration</span>
              <small>Applied to both datasets</small>
            </div>
            <label className="control-row">
              <span>Sampling rate</span>
              <div className="field-with-unit">
                <input
                  type="number"
                  min="1"
                  max="10000000"
                  step="1"
                  value={sampleRate}
                  onChange={(event) =>
                    setSampleRate(Math.max(1, Number(event.target.value) || 1))
                  }
                  aria-label="Sampling rate in samples per second"
                />
                <b>SPS</b>
              </div>
            </label>
            <label className="control-row">
              <span>Input unit</span>
              <select
                aria-label="Input unit"
                value={inputUnit}
                onChange={(event) =>
                  setInputUnit(event.target.value as UnitKey)
                }
              >
                <option value="V">V</option>
                <option value="mV">mV</option>
                <option value="µV">µV</option>
                <option value="nV">nV</option>
              </select>
            </label>
            <label className="control-row">
              <span>Primary column</span>
              <select
                aria-label="Primary signal column"
                value={data.signalColumn}
                onChange={(event) =>
                  selectSignalColumn(Number(event.target.value), "primary")
                }
              >
                {data.headers.map((header, index) => (
                  <option key={`${header}-${index}`} value={index}>
                    {header}
                    {index === data.signalColumn ? " · auto" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label className="control-row">
              <span>Full-scale span</span>
              <div className="field-with-unit">
                <input
                  type="number"
                  min="0.000001"
                  step="any"
                  value={fullScale}
                  onChange={(event) =>
                    setFullScale(Math.max(1e-9, Number(event.target.value) || 10))
                  }
                  aria-label="ADC full-scale span in volts"
                />
                <b>V</b>
              </div>
            </label>
          </div>
        </section>

        <section className="metrics" aria-label="Core statistics">
          <MetricCard
            label="Mean"
            value={`${stats.mean >= 0 ? "+" : ""}${formatValue(stats.mean, 4)}`}
            unit={inputUnit}
            icon="∿"
          />
          <MetricCard
            label="Std deviation"
            value={formatValue(stats.std, 4)}
            unit={`${inputUnit} RMS`}
            icon="⌒"
          />
          <MetricCard
            label="RMS"
            value={formatValue(stats.rms, 4)}
            unit={inputUnit}
            icon="√"
          />
          <MetricCard
            label="Peak-to-peak"
            value={formatValue(stats.peakToPeak, 4)}
            unit={inputUnit}
            icon="↕"
            warning={clipping}
          />
          <MetricCard
            label="Samples"
            value={data.values.length.toLocaleString("en-US")}
            unit={`${(data.values.length / sampleRate).toFixed(2)} s capture`}
            icon="⠿"
          />
          <MetricCard
            label="Estimated ENOB"
            value={formatValue(estimatedEnob, 2)}
            unit="bits · noise estimate"
            icon="▥"
          />
        </section>

        <section className="chart-panel panel">
          <div className="chart-toolbar">
            <div className="tabs" role="tablist" aria-label="Analysis charts">
              {(
                [
                  ["time", "Time domain"],
                  ["histogram", "Histogram"],
                  ["spectrum", "Spectrum lab"],
                ] as [TabKey, string][]
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={tab === key}
                  className={tab === key ? "active" : ""}
                  onClick={() => setTab(key)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="toolbar-right">
              <Legend comparison={comparison} />
              <div className="chart-meta">
                {tab === "spectrum"
                  ? `${spectrum.resolution.toFixed(3)} Hz/bin · ${spectrum.segments} avg`
                  : tab === "histogram"
                    ? `${Math.max(20, Math.min(80, Math.round(Math.sqrt(data.values.length))))} bins`
                    : `${data.values.length.toLocaleString()} samples`}
              </div>
            </div>
          </div>

          {tab === "spectrum" ? (
            <div className="spectrum-controls" aria-label="Spectrum settings">
              <label>
                <span>Display</span>
                <select
                  aria-label="Spectrum display mode"
                  value={spectrumMode}
                  onChange={(event) =>
                    setSpectrumMode(event.target.value as SpectrumMode)
                  }
                >
                  <option value="asd">√PSD · unit/√Hz</option>
                  <option value="dbfs">Welch amplitude · dBFS</option>
                </select>
              </label>
              <label>
                <span>Window</span>
                <select
                  aria-label="FFT window"
                  value={windowKind}
                  onChange={(event) =>
                    setWindowKind(event.target.value as WindowKey)
                  }
                >
                  {Object.entries(WINDOW_LABELS).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Segment</span>
                <select
                  aria-label="Welch segment size"
                  value={segmentSize}
                  onChange={(event) =>
                    setSegmentSize(Number(event.target.value))
                  }
                >
                  {SEGMENT_OPTIONS.map((size) => (
                    <option key={size} value={size}>
                      {size.toLocaleString()} pt
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Spectral unit</span>
                <select
                  aria-label="Spectral output unit"
                  value={spectralUnit}
                  onChange={(event) =>
                    setSpectralUnit(event.target.value as UnitKey)
                  }
                >
                  <option value="V">V</option>
                  <option value="mV">mV</option>
                  <option value="µV">µV</option>
                  <option value="nV">nV</option>
                </select>
              </label>
              <div className="welch-badge">
                <span>WELCH 50% OVERLAP</span>
                <strong>
                  {spectrum.segmentSize.toLocaleString()} pt ×{" "}
                  {spectrum.segments}{" "}
                  {spectrum.segments === 1 ? "average" : "averages"}
                </strong>
              </div>
            </div>
          ) : null}

          {tab === "spectrum" ? (
            <div className="spectrum-actionbar">
              <div className="marker-actions">
                <button
                  type="button"
                  className={markerMode ? "active" : ""}
                  aria-pressed={markerMode}
                  onClick={() => setMarkerMode((current) => !current)}
                  title="Turn on marker mode, then click the spectrum"
                >
                  <span aria-hidden="true">⌖</span>
                  {markerMode ? "Marker armed" : "Add marker"}
                </button>
                <button
                  type="button"
                  disabled={!markers.length}
                  onClick={() => {
                    setMarkers([]);
                    nextMarkerIdRef.current = 1;
                    setNotice("All markers cleared");
                  }}
                >
                  Clear markers
                </button>
              </div>
              <div className="zoom-actions">
                <span>
                  VIEW {visibleFrequencyStart.toFixed(2)}–
                  {visibleFrequencyEnd.toFixed(2)} Hz
                </span>
                <button
                  type="button"
                  aria-label="Zoom in spectrum"
                  onClick={() => zoomBy(0.5)}
                >
                  +
                </button>
                <button
                  type="button"
                  aria-label="Zoom out spectrum"
                  onClick={() => zoomBy(2)}
                >
                  −
                </button>
                <button
                  type="button"
                  aria-label="Reset spectrum zoom"
                  onClick={() => setZoom({ start: 0, end: 1 })}
                >
                  Reset
                </button>
                <small>Wheel: zoom · Shift+wheel: pan</small>
              </div>
            </div>
          ) : null}

          <Chart
            tab={tab}
            values={data.values}
            stats={stats}
            comparisonValues={comparison?.values}
            comparisonStats={comparisonStats}
            sampleRate={sampleRate}
            inputUnit={inputUnit}
            spectralUnit={spectralUnit}
            spectrum={spectrum}
            comparisonSpectrum={comparisonSpectrum}
            spectrumMode={spectrumMode}
            peaks={peaks}
            zoom={zoom}
            markerMode={markerMode}
            markers={markers}
            onAddMarker={addMarkerAtFrequency}
            onZoomChange={setZoom}
          />

          {tab === "spectrum" ? (
            <div className="spectrum-readout">
              <div className="resolution-block">
                <span>Frequency resolution</span>
                <strong>{spectrum.resolution.toFixed(6)} Hz</strong>
                <small>ENBW {spectrum.enbw.toFixed(4)} Hz</small>
              </div>
              <div className="peak-list">
                {peaks.slice(0, 5).map((peak) => (
                  <div key={`${peak.rank}-${peak.frequency}`}>
                    <b>{peak.rank}</b>
                    <span>{peak.frequency.toFixed(4)} Hz</span>
                    <strong>
                      {formatSpectrumValue(
                        peak,
                        spectrumMode,
                        spectralUnit,
                      )}
                    </strong>
                    <button
                      type="button"
                      aria-label={`Mark peak at ${peak.frequency.toFixed(4)} hertz`}
                      onClick={() => addMarkerAtFrequency(peak.frequency)}
                    >
                      ⌖
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {tab === "spectrum" && markerReadouts.length ? (
            <div className="marker-readout" aria-label="Spectrum markers">
              <div className="marker-head">
                <span>Frequency</span>
                <span>Primary</span>
                <span>Comparison</span>
                <span />
              </div>
              {markerReadouts.map(({ marker, primary, comparison: compared }) => (
                <div className="marker-row" key={marker.id}>
                  <span>{primary?.frequency.toFixed(6) ?? "—"} Hz</span>
                  <strong>
                    {primary
                      ? formatSpectrumValue(
                          primary,
                          spectrumMode,
                          spectralUnit,
                        )
                      : "—"}
                  </strong>
                  <strong className="comparison-value">
                    {compared
                      ? formatSpectrumValue(
                          compared,
                          spectrumMode,
                          spectralUnit,
                        )
                      : "—"}
                  </strong>
                  <button
                    type="button"
                    aria-label={`Remove marker at ${primary?.frequency.toFixed(6) ?? marker.frequency.toFixed(6)} hertz`}
                    onClick={() =>
                      setMarkers((current) =>
                        current.filter((item) => item.id !== marker.id),
                      )
                    }
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          ) : null}
        </section>

        {comparison && comparisonStats ? (
          <section className="comparison-summary panel">
            <div className="panel-heading">
              <span>Dataset comparison</span>
              <small>Same sampling rate and input unit</small>
            </div>
            <div className="comparison-table" role="table">
              <div className="comparison-row table-head" role="row">
                <span role="columnheader">Dataset</span>
                <span role="columnheader">Std deviation</span>
                <span role="columnheader">RMS</span>
                <span role="columnheader">Peak-to-peak</span>
                <span role="columnheader">Samples</span>
              </div>
              <div className="comparison-row" role="row">
                <span role="cell">
                  <i className="legend-line primary-line" aria-hidden="true" />
                  {data.name}
                </span>
                <span role="cell">
                  {formatValue(stats.std, 4)} {inputUnit}
                </span>
                <span role="cell">
                  {formatValue(stats.rms, 4)} {inputUnit}
                </span>
                <span role="cell">
                  {formatValue(stats.peakToPeak, 4)} {inputUnit}
                </span>
                <span role="cell">{data.values.length.toLocaleString()}</span>
              </div>
              <div className="comparison-row" role="row">
                <span role="cell">
                  <i className="legend-line compare-line" aria-hidden="true" />
                  {comparison.name}
                </span>
                <span role="cell">
                  {formatValue(comparisonStats.std, 4)} {inputUnit}
                </span>
                <span role="cell">
                  {formatValue(comparisonStats.rms, 4)} {inputUnit}
                </span>
                <span role="cell">
                  {formatValue(comparisonStats.peakToPeak, 4)} {inputUnit}
                </span>
                <span role="cell">
                  {comparison.values.length.toLocaleString()}
                </span>
              </div>
            </div>
          </section>
        ) : (
          <section className="comparison-invite panel">
            <div>
              <span className="eyebrow">A/B measurement</span>
              <strong>Compare a second capture on the same axes.</strong>
              <small>
                Useful for USB versus battery power, different SPS settings, or
                before/after hardware changes.
              </small>
            </div>
            <button
              type="button"
              className="text-button accent"
              onClick={() => {
                setComparison(createDemoData(1));
                setNotice("Demo comparison loaded");
              }}
            >
              Try demo comparison
            </button>
          </section>
        )}

        <section className="integration-panel panel">
          <div className="integration-heading">
            <div>
              <span className="eyebrow">Extension architecture</span>
              <strong>Local-first now. API-ready when you need it.</strong>
            </div>
            <span className="contract-badge">
              CONTRACT {API_CONTRACT_VERSION.toUpperCase()}
            </span>
          </div>
          <div className="integration-hooks">
            <div>
              <span className="hook-status active" aria-hidden="true" />
              <p>
                <b>Browser analysis engine</b>
                <small>Active · CSV stays on this device</small>
              </p>
            </div>
            <div>
              <span className="hook-status ready" aria-hidden="true" />
              <p>
                <b>REST analysis adapter</b>
                <small>Ready · typed request and response contract</small>
              </p>
            </div>
            <div>
              <span className="hook-status reserved" aria-hidden="true" />
              <p>
                <b>Live ADC stream</b>
                <small>Reserved · WebSocket or serial bridge</small>
              </p>
            </div>
          </div>
          <details className="api-contract">
            <summary>API integration contract</summary>
            <div>
              <code>GET /health</code>
              <code>POST /v1/analysis/spectrum</code>
              <span>
                Bearer authentication, 15 s timeout, contract-version header,
                and abort handling are prepared. No remote request is made
                until an endpoint is explicitly configured in a future update.
              </span>
            </div>
          </details>
        </section>

        <section className="diagnostics">
          <article className="diagnostic-card summary-card">
            <div className="diagnostic-heading">
              <span className="eyebrow">Automated assessment</span>
              <strong>
                {clipping
                  ? "Clipping detected"
                  : data.values.length < 128
                    ? "More samples are needed"
                    : stats.outliers > Math.max(2, data.values.length * 0.001)
                      ? "Outliers need review"
                      : "Capture is statistically stable"}
              </strong>
            </div>
            <p>
              Standard deviation is{" "}
              <b>
                {formatValue(stats.std, 4)} {inputUnit} RMS
              </b>
              . Welch averaging uses{" "}
              <b>
                {spectrum.segments} segment
                {spectrum.segments === 1 ? "" : "s"}
              </b>{" "}
              at <b>{spectrum.resolution.toFixed(4)} Hz/bin</b>.
            </p>
            <div className="assessment-grid">
              <div>
                <span>Mains coupling</span>
                <strong>
                  {mainsPeak?.point
                    ? `${mainsPeak.target} Hz · ${formatValue(mainsPeak.point.asd, 3)} ${spectralUnit}/√Hz`
                    : "Not resolved"}
                </strong>
              </div>
              <div>
                <span>Median</span>
                <strong>
                  {formatValue(stats.median, 4)} {inputUnit}
                </strong>
              </div>
              <div>
                <span>Noise span</span>
                <strong>
                  {stats.std
                    ? `${(stats.peakToPeak / stats.std).toFixed(2)} σ`
                    : "—"}
                </strong>
              </div>
            </div>
          </article>

          <article className="diagnostic-card method-card">
            <span className="eyebrow">Interpretation note</span>
            <h2>Resolution trades against averaging.</h2>
            <p>
              Larger segments separate nearby tones; shorter segments provide
              more Welch averages and a smoother noise estimate. √PSD (ASD) is
              the most useful view for comparing broadband ADC noise.
            </p>
            <div className="report-actions">
              <button type="button" className="text-button" onClick={copySummary}>
                Copy summary
              </button>
              <button
                type="button"
                className="text-button accent"
                onClick={exportReport}
              >
                Export spectrum
              </button>
            </div>
          </article>
        </section>
      </div>

      <footer>
        <span>ADC Noise Lab · Windows offline engineering workstation</span>
        <span>
          Sample standard deviation · Welch √PSD/ASD · no server upload
        </span>
      </footer>
    </main>
  );
}
