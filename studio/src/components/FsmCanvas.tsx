import React, { useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  CirclePlus,
  Maximize2,
  MousePointer2,
  Sparkles,
} from "lucide-react";
import type {
  CanvasTool,
  CompileReport,
  FsmProgram,
  Selection,
  SimFrame,
  StateNode,
  TransitionEdge,
} from "../types/fsm";

interface FsmCanvasProps {
  program: FsmProgram;
  selection: Selection;
  onSelect: (sel: Selection) => void;
  tool: CanvasTool;
  onChangeTool: (tool: CanvasTool) => void;
  onMoveState: (stateId: string, pos: [number, number]) => void;
  onAddState: (pos: [number, number]) => void;
  onAddTransition: (from: string, to: string) => void;
  onUpdateCurve: (index: number, dx: number, dy: number) => void;
  onAutoLayout: () => void;
  activeFrame: SimFrame | null;
  compileReport: CompileReport | null;
}

const NODE_RADIUS = 46;

interface EdgeGeometry {
  path: string;
  labelX: number;
  labelY: number;
  handleX: number;
  handleY: number;
  midX: number;
  midY: number;
  isSelf: boolean;
}

function computeEdgeGeometry(
  edge: TransitionEdge,
  idx: number,
  stateMap: Map<string, StateNode>,
  allEdges: TransitionEdge[],
): EdgeGeometry | null {
  const from = stateMap.get(edge.from);
  const to = stateMap.get(edge.to);
  if (!from || !to) return null;

  const [x1, y1] = from.pos;
  const [x2, y2] = to.pos;

  if (edge.from === edge.to) {
    const dx = edge.curve?.dx ?? -125;
    const dy = edge.curve?.dy ?? 0;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const px = -uy;
    const py = ux;

    const spread = 0.56;
    const sx = x1 + NODE_RADIUS * (ux * Math.cos(spread) - px * Math.sin(spread));
    const sy = y1 + NODE_RADIUS * (uy * Math.cos(spread) - py * Math.sin(spread));
    const ex = x1 + NODE_RADIUS * (ux * Math.cos(spread) + px * Math.sin(spread));
    const ey = y1 + NODE_RADIUS * (uy * Math.cos(spread) + py * Math.sin(spread));

    const reach = Math.max(85, Math.min(220, len));
    const c1x = x1 + ux * reach - px * reach * 0.58;
    const c1y = y1 + uy * reach - py * reach * 0.58;
    const c2x = x1 + ux * reach + px * reach * 0.58;
    const c2y = y1 + uy * reach + py * reach * 0.58;

    const labelX = x1 + ux * (reach * 0.88);
    const labelY = y1 + uy * (reach * 0.88) - (Math.abs(uy) < 0.35 ? 18 : 0);

    return {
      path: `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`,
      labelX,
      labelY,
      handleX: x1 + dx,
      handleY: y1 + dy,
      midX: x1,
      midY: y1,
      isSelf: true,
    };
  }

  const vx = x2 - x1;
  const vy = y2 - y1;
  const dist = Math.hypot(vx, vy) || 1;
  const ux = vx / dist;
  const uy = vy / dist;
  const nx = -uy;
  const ny = ux;

  // Auto-offset if no explicit curve and bidirectional or parallel edges exist
  let dx = edge.curve?.dx;
  let dy = edge.curve?.dy;
  if (dx === undefined || dy === undefined) {
    const hasReverse = allEdges.some(
      (e, j) => j !== idx && e.from === edge.to && e.to === edge.from,
    );
    const samePairBefore = allEdges
      .slice(0, idx)
      .filter((e) => e.from === edge.from && e.to === edge.to).length;
    const offset = (hasReverse ? -75 : 0) + samePairBefore * -45;
    dx = nx * offset;
    dy = ny * offset;
  }

  const midX = (x1 + x2) / 2;
  const midY = (y1 + y2) / 2;
  const cx = midX + dx;
  const cy = midY + dy;

  // Compute start & end clipped onto circle perimeter along tangent toward (cx, cy)
  const sdx = cx - x1;
  const sdy = cy - y1;
  const sLen = Math.hypot(sdx, sdy) || 1;
  const sx = x1 + (sdx / sLen) * NODE_RADIUS;
  const sy = y1 + (sdy / sLen) * NODE_RADIUS;

  const edx = cx - x2;
  const edy = cy - y2;
  const eLen = Math.hypot(edx, edy) || 1;
  const ex = x2 + (edx / eLen) * (NODE_RADIUS + 3);
  const ey = y2 + (edy / eLen) * (NODE_RADIUS + 3);

  // Quadratic curve midpoint at t=0.5
  const lx = 0.25 * sx + 0.5 * cx + 0.25 * ex;
  const ly = 0.25 * sy + 0.5 * cy + 0.25 * ey;

  return {
    path: `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`,
    labelX: lx,
    labelY: ly - 10,
    handleX: cx,
    handleY: cy,
    midX,
    midY,
    isSelf: false,
  };
}

export const FsmCanvas: React.FC<FsmCanvasProps> = ({
  program,
  selection,
  onSelect,
  tool,
  onChangeTool,
  onMoveState,
  onAddState,
  onAddTransition,
  onUpdateCurve,
  onAutoLayout,
  activeFrame,
  compileReport,
}) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const [pan, setPan] = useState({ x: 40, y: 30 });
  const [zoom, setZoom] = useState(1);
  const [pendingFrom, setPendingFrom] = useState<string | null>(null);
  const [cursorWorld, setCursorWorld] = useState<[number, number] | null>(null);

  const dragRef = useRef<
    | null
    | { kind: "pan"; startX: number; startY: number; origPanX: number; origPanY: number }
    | { kind: "node"; id: string; offsetX: number; offsetY: number }
    | { kind: "curve"; index: number; midX: number; midY: number }
  >(null);

  const stateMap = useMemo(() => {
    const map = new Map<string, StateNode>();
    for (const s of program.states) map.set(s.id, s);
    return map;
  }, [program.states]);

  const hwIdMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const info of compileReport?.state_map ?? []) {
      map.set(info.id, info.hw_id);
    }
    return map;
  }, [compileReport]);

  const toWorld = (clientX: number, clientY: number): [number, number] => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return [0, 0];
    return [
      (clientX - rect.left - pan.x) / zoom,
      (clientY - rect.top - pan.y) / zoom,
    ];
  };

  const handleFitView = () => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || program.states.length === 0) {
      setPan({ x: 40, y: 30 });
      setZoom(1);
      return;
    }
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const s of program.states) {
      minX = Math.min(minX, s.pos[0] - 130);
      minY = Math.min(minY, s.pos[1] - 130);
      maxX = Math.max(maxX, s.pos[0] + 130);
      maxY = Math.max(maxY, s.pos[1] + 130);
    }
    const w = Math.max(200, maxX - minX);
    const h = Math.max(200, maxY - minY);
    const nextZoom = Math.max(0.45, Math.min(1.4, Math.min(rect.width / w, rect.height / h) * 0.9));
    setZoom(nextZoom);
    setPan({
      x: rect.width / 2 - ((minX + maxX) / 2) * nextZoom,
      y: rect.height / 2 - ((minY + maxY) / 2) * nextZoom,
    });
  };

  const handleSvgPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.target !== svgRef.current && (e.target as Element).getAttribute("data-bg") !== "1") {
      return;
    }
    if (tool === "add_state") {
      const [wx, wy] = toWorld(e.clientX, e.clientY);
      onAddState([Math.round(wx / 10) * 10, Math.round(wy / 10) * 10]);
      onChangeTool("select");
      return;
    }
    if (tool === "add_transition") {
      setPendingFrom(null);
    }
    onSelect({ kind: "none" });
    dragRef.current = {
      kind: "pan",
      startX: e.clientX,
      startY: e.clientY,
      origPanX: pan.x,
      origPanY: pan.y,
    };
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const [wx, wy] = toWorld(e.clientX, e.clientY);
    if (tool === "add_transition" && pendingFrom) {
      setCursorWorld([wx, wy]);
    }

    const drag = dragRef.current;
    if (!drag) return;

    if (drag.kind === "pan") {
      setPan({
        x: drag.origPanX + (e.clientX - drag.startX),
        y: drag.origPanY + (e.clientY - drag.startY),
      });
    } else if (drag.kind === "node") {
      onMoveState(drag.id, [
        Math.round((wx - drag.offsetX) / 5) * 5,
        Math.round((wy - drag.offsetY) / 5) * 5,
      ]);
    } else if (drag.kind === "curve") {
      onUpdateCurve(
        drag.index,
        Math.round(wx - drag.midX),
        Math.round(wy - drag.midY),
      );
    }
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (dragRef.current) {
      dragRef.current = null;
      try {
        (e.currentTarget as Element).releasePointerCapture(e.pointerId);
      } catch {
        // ignore if not captured
      }
    }
  };

  const handleWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    const factor = e.deltaY > 0 ? 0.92 : 1.08;
    const nextZoom = Math.max(0.35, Math.min(2.2, zoom * factor));
    const rect = svgRef.current?.getBoundingClientRect();
    if (rect) {
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const ratio = nextZoom / zoom;
      setPan({
        x: mx - (mx - pan.x) * ratio,
        y: my - (my - pan.y) * ratio,
      });
    }
    setZoom(nextZoom);
  };

  return (
    <div className="canvas-container">
      <div className="canvas-overlay-bar">
        <button
          type="button"
          className={`btn ${tool === "select" ? "active" : ""}`}
          onClick={() => {
            setPendingFrom(null);
            onChangeTool("select");
          }}
        >
          <MousePointer2 size={13} />
          Select
        </button>
        <button
          type="button"
          className={`btn ${tool === "add_state" ? "active" : ""}`}
          onClick={() => {
            setPendingFrom(null);
            onChangeTool("add_state");
          }}
        >
          <CirclePlus size={13} />
          Add State
        </button>
        <button
          type="button"
          className={`btn ${tool === "add_transition" ? "active" : ""}`}
          onClick={() => {
            setPendingFrom(null);
            onChangeTool("add_transition");
          }}
        >
          <ArrowUpRight size={13} />
          Add Transition
        </button>
        <button type="button" className="btn" onClick={handleFitView} title="Fit diagram to view">
          <Maximize2 size={13} />
          Fit
        </button>
        <button type="button" className="btn" onClick={onAutoLayout} title="Arrange states neatly">
          <Sparkles size={13} />
          Layout
        </button>
      </div>

      <svg
        ref={svgRef}
        width="100%"
        height="100%"
        style={{ display: "block", cursor: tool === "select" ? "grab" : "crosshair" }}
        onPointerDown={handleSvgPointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onWheel={handleWheel}
      >
        <defs>
          <pattern
            id="fsm-dot-grid"
            width={24 * zoom}
            height={24 * zoom}
            patternUnits="userSpaceOnUse"
            x={pan.x}
            y={pan.y}
          >
            <circle cx={1} cy={1} r={1} fill="var(--border-strong)" opacity={0.55} />
          </pattern>
          <marker
            id="fsm-arrow"
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="var(--bubble-stroke)" />
          </marker>
          <marker
            id="fsm-arrow-selected"
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="var(--accent)" />
          </marker>
          <marker
            id="fsm-arrow-live"
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerWidth="7.5"
            markerHeight="7.5"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="var(--success)" />
          </marker>
        </defs>

        <rect width="100%" height="100%" fill="url(#fsm-dot-grid)" data-bg="1" />

        <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
          {/* Pending transition rubber-band */}
          {tool === "add_transition" && pendingFrom && cursorWorld && stateMap.get(pendingFrom) && (
            <line
              x1={stateMap.get(pendingFrom)!.pos[0]}
              y1={stateMap.get(pendingFrom)!.pos[1]}
              x2={cursorWorld[0]}
              y2={cursorWorld[1]}
              stroke="var(--accent)"
              strokeWidth={2}
              strokeDasharray="6 4"
            />
          )}

          {/* Transitions */}
          {program.transitions.map((edge, idx) => {
            const geom = computeEdgeGeometry(edge, idx, stateMap, program.transitions);
            if (!geom) return null;

            const isSelected = selection.kind === "transition" && selection.index === idx;
            const isLive = activeFrame?.matched_transition === idx;
            const stroke = isLive
              ? "var(--success)"
              : isSelected
                ? "var(--accent)"
                : "var(--bubble-stroke)";
            const marker = isLive
              ? "url(#fsm-arrow-live)"
              : isSelected
                ? "url(#fsm-arrow-selected)"
                : "url(#fsm-arrow)";

            const labelText = edge.label || edge.guard || "always";

            return (
              <g
                key={`${edge.from}-${edge.to}-${idx}`}
                style={{ cursor: "pointer" }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onSelect({ kind: "transition", index: idx });
                }}
              >
                {/* Invisible wider hit target */}
                <path d={geom.path} fill="none" stroke="transparent" strokeWidth={16} />
                <path
                  d={geom.path}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={isLive || isSelected ? 3 : 2.1}
                  markerEnd={marker}
                />

                {/* Label pill */}
                <g transform={`translate(${geom.labelX}, ${geom.labelY})`}>
                  <rect
                    x={-Math.max(30, labelText.length * 4 + 12)}
                    y={-12}
                    width={Math.max(60, labelText.length * 8 + 24)}
                    height={22}
                    rx={6}
                    fill="var(--bg-panel)"
                    stroke={isLive ? "var(--success)" : isSelected ? "var(--accent)" : "var(--border)"}
                    strokeWidth={isLive || isSelected ? 1.5 : 1}
                  />
                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    y={-1}
                    fontSize={12}
                    fontWeight={600}
                    fill="var(--text-primary)"
                  >
                    {labelText}
                  </text>
                </g>

                {/* Draggable curve handle when selected */}
                {isSelected && (
                  <g
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      dragRef.current = {
                        kind: "curve",
                        index: idx,
                        midX: geom.midX,
                        midY: geom.midY,
                      };
                      svgRef.current?.setPointerCapture(e.pointerId);
                    }}
                    style={{ cursor: "move" }}
                  >
                    <line
                      x1={geom.midX}
                      y1={geom.midY}
                      x2={geom.handleX}
                      y2={geom.handleY}
                      stroke="var(--accent)"
                      strokeDasharray="3 3"
                      strokeWidth={1}
                      opacity={0.6}
                    />
                    <circle
                      cx={geom.handleX}
                      cy={geom.handleY}
                      r={6}
                      fill="var(--accent)"
                      stroke="var(--bg-panel)"
                      strokeWidth={2}
                    />
                  </g>
                )}
              </g>
            );
          })}

          {/* States */}
          {program.states.map((st) => {
            const [cx, cy] = st.pos;
            const isInitial = st.id === program.initial_state;
            const isSelected = selection.kind === "state" && selection.id === st.id;
            const isLive = activeFrame?.state_name === st.id;
            const isPendingSrc = tool === "add_transition" && pendingFrom === st.id;
            const hwId = hwIdMap.get(st.id);

            const activeOuts = Object.entries(st.outputs)
              .filter(([, v]) => v !== 0)
              .map(([k]) => k);

            return (
              <g
                key={st.id}
                transform={`translate(${cx}, ${cy})`}
                style={{ cursor: tool === "select" ? "move" : "pointer" }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  if (tool === "add_transition") {
                    if (!pendingFrom) {
                      setPendingFrom(st.id);
                    } else {
                      onAddTransition(pendingFrom, st.id);
                      setPendingFrom(null);
                      onChangeTool("select");
                    }
                    return;
                  }
                  onSelect({ kind: "state", id: st.id });
                  const [wx, wy] = toWorld(e.clientX, e.clientY);
                  dragRef.current = {
                    kind: "node",
                    id: st.id,
                    offsetX: wx - cx,
                    offsetY: wy - cy,
                  };
                  svgRef.current?.setPointerCapture(e.pointerId);
                }}
              >
                {/* Initial state dot + arrow matching classic diagram */}
                {isInitial && (
                  <g>
                    <circle cx={0} cy={NODE_RADIUS + 42} r={8} fill="var(--bubble-stroke)" />
                    <line
                      x1={0}
                      y1={NODE_RADIUS + 34}
                      x2={0}
                      y2={NODE_RADIUS + 5}
                      stroke="var(--bubble-stroke)"
                      strokeWidth={2.2}
                      markerEnd="url(#fsm-arrow)"
                    />
                  </g>
                )}

                {/* Active simulation halo */}
                {isLive && (
                  <circle
                    r={NODE_RADIUS + 8}
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth={3}
                    opacity={0.75}
                  />
                )}

                {/* Pending transition source ring */}
                {isPendingSrc && (
                  <circle
                    r={NODE_RADIUS + 7}
                    fill="none"
                    stroke="var(--warning)"
                    strokeWidth={2.5}
                    strokeDasharray="5 3"
                  />
                )}

                {/* State bubble circle */}
                <circle
                  r={NODE_RADIUS}
                  fill="var(--bubble-fill)"
                  stroke={
                    isLive
                      ? "var(--accent)"
                      : isSelected
                        ? "var(--accent)"
                        : "var(--bubble-stroke)"
                  }
                  strokeWidth={isLive || isSelected ? 3.2 : 2.6}
                />

                {/* State label */}
                <text
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={14}
                  fontWeight={600}
                  fill="var(--text-primary)"
                >
                  {st.label || st.id}
                </text>

                {/* Hardware state ID badge */}
                {hwId !== undefined && (
                  <g transform={`translate(${NODE_RADIUS - 10}, ${-NODE_RADIUS + 8})`}>
                    <rect
                      x={-14}
                      y={-9}
                      width={28}
                      height={18}
                      rx={9}
                      fill="var(--bg-panel)"
                      stroke="var(--border-strong)"
                    />
                    <text
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize={10}
                      fontWeight={700}
                      fontFamily="var(--font-mono)"
                      fill="var(--text-secondary)"
                    >
                      S{hwId}
                    </text>
                  </g>
                )}

                {/* Moore outputs summary chip */}
                {activeOuts.length > 0 && (
                  <g transform={`translate(0, ${-NODE_RADIUS - 16})`}>
                    <rect
                      x={-Math.max(36, activeOuts.join(", ").length * 3.8 + 10)}
                      y={-10}
                      width={Math.max(72, activeOuts.join(", ").length * 7.6 + 20)}
                      height={19}
                      rx={5}
                      fill="var(--bg-panel)"
                      stroke="var(--border)"
                    />
                    <text
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize={10.5}
                      fontFamily="var(--font-mono)"
                      fill="var(--success)"
                    >
                      {activeOuts.join(" · ")}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </g>
      </svg>

      <div className="canvas-hint-bar">
        {tool === "add_state"
          ? "Click anywhere on canvas to place a new state bubble."
          : tool === "add_transition"
            ? pendingFrom
              ? `Click target state to connect from '${pendingFrom}' (click same state for self-loop).`
              : "Click source state to start a transition."
            : "Drag states to move · Drag background to pan · Scroll to zoom · Click arrow & drag handle to curve."}
      </div>
    </div>
  );
};
