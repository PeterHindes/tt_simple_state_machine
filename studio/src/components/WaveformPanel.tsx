import React, { useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Download,
  Pause,
  Play,
  RotateCcw,
  SkipBack,
  SkipForward,
  Zap,
} from "lucide-react";
import type { FsmProgram, SimFrame, SimulationResponse } from "../types/fsm";

interface WaveformPanelProps {
  program: FsmProgram;
  sim: SimulationResponse | null;
  uioInTrace: number[];
  currentCycle: number;
  isPlaying: boolean;
  playSpeedMs: number;
  includeBoot: boolean;
  busMode: boolean;
  selectedScenarioIdx: number;
  liveInjectMask: number;
  onChangeLiveInjectMask: (mask: number) => void;
  onStepInject: () => void;
  onSelectCycle: (cycle: number) => void;
  onStepBack: () => void;
  onStepForward: () => void;
  onReset: () => void;
  onTogglePlay: () => void;
  onChangeSpeed: (ms: number) => void;
  onToggleBoot: (v: boolean) => void;
  onToggleBusMode: (v: boolean) => void;
  onChangeCycleCount: (cycles: number) => void;
  onSelectScenario: (idx: number) => void;
  onClearInputs: () => void;
  onSetInputBit: (fsmStep: number, bitIdx: number, val: 0 | 1) => void;
  onSaveScenario: () => void;
  onExportVcd: () => void;
}

const LABEL_COL_W = 152;
const ROW_H = 30;
const HEADER_H = 26;

const STATE_PALETTE = [
  "#2563eb",
  "#059669",
  "#d97706",
  "#7c3aed",
  "#db2777",
  "#0891b2",
  "#4f46e5",
];

function stateColor(id: number): string {
  return STATE_PALETTE[id % STATE_PALETTE.length];
}

export const WaveformPanel: React.FC<WaveformPanelProps> = ({
  program,
  sim,
  uioInTrace,
  currentCycle,
  isPlaying,
  playSpeedMs,
  includeBoot,
  busMode,
  selectedScenarioIdx,
  liveInjectMask,
  onChangeLiveInjectMask,
  onStepInject,
  onSelectCycle,
  onStepBack,
  onStepForward,
  onReset,
  onTogglePlay,
  onChangeSpeed,
  onToggleBoot,
  onToggleBusMode,
  onChangeCycleCount,
  onSelectScenario,
  onClearInputs,
  onSetInputBit,
  onSaveScenario,
  onExportVcd,
}) => {
  const [showBusTracks, setShowBusTracks] = useState(false);
  const paintRef = useRef<{ bitIdx: number; value: 0 | 1 } | null>(null);

  const frames: SimFrame[] = sim?.frames ?? [];
  const totalFrames = frames.length;
  const colW = busMode ? 24 : 44;

  const pinList = useMemo(() => {
    const inputs: { idx: number; name: string }[] = [];
    const outputs: { idx: number; name: string }[] = [];
    for (let i = 0; i < 8; i++) {
      const cfg = program.pins[`uio${i}`];
      if (!cfg) continue;
      if (cfg.dir === "in" || cfg.dir === "in_out") {
        inputs.push({ idx: i, name: cfg.name });
      }
      if (cfg.dir === "out" || cfg.dir === "in_out") {
        outputs.push({ idx: i, name: cfg.name });
      }
    }
    return { inputs, outputs };
  }, [program.pins]);

  const rowsCount =
    2 + // CLK + STATE
    pinList.inputs.length +
    pinList.outputs.length +
    (showBusTracks ? (busMode ? 6 : 4) : 0);

  const svgWidth = Math.max(600, totalFrames * colW);
  const svgHeight = HEADER_H + rowsCount * ROW_H + 6;

  const renderLogicPath = (
    values: ("0" | "1" | "Z")[],
    yTop: number,
  ): { highPath: string; zSegments: [number, number][] } => {
    const hiY = yTop + 6;
    const loY = yTop + ROW_H - 6;
    const midY = yTop + ROW_H / 2;
    let d = "";
    let prev: "0" | "1" | "Z" | null = null;
    const zSegments: [number, number][] = [];

    values.forEach((v, i) => {
      const x0 = i * colW;
      const x1 = (i + 1) * colW;
      if (v === "Z") {
        zSegments.push([x0, x1]);
        prev = "Z";
        return;
      }
      const y = v === "1" ? hiY : loY;
      if (prev === null || prev === "Z") {
        d += `M ${x0} ${y} L ${x1} ${y} `;
      } else if (prev !== v) {
        d += `L ${x0} ${y} L ${x1} ${y} `;
      } else {
        d += `L ${x1} ${y} `;
      }
      prev = v;
    });

    void midY;
    return { highPath: d, zSegments };
  };

  let rowCursor = 0;
  const clkY = HEADER_H + rowCursor++ * ROW_H;
  const stateY = HEADER_H + rowCursor++ * ROW_H;
  const inputRows = pinList.inputs.map((p) => ({
    ...p,
    y: HEADER_H + rowCursor++ * ROW_H,
  }));
  const outputRows = pinList.outputs.map((p) => ({
    ...p,
    y: HEADER_H + rowCursor++ * ROW_H,
  }));

  const busRows: { label: string; y: number; values: string[] }[] = [];
  if (showBusTracks) {
    busRows.push({
      label: "uio_in[7:0]",
      y: HEADER_H + rowCursor++ * ROW_H,
      values: frames.map((f) => `0x${f.uio_in.toString(16).padStart(2, "0")}`),
    });
    busRows.push({
      label: "uio_out[7:0]",
      y: HEADER_H + rowCursor++ * ROW_H,
      values: frames.map((f) => `0x${f.uio_out.toString(16).padStart(2, "0")}`),
    });
    busRows.push({
      label: "uio_oe[7:0]",
      y: HEADER_H + rowCursor++ * ROW_H,
      values: frames.map((f) => `0x${f.uio_oe.toString(16).padStart(2, "0")}`),
    });
    busRows.push({
      label: "rom_addr[15:0]",
      y: HEADER_H + rowCursor++ * ROW_H,
      values: frames.map((f) => `${f.rom_addr.toString(16).padStart(4, "0")}`),
    });
    if (busMode) {
      busRows.push({
        label: "phase / uo_out",
        y: HEADER_H + rowCursor++ * ROW_H,
        values: frames.map((f) => `P${f.phase}:${f.uo_out.toString(16).padStart(2, "0")}`),
      });
      busRows.push({
        label: "ui_in[7:0]",
        y: HEADER_H + rowCursor++ * ROW_H,
        values: frames.map((f) => `${f.ui_in.toString(16).padStart(2, "0")}`),
      });
    }
  }

  return (
    <section
      className="waveform-dock"
      aria-label="Waveform simulation and stepping controls"
      onPointerUp={() => {
        paintRef.current = null;
      }}
    >
      <div className="waveform-toolbar">
        <div className="toolbar-group">
          <button
            type="button"
            className="btn icon-only"
            onClick={onReset}
            title="Reset to cycle 0"
            aria-label="Reset simulation"
          >
            <RotateCcw size={13} />
          </button>
          <button
            type="button"
            className="btn icon-only"
            onClick={onStepBack}
            title="Step Back (Left Arrow)"
            aria-label="Step back"
          >
            <SkipBack size={13} />
          </button>
          <button
            type="button"
            className={`btn ${isPlaying ? "active" : "primary"}`}
            onClick={onTogglePlay}
            title="Play / Pause (Space)"
          >
            {isPlaying ? <Pause size={13} /> : <Play size={13} />}
            {isPlaying ? "Pause" : "Run"}
          </button>
          <button
            type="button"
            className="btn icon-only"
            onClick={onStepForward}
            title="Step Forward (Right Arrow)"
            aria-label="Step forward"
          >
            <SkipForward size={13} />
          </button>

          <select
            className="select"
            style={{ width: 64 }}
            value={playSpeedMs}
            onChange={(e) => onChangeSpeed(Number(e.target.value))}
            aria-label="Playback speed"
          >
            <option value={900}>0.5x</option>
            <option value={450}>1x</option>
            <option value={220}>2x</option>
            <option value={90}>5x</option>
          </select>

          <span className="mono" style={{ fontSize: 11.5, padding: "0 4px" }}>
            Cycle {totalFrames > 0 ? currentCycle : 0}/{Math.max(0, totalFrames - 1)}
          </span>
        </div>

        {/* Live Input Injector */}
        {pinList.inputs.length > 0 && (
          <div className="toolbar-group">
            <span className="muted" style={{ fontSize: 11, fontWeight: 600 }}>
              Live Inputs:
            </span>
            {pinList.inputs.map((pin) => {
              const active = ((liveInjectMask >> pin.idx) & 1) !== 0;
              return (
                <button
                  key={pin.idx}
                  type="button"
                  className={`btn ${active ? "active" : ""}`}
                  style={{ height: 24, padding: "0 8px", fontSize: 11 }}
                  onClick={() =>
                    onChangeLiveInjectMask(liveInjectMask ^ (1 << pin.idx))
                  }
                  title={`Toggle ${pin.name} (uio${pin.idx}) for next Step+Inject`}
                >
                  {pin.name}={active ? "1" : "0"}
                </button>
              );
            })}
            <button
              type="button"
              className="btn"
              style={{ height: 24, padding: "0 8px", fontSize: 11 }}
              onClick={onStepInject}
              title="Apply live input switches at current cycle and advance 1 cycle"
            >
              <Zap size={12} />
              Step+Inject
            </button>
          </div>
        )}

        <div className="toolbar-group">
          <div className="segmented">
            <button
              type="button"
              className={!busMode ? "active" : ""}
              onClick={() => onToggleBusMode(false)}
            >
              FSM Steps
            </button>
            <button
              type="button"
              className={busMode ? "active" : ""}
              onClick={() => onToggleBusMode(true)}
            >
              TT 9-Phase Bus
            </button>
          </div>

          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              fontSize: 11.5,
              cursor: "pointer",
            }}
          >
            <input
              type="checkbox"
              checked={includeBoot}
              onChange={(e) => onToggleBoot(e.target.checked)}
            />
            Boot
          </label>

          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              fontSize: 11.5,
            }}
          >
            Cycles
            <input
              className="input mono"
              type="number"
              min={4}
              max={64}
              style={{ width: 52, height: 24 }}
              value={uioInTrace.length}
              onChange={(e) =>
                onChangeCycleCount(
                  Math.max(4, Math.min(64, Number(e.target.value) || 16)),
                )
              }
            />
          </label>

          {program.simulation.stimuli.length > 0 && (
            <select
              className="select"
              style={{ width: 170, height: 24 }}
              value={selectedScenarioIdx}
              onChange={(e) => onSelectScenario(Number(e.target.value))}
              aria-label="Stimulus preset"
            >
              {program.simulation.stimuli.map((s, idx) => (
                <option key={idx} value={idx}>
                  {s.name}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            className="btn"
            style={{ height: 24, padding: "0 8px", fontSize: 11 }}
            onClick={onSaveScenario}
            title="Store current input trace back into TOML [simulation.stimuli]"
          >
            Save Trace
          </button>
          <button
            type="button"
            className="btn"
            style={{ height: 24, padding: "0 8px", fontSize: 11 }}
            onClick={onClearInputs}
          >
            Clear
          </button>
          <button
            type="button"
            className="btn"
            style={{ height: 24, padding: "0 8px", fontSize: 11 }}
            onClick={onExportVcd}
          >
            <Download size={12} />
            VCD
          </button>
        </div>
      </div>

      <div className="waveform-body scroller" style={{ display: "flex" }}>
        {/* Left Signal Name Gutter */}
        <div
          style={{
            width: LABEL_COL_W,
            flexShrink: 0,
            borderRight: "1px solid var(--border)",
            background: "var(--bg-panel)",
            position: "sticky",
            left: 0,
            zIndex: 3,
          }}
        >
          <div
            style={{
              height: HEADER_H,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "0 8px",
              borderBottom: "1px solid var(--border)",
              fontSize: 11,
              fontWeight: 700,
              color: "var(--text-muted)",
            }}
          >
            <span>SIGNAL</span>
            <button
              type="button"
              onClick={() => setShowBusTracks((v) => !v)}
              style={{
                border: "none",
                background: "transparent",
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 2,
                fontSize: 10.5,
                color: "var(--accent)",
                padding: 0,
              }}
            >
              {showBusTracks ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              Bus
            </button>
          </div>

          <div className="wf-label-row" style={gutterRowStyle}>
            <span className="mono">clk</span>
            <span className="muted" style={{ fontSize: 10 }}>
              CLK
            </span>
          </div>

          <div className="wf-label-row" style={gutterRowStyle}>
            <span className="mono">state_reg</span>
            <span className="muted" style={{ fontSize: 10 }}>
              BUS
            </span>
          </div>

          {inputRows.map((r) => (
            <div key={`lbl-in-${r.idx}`} style={gutterRowStyle}>
              <span className="mono" style={{ color: "var(--accent)", fontWeight: 600 }}>
                {r.name}
              </span>
              <span className="mono muted" style={{ fontSize: 10 }}>
                IN uio{r.idx}
              </span>
            </div>
          ))}

          {outputRows.map((r) => (
            <div key={`lbl-out-${r.idx}`} style={gutterRowStyle}>
              <span className="mono" style={{ color: "var(--success)", fontWeight: 600 }}>
                {r.name}
              </span>
              <span className="mono muted" style={{ fontSize: 10 }}>
                OUT uio{r.idx}
              </span>
            </div>
          ))}

          {busRows.map((r) => (
            <div key={`lbl-bus-${r.label}`} style={gutterRowStyle}>
              <span className="mono muted">{r.label}</span>
            </div>
          ))}
        </div>

        {/* Right Interactive SVG Waveforms */}
        <div style={{ flex: 1, minWidth: 0 }}>
          <svg
            width={svgWidth}
            height={svgHeight}
            style={{ display: "block", userSelect: "none" }}
          >
            {/* Cycle column backgrounds & header ruler */}
            {frames.map((frame, i) => {
              const x = i * colW;
              const isCur = i === currentCycle;
              const showLabel = !busMode || i % 9 === 0;
              return (
                <g key={`hdr-${i}`}>
                  <rect
                    x={x}
                    y={0}
                    width={colW}
                    height={svgHeight}
                    fill={
                      isCur
                        ? "var(--accent-soft)"
                        : i % 2 === 0
                          ? "transparent"
                          : "rgba(128,128,128,0.035)"
                    }
                    opacity={isCur ? 0.45 : 1}
                    onPointerDown={() => onSelectCycle(i)}
                    style={{ cursor: "pointer" }}
                  />
                  <line
                    x1={x}
                    y1={0}
                    x2={x}
                    y2={svgHeight}
                    stroke="var(--border)"
                    strokeWidth={busMode && i % 9 !== 0 ? 0.5 : 1}
                    opacity={busMode && i % 9 !== 0 ? 0.4 : 0.7}
                  />
                  {showLabel && (
                    <text
                      x={x + 4}
                      y={16}
                      fontSize={10.5}
                      fontFamily="var(--font-mono)"
                      fill={isCur ? "var(--accent)" : "var(--text-muted)"}
                      fontWeight={isCur ? 700 : 400}
                    >
                      {busMode ? `S${frame.fsm_step}` : `${i}`}
                    </text>
                  )}
                </g>
              );
            })}

            <line
              x1={0}
              y1={HEADER_H}
              x2={svgWidth}
              y2={HEADER_H}
              stroke="var(--border)"
            />

            {/* CLK trace */}
            <path
              d={frames
                .map((_, i) => {
                  const x0 = i * colW;
                  const xm = x0 + colW / 2;
                  const x1 = x0 + colW;
                  const hi = clkY + 7;
                  const lo = clkY + ROW_H - 7;
                  return `M ${x0} ${lo} L ${x0} ${hi} L ${xm} ${hi} L ${xm} ${lo} L ${x1} ${lo}`;
                })
                .join(" ")}
              fill="none"
              stroke="var(--text-muted)"
              strokeWidth={1.3}
            />

            {/* STATE bus */}
            {frames.map((frame, i) => {
              const x = i * colW;
              const col = stateColor(frame.state_id);
              const showText = !busMode || frame.phase === 0;
              return (
                <g
                  key={`st-${i}`}
                  onPointerDown={() => onSelectCycle(i)}
                  style={{ cursor: "pointer" }}
                >
                  <rect
                    x={x + 1}
                    y={stateY + 4}
                    width={Math.max(2, colW - 2)}
                    height={ROW_H - 8}
                    rx={4}
                    fill={col}
                    fillOpacity={0.18}
                    stroke={col}
                    strokeWidth={1.2}
                  />
                  {showText && (
                    <text
                      x={x + 6}
                      y={stateY + ROW_H / 2 + 1}
                      dominantBaseline="central"
                      fontSize={10.5}
                      fontWeight={700}
                      fontFamily="var(--font-mono)"
                      fill="var(--text-primary)"
                    >
                      {frame.state_name.slice(0, busMode ? 10 : 6)}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Editable Input Tracks */}
            {inputRows.map((row) => {
              const vals = frames.map((f) =>
                ((f.uio_in >> row.idx) & 1) !== 0 ? ("1" as const) : ("0" as const),
              );
              const { highPath } = renderLogicPath(vals, row.y);
              return (
                <g key={`in-${row.idx}`}>
                  <line
                    x1={0}
                    y1={row.y + ROW_H}
                    x2={svgWidth}
                    y2={row.y + ROW_H}
                    stroke="var(--border)"
                    opacity={0.45}
                  />
                  <path
                    d={highPath}
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth={2.2}
                  />
                  {/* Interactive click/drag cells per cycle */}
                  {frames.map((frame, i) => {
                    const bitVal = ((frame.uio_in >> row.idx) & 1) as 0 | 1;
                    return (
                      <rect
                        key={`cell-${row.idx}-${i}`}
                        x={i * colW}
                        y={row.y}
                        width={colW}
                        height={ROW_H}
                        fill="transparent"
                        style={{ cursor: "pointer" }}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          const nextVal: 0 | 1 = bitVal === 1 ? 0 : 1;
                          paintRef.current = { bitIdx: row.idx, value: nextVal };
                          onSetInputBit(frame.fsm_step, row.idx, nextVal);
                          onSelectCycle(i);
                        }}
                        onPointerEnter={() => {
                          if (paintRef.current && paintRef.current.bitIdx === row.idx) {
                            onSetInputBit(frame.fsm_step, row.idx, paintRef.current.value);
                          }
                        }}
                      />
                    );
                  })}
                </g>
              );
            })}

            {/* Output Tracks */}
            {outputRows.map((row) => {
              const vals = frames.map((f) => {
                const oe = ((f.uio_oe >> row.idx) & 1) !== 0;
                if (!oe) return "Z" as const;
                return ((f.uio_out >> row.idx) & 1) !== 0
                  ? ("1" as const)
                  : ("0" as const);
              });
              const { highPath, zSegments } = renderLogicPath(vals, row.y);
              return (
                <g key={`out-${row.idx}`}>
                  <line
                    x1={0}
                    y1={row.y + ROW_H}
                    x2={svgWidth}
                    y2={row.y + ROW_H}
                    stroke="var(--border)"
                    opacity={0.45}
                  />
                  {zSegments.map(([x0, x1], zi) => (
                    <line
                      key={zi}
                      x1={x0}
                      y1={row.y + ROW_H / 2}
                      x2={x1}
                      y2={row.y + ROW_H / 2}
                      stroke="var(--warning)"
                      strokeWidth={1.6}
                      strokeDasharray="4 3"
                    />
                  ))}
                  <path
                    d={highPath}
                    fill="none"
                    stroke="var(--success)"
                    strokeWidth={2.2}
                  />
                </g>
              );
            })}

            {/* Optional Hardware Bus Tracks */}
            {busRows.map((row) => (
              <g key={`bus-${row.label}`}>
                <line
                  x1={0}
                  y1={row.y + ROW_H}
                  x2={svgWidth}
                  y2={row.y + ROW_H}
                  stroke="var(--border)"
                  opacity={0.45}
                />
                {row.values.map((txt, i) => (
                  <text
                    key={i}
                    x={i * colW + 4}
                    y={row.y + ROW_H / 2 + 1}
                    dominantBaseline="central"
                    fontSize={10}
                    fontFamily="var(--font-mono)"
                    fill="var(--text-secondary)"
                  >
                    {txt}
                  </text>
                ))}
              </g>
            ))}

            {/* Playhead Cursor */}
            {totalFrames > 0 && (
              <line
                x1={currentCycle * colW + colW / 2}
                y1={0}
                x2={currentCycle * colW + colW / 2}
                y2={svgHeight}
                stroke="var(--danger)"
                strokeWidth={1.8}
                pointerEvents="none"
              />
            )}
          </svg>
        </div>
      </div>
    </section>
  );
};

const gutterRowStyle: React.CSSProperties = {
  height: ROW_H,
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  padding: "0 8px",
  borderBottom: "1px solid var(--border)",
  fontSize: 11.5,
  boxSizing: "border-box",
};
