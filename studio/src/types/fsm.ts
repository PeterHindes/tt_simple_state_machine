export type PinDir = "in" | "out" | "in_out";

export interface PinConfig {
  name: string;
  dir: PinDir;
  description?: string;
}

export interface RegistersConfig {
  out_reg: number;
  oe_reg: number;
}

export type ConditionSource = "world" | "rbank" | "world_bit" | "flag_c";
export type WriteSrc = "imm" | "adder" | "rbank" | "world";
export type AdderMode =
  | "add_imm"
  | "sub_imm"
  | "shl0"
  | "shl_c"
  | "shl_wbit"
  | "add_op_b"
  | "sub_op_b"
  | "load_op_b";
export type IoSelMode = "hold" | "set_out" | "set_in" | "set_oe";

export interface HardwareAction {
  wr_en: boolean;
  wr_reg: number;
  wr_src: WriteSrc;
  imm: number;
  adder: AdderMode;
  io_mode: IoSelMode;
  flag_we: boolean;
}

export interface StateNode {
  id: string;
  label: string;
  description?: string;
  condition: ConditionSource;
  rd_reg: number;
  in_bit?: number | null;
  outputs: Record<string, number>;
  pos: [number, number];
}

export interface CurveControl {
  dx: number;
  dy: number;
}

export interface TransitionEdge {
  from: string;
  to: string;
  label: string;
  guard: string;
  priority: number;
  outputs?: Record<string, number> | null;
  action?: HardwareAction | null;
  curve?: CurveControl | null;
}

export interface StimulusScenario {
  name: string;
  cycles: number;
  signals: Record<string, string>;
}

export interface SimulationConfig {
  default_cycles: number;
  stimuli: StimulusScenario[];
}

export interface FsmProgram {
  format: string;
  name: string;
  description: string;
  target: string;
  initial_state: string;
  registers: RegistersConfig;
  pins: Record<string, PinConfig>;
  states: StateNode[];
  transitions: TransitionEdge[];
  simulation: SimulationConfig;
}

export interface LoadedProgram {
  program: FsmProgram;
  toml_text: string;
  file_path: string | null;
}

export interface DecodedWord {
  next_state: number;
  imm8: number;
  wr_reg: number;
  wr_en: boolean;
  wr_mux_sel: number;
  adder_mode: number;
  next_rd_mux_sel: number;
  next_cond_sel: number;
  io_sel_mode: number;
  flag_we: boolean;
  hex: string;
}

export interface StateMappingInfo {
  id: string;
  hw_id: number;
  is_boot: boolean;
  condition: string;
  rd_reg: number;
  active_transitions: number;
}

export interface TransitionSummary {
  index: number;
  from: string;
  to: string;
  label: string;
  matched_conditions: number;
}

export interface CompileReport {
  ok: boolean;
  errors: string[];
  warnings: string[];
  boot_cycles: number;
  total_hw_states: number;
  user_states: number;
  oe_mask: number;
  non_zero_words: number;
  state_map: StateMappingInfo[];
  transition_coverage: TransitionSummary[];
  hex_preview: string[];
}

export interface RomSpanEntry {
  cond_start: number;
  cond_end: number;
  word_hex: string;
  decoded: DecodedWord;
}

export interface SimFrame {
  cycle: number;
  fsm_step: number;
  phase: number;
  executed: boolean;
  state_id: number;
  state_name: string;
  next_state_id: number;
  next_state_name: string;
  matched_transition: number | null;
  uio_in: number;
  uio_out: number;
  uio_oe: number;
  uo_out: number;
  ui_in: number;
  cond_byte: number;
  rom_addr: number;
  rom_word_hex: string;
  decoded: DecodedWord;
  r_bank: number[];
  rd_mux_sel: number;
  out_mux_sel: number;
  oe_mux_sel: number;
  in_mux_sel: number;
  cond_sel: number;
  op_b_reg: number;
  flag_c: boolean;
}

export interface SimulationResponse {
  bus_mode: boolean;
  include_boot: boolean;
  boot_cycles: number;
  frames: SimFrame[];
}

export interface ExportSummary {
  path: string;
  format: string;
  bytes_written: number;
  non_zero_words: number;
}

export type Selection =
  | { kind: "none" }
  | { kind: "state"; id: string }
  | { kind: "transition"; index: number };

export type ViewMode = "visual" | "split" | "text";
export type CanvasTool = "select" | "add_state" | "add_transition";
export type ThemePreference = "system" | "dark" | "light";
