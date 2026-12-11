import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  compileProgram,
  exportVcd,
  loadExample,
  openProgramDialog,
  parseProgramToml,
  pickExportPath,
  saveProgramAsDialog,
  saveProgramToPath,
  serializeProgramToml,
  simulateProgram,
} from "./api/tauri";
import { ExportDialog } from "./components/ExportDialog";
import { FsmCanvas } from "./components/FsmCanvas";
import { InspectorPanel } from "./components/InspectorPanel";
import { TextEditorPane } from "./components/TextEditorPane";
import { TopBar } from "./components/TopBar";
import { WaveformPanel } from "./components/WaveformPanel";
import type {
  CanvasTool,
  CompileReport,
  FsmProgram,
  Selection,
  SimulationResponse,
  ThemePreference,
  ViewMode,
} from "./types/fsm";

function traceFromScenario(program: FsmProgram, scenarioIdx: number): number[] {
  const stim = program.simulation.stimuli[scenarioIdx];
  const cycles = Math.max(
    4,
    stim?.cycles ?? program.simulation.default_cycles ?? 16,
  );
  const trace = new Array<number>(cycles).fill(0);
  if (!stim) return trace;

  const nameToBit = new Map<string, number>();
  for (let i = 0; i < 8; i++) {
    const cfg = program.pins[`uio${i}`];
    if (cfg && cfg.dir !== "out") {
      nameToBit.set(cfg.name, i);
    }
  }
  for (const [sigName, bits] of Object.entries(stim.signals)) {
    const bit = nameToBit.get(sigName);
    if (bit === undefined) continue;
    for (let c = 0; c < Math.min(cycles, bits.length); c++) {
      if (bits[c] === "1" || bits[c] === "H" || bits[c] === "h") {
        trace[c] |= 1 << bit;
      }
    }
  }
  return trace;
}

function createBlankProgram(): FsmProgram {
  return {
    format: "tt-fsm/v1",
    name: "Custom State Machine",
    description: "Created in TT State Machine Studio",
    target: "tt_um_peterhindes_state_machine",
    initial_state: "Idle",
    registers: { out_reg: 0, oe_reg: 15 },
    pins: {
      uio0: { name: "In0", dir: "in", description: "Input bit 0" },
      uio1: { name: "Out0", dir: "out", description: "Output bit 1" },
    },
    states: [
      {
        id: "Idle",
        label: "Idle",
        condition: "world",
        rd_reg: 0,
        outputs: { Out0: 0 },
        pos: [240, 220],
      },
      {
        id: "Active",
        label: "Active",
        condition: "world",
        rd_reg: 0,
        outputs: { Out0: 1 },
        pos: [540, 220],
      },
    ],
    transitions: [
      {
        from: "Idle",
        to: "Active",
        label: "In0",
        guard: "In0 == 1",
        priority: 1,
        curve: { dx: 0, dy: -85 },
      },
      {
        from: "Active",
        to: "Idle",
        label: "!In0",
        guard: "In0 == 0",
        priority: 1,
        curve: { dx: 0, dy: 85 },
      },
    ],
    simulation: {
      default_cycles: 16,
      stimuli: [
        {
          name: "Pulse Sequence",
          cycles: 16,
          signals: { In0: "0011100011000010" },
        },
      ],
    },
  };
}

export function App() {
  const [program, setProgram] = useState<FsmProgram | null>(null);
  const [tomlText, setTomlText] = useState<string>("");
  const [parseError, setParseError] = useState<string | null>(null);
  const [filePath, setFilePath] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);

  const [viewMode, setViewMode] = useState<ViewMode>("split");
  const [tool, setTool] = useState<CanvasTool>("select");
  const [selection, setSelection] = useState<Selection>({ kind: "none" });
  const [theme, setTheme] = useState<ThemePreference>("system");

  const [compileReport, setCompileReport] = useState<CompileReport | null>(null);
  const [sim, setSim] = useState<SimulationResponse | null>(null);
  const [uioInTrace, setUioInTrace] = useState<number[]>(new Array(16).fill(0));
  const [selectedScenarioIdx, setSelectedScenarioIdx] = useState(0);
  const [currentCycle, setCurrentCycle] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playSpeedMs, setPlaySpeedMs] = useState(450);
  const [includeBoot, setIncludeBoot] = useState(false);
  const [busMode, setBusMode] = useState(false);
  const [liveInjectMask, setLiveInjectMask] = useState(0);
  const [exportOpen, setExportOpen] = useState(false);

  const serializeTimer = useRef<number | null>(null);
  const parseTimer = useRef<number | null>(null);

  // Sync theme override on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") {
      root.removeAttribute("data-theme");
    } else {
      root.setAttribute("data-theme", theme);
    }
  }, [theme]);

  const applyLoadedProgram = useCallback(
    (loaded: { program: FsmProgram; toml_text: string; file_path: string | null }) => {
      setProgram(loaded.program);
      setTomlText(loaded.toml_text);
      setFilePath(loaded.file_path);
      setParseError(null);
      setDirty(false);
      setSelection({ kind: "none" });
      setSelectedScenarioIdx(0);
      setUioInTrace(traceFromScenario(loaded.program, 0));
      setCurrentCycle(0);
      setIsPlaying(false);
    },
    [],
  );

  // Initial startup load: classic Coin-Operated Access Control demo
  useEffect(() => {
    loadExample("coin_turnstile")
      .then(applyLoadedProgram)
      .catch((err) => {
        console.error("Failed to load starter example:", err);
        const blank = createBlankProgram();
        setProgram(blank);
        setUioInTrace(traceFromScenario(blank, 0));
      });
  }, [applyLoadedProgram]);

  // Compile + simulate whenever program or waveform settings change
  useEffect(() => {
    if (!program) return;
    let cancelled = false;
    compileProgram(program).then((report) => {
      if (cancelled) return;
      setCompileReport(report);
      if (report.ok) {
        simulateProgram(program, uioInTrace, includeBoot, busMode)
          .then((res) => {
            if (cancelled) return;
            setSim(res);
            setCurrentCycle((prev) =>
              res.frames.length > 0 ? Math.min(prev, res.frames.length - 1) : 0,
            );
          })
          .catch(() => {
            if (!cancelled) setSim(null);
          });
      } else {
        setSim(null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [program, uioInTrace, includeBoot, busMode]);

  // Playback timer
  useEffect(() => {
    if (!isPlaying || !sim?.frames.length) return;
    const id = window.setInterval(() => {
      setCurrentCycle((c) => {
        if (c + 1 >= sim.frames.length) {
          setIsPlaying(false);
          return c;
        }
        return c + 1;
      });
    }, playSpeedMs);
    return () => window.clearInterval(id);
  }, [isPlaying, playSpeedMs, sim]);

  // Graphical/Inspector edit -> update structured program & canonicalize TOML
  const updateProgramGraphically = useCallback(
    (updater: (prev: FsmProgram) => FsmProgram) => {
      setProgram((prev) => {
        if (!prev) return prev;
        const next = updater(prev);
        setDirty(true);
        if (serializeTimer.current) window.clearTimeout(serializeTimer.current);
        serializeTimer.current = window.setTimeout(() => {
          serializeProgramToml(next).then((txt) => {
            setTomlText(txt);
            setParseError(null);
          });
        }, 120);
        return next;
      });
    },
    [],
  );

  // Text editor edit -> debounced TOML parse -> update graphical model
  const handleTextChange = (nextText: string) => {
    setTomlText(nextText);
    setDirty(true);
    if (parseTimer.current) window.clearTimeout(parseTimer.current);
    parseTimer.current = window.setTimeout(() => {
      parseProgramToml(nextText)
        .then((parsed) => {
          setParseError(null);
          setProgram(parsed);
        })
        .catch((err) => {
          setParseError(String(err));
        });
    }, 220);
  };

  const handleCanonicalize = async () => {
    if (!program) return;
    const txt = await serializeProgramToml(program);
    setTomlText(txt);
    setParseError(null);
  };

  const handleSave = useCallback(async () => {
    if (!program) return;
    const content = parseError ? tomlText : await serializeProgramToml(program);
    if (!parseError) setTomlText(content);

    if (filePath) {
      await saveProgramToPath(filePath, content);
      setDirty(false);
    } else {
      const slug = program.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_|_$/g, "");
      const savedPath = await saveProgramAsDialog(
        `${slug || "state_machine"}.fsm.toml`,
        content,
      );
      if (savedPath) {
        setFilePath(savedPath);
        setDirty(false);
      }
    }
  }, [program, parseError, tomlText, filePath]);

  const handleSaveAs = async () => {
    if (!program) return;
    const content = parseError ? tomlText : await serializeProgramToml(program);
    const slug = program.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "");
    const savedPath = await saveProgramAsDialog(
      `${slug || "state_machine"}.fsm.toml`,
      content,
    );
    if (savedPath) {
      setFilePath(savedPath);
      setDirty(false);
    }
  };

  const handleOpen = async () => {
    const loaded = await openProgramDialog();
    if (loaded) applyLoadedProgram(loaded);
  };

  const handleLoadExample = async (name: string) => {
    const loaded = await loadExample(name);
    applyLoadedProgram(loaded);
  };

  const handleNewBlank = async () => {
    const blank = createBlankProgram();
    const txt = await serializeProgramToml(blank);
    applyLoadedProgram({ program: blank, toml_text: txt, file_path: null });
  };

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      const isTyping = tag === "input" || tag === "textarea" || tag === "select";

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        handleSave();
        return;
      }
      if (isTyping) return;

      if (e.code === "Space") {
        e.preventDefault();
        setIsPlaying((p) => !p);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setIsPlaying(false);
        setCurrentCycle((c) =>
          sim?.frames.length ? Math.min(sim.frames.length - 1, c + 1) : 0,
        );
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        setIsPlaying(false);
        setCurrentCycle((c) => Math.max(0, c - 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSave, sim]);

  const activeFrame = useMemo(() => {
    if (!sim?.frames.length) return null;
    return sim.frames[Math.min(currentCycle, sim.frames.length - 1)] ?? null;
  }, [sim, currentCycle]);

  const prevFrame = useMemo(() => {
    if (!sim?.frames.length || currentCycle === 0) return null;
    return sim.frames[Math.min(currentCycle - 1, sim.frames.length - 1)] ?? null;
  }, [sim, currentCycle]);

  const handleAddState = (pos: [number, number]) => {
    updateProgramGraphically((prev) => {
      let idx = prev.states.length + 1;
      let id = `State_${idx}`;
      while (prev.states.some((s) => s.id === id)) {
        idx += 1;
        id = `State_${idx}`;
      }
      return {
        ...prev,
        states: [
          ...prev.states,
          {
            id,
            label: id,
            condition: "world",
            rd_reg: 0,
            outputs: {},
            pos,
          },
        ],
      };
    });
  };

  const handleAddTransition = (from: string, to: string) => {
    updateProgramGraphically((prev) => {
      const nextIdx = prev.transitions.length;
      const firstInput = Object.values(prev.pins).find((p) => p.dir !== "out");
      const defaultGuard = firstInput ? `${firstInput.name} == 1` : "always";
      const nextTransitions = [
        ...prev.transitions,
        {
          from,
          to,
          label: firstInput ? firstInput.name : "step",
          guard: defaultGuard,
          priority: 1,
          curve: from === to ? { dx: 0, dy: -120 } : { dx: 0, dy: -85 },
        },
      ];
      setSelection({ kind: "transition", index: nextIdx });
      return { ...prev, transitions: nextTransitions };
    });
  };

  const handleAutoLayout = () => {
    updateProgramGraphically((prev) => {
      const n = prev.states.length;
      if (n === 0) return prev;
      const cx = 400;
      const cy = 240;
      const rx = n <= 2 ? 180 : 210;
      const ry = n <= 2 ? 0 : 140;
      return {
        ...prev,
        states: prev.states.map((s, i) => {
          if (n === 1) return { ...s, pos: [cx, cy] };
          if (n === 2) return { ...s, pos: [i === 0 ? 220 : 580, cy] };
          const angle = -Math.PI + (2 * Math.PI * i) / n;
          return {
            ...s,
            pos: [
              Math.round(cx + rx * Math.cos(angle)),
              Math.round(cy + ry * Math.sin(angle)),
            ],
          };
        }),
      };
    });
  };

  const handleStepInject = () => {
    if (!activeFrame) return;
    const step = activeFrame.fsm_step;
    setUioInTrace((prev) => {
      const next = [...prev];
      if (step < next.length) next[step] = liveInjectMask;
      return next;
    });
    setCurrentCycle((c) =>
      sim?.frames.length ? Math.min(sim.frames.length - 1, c + 1) : c,
    );
  };

  const handleSaveScenario = () => {
    if (!program) return;
    const signals: Record<string, string> = {};
    for (let i = 0; i < 8; i++) {
      const cfg = program.pins[`uio${i}`];
      if (!cfg || cfg.dir === "out") continue;
      signals[cfg.name] = uioInTrace
        .map((v) => (((v >> i) & 1) !== 0 ? "1" : "0"))
        .join("");
    }
    updateProgramGraphically((prev) => {
      const stimuli = [...prev.simulation.stimuli];
      if (stimuli[selectedScenarioIdx]) {
        stimuli[selectedScenarioIdx] = {
          ...stimuli[selectedScenarioIdx],
          cycles: uioInTrace.length,
          signals,
        };
      } else {
        stimuli.push({
          name: "Custom Trace",
          cycles: uioInTrace.length,
          signals,
        });
      }
      return {
        ...prev,
        simulation: {
          ...prev.simulation,
          default_cycles: uioInTrace.length,
          stimuli,
        },
      };
    });
  };

  const handleExportVcd = async () => {
    if (!program) return;
    const path = await pickExportPath("waveform.vcd", "VCD Waveform", ["vcd"]);
    if (!path) return;
    await exportVcd(program, uioInTrace, includeBoot, busMode, path);
  };

  if (!program) {
    return (
      <div
        style={{
          height: "100vh",
          display: "grid",
          placeItems: "center",
          color: "var(--text-secondary)",
        }}
      >
        Loading TT State Machine Studio…
      </div>
    );
  }

  return (
    <div className="app-shell">
      <TopBar
        programName={program.name}
        filePath={filePath}
        dirty={dirty}
        viewMode={viewMode}
        onChangeViewMode={setViewMode}
        compileReport={compileReport}
        theme={theme}
        onCycleTheme={() =>
          setTheme((t) =>
            t === "system" ? "dark" : t === "dark" ? "light" : "system",
          )
        }
        onOpenFile={handleOpen}
        onSaveFile={handleSave}
        onSaveAsFile={handleSaveAs}
        onLoadExample={handleLoadExample}
        onNewBlank={handleNewBlank}
        onOpenExport={() => setExportOpen(true)}
      />

      <div className="workspace-row">
        <main className={`main-stage ${viewMode === "split" ? "split" : ""}`}>
          {viewMode !== "text" && (
            <FsmCanvas
              program={program}
              selection={selection}
              onSelect={setSelection}
              tool={tool}
              onChangeTool={setTool}
              onMoveState={(id, pos) =>
                updateProgramGraphically((prev) => ({
                  ...prev,
                  states: prev.states.map((s) => (s.id === id ? { ...s, pos } : s)),
                }))
              }
              onAddState={handleAddState}
              onAddTransition={handleAddTransition}
              onUpdateCurve={(index, dx, dy) =>
                updateProgramGraphically((prev) => ({
                  ...prev,
                  transitions: prev.transitions.map((t, i) =>
                    i === index ? { ...t, curve: { dx, dy } } : t,
                  ),
                }))
              }
              onAutoLayout={handleAutoLayout}
              activeFrame={activeFrame}
              compileReport={compileReport}
            />
          )}

          {viewMode !== "visual" && (
            <TextEditorPane
              tomlText={tomlText}
              parseError={parseError}
              onChangeText={handleTextChange}
              onCanonicalize={handleCanonicalize}
            />
          )}
        </main>

        <InspectorPanel
          program={program}
          selection={selection}
          onUpdateProgram={updateProgramGraphically}
          onSelect={setSelection}
          activeFrame={activeFrame}
          prevFrame={prevFrame}
          compileReport={compileReport}
        />
      </div>

      <WaveformPanel
        program={program}
        sim={sim}
        uioInTrace={uioInTrace}
        currentCycle={currentCycle}
        isPlaying={isPlaying}
        playSpeedMs={playSpeedMs}
        includeBoot={includeBoot}
        busMode={busMode}
        selectedScenarioIdx={selectedScenarioIdx}
        liveInjectMask={liveInjectMask}
        onChangeLiveInjectMask={setLiveInjectMask}
        onStepInject={handleStepInject}
        onSelectCycle={(c) => {
          setIsPlaying(false);
          setCurrentCycle(c);
        }}
        onStepBack={() => {
          setIsPlaying(false);
          setCurrentCycle((c) => Math.max(0, c - 1));
        }}
        onStepForward={() => {
          setIsPlaying(false);
          setCurrentCycle((c) =>
            sim?.frames.length ? Math.min(sim.frames.length - 1, c + 1) : 0,
          );
        }}
        onReset={() => {
          setIsPlaying(false);
          setCurrentCycle(0);
        }}
        onTogglePlay={() => {
          if (!isPlaying && sim?.frames.length && currentCycle >= sim.frames.length - 1) {
            setCurrentCycle(0);
          }
          setIsPlaying((p) => !p);
        }}
        onChangeSpeed={setPlaySpeedMs}
        onToggleBoot={setIncludeBoot}
        onToggleBusMode={setBusMode}
        onChangeCycleCount={(count) =>
          setUioInTrace((prev) => {
            if (prev.length === count) return prev;
            if (prev.length > count) return prev.slice(0, count);
            return [...prev, ...new Array(count - prev.length).fill(0)];
          })
        }
        onSelectScenario={(idx) => {
          setSelectedScenarioIdx(idx);
          setUioInTrace(traceFromScenario(program, idx));
          setCurrentCycle(0);
        }}
        onClearInputs={() => setUioInTrace((prev) => prev.map(() => 0))}
        onSetInputBit={(step, bitIdx, val) =>
          setUioInTrace((prev) =>
            prev.map((v, i) =>
              i === step
                ? val === 1
                  ? v | (1 << bitIdx)
                  : v & ~(1 << bitIdx)
                : v,
            ),
          )
        }
        onSaveScenario={handleSaveScenario}
        onExportVcd={handleExportVcd}
      />

      <ExportDialog
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        program={program}
        uioInTrace={uioInTrace}
        includeBoot={includeBoot}
        busMode={busMode}
      />
    </div>
  );
}

export default App;
