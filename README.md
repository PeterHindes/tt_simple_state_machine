![](../../workflows/gds/badge.svg) ![](../../workflows/docs/badge.svg) ![](../../workflows/test/badge.svg) ![](../../workflows/fpga/badge.svg)

# Architectural State Machine (Tiny Tapeout SKY130)

- [Read the documentation for project](docs/info.md)
- [State machine programming guide](docs/state_machine_programming_guide.md)

## Overview

A **general-purpose, table-driven architectural state machine** targeting Tiny Tapeout SKY130 (`1x1` tile, top module `tt_um_peterhindes_state_machine`).

- **Zero hardcoded application logic**: No opcodes, instruction decoder, or hardware stack. Every state transition fetches a 36-bit state word indexed by `{cond_byte[7:0], state_reg[7:0]}` over a 9-cycle RP2040 bus (`uo_out` / `ui_in`).
- **Programmable World Bus (`uio[7:0]`)**: `uio_out` and `uio_oe` are driven directly from the 8 × 8-bit `r_bank` (`REG_ADDR_W = 3` for `1x1` tile, configurable to 16 registers via `REG_ADDR_W = 4` on `1x2` tiles) via `out_mux` and `oe_mux`, enabling true open-drain I2C and GPIO control without external glue logic.
- **Reference Application**: Compiles an FSM (`tools/compile_tt_fsm.py`) that reads a counter and ASCII string from an I2C EEPROM (`0x50`) and displays `"DDD: <ascii>"` on an I2C HD44780 LCD (`0x27`).

## Repository Layout

- `src/project.v`, `src/config.json`, `info.yaml`: Tiny Tapeout SKY130 submission sources (`tt_um_peterhindes_state_machine`).
- `test/`: Cocotb verification testbench (`test/tb.v`, `test/test.py`, `test/Makefile`) used by Tiny Tapeout RTL & Gate-Level CI.
- `docs/`: Tiny Tapeout datasheet ([docs/info.md](docs/info.md)) and programming guides.
- `rtl/`: Standalone FPGA/simulation core variants (`tt_um_state_machine.v`, `state_machine_core.v`, `state_engine_core.v`).
- `sim/`: Behavioral I2C EEPROM/LCD models and full-system Verilog testbenches (`tb_tt_system.v`, `tb_fsm.v`, `tb_system.v`).
- `tools/`: Python FSM compilers (`compile_tt_fsm.py`, `compile_fsm.py`) and compiled hex tables.
