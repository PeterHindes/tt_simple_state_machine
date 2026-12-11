use crate::compiler::{decode_word, CompiledArtifact, DecodedWord};
use crate::model::{FsmProgram, PinDir};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone)]
pub struct CoreState {
    pub state_reg: u8,
    pub rd_mux_sel_reg: u8,
    pub out_mux_sel_reg: u8,
    pub oe_mux_sel_reg: u8,
    pub in_mux_sel_reg: u8,
    pub cond_sel_reg: u8,
    pub op_b_reg: u8,
    pub flag_c: bool,
    pub r_bank: [u8; 16],
    pub phase: u8,
    pub rom_buf: u32,
}

impl Default for CoreState {
    fn default() -> Self {
        Self::new()
    }
}

impl CoreState {
    pub fn new() -> Self {
        Self {
            state_reg: 0,
            rd_mux_sel_reg: 0,
            out_mux_sel_reg: 0,
            oe_mux_sel_reg: 0,
            in_mux_sel_reg: 0,
            cond_sel_reg: 0,
            op_b_reg: 0,
            flag_c: false,
            r_bank: [0; 16],
            phase: 0,
            rom_buf: 0,
        }
    }

    pub fn uio_out(&self) -> u8 {
        self.r_bank[(self.out_mux_sel_reg & 0xF) as usize]
    }

    pub fn uio_oe(&self, is_tt: bool, oe_mask: u8) -> u8 {
        if is_tt {
            self.r_bank[(self.oe_mux_sel_reg & 0xF) as usize]
        } else {
            oe_mask
        }
    }

    pub fn world_bit(&self, uio_in: u8) -> u8 {
        (uio_in >> (self.in_mux_sel_reg & 0x7)) & 1
    }

    pub fn rbank_rd_val(&self) -> u8 {
        self.r_bank[(self.rd_mux_sel_reg & 0xF) as usize]
    }

    pub fn cond_byte(&self, uio_in: u8) -> u8 {
        match self.cond_sel_reg & 0x3 {
            0 => self.rbank_rd_val(),
            1 => uio_in,
            2 => self.world_bit(uio_in),
            3 => u8::from(self.flag_c),
            _ => 0,
        }
    }

    pub fn rom_addr(&self, uio_in: u8) -> u16 {
        ((self.cond_byte(uio_in) as u16) << 8) | (self.state_reg as u16)
    }

    pub fn uo_out(&self, uio_in: u8) -> u8 {
        let addr = self.rom_addr(uio_in);
        let nib = match self.phase & 0x3 {
            0 => addr & 0xF,
            1 => (addr >> 4) & 0xF,
            2 => (addr >> 8) & 0xF,
            3 => (addr >> 12) & 0xF,
            _ => 0,
        } as u8;
        ((self.phase & 0xF) << 4) | nib
    }

    /// Computes combinational signals for a given 36-bit rom_word and uio_in.
    fn eval_datapath(&self, rom_word: u64, uio_in: u8) -> (u8, bool, u8, DecodedWord) {
        let dec = decode_word(rom_word);
        let a = self.rbank_rd_val();
        let wbit = self.world_bit(uio_in);

        let (adder_b, adder_sub, adder_cin): (u8, bool, bool) = match dec.adder_mode & 0x7 {
            0 => (dec.imm8, false, false),
            1 => (dec.imm8, true, true),
            2 => (a, false, false),
            3 => (a, false, self.flag_c),
            4 => (a, false, wbit != 0),
            5 => (self.op_b_reg, false, false),
            6 => (self.op_b_reg, true, true),
            _ => (0, false, false),
        };

        let adder_b_eff = if adder_sub { !adder_b } else { adder_b };
        let adder_full = (a as u16) + (adder_b_eff as u16) + u16::from(adder_cin);
        let adder_sum = (adder_full & 0xFF) as u8;
        let adder_cout = (adder_full >> 8) != 0;

        let wr_mux_out = match dec.wr_mux_sel & 0x3 {
            0 => dec.imm8,
            1 => adder_sum,
            2 => a,
            3 => uio_in,
            _ => 0,
        };

        (adder_sum, adder_cout, wr_mux_out, dec)
    }

    fn apply_exec(&mut self, rom_word: u64, uio_in: u8) {
        let a = self.rbank_rd_val();
        let (_sum, adder_cout, wr_mux_out, dec) = self.eval_datapath(rom_word, uio_in);

        self.state_reg = dec.next_state;
        self.rd_mux_sel_reg = dec.next_rd_mux_sel & 0xF;
        self.cond_sel_reg = dec.next_cond_sel & 0x3;

        match dec.io_sel_mode & 0x3 {
            1 => self.out_mux_sel_reg = dec.wr_reg & 0xF,
            2 => self.in_mux_sel_reg = dec.wr_reg & 0x7,
            3 => self.oe_mux_sel_reg = dec.wr_reg & 0xF,
            _ => {}
        }

        if dec.adder_mode == 7 {
            self.op_b_reg = a;
        }
        if dec.flag_we {
            self.flag_c = adder_cout;
        }
        if dec.wr_en {
            self.r_bank[(dec.wr_reg & 0xF) as usize] = wr_mux_out;
        }
    }

    /// Steps one full FSM state transition (single-cycle model / phase-8 equivalent).
    pub fn step_fsm_cycle(&mut self, table: &[u64], uio_in: u8) -> (u16, u64) {
        let addr = self.rom_addr(uio_in);
        let word = table[addr as usize];
        self.apply_exec(word, uio_in);
        (addr, word)
    }

    /// Steps one raw clock of tt_um_peterhindes_state_machine (9-phase RP2040 fetch engine).
    pub fn step_tt_clock(&mut self, uio_in: u8, ui_in: u8) {
        if self.phase < 8 {
            match self.phase {
                4 => self.rom_buf = (self.rom_buf & !0x0000_00FF) | (ui_in as u32),
                5 => self.rom_buf = (self.rom_buf & !0x0000_FF00) | ((ui_in as u32) << 8),
                6 => self.rom_buf = (self.rom_buf & !0x00FF_0000) | ((ui_in as u32) << 16),
                7 => self.rom_buf = (self.rom_buf & !0xFF00_0000) | ((ui_in as u32) << 24),
                _ => {}
            }
            self.phase += 1;
        } else {
            let rom_word = (((ui_in & 0xF) as u64) << 32) | (self.rom_buf as u64);
            self.phase = 0;
            self.apply_exec(rom_word, uio_in);
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SimFrame {
    pub cycle: usize,
    pub fsm_step: usize,
    pub phase: u8,
    pub executed: bool,
    pub state_id: u8,
    pub state_name: String,
    pub next_state_id: u8,
    pub next_state_name: String,
    pub matched_transition: Option<usize>,
    pub uio_in: u8,
    pub uio_out: u8,
    pub uio_oe: u8,
    pub uo_out: u8,
    pub ui_in: u8,
    pub cond_byte: u8,
    pub rom_addr: u16,
    pub rom_word_hex: String,
    pub decoded: DecodedWord,
    pub r_bank: [u8; 16],
    pub rd_mux_sel: u8,
    pub out_mux_sel: u8,
    pub oe_mux_sel: u8,
    pub in_mux_sel: u8,
    pub cond_sel: u8,
    pub op_b_reg: u8,
    pub flag_c: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SimulationResponse {
    pub bus_mode: bool,
    pub include_boot: bool,
    pub boot_cycles: usize,
    pub frames: Vec<SimFrame>,
}

pub fn simulate_program(
    program: &FsmProgram,
    compiled: &CompiledArtifact,
    uio_in_trace: &[u8],
    include_boot: bool,
    bus_mode: bool,
) -> Result<SimulationResponse, String> {
    if !compiled.report.ok {
        return Err(compiled.report.errors.join("\n"));
    }

    let is_tt = program.target != "state_machine_core";
    let mut core = CoreState::new();
    let total_steps = uio_in_trace.len().max(1);

    // If user hides boot cycles, advance through the boot preamble silently
    if !include_boot {
        let init_in = *uio_in_trace.first().unwrap_or(&0);
        for _ in 0..compiled.boot_cycles {
            core.step_fsm_cycle(&compiled.table, init_in);
        }
    }

    let mut frames = Vec::new();
    let mut raw_cycle = 0usize;

    for (fsm_idx, &uio_in) in uio_in_trace.iter().take(total_steps).enumerate() {
        if !bus_mode {
            let addr = core.rom_addr(uio_in);
            let word = compiled.table[addr as usize];
            let dec = decode_word(word);
            let cur_id = core.state_reg;
            let cur_name = compiled
                .hw_to_name
                .get(&cur_id)
                .cloned()
                .unwrap_or_else(|| format!("S_{cur_id}"));
            let next_name = compiled
                .hw_to_name
                .get(&dec.next_state)
                .cloned()
                .unwrap_or_else(|| format!("S_{}", dec.next_state));
            let matched = compiled.matched_transition[addr as usize];

            frames.push(SimFrame {
                cycle: raw_cycle,
                fsm_step: fsm_idx,
                phase: 8,
                executed: true,
                state_id: cur_id,
                state_name: cur_name,
                next_state_id: dec.next_state,
                next_state_name: next_name,
                matched_transition: matched,
                uio_in,
                uio_out: core.uio_out(),
                uio_oe: core.uio_oe(is_tt, compiled.oe_mask),
                uo_out: core.uo_out(uio_in),
                ui_in: ((word >> 32) & 0xF) as u8,
                cond_byte: core.cond_byte(uio_in),
                rom_addr: addr,
                rom_word_hex: dec.hex.clone(),
                decoded: dec,
                r_bank: core.r_bank,
                rd_mux_sel: core.rd_mux_sel_reg,
                out_mux_sel: core.out_mux_sel_reg,
                oe_mux_sel: core.oe_mux_sel_reg,
                in_mux_sel: core.in_mux_sel_reg,
                cond_sel: core.cond_sel_reg,
                op_b_reg: core.op_b_reg,
                flag_c: core.flag_c,
            });

            core.step_fsm_cycle(&compiled.table, uio_in);
            raw_cycle += 1;
        } else {
            // Emulate RP2040 9-phase fetch server across phases 0..8
            let mut latched_addr: u16 = 0;
            for p in 0..9u8 {
                let uo = core.uo_out(uio_in);
                let addr_nib = (uo & 0xF) as u16;
                if p < 4 {
                    latched_addr |= addr_nib << (p * 4);
                }
                let word = compiled.table[latched_addr as usize];
                let ui_in = match p {
                    4 => (word & 0xFF) as u8,
                    5 => ((word >> 8) & 0xFF) as u8,
                    6 => ((word >> 16) & 0xFF) as u8,
                    7 => ((word >> 24) & 0xFF) as u8,
                    8 => ((word >> 32) & 0xF) as u8,
                    _ => 0,
                };

                let addr_now = core.rom_addr(uio_in);
                let word_now = compiled.table[addr_now as usize];
                let dec_now = decode_word(word_now);
                let cur_id = core.state_reg;
                let cur_name = compiled
                    .hw_to_name
                    .get(&cur_id)
                    .cloned()
                    .unwrap_or_else(|| format!("S_{cur_id}"));
                let next_name = compiled
                    .hw_to_name
                    .get(&dec_now.next_state)
                    .cloned()
                    .unwrap_or_else(|| format!("S_{}", dec_now.next_state));

                frames.push(SimFrame {
                    cycle: raw_cycle,
                    fsm_step: fsm_idx,
                    phase: p,
                    executed: p == 8,
                    state_id: cur_id,
                    state_name: cur_name,
                    next_state_id: dec_now.next_state,
                    next_state_name: next_name,
                    matched_transition: if p == 8 {
                        compiled.matched_transition[addr_now as usize]
                    } else {
                        None
                    },
                    uio_in,
                    uio_out: core.uio_out(),
                    uio_oe: core.uio_oe(is_tt, compiled.oe_mask),
                    uo_out: uo,
                    ui_in,
                    cond_byte: core.cond_byte(uio_in),
                    rom_addr: addr_now,
                    rom_word_hex: dec_now.hex.clone(),
                    decoded: dec_now,
                    r_bank: core.r_bank,
                    rd_mux_sel: core.rd_mux_sel_reg,
                    out_mux_sel: core.out_mux_sel_reg,
                    oe_mux_sel: core.oe_mux_sel_reg,
                    in_mux_sel: core.in_mux_sel_reg,
                    cond_sel: core.cond_sel_reg,
                    op_b_reg: core.op_b_reg,
                    flag_c: core.flag_c,
                });

                core.step_tt_clock(uio_in, ui_in);
                raw_cycle += 1;
            }
        }
    }

    Ok(SimulationResponse {
        bus_mode,
        include_boot,
        boot_cycles: compiled.boot_cycles,
        frames,
    })
}

pub fn build_uio_trace_from_scenario(program: &FsmProgram, scenario_idx: usize) -> Vec<u8> {
    let cycles = program
        .simulation
        .stimuli
        .get(scenario_idx)
        .map(|s| s.cycles)
        .unwrap_or(program.simulation.default_cycles)
        .max(1);

    let mut trace = vec![0u8; cycles];
    if let Some(stim) = program.simulation.stimuli.get(scenario_idx) {
        let mut pin_bits: BTreeMap<String, u8> = BTreeMap::new();
        for idx in 0..8u8 {
            let key = format!("uio{idx}");
            if let Some(cfg) = program.pins.get(&key) {
                if cfg.dir != PinDir::Out && !cfg.name.is_empty() {
                    pin_bits.insert(cfg.name.clone(), idx);
                }
            }
        }
        for (pin_name, bits_str) in &stim.signals {
            if let Some(&bit_idx) = pin_bits.get(pin_name) {
                for (c, ch) in bits_str.chars().take(cycles).enumerate() {
                    if ch == '1' || ch == 'H' || ch == 'h' {
                        trace[c] |= 1u8 << bit_idx;
                    }
                }
            }
        }
    }
    trace
}

pub fn export_vcd(program: &FsmProgram, sim: &SimulationResponse) -> String {
    let mut out = String::new();
    out.push_str("$version\n  TT State Machine Studio VCD Exporter\n$end\n");
    out.push_str("$timescale 10ns $end\n");
    out.push_str("$scope module tt_fsm $end\n");
    out.push_str("$var wire 1 ! clk $end\n");
    out.push_str("$var wire 8 \" state_reg [7:0] $end\n");
    out.push_str("$var wire 8 # uio_in [7:0] $end\n");
    out.push_str("$var wire 8 $ uio_out [7:0] $end\n");
    out.push_str("$var wire 8 % uio_oe [7:0] $end\n");
    out.push_str("$var wire 16 & rom_addr [15:0] $end\n");
    out.push_str("$var wire 1 ' flag_c $end\n");

    let mut pin_ids: Vec<(u8, String, String)> = Vec::new();
    let symbols = ["(", ")", "*", "+", ",", "-", ".", "/"];
    for idx in 0..8u8 {
        let key = format!("uio{idx}");
        if let Some(cfg) = program.pins.get(&key) {
            let sym = symbols[idx as usize].to_string();
            let clean_name: String = cfg
                .name
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() || c == '_' { c } else { '_' })
                .collect();
            out.push_str(&format!("$var wire 1 {sym} {clean_name} $end\n"));
            pin_ids.push((idx, sym, format!("{:?}", cfg.dir)));
        }
    }
    out.push_str("$upscope $end\n$enddefinitions $end\n");

    for (idx, frame) in sim.frames.iter().enumerate() {
        let t0 = idx * 2;
        let t1 = t0 + 1;
        out.push_str(&format!("#{t0}\n"));
        out.push_str("1!\n");
        out.push_str(&format!("b{:08b} \"\n", frame.state_id));
        out.push_str(&format!("b{:08b} #\n", frame.uio_in));
        out.push_str(&format!("b{:08b} $\n", frame.uio_out));
        out.push_str(&format!("b{:08b} %\n", frame.uio_oe));
        out.push_str(&format!("b{:016b} &\n", frame.rom_addr));
        out.push_str(&format!("{}'\n", u8::from(frame.flag_c)));

        for (bit_idx, sym, dir) in &pin_ids {
            let val = if dir == "In" {
                (frame.uio_in >> bit_idx) & 1
            } else if ((frame.uio_oe >> bit_idx) & 1) != 0 {
                (frame.uio_out >> bit_idx) & 1
            } else {
                2 // z
            };
            let ch = match val {
                0 => '0',
                1 => '1',
                _ => 'z',
            };
            out.push_str(&format!("{ch}{sym}\n"));
        }

        out.push_str(&format!("#{t1}\n0!\n"));
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compiler::compile_program;
    use crate::model::parse_fsm_toml;

    #[test]
    fn simulate_coin_turnstile_single_and_bus_modes() {
        let src = include_str!("../../../examples/coin_turnstile.fsm.toml");
        let prog = parse_fsm_toml(src).unwrap();
        let compiled = compile_program(&prog);
        let trace = build_uio_trace_from_scenario(&prog, 0);

        let sim_fsm = simulate_program(&prog, &compiled, &trace, false, false).unwrap();
        assert_eq!(sim_fsm.frames.len(), 16);
        // Cycle 0: Locked, Push=0, Coin=0 -> Locked=1 (bit 3 => 0x08)
        assert_eq!(sim_fsm.frames[0].state_name, "Locked");
        assert_eq!(sim_fsm.frames[0].uio_out, 0x08);
        assert_eq!(sim_fsm.frames[0].uio_oe, 0x1C);
        // Cycle 1: Push=1 while Locked -> next cycle has Alarm=1 (bit 4) + Locked=1 (bit 3) => 0x18
        assert_eq!(sim_fsm.frames[1].state_name, "Locked");
        assert_eq!(sim_fsm.frames[2].uio_out, 0x18);
        // Cycle 2: Coin=1 while Locked -> moves to Unlocked
        assert_eq!(sim_fsm.frames[3].state_name, "Unlocked");
        assert_eq!(sim_fsm.frames[3].uio_out, 0x04);
        // Cycle 4: Push=1 while Unlocked -> moves back to Locked
        assert_eq!(sim_fsm.frames[5].state_name, "Locked");

        // Verify 9-phase RP2040 bus mode matches exact same state progression
        let sim_bus = simulate_program(&prog, &compiled, &trace, false, true).unwrap();
        assert_eq!(sim_bus.frames.len(), 16 * 9);
        for step in 0..16 {
            let phase8 = &sim_bus.frames[step * 9 + 8];
            assert_eq!(phase8.phase, 8);
            assert!(phase8.executed);
            assert_eq!(phase8.state_name, sim_fsm.frames[step].state_name);
            assert_eq!(phase8.uio_out, sim_fsm.frames[step].uio_out);
            assert_eq!(phase8.uio_oe, sim_fsm.frames[step].uio_oe);
        }
    }

    #[test]
    fn simulate_led_counter_increments_on_rising_edges() {
        let src = include_str!("../../../examples/led_counter.fsm.toml");
        let prog = parse_fsm_toml(src).unwrap();
        let compiled = compile_program(&prog);
        let trace = build_uio_trace_from_scenario(&prog, 0);

        let sim = simulate_program(&prog, &compiled, &trace, false, false).unwrap();
        // Trace has 4 rising edges: cycles 1, 5, 8, 12 -> 4 * 2 = 8 in R0
        let last = sim.frames.last().unwrap();
        assert_eq!(last.r_bank[0], 8);
    }

    #[test]
    fn export_vcd_produces_valid_header() {
        let src = include_str!("../../../examples/coin_turnstile.fsm.toml");
        let prog = parse_fsm_toml(src).unwrap();
        let compiled = compile_program(&prog);
        let trace = build_uio_trace_from_scenario(&prog, 0);
        let sim = simulate_program(&prog, &compiled, &trace, false, false).unwrap();
        let vcd = export_vcd(&prog, &sim);
        assert!(vcd.contains("$scope module tt_fsm $end"));
        assert!(vcd.contains("$var wire 1 ( Coin $end"));
        assert!(vcd.contains("$enddefinitions $end"));
    }
}
