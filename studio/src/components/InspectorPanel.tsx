import React, { useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { getRomSlice } from "../api/tauri";
import type {
  AdderMode,
  CompileReport,
  ConditionSource,
  FsmProgram,
  IoSelMode,
  PinDir,
  RomSpanEntry,
  Selection,
  SimFrame,
  StateNode,
  TransitionEdge,
  WriteSrc,
} from "../types/fsm";

interface InspectorPanelProps {
  program: FsmProgram;
  selection: Selection;
  onUpdateProgram: (updater: (prev: FsmProgram) => FsmProgram) => void;
  onSelect: (sel: Selection) => void;
  activeFrame: SimFrame | null;
  prevFrame: SimFrame | null;
  compileReport: CompileReport | null;
}

type InspectorTab = "properties" | "core" | "bitstream";

const ADDER_LABELS = [
  "ADD_IMM",
  "SUB_IMM",
  "SHL_0",
  "SHL_C",
  "SHL_WBIT",
  "ADD_OP_B",
  "SUB_OP_B",
  "LOAD_OP_B",
];

const COND_LABELS = ["RBANK", "WORLD", "WBIT", "FLAG_C"];
const WR_SRC_LABELS = ["IMM", "ADDER", "RBANK", "WORLD"];

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  program,
  selection,
  onUpdateProgram,
  onSelect,
  activeFrame,
  prevFrame,
  compileReport,
}) => {
  const [tab, setTab] = useState<InspectorTab>("properties");
  const [romStateId, setRomStateId] = useState<number>(2);
  const [romSpans, setRomSpans] = useState<RomSpanEntry[]>([]);

  useEffect(() => {
    if (compileReport?.state_map?.length) {
      const firstUser = compileReport.state_map.find((s) => !s.is_boot);
      if (firstUser && romStateId >= compileReport.total_hw_states) {
        setRomStateId(firstUser.hw_id);
      }
    }
  }, [compileReport, romStateId]);

  useEffect(() => {
    if (tab !== "bitstream" || !compileReport?.ok) return;
    getRomSlice(romStateId)
      .then(setRomSpans)
      .catch(() => setRomSpans([]));
  }, [tab, romStateId, compileReport]);

  const pinEntries = Array.from({ length: 8 }, (_, idx) => {
    const key = `uio${idx}`;
    return { idx, key, cfg: program.pins[key] };
  });

  const outputPins = pinEntries.filter((p) => p.cfg && p.cfg.dir !== "in");
  const inputPins = pinEntries.filter((p) => p.cfg && p.cfg.dir !== "out");

  const selectedState =
    selection.kind === "state"
      ? program.states.find((s) => s.id === selection.id) ?? null
      : null;

  const selectedEdge =
    selection.kind === "transition"
      ? program.transitions[selection.index] ?? null
      : null;

  const updateState = (id: string, patch: Partial<StateNode>) => {
    onUpdateProgram((prev) => ({
      ...prev,
      states: prev.states.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    }));
  };

  const renameState = (oldId: string, newIdRaw: string) => {
    const newId = newIdRaw.trim();
    if (!newId || newId === oldId || program.states.some((s) => s.id === newId)) {
      return;
    }
    onUpdateProgram((prev) => ({
      ...prev,
      initial_state: prev.initial_state === oldId ? newId : prev.initial_state,
      states: prev.states.map((s) =>
        s.id === oldId
          ? { ...s, id: newId, label: s.label === oldId ? newId : s.label }
          : s,
      ),
      transitions: prev.transitions.map((t) => ({
        ...t,
        from: t.from === oldId ? newId : t.from,
        to: t.to === oldId ? newId : t.to,
      })),
    }));
    onSelect({ kind: "state", id: newId });
  };

  const deleteState = (id: string) => {
    onUpdateProgram((prev) => {
      const remaining = prev.states.filter((s) => s.id !== id);
      return {
        ...prev,
        initial_state:
          prev.initial_state === id ? remaining[0]?.id ?? "" : prev.initial_state,
        states: remaining,
        transitions: prev.transitions.filter((t) => t.from !== id && t.to !== id),
      };
    });
    onSelect({ kind: "none" });
  };

  const updateEdge = (index: number, patch: Partial<TransitionEdge>) => {
    onUpdateProgram((prev) => ({
      ...prev,
      transitions: prev.transitions.map((t, i) =>
        i === index ? { ...t, ...patch } : t,
      ),
    }));
  };

  const deleteEdge = (index: number) => {
    onUpdateProgram((prev) => ({
      ...prev,
      transitions: prev.transitions.filter((_, i) => i !== index),
    }));
    onSelect({ kind: "none" });
  };

  return (
    <aside className="inspector-pane" aria-label="Inspector and hardware state">
      <div className="tabs-bar" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "properties"}
          className={tab === "properties" ? "active" : ""}
          onClick={() => setTab("properties")}
        >
          Properties
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "core"}
          className={tab === "core" ? "active" : ""}
          onClick={() => setTab("core")}
        >
          Core State
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "bitstream"}
          className={tab === "bitstream" ? "active" : ""}
          onClick={() => setTab("bitstream")}
        >
          Bitstream
        </button>
      </div>

      <div className="inspector-body scroller">
        {tab === "properties" && selectedState && (
          <>
            <div className="section-card">
              <div className="section-title">
                <span>State Bubble</span>
                <button
                  type="button"
                  className="btn danger"
                  style={{ height: 22, padding: "0 7px", fontSize: 11 }}
                  onClick={() => deleteState(selectedState.id)}
                  disabled={program.states.length <= 1}
                >
                  <Trash2 size={12} />
                  Delete
                </button>
              </div>

              <div className="field-row">
                <label className="field-label">State ID</label>
                <input
                  className="input mono"
                  defaultValue={selectedState.id}
                  key={`id-${selectedState.id}`}
                  onBlur={(e) => renameState(selectedState.id, e.target.value)}
                />
              </div>

              <div className="field-row">
                <label className="field-label">Display Label</label>
                <input
                  className="input"
                  value={selectedState.label}
                  onChange={(e) =>
                    updateState(selectedState.id, { label: e.target.value })
                  }
                />
              </div>

              <label className="field-row inline" style={{ cursor: "pointer" }}>
                <span className="field-label">Initial State (Reset Entry)</span>
                <input
                  type="checkbox"
                  checked={program.initial_state === selectedState.id}
                  onChange={(e) => {
                    if (e.target.checked) {
                      onUpdateProgram((prev) => ({
                        ...prev,
                        initial_state: selectedState.id,
                      }));
                    }
                  }}
                />
              </label>

              <div className="field-row">
                <label className="field-label">Condition Source (`cond_sel`)</label>
                <select
                  className="select"
                  value={selectedState.condition}
                  onChange={(e) =>
                    updateState(selectedState.id, {
                      condition: e.target.value as ConditionSource,
                    })
                  }
                >
                  <option value="world">World Bus (`uio_in[7:0]`)</option>
                  <option value="world_bit">Single Input Bit (`world_bit`)</option>
                  <option value="rbank">Register Bank (`R[rd_reg]`)</option>
                  <option value="flag_c">Adder Carry Flag (`flag_c`)</option>
                </select>
              </div>

              {selectedState.condition === "rbank" && (
                <div className="field-row">
                  <label className="field-label">Read Register (`rd_reg`)</label>
                  <input
                    className="input mono"
                    type="number"
                    min={0}
                    max={15}
                    value={selectedState.rd_reg}
                    onChange={(e) =>
                      updateState(selectedState.id, {
                        rd_reg: Math.max(0, Math.min(15, Number(e.target.value) || 0)),
                      })
                    }
                  />
                </div>
              )}

              {selectedState.condition === "world_bit" && (
                <div className="field-row">
                  <label className="field-label">Input Mux Bit (`in_bit`, 0..7)</label>
                  <input
                    className="input mono"
                    type="number"
                    min={0}
                    max={7}
                    value={selectedState.in_bit ?? 0}
                    onChange={(e) =>
                      updateState(selectedState.id, {
                        in_bit: Math.max(0, Math.min(7, Number(e.target.value) || 0)),
                      })
                    }
                  />
                </div>
              )}
            </div>

            <div className="section-card">
              <div className="section-title">Moore Outputs (In State)</div>
              {outputPins.length === 0 ? (
                <span className="muted" style={{ fontSize: 12 }}>
                  No output pins declared. Configure `uio0..7` in Program properties.
                </span>
              ) : (
                outputPins.map(({ key, cfg }) => (
                  <label
                    key={key}
                    className="field-row inline"
                    style={{ cursor: "pointer" }}
                  >
                    <span className="field-label">
                      <span className="mono">{key}</span> · {cfg!.name}
                    </span>
                    <input
                      type="checkbox"
                      checked={(selectedState.outputs[cfg!.name] ?? 0) !== 0}
                      onChange={(e) => {
                        const nextOutputs = { ...selectedState.outputs };
                        nextOutputs[cfg!.name] = e.target.checked ? 1 : 0;
                        updateState(selectedState.id, { outputs: nextOutputs });
                      }}
                    />
                  </label>
                ))
              )}
            </div>
          </>
        )}

        {tab === "properties" && selectedEdge && selection.kind === "transition" && (
          <>
            <div className="section-card">
              <div className="section-title">
                <span>Transition Edge</span>
                <button
                  type="button"
                  className="btn danger"
                  style={{ height: 22, padding: "0 7px", fontSize: 11 }}
                  onClick={() => deleteEdge(selection.index)}
                >
                  <Trash2 size={12} />
                  Delete
                </button>
              </div>

              <div className="field-row inline">
                <div className="field-row" style={{ flex: 1 }}>
                  <label className="field-label">From</label>
                  <select
                    className="select"
                    value={selectedEdge.from}
                    onChange={(e) =>
                      updateEdge(selection.index, { from: e.target.value })
                    }
                  >
                    {program.states.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.id}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field-row" style={{ flex: 1 }}>
                  <label className="field-label">To</label>
                  <select
                    className="select"
                    value={selectedEdge.to}
                    onChange={(e) =>
                      updateEdge(selection.index, { to: e.target.value })
                    }
                  >
                    {program.states.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.id}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="field-row">
                <label className="field-label">Diagram Label</label>
                <input
                  className="input"
                  value={selectedEdge.label}
                  onChange={(e) =>
                    updateEdge(selection.index, { label: e.target.value })
                  }
                />
              </div>

              <div className="field-row">
                <label className="field-label">Guard Expression</label>
                <input
                  className="input mono"
                  value={selectedEdge.guard}
                  placeholder="e.g. Coin == 1 && Push == 0"
                  onChange={(e) =>
                    updateEdge(selection.index, { guard: e.target.value })
                  }
                />
                <div className="chip-row">
                  {inputPins.map((p) => (
                    <button
                      key={p.key}
                      type="button"
                      className="chip-btn"
                      onClick={() =>
                        updateEdge(selection.index, {
                          guard: selectedEdge.guard
                            ? `${selectedEdge.guard} && ${p.cfg!.name} == 1`
                            : `${p.cfg!.name} == 1`,
                        })
                      }
                    >
                      +{p.cfg!.name}==1
                    </button>
                  ))}
                  <button
                    type="button"
                    className="chip-btn"
                    onClick={() =>
                      updateEdge(selection.index, { guard: "always" })
                    }
                  >
                    always
                  </button>
                </div>
              </div>

              <div className="field-row">
                <label className="field-label">Priority (lower matches first)</label>
                <input
                  className="input mono"
                  type="number"
                  value={selectedEdge.priority}
                  onChange={(e) =>
                    updateEdge(selection.index, {
                      priority: Number(e.target.value) || 1,
                    })
                  }
                />
              </div>
            </div>

            <div className="section-card">
              <div className="section-title">
                <span>Mealy Output Override</span>
                {selectedEdge.outputs ? (
                  <button
                    type="button"
                    className="chip-btn"
                    onClick={() =>
                      updateEdge(selection.index, { outputs: null })
                    }
                  >
                    Clear Override
                  </button>
                ) : (
                  <button
                    type="button"
                    className="chip-btn"
                    onClick={() => {
                      const target = program.states.find(
                        (s) => s.id === selectedEdge.to,
                      );
                      updateEdge(selection.index, {
                        outputs: { ...(target?.outputs ?? {}) },
                      });
                    }}
                  >
                    Enable
                  </button>
                )}
              </div>

              {selectedEdge.outputs ? (
                outputPins.map(({ key, cfg }) => (
                  <label
                    key={key}
                    className="field-row inline"
                    style={{ cursor: "pointer" }}
                  >
                    <span className="field-label">
                      <span className="mono">{key}</span> · {cfg!.name}
                    </span>
                    <input
                      type="checkbox"
                      checked={(selectedEdge.outputs?.[cfg!.name] ?? 0) !== 0}
                      onChange={(e) =>
                        updateEdge(selection.index, {
                          outputs: {
                            ...selectedEdge.outputs,
                            [cfg!.name]: e.target.checked ? 1 : 0,
                          },
                        })
                      }
                    />
                  </label>
                ))
              ) : (
                <span className="muted" style={{ fontSize: 11.5 }}>
                  Inherits Moore outputs from target state `{selectedEdge.to}`.
                </span>
              )}
            </div>

            <div className="section-card">
              <div className="section-title">
                <span>Hardware Action (R Bank / Adder)</span>
                <input
                  type="checkbox"
                  checked={Boolean(selectedEdge.action)}
                  onChange={(e) =>
                    updateEdge(selection.index, {
                      action: e.target.checked
                        ? {
                            wr_en: true,
                            wr_reg: 0,
                            wr_src: "adder",
                            imm: 1,
                            adder: "add_imm",
                            io_mode: "hold",
                            flag_we: false,
                          }
                        : null,
                    })
                  }
                />
              </div>

              {selectedEdge.action && (
                <>
                  <label className="field-row inline">
                    <span className="field-label">Write Enable (`wr_en`)</span>
                    <input
                      type="checkbox"
                      checked={selectedEdge.action.wr_en}
                      onChange={(e) =>
                        updateEdge(selection.index, {
                          action: {
                            ...selectedEdge.action!,
                            wr_en: e.target.checked,
                          },
                        })
                      }
                    />
                  </label>
                  <div className="field-row inline">
                    <div className="field-row" style={{ flex: 1 }}>
                      <label className="field-label">`wr_reg`</label>
                      <input
                        className="input mono"
                        type="number"
                        min={0}
                        max={15}
                        value={selectedEdge.action.wr_reg}
                        onChange={(e) =>
                          updateEdge(selection.index, {
                            action: {
                              ...selectedEdge.action!,
                              wr_reg: Math.max(0, Math.min(15, Number(e.target.value) || 0)),
                            },
                          })
                        }
                      />
                    </div>
                    <div className="field-row" style={{ flex: 1 }}>
                      <label className="field-label">`imm8`</label>
                      <input
                        className="input mono"
                        type="number"
                        min={0}
                        max={255}
                        value={selectedEdge.action.imm}
                        onChange={(e) =>
                          updateEdge(selection.index, {
                            action: {
                              ...selectedEdge.action!,
                              imm: Math.max(0, Math.min(255, Number(e.target.value) || 0)),
                            },
                          })
                        }
                      />
                    </div>
                  </div>
                  <div className="field-row">
                    <label className="field-label">Write Mux (`wr_src`)</label>
                    <select
                      className="select"
                      value={selectedEdge.action.wr_src}
                      onChange={(e) =>
                        updateEdge(selection.index, {
                          action: {
                            ...selectedEdge.action!,
                            wr_src: e.target.value as WriteSrc,
                          },
                        })
                      }
                    >
                      <option value="imm">imm8</option>
                      <option value="adder">adder_sum</option>
                      <option value="rbank">rbank_rd_val</option>
                      <option value="world">uio_in</option>
                    </select>
                  </div>
                  <div className="field-row">
                    <label className="field-label">Adder Mode</label>
                    <select
                      className="select"
                      value={selectedEdge.action.adder}
                      onChange={(e) =>
                        updateEdge(selection.index, {
                          action: {
                            ...selectedEdge.action!,
                            adder: e.target.value as AdderMode,
                          },
                        })
                      }
                    >
                      <option value="add_imm">ADD_IMM (a + imm8)</option>
                      <option value="sub_imm">SUB_IMM (a - imm8)</option>
                      <option value="shl0">SHL_0 (a &lt;&lt; 1 | 0)</option>
                      <option value="shl_c">SHL_C (a &lt;&lt; 1 | flag_c)</option>
                      <option value="shl_wbit">SHL_WBIT (a &lt;&lt; 1 | wbit)</option>
                      <option value="add_op_b">ADD_OP_B (a + op_b)</option>
                      <option value="sub_op_b">SUB_OP_B (a - op_b)</option>
                      <option value="load_op_b">LOAD_OP_B (op_b &lt;= a)</option>
                    </select>
                  </div>
                  <div className="field-row">
                    <label className="field-label">I/O Mux Mode</label>
                    <select
                      className="select"
                      value={selectedEdge.action.io_mode}
                      onChange={(e) =>
                        updateEdge(selection.index, {
                          action: {
                            ...selectedEdge.action!,
                            io_mode: e.target.value as IoSelMode,
                          },
                        })
                      }
                    >
                      <option value="hold">IO_HOLD</option>
                      <option value="set_out">IO_SET_OUT</option>
                      <option value="set_in">IO_SET_IN</option>
                      <option value="set_oe">IO_SET_OE</option>
                    </select>
                  </div>
                </>
              )}
            </div>
          </>
        )}

        {tab === "properties" && !selectedState && !selectedEdge && (
          <>
            <div className="section-card">
              <div className="section-title">Program Metadata</div>
              <div className="field-row">
                <label className="field-label">Program Name</label>
                <input
                  className="input"
                  value={program.name}
                  onChange={(e) =>
                    onUpdateProgram((prev) => ({ ...prev, name: e.target.value }))
                  }
                />
              </div>
              <div className="field-row">
                <label className="field-label">Target Hardware Core</label>
                <select
                  className="select"
                  value={program.target}
                  onChange={(e) =>
                    onUpdateProgram((prev) => ({ ...prev, target: e.target.value }))
                  }
                >
                  <option value="tt_um_peterhindes_state_machine">
                    tt_um_peterhindes_state_machine (Tiny Tapeout 9-cycle)
                  </option>
                  <option value="state_machine_core">
                    state_machine_core (FPGA 1-cycle)
                  </option>
                </select>
              </div>
              <div className="field-row inline">
                <div className="field-row" style={{ flex: 1 }}>
                  <label className="field-label">`out_reg`</label>
                  <input
                    className="input mono"
                    type="number"
                    min={0}
                    max={15}
                    value={program.registers.out_reg}
                    onChange={(e) =>
                      onUpdateProgram((prev) => ({
                        ...prev,
                        registers: {
                          ...prev.registers,
                          out_reg: Math.max(0, Math.min(15, Number(e.target.value) || 0)),
                        },
                      }))
                    }
                  />
                </div>
                <div className="field-row" style={{ flex: 1 }}>
                  <label className="field-label">`oe_reg`</label>
                  <input
                    className="input mono"
                    type="number"
                    min={0}
                    max={15}
                    value={program.registers.oe_reg}
                    onChange={(e) =>
                      onUpdateProgram((prev) => ({
                        ...prev,
                        registers: {
                          ...prev.registers,
                          oe_reg: Math.max(0, Math.min(15, Number(e.target.value) || 0)),
                        },
                      }))
                    }
                  />
                </div>
              </div>
            </div>

            <div className="section-card">
              <div className="section-title">World Bus Pinout (`uio[7:0]`)</div>
              {pinEntries.map(({ key, cfg }) => (
                <div
                  key={key}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "46px minmax(0, 1fr) 74px",
                    gap: 6,
                    alignItems: "center",
                  }}
                >
                  <span className="mono muted" style={{ fontSize: 11.5 }}>
                    {key}
                  </span>
                  <input
                    className="input"
                    placeholder="unused"
                    value={cfg?.name ?? ""}
                    onChange={(e) => {
                      const val = e.target.value;
                      onUpdateProgram((prev) => {
                        const nextPins = { ...prev.pins };
                        if (!val.trim()) {
                          delete nextPins[key];
                        } else {
                          nextPins[key] = {
                            name: val,
                            dir: cfg?.dir ?? "in",
                            description: cfg?.description ?? "",
                          };
                        }
                        return { ...prev, pins: nextPins };
                      });
                    }}
                  />
                  <select
                    className="select"
                    disabled={!cfg}
                    value={cfg?.dir ?? "in"}
                    onChange={(e) => {
                      if (!cfg) return;
                      onUpdateProgram((prev) => ({
                        ...prev,
                        pins: {
                          ...prev.pins,
                          [key]: { ...cfg, dir: e.target.value as PinDir },
                        },
                      }));
                    }}
                  >
                    <option value="in">in</option>
                    <option value="out">out</option>
                    <option value="in_out">inout</option>
                  </select>
                </div>
              ))}
            </div>
          </>
        )}

        {tab === "core" && (
          <>
            {!activeFrame ? (
              <div className="section-card muted">
                No simulation frame selected. Run or step the waveform to inspect live
                registers.
              </div>
            ) : (
              <>
                <div className="section-card">
                  <div className="section-title">
                    <span>Active Execution Frame</span>
                    <span className="mono">
                      C{activeFrame.cycle} · P{activeFrame.phase}
                    </span>
                  </div>
                  <div className="field-row inline">
                    <span className="field-label">Current State</span>
                    <span className="mono" style={{ fontWeight: 700 }}>
                      {activeFrame.state_name} (0x
                      {activeFrame.state_id.toString(16).padStart(2, "0")})
                    </span>
                  </div>
                  <div className="field-row inline">
                    <span className="field-label">Next State</span>
                    <span className="mono">
                      {activeFrame.next_state_name} (0x
                      {activeFrame.next_state_id.toString(16).padStart(2, "0")})
                    </span>
                  </div>
                  <div className="field-row inline">
                    <span className="field-label">ROM Address</span>
                    <span className="mono">
                      0x{activeFrame.rom_addr.toString(16).padStart(4, "0")} (cond=0x
                      {activeFrame.cond_byte.toString(16).padStart(2, "0")})
                    </span>
                  </div>
                  <div className="field-row inline">
                    <span className="field-label">ROM Word (36b)</span>
                    <span className="mono" style={{ color: "var(--accent)", fontWeight: 700 }}>
                      0x{activeFrame.rom_word_hex}
                    </span>
                  </div>
                </div>

                <div className="section-card">
                  <div className="section-title">Decoded Control Fields</div>
                  <div className="mono" style={{ fontSize: 11, lineHeight: 1.6 }}>
                    wr_en={Number(activeFrame.decoded.wr_en)} · wr_reg=R
                    {activeFrame.decoded.wr_reg} · src=
                    {WR_SRC_LABELS[activeFrame.decoded.wr_mux_sel]} · imm=0x
                    {activeFrame.decoded.imm8.toString(16).padStart(2, "0")}
                    <br />
                    adder={ADDER_LABELS[activeFrame.decoded.adder_mode]} · next_cond=
                    {COND_LABELS[activeFrame.decoded.next_cond_sel]} · flag_c=
                    {Number(activeFrame.flag_c)} · op_b=0x
                    {activeFrame.op_b_reg.toString(16).padStart(2, "0")}
                  </div>
                </div>

                <div className="section-card">
                  <div className="section-title">World Bus (`uio[7:0]`)</div>
                  <div className="field-label">
                    Inputs (`uio_in` = 0x{activeFrame.uio_in.toString(16).padStart(2, "0")})
                  </div>
                  <div className="bitstrip">
                    {[7, 6, 5, 4, 3, 2, 1, 0].map((b) => {
                      const high = ((activeFrame.uio_in >> b) & 1) !== 0;
                      return (
                        <div key={b} className={`bit-box ${high ? "high" : ""}`}>
                          <div>b{b}</div>
                          <div>{high ? "1" : "0"}</div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="field-label">
                    Outputs (`uio_out` = 0x{activeFrame.uio_out.toString(16).padStart(2, "0")},
                    `uio_oe` = 0x{activeFrame.uio_oe.toString(16).padStart(2, "0")})
                  </div>
                  <div className="bitstrip">
                    {[7, 6, 5, 4, 3, 2, 1, 0].map((b) => {
                      const oe = ((activeFrame.uio_oe >> b) & 1) !== 0;
                      const out = ((activeFrame.uio_out >> b) & 1) !== 0;
                      return (
                        <div
                          key={b}
                          className={`bit-box ${oe && out ? "high" : ""}`}
                          style={!oe ? { opacity: 0.55 } : undefined}
                        >
                          <div>b{b}</div>
                          <div>{oe ? (out ? "1" : "0") : "Z"}</div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="section-card">
                  <div className="section-title">Register Bank (`R0..R15`)</div>
                  <div className="reg-grid">
                    {activeFrame.r_bank.map((val, i) => {
                      const changed =
                        prevFrame !== null && prevFrame.r_bank[i] !== val;
                      return (
                        <div
                          key={i}
                          className={`reg-cell ${changed ? "changed" : ""}`}
                        >
                          <span className="muted">R{i}</span>
                          <span>0x{val.toString(16).padStart(2, "0")}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
          </>
        )}

        {tab === "bitstream" && (
          <>
            <div className="section-card">
              <div className="section-title">Compile Diagnostics</div>
              {compileReport?.ok ? (
                <div style={{ fontSize: 12, lineHeight: 1.55 }}>
                  <div>
                    <strong>Status:</strong> Compiled 65,536 × 36-bit ROM
                  </div>
                  <div>
                    <strong>Hardware States:</strong> {compileReport.total_hw_states}{" "}
                    ({compileReport.boot_cycles} boot + {compileReport.user_states}{" "}
                    user)
                  </div>
                  <div>
                    <strong>Active Non-Zero Words:</strong>{" "}
                    {compileReport.non_zero_words.toLocaleString()}
                  </div>
                  <div>
                    <strong>Direction Mask (`uio_oe`):</strong>{" "}
                    <span className="mono">
                      0x{compileReport.oe_mask.toString(16).padStart(2, "0")}
                    </span>
                  </div>
                </div>
              ) : (
                <div style={{ color: "var(--danger)", fontSize: 12 }}>
                  {compileReport?.errors.map((err, i) => <div key={i}>{err}</div>)}
                </div>
              )}

              {compileReport?.warnings.length ? (
                <div style={{ color: "var(--warning)", fontSize: 11.5 }}>
                  {compileReport.warnings.map((w, i) => (
                    <div key={i}>⚠ {w}</div>
                  ))}
                </div>
              ) : null}
            </div>

            {compileReport?.ok && (
              <div className="section-card">
                <div className="section-title">ROM Table Slice Inspector</div>
                <select
                  className="select"
                  value={romStateId}
                  onChange={(e) => setRomStateId(Number(e.target.value))}
                >
                  {compileReport.state_map.map((s) => (
                    <option key={s.hw_id} value={s.hw_id}>
                      S{s.hw_id} · {s.id} ({s.condition})
                    </option>
                  ))}
                </select>

                <div style={{ maxHeight: 280, overflow: "auto" }} className="scroller">
                  <table className="rom-table">
                    <thead>
                      <tr>
                        <th>Cond Span</th>
                        <th>Word</th>
                        <th>Next</th>
                        <th>Wr</th>
                      </tr>
                    </thead>
                    <tbody>
                      {romSpans.slice(0, 64).map((sp, i) => (
                        <tr key={i}>
                          <td>
                            {sp.cond_start === sp.cond_end
                              ? `0x${sp.cond_start.toString(16).padStart(2, "0")}`
                              : `0x${sp.cond_start.toString(16).padStart(2, "0")}..${sp.cond_end.toString(16).padStart(2, "0")}`}
                          </td>
                          <td>{sp.word_hex}</td>
                          <td>S{sp.decoded.next_state}</td>
                          <td>
                            {sp.decoded.wr_en
                              ? `R${sp.decoded.wr_reg}=${sp.decoded.imm8.toString(16).padStart(2, "0")}`
                              : "-"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
};
