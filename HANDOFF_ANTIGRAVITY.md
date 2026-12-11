# Antigravity Handoff: General-Purpose Architectural State Machine (Tiny Tapeout + FPGA)

## 1. Project Overview
This project implements a **general-purpose, table-driven architectural state machine** directly matching the hardware block diagram (`State Block`, `R Bank`, `Adder`, and 4 `Mux`es: `in_mux`, `wr_mux`, `rbank_rd_mux`, `out_mux`).

- **Zero hardcoded application logic**: No opcodes, no instruction decoder, and no hardware call stack. Every clock cycle (or 9-cycle RP2040 fetch on Tiny Tapeout) indexes a 65,536 × 36-bit state transition table using `rom_addr = {cond_byte[7:0], state_reg[7:0]}`.
- **Reference application**: Reads an 8-bit `counter` (`0x00`), string `length` (`0x01`, clamped to 128), and up to 128 ASCII bytes (`0x02..0x81`) from an emulated AT24C02 I2C EEPROM (`0x50`), converts the counter to 3 decimal ASCII digits, initializes an emulated Arduino PCF8574 (`0x27`) + HD44780 4-bit I2C LCD, and displays `"DDD: <ascii>"`.
- **Tiny Tapeout ready**: `tt_um_state_machine.v` exposes standard Tiny Tapeout ports (`ui_in`, `uo_out`, `uio_in`, `uio_out`, `uio_oe`, `ena`, `clk`, `rst_n`), using `ui_in`/`uo_out` for a 9-cycle RP2040 state-table loader and `uio[7:0]` as a programmable-direction World bus (`uio_oe` driven directly from `R Bank` for true open-drain I2C with no external glue).

---

## 2. Repository / Archive Layout

| Path | Purpose |
| :--- | :--- |
| `rtl/tt_um_state_machine.v` | **Primary Tiny Tapeout ASIC top module** (RP2040 9-cycle fetch bus + programmable `uio_oe`). |
| `rtl/state_machine_core.v` | Standalone FPGA/simulation table-driven core IP (single-cycle internal 64K × 36-bit ROM). |
| `rtl/state_engine_core.v` | Earlier 16-bit micro-sequencer variant (kept for reference/comparison). |
| `sim/i2c_eeprom_model.v` | Behavioral AT24C02-style I2C EEPROM model (`0x50`). |
| `sim/i2c_lcd_model.v` | Behavioral Arduino PCF8574 (`0x27`) + HD44780 4-bit LCD model. |
| `sim/tb_tt_system.v` | Full Tiny Tapeout testbench (emulated RP2040 table server + open-drain `uio` pads + EEPROM/LCD). |
| `sim/tb_fsm.v` | Standalone testbench for `state_machine_core.v`. |
| `sim/tb_system.v` | Standalone testbench for `state_engine_core.v`. |
| `tools/compile_fsm.py` | Reusable Python FSM compiler (`FSMCompiler`) + standalone EEPROM-to-LCD program. |
| `tools/compile_tt_fsm.py` | Tiny Tapeout FSM compiler using open-drain `uio_oe` control (`tt_state_table.hex`). |
| `tools/assemble_program.py` | Assembler for the earlier `state_engine_core.v` variant (`program.hex`). |
| `docs/state_machine_programming_guide.md` | Full bit-field reference, idioms, and standalone examples for the table-driven FSM. |
| `docs/state_engine_programming_guide.md` | ISA guide for the earlier `state_engine_core.v` variant. |
| `tt_template/info.yaml` | Starter Tiny Tapeout manifest (set to `1x2` tiles for 16 regs; switch to `1x1` if `REG_ADDR_W=3`). |
| `tt_template/src/project.v` | Copy of `tt_um_state_machine.v` ready for Tiny Tapeout template `src/`. |
| `tt_template/src/config.json` | Starter OpenLane/LibreLane config for Tiny Tapeout hardening. |

---

## 3. Verified Baseline Results

### Simulation (Icarus Verilog 11.0, `-g2005 -Wall`, 0 warnings)
All 3 automated tests pass on both `tb_tt_system.v` and `tb_fsm.v`:
- **Test 1 (`counter=42`, `length=13`)**: `"042: Hello, World!"` (99,558 clocks / 11,062 states on `tt_um_state_machine`).
- **Test 2 (`counter=255`, `length=128`)**: `"255: "` + all 128 printable ASCII chars (671,967 clocks / 74,663 states).
- **Test 3 (`counter=0`, `length=0`)**: `"000: "` (34,785 clocks / 3,865 states).

### Synthesis Baseline (Yosys 0.23 — Generic Standard Cells & iCE40)
- **`tt_um_state_machine` (`REG_ADDR_W = 4`, 16 regs)**: 198 FFs + 1,300 2-input `cmos2` gates (1,498 cells total; 430 iCE40 `SB_LUT4`). Target: **1×2 Tiny Tapeout tiles**.
- **`tt_um_state_machine` (`REG_ADDR_W = 3`, 8 regs)**: 129 FFs + 862 2-input `cmos2` gates (991 cells total; 258 iCE40 `SB_LUT4`). Target: **1×1 Tiny Tapeout tile**.
- **`state_machine_core` (with baked 64K table, `-nobram`)**: 903 iCE40 `SB_LUT4` / 572 Xilinx 7-Series LUTs, 157 FFs.

---

## 4. Quick Commands to Verify Locally

```bash
# 1. Regenerate Tiny Tapeout 64K x 36-bit state table
python3 tools/compile_tt_fsm.py

# 2. Simulate Tiny Tapeout ASIC + emulated RP2040 + EEPROM + Arduino I2C LCD
iverilog -g2005 -Wall -o sim_tt.vvp rtl/tt_um_state_machine.v sim/i2c_eeprom_model.v sim/i2c_lcd_model.v sim/tb_tt_system.v
vvp sim_tt.vvp

# 3. Quick Yosys gate-count check (16-reg default vs 8-reg compact)
yosys -p "read_verilog rtl/tt_um_state_machine.v; synth -top tt_um_state_machine; abc -g cmos2; stat"
yosys -p "read_verilog rtl/tt_um_state_machine.v; chparam -set REG_ADDR_W 3 tt_um_state_machine; synth -top tt_um_state_machine; abc -g cmos2; stat"
```

*(Note: `tb_tt_system.v` reads `tt_state_table.hex` from the current working directory; run `vvp` from the folder containing `tt_state_table.hex`, or copy `tools/tt_state_table.hex` into the working directory.)*

---

## 5. Next Steps for Antigravity

1. **Run Official Tiny Tapeout Hardening (OpenLane / LibreLane on Sky130 or IHP SG13G2)**:
   - Copy `tt_template/info.yaml`, `tt_template/src/project.v`, and `tt_template/src/config.json` into a Tiny Tapeout Verilog template repository (or run `tt_tool.py --create-user-config` + local LibreLane/OpenLane Docker hardening).
   - Check actual Sky130/IHP cell utilization, routing congestion, and setup/hold timing at 50 MHz (`CLOCK_PERIOD: 20`).
   - Verify whether `REG_ADDR_W = 4` fits cleanly in `1x2` tiles (target `< 75%` utilization) and optionally test `REG_ADDR_W = 3` in `1x1` tile.
2. **Add Tiny Tapeout CI `cocotb` Testbench (`test/test.py`)**:
   - Port the RP2040 9-cycle state-table server + I2C EEPROM/LCD checks from `sim/tb_tt_system.v` into `test/test.py` so both RTL and post-synthesis gate-level (`GATES=yes`) Tiny Tapeout CI checks pass.
3. **Write RP2040 Demo-Board Firmware (MicroPython / PIO)**:
   - Implement the 9-cycle state-table server on the Tiny Tapeout demo board RP2040 reading `uo_out[7:0]` (`{phase[3:0], addr_nibble[3:0]}`) and driving `ui_in[7:0]` from flash/RAM.
   - Note: For a 256-bubble program where most bubbles ignore `cond_byte`, the RP2040 can store a compact table (e.g., ~2–4 KiB in RP2040 SRAM) rather than a raw 288 KiB uncompressed array, serving the exact same 36-bit words on demand.
4. **Optional 1×1 Tile Optimization**:
   - If targeting a single `1x1` tile, set `REG_ADDR_W = 3` (8 registers) in `tt_um_state_machine.v` and update `compile_tt_fsm.py` to reuse `R_CTR`/`R_LEN` sequentially and pack return IDs so the reference EEPROM-to-LCD FSM fits in 8 registers.
