use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum PinDir {
    #[default]
    In,
    Out,
    InOut,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PinConfig {
    pub name: String,
    pub dir: PinDir,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RegistersConfig {
    #[serde(default)]
    pub out_reg: u8,
    #[serde(default = "default_oe_reg")]
    pub oe_reg: u8,
}

fn default_oe_reg() -> u8 {
    15
}

impl Default for RegistersConfig {
    fn default() -> Self {
        Self {
            out_reg: 0,
            oe_reg: 15,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ConditionSource {
    #[default]
    World,
    RBank,
    WorldBit,
    FlagC,
}

impl ConditionSource {
    pub fn hw_code(self) -> u8 {
        match self {
            ConditionSource::RBank => 0,
            ConditionSource::World => 1,
            ConditionSource::WorldBit => 2,
            ConditionSource::FlagC => 3,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            ConditionSource::World => "world",
            ConditionSource::RBank => "rbank",
            ConditionSource::WorldBit => "world_bit",
            ConditionSource::FlagC => "flag_c",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum WriteSrc {
    #[default]
    Imm,
    Adder,
    RBank,
    World,
}

impl WriteSrc {
    pub fn hw_code(self) -> u8 {
        match self {
            WriteSrc::Imm => 0,
            WriteSrc::Adder => 1,
            WriteSrc::RBank => 2,
            WriteSrc::World => 3,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            WriteSrc::Imm => "imm",
            WriteSrc::Adder => "adder",
            WriteSrc::RBank => "rbank",
            WriteSrc::World => "world",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum AdderMode {
    #[default]
    AddImm,
    SubImm,
    Shl0,
    ShlC,
    ShlWbit,
    AddOpB,
    SubOpB,
    LoadOpB,
}

impl AdderMode {
    pub fn hw_code(self) -> u8 {
        match self {
            AdderMode::AddImm => 0,
            AdderMode::SubImm => 1,
            AdderMode::Shl0 => 2,
            AdderMode::ShlC => 3,
            AdderMode::ShlWbit => 4,
            AdderMode::AddOpB => 5,
            AdderMode::SubOpB => 6,
            AdderMode::LoadOpB => 7,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            AdderMode::AddImm => "add_imm",
            AdderMode::SubImm => "sub_imm",
            AdderMode::Shl0 => "shl0",
            AdderMode::ShlC => "shl_c",
            AdderMode::ShlWbit => "shl_wbit",
            AdderMode::AddOpB => "add_op_b",
            AdderMode::SubOpB => "sub_op_b",
            AdderMode::LoadOpB => "load_op_b",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum IoSelMode {
    #[default]
    Hold,
    SetOut,
    SetIn,
    SetOe,
}

impl IoSelMode {
    pub fn hw_code(self) -> u8 {
        match self {
            IoSelMode::Hold => 0,
            IoSelMode::SetOut => 1,
            IoSelMode::SetIn => 2,
            IoSelMode::SetOe => 3,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            IoSelMode::Hold => "hold",
            IoSelMode::SetOut => "set_out",
            IoSelMode::SetIn => "set_in",
            IoSelMode::SetOe => "set_oe",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct HardwareAction {
    #[serde(default)]
    pub wr_en: bool,
    #[serde(default)]
    pub wr_reg: u8,
    #[serde(default)]
    pub wr_src: WriteSrc,
    #[serde(default)]
    pub imm: u8,
    #[serde(default)]
    pub adder: AdderMode,
    #[serde(default)]
    pub io_mode: IoSelMode,
    #[serde(default)]
    pub flag_we: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StateNode {
    pub id: String,
    #[serde(default)]
    pub label: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
    #[serde(default)]
    pub condition: ConditionSource,
    #[serde(default)]
    pub rd_reg: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub in_bit: Option<u8>,
    #[serde(default)]
    pub outputs: BTreeMap<String, u8>,
    #[serde(default = "default_pos")]
    pub pos: [f64; 2],
}

fn default_pos() -> [f64; 2] {
    [240.0, 240.0]
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct CurveControl {
    pub dx: f64,
    pub dy: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TransitionEdge {
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub guard: String,
    #[serde(default = "default_priority")]
    pub priority: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outputs: Option<BTreeMap<String, u8>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<HardwareAction>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub curve: Option<CurveControl>,
}

fn default_priority() -> i32 {
    1
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StimulusScenario {
    pub name: String,
    #[serde(default = "default_cycles")]
    pub cycles: usize,
    #[serde(default)]
    pub signals: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SimulationConfig {
    #[serde(default = "default_cycles")]
    pub default_cycles: usize,
    #[serde(default)]
    pub stimuli: Vec<StimulusScenario>,
}

fn default_cycles() -> usize {
    16
}

impl Default for SimulationConfig {
    fn default() -> Self {
        Self {
            default_cycles: 16,
            stimuli: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FsmProgram {
    #[serde(default = "default_format")]
    pub format: String,
    #[serde(default = "default_name")]
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_target")]
    pub target: String,
    pub initial_state: String,
    #[serde(default)]
    pub registers: RegistersConfig,
    #[serde(default)]
    pub pins: BTreeMap<String, PinConfig>,
    #[serde(default)]
    pub states: Vec<StateNode>,
    #[serde(default)]
    pub transitions: Vec<TransitionEdge>,
    #[serde(default)]
    pub simulation: SimulationConfig,
}

fn default_format() -> String {
    "tt-fsm/v1".to_string()
}

fn default_name() -> String {
    "Untitled State Machine".to_string()
}

fn default_target() -> String {
    "tt_um_peterhindes_state_machine".to_string()
}

pub fn parse_pin_index(key: &str) -> Option<u8> {
    let suffix = key.strip_prefix("uio")?;
    let idx: u8 = suffix.parse().ok()?;
    if idx < 8 {
        Some(idx)
    } else {
        None
    }
}

pub fn parse_fsm_toml(input: &str) -> Result<FsmProgram, String> {
    let mut program: FsmProgram =
        toml::from_str(input).map_err(|e| format!("TOML parse error: {e}"))?;

    if program.format.is_empty() {
        program.format = default_format();
    }
    if program.target.is_empty() {
        program.target = default_target();
    }
    for state in &mut program.states {
        if state.label.is_empty() {
            state.label = state.id.clone();
        }
    }
    for key in program.pins.keys() {
        if parse_pin_index(key).is_none() {
            return Err(format!(
                "Invalid pin key '{key}'; expected 'uio0' through 'uio7'"
            ));
        }
    }
    Ok(program)
}

fn toml_quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn format_num(v: f64) -> String {
    if (v - v.round()).abs() < 1e-6 {
        format!("{}", v.round() as i64)
    } else {
        format!("{:.2}", v)
    }
}

fn format_outputs_inline(outputs: &BTreeMap<String, u8>) -> String {
    let pairs: Vec<String> = outputs.iter().map(|(k, v)| format!("{k} = {v}")).collect();
    format!("{{ {} }}", pairs.join(", "))
}

/// Deterministic, Git-friendly TOML serializer keeping diffs minimal and human-readable.
pub fn serialize_fsm_toml(program: &FsmProgram) -> String {
    let mut out = String::new();
    out.push_str(&format!("format = {}\n", toml_quote(&program.format)));
    out.push_str(&format!("name = {}\n", toml_quote(&program.name)));
    out.push_str(&format!(
        "description = {}\n",
        toml_quote(&program.description)
    ));
    out.push_str(&format!("target = {}\n", toml_quote(&program.target)));
    out.push_str(&format!(
        "initial_state = {}\n\n",
        toml_quote(&program.initial_state)
    ));

    out.push_str("[registers]\n");
    out.push_str(&format!("out_reg = {}\n", program.registers.out_reg));
    out.push_str(&format!("oe_reg = {}\n\n", program.registers.oe_reg));

    out.push_str("[pins]\n");
    for idx in 0..8u8 {
        let key = format!("uio{idx}");
        if let Some(pin) = program.pins.get(&key) {
            let dir_str = match pin.dir {
                PinDir::In => "in",
                PinDir::Out => "out",
                PinDir::InOut => "in_out",
            };
            if pin.description.is_empty() {
                out.push_str(&format!(
                    "{key} = {{ name = {}, dir = {} }}\n",
                    toml_quote(&pin.name),
                    toml_quote(dir_str)
                ));
            } else {
                out.push_str(&format!(
                    "{key} = {{ name = {}, dir = {}, description = {} }}\n",
                    toml_quote(&pin.name),
                    toml_quote(dir_str),
                    toml_quote(&pin.description)
                ));
            }
        }
    }

    for state in &program.states {
        out.push_str("\n[[states]]\n");
        out.push_str(&format!("id = {}\n", toml_quote(&state.id)));
        out.push_str(&format!(
            "label = {}\n",
            toml_quote(if state.label.is_empty() {
                &state.id
            } else {
                &state.label
            })
        ));
        if !state.description.is_empty() {
            out.push_str(&format!(
                "description = {}\n",
                toml_quote(&state.description)
            ));
        }
        out.push_str(&format!(
            "condition = {}\n",
            toml_quote(state.condition.as_str())
        ));
        out.push_str(&format!("rd_reg = {}\n", state.rd_reg));
        if let Some(in_bit) = state.in_bit {
            out.push_str(&format!("in_bit = {in_bit}\n"));
        }
        if !state.outputs.is_empty() {
            out.push_str(&format!(
                "outputs = {}\n",
                format_outputs_inline(&state.outputs)
            ));
        }
        out.push_str(&format!(
            "pos = [{}, {}]\n",
            format_num(state.pos[0]),
            format_num(state.pos[1])
        ));
    }

    for tr in &program.transitions {
        out.push_str("\n[[transitions]]\n");
        out.push_str(&format!("from = {}\n", toml_quote(&tr.from)));
        out.push_str(&format!("to = {}\n", toml_quote(&tr.to)));
        out.push_str(&format!("label = {}\n", toml_quote(&tr.label)));
        out.push_str(&format!("guard = {}\n", toml_quote(&tr.guard)));
        out.push_str(&format!("priority = {}\n", tr.priority));
        if let Some(outputs) = &tr.outputs {
            if !outputs.is_empty() {
                out.push_str(&format!("outputs = {}\n", format_outputs_inline(outputs)));
            }
        }
        if let Some(curve) = &tr.curve {
            out.push_str(&format!(
                "curve = {{ dx = {}, dy = {} }}\n",
                format_num(curve.dx),
                format_num(curve.dy)
            ));
        }
        if let Some(act) = &tr.action {
            out.push_str("\n[transitions.action]\n");
            out.push_str(&format!("wr_en = {}\n", act.wr_en));
            out.push_str(&format!("wr_reg = {}\n", act.wr_reg));
            out.push_str(&format!("wr_src = {}\n", toml_quote(act.wr_src.as_str())));
            out.push_str(&format!("imm = {}\n", act.imm));
            out.push_str(&format!("adder = {}\n", toml_quote(act.adder.as_str())));
            out.push_str(&format!("io_mode = {}\n", toml_quote(act.io_mode.as_str())));
            out.push_str(&format!("flag_we = {}\n", act.flag_we));
        }
    }

    out.push_str("\n[simulation]\n");
    out.push_str(&format!(
        "default_cycles = {}\n",
        program.simulation.default_cycles
    ));

    for stim in &program.simulation.stimuli {
        out.push_str("\n[[simulation.stimuli]]\n");
        out.push_str(&format!("name = {}\n", toml_quote(&stim.name)));
        out.push_str(&format!("cycles = {}\n", stim.cycles));
        let sig_pairs: Vec<String> = stim
            .signals
            .iter()
            .map(|(k, v)| format!("{k} = {}", toml_quote(v)))
            .collect();
        out.push_str(&format!("signals = {{ {} }}\n", sig_pairs.join(", ")));
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_coin_turnstile_toml() {
        let src = include_str!("../../../examples/coin_turnstile.fsm.toml");
        let parsed = parse_fsm_toml(src).expect("should parse coin_turnstile.fsm.toml");
        assert_eq!(parsed.initial_state, "Locked");
        assert_eq!(parsed.states.len(), 2);
        assert_eq!(parsed.transitions.len(), 4);
        let serialized = serialize_fsm_toml(&parsed);
        let reparsed = parse_fsm_toml(&serialized).expect("should reparse canonical TOML");
        assert_eq!(parsed, reparsed);
    }
}
