use crate::guard::{eval_guard, parse_guard};
use crate::model::{
    parse_pin_index, AdderMode, ConditionSource, FsmProgram, IoSelMode, PinDir, WriteSrc,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

pub const ROM_DEPTH: usize = 65536;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DecodedWord {
    pub next_state: u8,
    pub imm8: u8,
    pub wr_reg: u8,
    pub wr_en: bool,
    pub wr_mux_sel: u8,
    pub adder_mode: u8,
    pub next_rd_mux_sel: u8,
    pub next_cond_sel: u8,
    pub io_sel_mode: u8,
    pub flag_we: bool,
    pub hex: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StateMappingInfo {
    pub id: String,
    pub hw_id: u8,
    pub is_boot: bool,
    pub condition: String,
    pub rd_reg: u8,
    pub active_transitions: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TransitionSummary {
    pub index: usize,
    pub from: String,
    pub to: String,
    pub label: String,
    pub matched_conditions: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompileReport {
    pub ok: bool,
    pub errors: Vec<String>,
    pub warnings: Vec<String>,
    pub boot_cycles: usize,
    pub total_hw_states: usize,
    pub user_states: usize,
    pub oe_mask: u8,
    pub non_zero_words: usize,
    pub state_map: Vec<StateMappingInfo>,
    pub transition_coverage: Vec<TransitionSummary>,
    pub hex_preview: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct CompiledArtifact {
    pub table: Vec<u64>,
    pub boot_cycles: usize,
    pub hw_to_name: HashMap<u8, String>,
    pub name_to_hw: HashMap<String, u8>,
    pub matched_transition: Vec<Option<usize>>, // indexed by (cond << 8) | hw_state
    pub oe_mask: u8,
    pub report: CompileReport,
}

pub fn encode_word(
    next_state: u8,
    imm8: u8,
    wr_reg: u8,
    wr_en: bool,
    wr_mux_sel: u8,
    adder_mode: u8,
    next_rd_mux_sel: u8,
    next_cond_sel: u8,
    io_sel_mode: u8,
    flag_we: bool,
) -> u64 {
    (next_state as u64 & 0xFF)
        | ((imm8 as u64 & 0xFF) << 8)
        | ((wr_reg as u64 & 0xF) << 16)
        | (if wr_en { 1u64 << 20 } else { 0 })
        | ((wr_mux_sel as u64 & 0x3) << 21)
        | ((adder_mode as u64 & 0x7) << 23)
        | ((next_rd_mux_sel as u64 & 0xF) << 26)
        | ((next_cond_sel as u64 & 0x3) << 30)
        | ((io_sel_mode as u64 & 0x3) << 32)
        | (if flag_we { 1u64 << 34 } else { 0 })
}

pub fn decode_word(word: u64) -> DecodedWord {
    DecodedWord {
        next_state: (word & 0xFF) as u8,
        imm8: ((word >> 8) & 0xFF) as u8,
        wr_reg: ((word >> 16) & 0xF) as u8,
        wr_en: ((word >> 20) & 0x1) != 0,
        wr_mux_sel: ((word >> 21) & 0x3) as u8,
        adder_mode: ((word >> 23) & 0x7) as u8,
        next_rd_mux_sel: ((word >> 26) & 0xF) as u8,
        next_cond_sel: ((word >> 30) & 0x3) as u8,
        io_sel_mode: ((word >> 32) & 0x3) as u8,
        flag_we: ((word >> 34) & 0x1) != 0,
        hex: format!("{word:09x}"),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RomSpanEntry {
    pub cond_start: u8,
    pub cond_end: u8,
    pub word_hex: String,
    pub decoded: DecodedWord,
}

pub fn get_decoded_state_ranges(table: &[u64], state_id: u8) -> Vec<RomSpanEntry> {
    if table.len() < ROM_DEPTH {
        return Vec::new();
    }
    let mut spans = Vec::new();
    let mut start: u8 = 0;
    let mut cur_word = table[state_id as usize];

    for cond in 1..=255u16 {
        let addr = ((cond as usize) << 8) | (state_id as usize);
        let word = table[addr];
        if word != cur_word {
            spans.push(RomSpanEntry {
                cond_start: start,
                cond_end: (cond - 1) as u8,
                word_hex: format!("{cur_word:09x}"),
                decoded: decode_word(cur_word),
            });
            start = cond as u8;
            cur_word = word;
        }
    }
    spans.push(RomSpanEntry {
        cond_start: start,
        cond_end: 255,
        word_hex: format!("{cur_word:09x}"),
        decoded: decode_word(cur_word),
    });
    spans
}

fn encode_outputs(
    outputs: &BTreeMap<String, u8>,
    pin_bits: &HashMap<String, u8>,
    warnings: &mut Vec<String>,
    context: &str,
) -> u8 {
    let mut val = 0u8;
    for (pin_name, bit_val) in outputs {
        if let Some(&bit_idx) = pin_bits.get(pin_name) {
            if *bit_val != 0 {
                val |= 1u8 << bit_idx;
            }
        } else {
            warnings.push(format!(
                "{context}: output pin '{pin_name}' is not declared in [pins]"
            ));
        }
    }
    val
}

pub fn compile_program(program: &FsmProgram) -> CompiledArtifact {
    let mut errors = Vec::new();
    let mut warnings = Vec::new();

    if program.states.is_empty() {
        errors.push("Program must define at least one state.".to_string());
    }
    if program.registers.out_reg >= 16 || program.registers.oe_reg >= 16 {
        errors.push("Register indices out_reg and oe_reg must be in 0..15.".to_string());
    }
    if program.registers.out_reg == program.registers.oe_reg
        && program.target == "tt_um_peterhindes_state_machine"
    {
        warnings.push(
            "out_reg and oe_reg point to the same register; output values and pin directions will overwrite each other."
                .to_string(),
        );
    }

    let mut pin_bits: HashMap<String, u8> = HashMap::new();
    let mut pin_names_seen: HashSet<String> = HashSet::new();
    let mut oe_mask: u8 = 0;

    for (key, cfg) in &program.pins {
        match parse_pin_index(key) {
            Some(idx) => {
                if !cfg.name.is_empty() {
                    if !pin_names_seen.insert(cfg.name.clone()) {
                        errors.push(format!("Duplicate pin name '{}'.", cfg.name));
                    }
                    pin_bits.insert(cfg.name.clone(), idx);
                }
                if cfg.dir == PinDir::Out {
                    oe_mask |= 1u8 << idx;
                }
            }
            None => errors.push(format!("Invalid pin '{key}'; expected uio0..uio7.")),
        }
    }

    let mut state_by_id: HashMap<String, usize> = HashMap::new();
    for (idx, st) in program.states.iter().enumerate() {
        if st.id.trim().is_empty() {
            errors.push(format!("State #{idx} has an empty id."));
        } else if state_by_id.insert(st.id.clone(), idx).is_some() {
            errors.push(format!("Duplicate state id '{}'.", st.id));
        }
        if st.rd_reg >= 16 {
            errors.push(format!(
                "State '{}' has invalid rd_reg {}; expected 0..15.",
                st.id, st.rd_reg
            ));
        }
        if let Some(in_bit) = st.in_bit {
            if in_bit >= 8 {
                errors.push(format!(
                    "State '{}' has invalid in_bit {}; expected 0..7.",
                    st.id, in_bit
                ));
            }
        }
    }

    let initial_idx = match state_by_id.get(&program.initial_state) {
        Some(&idx) => idx,
        None => {
            if !program.states.is_empty() {
                errors.push(format!(
                    "initial_state '{}' does not match any state id.",
                    program.initial_state
                ));
            }
            0
        }
    };

    // Determine boot preamble requirements
    let needs_boot_in = program
        .states
        .get(initial_idx)
        .is_some_and(|s| s.condition == ConditionSource::WorldBit && s.in_bit.unwrap_or(0) != 0);
    let boot_cycles = if needs_boot_in { 3 } else { 2 };

    if program.states.len() + boot_cycles > 256 {
        errors.push(format!(
            "Too many states ({} + {} boot states > 256 hardware limit).",
            program.states.len(),
            boot_cycles
        ));
    }

    // Parse all transition guards early
    let mut parsed_guards = Vec::with_capacity(program.transitions.len());
    for (t_idx, tr) in program.transitions.iter().enumerate() {
        if !state_by_id.contains_key(&tr.from) {
            errors.push(format!(
                "Transition #{t_idx} references unknown source state '{}'.",
                tr.from
            ));
        }
        if !state_by_id.contains_key(&tr.to) {
            errors.push(format!(
                "Transition #{t_idx} references unknown target state '{}'.",
                tr.to
            ));
        }
        if let Some(act) = &tr.action {
            if act.wr_reg >= 16 {
                errors.push(format!(
                    "Transition #{t_idx} has invalid wr_reg {}; expected 0..15.",
                    act.wr_reg
                ));
            }
        }
        match parse_guard(&tr.guard) {
            Ok(ast) => parsed_guards.push(Some(ast)),
            Err(err) => {
                errors.push(format!(
                    "Transition {} -> {} guard '{}' error: {err}",
                    tr.from, tr.to, tr.guard
                ));
                parsed_guards.push(None);
            }
        }
    }

    if !errors.is_empty() {
        return CompiledArtifact {
            table: vec![0; ROM_DEPTH],
            boot_cycles,
            hw_to_name: HashMap::new(),
            name_to_hw: HashMap::new(),
            matched_transition: vec![None; ROM_DEPTH],
            oe_mask,
            report: CompileReport {
                ok: false,
                errors,
                warnings,
                boot_cycles,
                total_hw_states: 0,
                user_states: program.states.len(),
                oe_mask,
                non_zero_words: 0,
                state_map: Vec::new(),
                transition_coverage: Vec::new(),
                hex_preview: Vec::new(),
            },
        };
    }

    let mut table = vec![0u64; ROM_DEPTH];
    let mut matched_transition = vec![None; ROM_DEPTH];
    let mut hw_to_name: HashMap<u8, String> = HashMap::new();
    let mut name_to_hw: HashMap<String, u8> = HashMap::new();
    let mut state_map: Vec<StateMappingInfo> = Vec::new();

    hw_to_name.insert(0, "__BOOT_OUT".to_string());
    hw_to_name.insert(1, "__BOOT_OE".to_string());
    if needs_boot_in {
        hw_to_name.insert(2, "__BOOT_IN".to_string());
    }

    for (idx, st) in program.states.iter().enumerate() {
        let hw_id = (boot_cycles + idx) as u8;
        hw_to_name.insert(hw_id, st.id.clone());
        name_to_hw.insert(st.id.clone(), hw_id);
    }

    let init_state = &program.states[initial_idx];
    let init_hw_id = name_to_hw[&init_state.id];
    let init_out_val = encode_outputs(
        &init_state.outputs,
        &pin_bits,
        &mut warnings,
        &format!("State '{}'", init_state.id),
    );

    // State 0: __BOOT_OUT -> sets out_reg = init_out_val and out_mux_sel <= out_reg
    let boot0_word = encode_word(
        1,
        init_out_val,
        program.registers.out_reg,
        true,
        WriteSrc::Imm.hw_code(),
        AdderMode::AddImm.hw_code(),
        0,
        ConditionSource::RBank.hw_code(),
        IoSelMode::SetOut.hw_code(),
        false,
    );
    for cond in 0..256usize {
        table[(cond << 8) | 0] = boot0_word;
    }
    state_map.push(StateMappingInfo {
        id: "__BOOT_OUT".to_string(),
        hw_id: 0,
        is_boot: true,
        condition: "rbank".to_string(),
        rd_reg: 0,
        active_transitions: 0,
    });

    // State 1: __BOOT_OE -> sets oe_reg = oe_mask and oe_mux_sel <= oe_reg (for TT ASIC)
    let boot1_target = if needs_boot_in { 2 } else { init_hw_id };
    let (boot1_rd, boot1_cond) = if needs_boot_in {
        (0, ConditionSource::RBank.hw_code())
    } else {
        (init_state.rd_reg, init_state.condition.hw_code())
    };
    let boot1_io_mode = if program.target == "state_machine_core" {
        IoSelMode::Hold.hw_code()
    } else {
        IoSelMode::SetOe.hw_code()
    };
    let boot1_word = encode_word(
        boot1_target,
        oe_mask,
        program.registers.oe_reg,
        true,
        WriteSrc::Imm.hw_code(),
        AdderMode::AddImm.hw_code(),
        boot1_rd,
        boot1_cond,
        boot1_io_mode,
        false,
    );
    for cond in 0..256usize {
        table[(cond << 8) | 1] = boot1_word;
    }
    state_map.push(StateMappingInfo {
        id: "__BOOT_OE".to_string(),
        hw_id: 1,
        is_boot: true,
        condition: "rbank".to_string(),
        rd_reg: 0,
        active_transitions: 0,
    });

    // Optional State 2: __BOOT_IN -> sets in_mux_sel <= initial_state.in_bit
    if needs_boot_in {
        let in_bit = init_state.in_bit.unwrap_or(0);
        let boot2_word = encode_word(
            init_hw_id,
            0,
            in_bit,
            false,
            WriteSrc::Imm.hw_code(),
            AdderMode::AddImm.hw_code(),
            init_state.rd_reg,
            init_state.condition.hw_code(),
            IoSelMode::SetIn.hw_code(),
            false,
        );
        for cond in 0..256usize {
            table[(cond << 8) | 2] = boot2_word;
        }
        state_map.push(StateMappingInfo {
            id: "__BOOT_IN".to_string(),
            hw_id: 2,
            is_boot: true,
            condition: "rbank".to_string(),
            rd_reg: 0,
            active_transitions: 0,
        });
    }

    let mut tr_match_counts = vec![0usize; program.transitions.len()];

    // Precompute Moore output bytes for each user state
    let mut state_moore_bytes: Vec<Option<u8>> = Vec::with_capacity(program.states.len());
    for st in &program.states {
        if st.outputs.is_empty() {
            state_moore_bytes.push(None);
        } else {
            let val = encode_outputs(
                &st.outputs,
                &pin_bits,
                &mut warnings,
                &format!("State '{}'", st.id),
            );
            state_moore_bytes.push(Some(val));
        }
    }

    // Compile each user state across all 256 condition bytes
    for (s_idx, st) in program.states.iter().enumerate() {
        let hw_id = name_to_hw[&st.id];

        let mut outgoing: Vec<usize> = program
            .transitions
            .iter()
            .enumerate()
            .filter(|(_, tr)| tr.from == st.id)
            .map(|(i, _)| i)
            .collect();
        outgoing.sort_by_key(|&i| (program.transitions[i].priority, i));

        for cond in 0..=255u8 {
            let mut chosen: Option<usize> = None;
            for &t_idx in &outgoing {
                if let Some(ast) = &parsed_guards[t_idx] {
                    match eval_guard(ast, cond, &pin_bits, st.condition) {
                        Ok(true) => {
                            chosen = Some(t_idx);
                            break;
                        }
                        Ok(false) => {}
                        Err(err) => {
                            errors.push(format!(
                                "Guard eval error on state '{}', transition #{t_idx}: {err}",
                                st.id
                            ));
                            break;
                        }
                    }
                }
            }

            let rom_idx = ((cond as usize) << 8) | (hw_id as usize);

            if let Some(t_idx) = chosen {
                tr_match_counts[t_idx] += 1;
                matched_transition[rom_idx] = Some(t_idx);
                let tr = &program.transitions[t_idx];
                let tgt_idx = state_by_id[&tr.to];
                let tgt_state = &program.states[tgt_idx];
                let tgt_hw_id = name_to_hw[&tgt_state.id];

                let (imm, wr_reg, wr_en, wr_src, adder, io_mode, flag_we) =
                    if let Some(act) = &tr.action {
                        (
                            act.imm,
                            act.wr_reg,
                            act.wr_en,
                            act.wr_src,
                            act.adder,
                            act.io_mode,
                            act.flag_we,
                        )
                    } else {
                        let mut merged_outputs = tgt_state.outputs.clone();
                        if let Some(mealy) = &tr.outputs {
                            for (k, v) in mealy {
                                merged_outputs.insert(k.clone(), *v);
                            }
                        }

                        // Switch in_mux_sel if transitioning into a WorldBit state with a specific in_bit
                        let mut auto_io_mode = IoSelMode::Hold;
                        let mut auto_wr_reg = program.registers.out_reg;
                        let has_outputs = !merged_outputs.is_empty();

                        if has_outputs {
                            let val = encode_outputs(
                                &merged_outputs,
                                &pin_bits,
                                &mut warnings,
                                &format!("Transition '{} -> {}'", tr.from, tr.to),
                            );
                            (
                                val,
                                auto_wr_reg,
                                true,
                                WriteSrc::Imm,
                                AdderMode::AddImm,
                                auto_io_mode,
                                false,
                            )
                        } else {
                            if tgt_state.condition == ConditionSource::WorldBit {
                                if let Some(target_in_bit) = tgt_state.in_bit {
                                    if Some(target_in_bit) != st.in_bit {
                                        auto_io_mode = IoSelMode::SetIn;
                                        auto_wr_reg = target_in_bit;
                                    }
                                }
                            }
                            (
                                0,
                                auto_wr_reg,
                                false,
                                WriteSrc::Imm,
                                AdderMode::AddImm,
                                auto_io_mode,
                                false,
                            )
                        }
                    };

                // If action is present and target wants a different in_bit while io_mode is Hold and wr_en is false
                let final_io_mode = if tr.action.is_some()
                    && io_mode == IoSelMode::Hold
                    && !wr_en
                    && tgt_state.condition == ConditionSource::WorldBit
                {
                    if let Some(tb) = tgt_state.in_bit {
                        if Some(tb) != st.in_bit {
                            IoSelMode::SetIn
                        } else {
                            io_mode
                        }
                    } else {
                        io_mode
                    }
                } else {
                    io_mode
                };

                let final_wr_reg = if final_io_mode == IoSelMode::SetIn && tr.action.is_some() && !wr_en {
                    tgt_state.in_bit.unwrap_or(wr_reg)
                } else {
                    wr_reg
                };

                table[rom_idx] = encode_word(
                    tgt_hw_id,
                    imm,
                    final_wr_reg,
                    wr_en,
                    wr_src.hw_code(),
                    adder.hw_code(),
                    tgt_state.rd_reg,
                    tgt_state.condition.hw_code(),
                    final_io_mode.hw_code(),
                    flag_we,
                );
            } else {
                // Implicit self-loop: restore Moore outputs if defined, otherwise hold registers
                let (imm, wr_en) = match state_moore_bytes[s_idx] {
                    Some(v) => (v, true),
                    None => (0, false),
                };
                table[rom_idx] = encode_word(
                    hw_id,
                    imm,
                    program.registers.out_reg,
                    wr_en,
                    WriteSrc::Imm.hw_code(),
                    AdderMode::AddImm.hw_code(),
                    st.rd_reg,
                    st.condition.hw_code(),
                    IoSelMode::Hold.hw_code(),
                    false,
                );
            }
        }

        state_map.push(StateMappingInfo {
            id: st.id.clone(),
            hw_id,
            is_boot: false,
            condition: st.condition.as_str().to_string(),
            rd_reg: st.rd_reg,
            active_transitions: outgoing.len(),
        });
    }

    let mut transition_coverage = Vec::with_capacity(program.transitions.len());
    for (idx, tr) in program.transitions.iter().enumerate() {
        let count = tr_match_counts[idx];
        if count == 0 {
            warnings.push(format!(
                "Transition '{} -> {}' ({}) is unreachable (matched 0 of 256 condition bytes).",
                tr.from, tr.to, tr.guard
            ));
        }
        transition_coverage.push(TransitionSummary {
            index: idx,
            from: tr.from.clone(),
            to: tr.to.clone(),
            label: tr.label.clone(),
            matched_conditions: count,
        });
    }

    let non_zero_words = table.iter().filter(|&&w| w != 0).count();
    let hex_preview: Vec<String> = table.iter().take(16).map(|w| format!("{w:09x}")).collect();

    CompiledArtifact {
        table,
        boot_cycles,
        hw_to_name,
        name_to_hw,
        matched_transition,
        oe_mask,
        report: CompileReport {
            ok: errors.is_empty(),
            errors,
            warnings,
            boot_cycles,
            total_hw_states: boot_cycles + program.states.len(),
            user_states: program.states.len(),
            oe_mask,
            non_zero_words,
            state_map,
            transition_coverage,
            hex_preview,
        },
    }
}

pub fn format_hex(table: &[u64]) -> String {
    let mut out = String::with_capacity(table.len() * 10);
    for word in table {
        out.push_str(&format!("{word:09x}\n"));
    }
    out
}

pub fn format_bin(table: &[u64]) -> Vec<u8> {
    let mut out = Vec::with_capacity(table.len() * 5);
    for &word in table {
        let bytes = word.to_le_bytes();
        out.extend_from_slice(&bytes[0..5]);
    }
    out
}

pub fn format_rp2040_c_header(program: &FsmProgram, compiled: &CompiledArtifact) -> String {
    let active_states = compiled.report.total_hw_states;
    let mut out = String::new();
    out.push_str(&format!(
        "/* Auto-generated by TT State Machine Studio: {} */\n",
        program.name
    ));
    out.push_str("#pragma once\n#include <stdint.h>\n\n");
    out.push_str(&format!("#define TT_FSM_ACTIVE_STATES {active_states}U\n"));
    out.push_str(&format!(
        "#define TT_FSM_BOOT_CYCLES {}U\n",
        compiled.boot_cycles
    ));
    out.push_str(&format!(
        "#define TT_FSM_OE_MASK 0x{:02X}U\n\n",
        compiled.oe_mask
    ));
    out.push_str("/* Compact state table: indexed as tt_fsm_rom[cond_byte][state_id] (36-bit words in uint64_t) */\n");
    out.push_str(&format!(
        "static const uint64_t tt_fsm_rom[256][{active_states}] = {{\n"
    ));
    for cond in 0..256usize {
        out.push_str("    { ");
        for st in 0..active_states {
            let word = compiled.table[(cond << 8) | st];
            if st + 1 < active_states {
                out.push_str(&format!("0x{word:09X}ULL, "));
            } else {
                out.push_str(&format!("0x{word:09X}ULL"));
            }
        }
        if cond < 255 {
            out.push_str(" },\n");
        } else {
            out.push_str(" }\n");
        }
    }
    out.push_str("};\n\n");
    out.push_str(
        "static inline uint64_t tt_fsm_lookup(uint16_t rom_addr) {\n    uint8_t state = (uint8_t)(rom_addr & 0xFFU);\n    uint8_t cond  = (uint8_t)((rom_addr >> 8) & 0xFFU);\n    if (state >= TT_FSM_ACTIVE_STATES) return 0ULL;\n    return tt_fsm_rom[cond][state];\n}\n",
    );
    out
}

pub fn format_rp2040_py(program: &FsmProgram, compiled: &CompiledArtifact) -> String {
    let active_states = compiled.report.total_hw_states;
    let mut out = String::new();
    out.push_str(&format!(
        "# Auto-generated by TT State Machine Studio: {}\n",
        program.name
    ));
    out.push_str(&format!("ACTIVE_STATES = {active_states}\n"));
    out.push_str(&format!("BOOT_CYCLES = {}\n", compiled.boot_cycles));
    out.push_str(&format!("OE_MASK = 0x{:02x}\n\n", compiled.oe_mask));
    out.push_str("# Compact lookup table: ROM[state_id] = list of 256 36-bit words (or single int if cond-invariant)\n");
    out.push_str("ROM = {\n");
    for st in 0..active_states {
        let first = compiled.table[st];
        let uniform = (1..256usize).all(|c| compiled.table[(c << 8) | st] == first);
        if uniform {
            out.push_str(&format!("    {st}: 0x{first:09x},\n"));
        } else {
            out.push_str(&format!("    {st}: [\n"));
            for chunk in (0..256usize).step_by(8) {
                let items: Vec<String> = (chunk..chunk + 8)
                    .map(|c| format!("0x{:09x}", compiled.table[(c << 8) | st]))
                    .collect();
                out.push_str(&format!("        {},\n", items.join(", ")));
            }
            out.push_str("    ],\n");
        }
    }
    out.push_str("}\n\n");
    out.push_str(
        "def lookup_word(rom_addr: int) -> int:\n    state = rom_addr & 0xFF\n    cond = (rom_addr >> 8) & 0xFF\n    entry = ROM.get(state, 0)\n    return entry if isinstance(entry, int) else entry[cond]\n",
    );
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::parse_fsm_toml;

    #[test]
    fn encode_decode_word_bit_exact() {
        let word = encode_word(0x2A, 0x55, 13, true, 1, 6, 7, 2, 3, true);
        let dec = decode_word(word);
        assert_eq!(dec.next_state, 0x2A);
        assert_eq!(dec.imm8, 0x55);
        assert_eq!(dec.wr_reg, 13);
        assert!(dec.wr_en);
        assert_eq!(dec.wr_mux_sel, 1);
        assert_eq!(dec.adder_mode, 6);
        assert_eq!(dec.next_rd_mux_sel, 7);
        assert_eq!(dec.next_cond_sel, 2);
        assert_eq!(dec.io_sel_mode, 3);
        assert!(dec.flag_we);
    }

    #[test]
    fn compile_coin_turnstile_succeeds() {
        let src = include_str!("../../../examples/coin_turnstile.fsm.toml");
        let prog = parse_fsm_toml(src).unwrap();
        let compiled = compile_program(&prog);
        assert!(compiled.report.ok, "errors: {:?}", compiled.report.errors);
        assert_eq!(compiled.boot_cycles, 2);
        assert_eq!(compiled.oe_mask, 0b0001_1100);
        assert_eq!(compiled.table.len(), ROM_DEPTH);
        assert_eq!(format_hex(&compiled.table).lines().count(), ROM_DEPTH);
    }
}
