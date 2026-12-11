# Programming Guide: General-Purpose State Engine Core

This guide documents how to write, assemble, and deploy programs for `state_engine_core.v` without modifying the core RTL. Every application is defined entirely by a 512-word hex image (`PROG_FILE`, default `program.hex`) and the external peripherals wired to `world_in` and `world_out`.

---

## 1. Programmer's Model

The core executes one 16-bit instruction per clock cycle. All computation flows through the blocks shown in the hardware architecture: **State Block**, **R Bank**, **Adder**, and the four **Muxes** (`in_mux`, `wr_mux`, `rbank_rd_mux`, `out_mux`).

### Architectural State

| Resource | Width | Reset Value | Description |
| :--- | :---: | :---: | :--- |
| `R0` – `R7` | 8 bits × 8 | `0x00` | General-purpose register bank (`R Bank`). |
| `state_op_reg` | 8 bits | `0x00` | Internal operand latch inside the State Block for two-register ops. |
| `out_sel_reg` | 3 bits | `0` (`R0`) | Selects which register drives `world_out` through `out_mux`. |
| `in_sel_reg` | 3 bits | `0` (`bit 0`) | Selects which `world_in` bit drives `world_bit` through `in_mux`. |
| `pc` | 9 bits | `0x000` | Program counter indexing `prog_rom[0:511]`. |
| `call_stack` / `sp` | 9 bits × 8 / 3 bits | `0` | Hardware return-address stack supporting up to 8 nested `CALL`s. |
| `flag_z` | 1 bit | `0` | Set to `1` when the Adder output equals `0x00`. |
| `flag_c` | 1 bit | `0` | Carry/borrow output of the Adder (and shifted-out MSB for `SHL`). |

### Flag Semantics

Only Adder instructions (`ADDI`, `SUBI`, `CMPI`, `SHL`, `ADD_OP`, `SUB_OP`, `CMP_OP`) update `flag_z` and `flag_c`. Immediate loads (`LDI`), moves (`MOV_OP`), I/O mux selects, and branches leave flags unchanged.

| Operation | Underlying Adder Math | `flag_z = 1` | `flag_c = 1` | `flag_c = 0` |
| :--- | :--- | :--- | :--- | :--- |
| Addition (`ADDI`, `ADD_OP`) | `a + b + 0` | Result is `0` | Unsigned overflow (`>= 256`) | No overflow (`< 256`) |
| Subtraction / Compare (`SUBI`, `CMPI`, `SUB_OP`, `CMP_OP`) | `a + (~b) + 1` | `a == b` | `a >= b` (unsigned, no borrow) | `a < b` (unsigned borrow) |
| Left Shift (`SHL`) | `a + a + cin` | Result is `0` | Shifted-out MSB (`a[7]`) was `1` | Shifted-out MSB (`a[7]`) was `0` |

---

## 2. Instruction Set Architecture (ISA)

Every instruction is 16 bits wide (`[15:0]`). Unused bits should be `0`.

### Encoding Formats

| Format | Bits `[15:12]` | Bits `[11:9]` | Bit `[8]` | Bits `[7:0]` | Instructions |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **Immediate** | `opcode` | `rd` (`0..7`) | `sub` (`0`/`1`) | `imm8` (`0x00..0xFF`) | `LDI`, `ADDI`, `SUBI`, `CMPI` |
| **Shift** | `0x3` | `rd` (`0..7`) | `0` | `000000` + `cin_mode[1:0]` | `SHL` |
| **Reg / Ctrl** | `0x4` | `rd` or `sel` | `0` | `0000` + `subop[3:0]` | `LOAD_OP` .. `HALT` |
| **Branch** | `opcode` | `000` | `addr9[8]` | `addr9[7:0]` | `JMP`, `CALL`, `JZ` .. `JWIN0` |

### Complete Opcode Table

#### Data & Arithmetic Instructions

| Mnemonic | Opcode | Encoding (`16'h`) | Operation | Flags |
| :--- | :---: | :--- | :--- | :---: |
| `LDI rd, imm8` | `0x0` | `{4'h0, rd, 1'b0, imm8}` | `R[rd] <= imm8` | — |
| `ADDI rd, imm8` | `0x1` | `{4'h1, rd, 1'b0, imm8}` | `R[rd] <= R[rd] + imm8` | Z, C |
| `SUBI rd, imm8` | `0x1` | `{4'h1, rd, 1'b1, imm8}` | `R[rd] <= R[rd] - imm8` | Z, C |
| `CMPI rd, imm8` | `0x2` | `{4'h2, rd, 1'b1, imm8}` | `R[rd] - imm8` (discard result) | Z, C |
| `SHL rd, mode` | `0x3` | `{4'h3, rd, 7'b0, mode[1:0]}` | `R[rd] <= (R[rd] << 1) \| cin` | Z, C |

**`SHL` carry-in modes (`mode[1:0]`):**

| `mode` | Carry-In (`cin`) Source | Typical Use |
| :---: | :--- | :--- |
| `0` | Constant `0` | Standard logical left shift; shifts MSB into `flag_c` |
| `1` | Constant `1` | Left shift with `1` shifted into LSB |
| `2` | `flag_c` | Multi-register shift / nibble splitting |
| `3` | `world_bit` (`world_in[in_sel_reg]`) | Serial RX (I2C, SPI, UART bit sampling) |

#### Register & Control Sub-Operations (`opcode = 0x4`)

| Mnemonic | `subop` | Encoding (`16'h`) | Operation | Flags |
| :--- | :---: | :--- | :--- | :---: |
| `LOAD_OP rd` | `0x0` | `{4'h4, rd, 5'b0, 4'h0}` | `state_op_reg <= R[rd]` | — |
| `ADD_OP rd` | `0x1` | `{4'h4, rd, 5'b0, 4'h1}` | `R[rd] <= R[rd] + state_op_reg` | Z, C |
| `SUB_OP rd` | `0x2` | `{4'h4, rd, 5'b0, 4'h2}` | `R[rd] <= R[rd] - state_op_reg` | Z, C |
| `CMP_OP rd` | `0x3` | `{4'h4, rd, 5'b0, 4'h3}` | `R[rd] - state_op_reg` (discard result) | Z, C |
| `MOV_OP rd` | `0x4` | `{4'h4, rd, 5'b0, 4'h4}` | `R[rd] <= state_op_reg` | — |
| `RD_WORLD rd` | `0x5` | `{4'h4, rd, 5'b0, 4'h5}` | `R[rd] <= world_in[7:0]` (full parallel byte) | — |
| `SET_OUT rd` | `0x6` | `{4'h4, rd, 5'b0, 4'h6}` | `out_sel_reg <= rd` (`world_out = R[rd]`) | — |
| `SET_IN sel` | `0x7` | `{4'h4, sel, 5'b0, 4'h7}` | `in_sel_reg <= sel` (`world_bit = world_in[sel]`) | — |
| `RET` | `0x8` | `16'h4008` | `sp <= sp - 1; pc <= call_stack[sp - 1]` | — |
| `HALT` | `0x9` | `16'h4009` | `pc <= pc` (stop execution until reset) | — |

#### Control Flow Instructions

| Mnemonic | Opcode | Encoding (`16'h`) | Condition | Action |
| :--- | :---: | :--- | :--- | :--- |
| `JMP addr9` | `0x5` | `{4'h5, 3'b0, addr9}` | Always | `pc <= addr9` |
| `CALL addr9` | `0x6` | `{4'h6, 3'b0, addr9}` | Always | `call_stack[sp] <= pc + 1; sp <= sp + 1; pc <= addr9` |
| `JZ addr9` | `0x7` | `{4'h7, 3'b0, addr9}` | `flag_z == 1` | `pc <= addr9` |
| `JNZ addr9` | `0x8` | `{4'h8, 3'b0, addr9}` | `flag_z == 0` | `pc <= addr9` |
| `JC addr9` | `0x9` | `{4'h9, 3'b0, addr9}` | `flag_c == 1` | `pc <= addr9` |
| `JNC addr9` | `0xA` | `{4'hA, 3'b0, addr9}` | `flag_c == 0` | `pc <= addr9` |
| `JWIN1 addr9` | `0xB` | `{4'hB, 3'b0, addr9}` | `world_bit == 1` | `pc <= addr9` |
| `JWIN0 addr9` | `0xC` | `{4'hC, 3'b0, addr9}` | `world_bit == 0` | `pc <= addr9` |

---

## 3. Core Programming Idioms

Because `R Bank` has a single read mux (`rbank_rd_mux`) and the datapath uses a pure **Adder** (no separate bitwise ALU), a few clean patterns cover almost every embedded task.

### Copying and Comparing Two Registers

Use `state_op_reg` as the bridge between two registers:

```python
# Copy R1 -> R3
a.load_op(1)      # state_op_reg = R1
a.mov_op(3)       # R3 = state_op_reg

# Branch to "done" if R5 >= R4 (unsigned)
a.load_op(4)      # state_op_reg = R4
a.cmp_op(5)       # computes R5 - R4; flag_c = 1 iff R5 >= R4
a.jc("done")
```

### Software Delay Loop

Each loop iteration (`SUBI` + `JNZ`) takes 2 clock cycles:

```python
# Wait 200 cycles (100 iterations * 2 cycles)
a.ldi(2, 100)
a.label("delay_loop")
a.subi(2, 1)
a.jnz("delay_loop")
```

### Serial Bit-Banging TX and RX (Using Only the Adder)

Left-shifting with `SHL rd, 0` (`rd + rd + 0`) places the MSB into `flag_c`. Left-shifting with `SHL rd, 3` (`rd + rd + world_bit`) shifts an external input pin directly into bit 0:

```python
# Shift out 8 bits of R1 MSB-first on world_out[0] (DATA), world_out[1] (CLK)
a.ldi(2, 8)
a.label("tx_loop")
a.shl(1, 0)             # MSB of R1 -> flag_c
a.jc("send_1")
a.ldi(0, 0x00)          # CLK=0, DATA=0
a.ldi(0, 0x02)          # CLK=1, DATA=0
a.ldi(0, 0x00)          # CLK=0, DATA=0
a.jmp("tx_next")
a.label("send_1")
a.ldi(0, 0x01)          # CLK=0, DATA=1
a.ldi(0, 0x03)          # CLK=1, DATA=1
a.ldi(0, 0x01)          # CLK=0, DATA=1
a.label("tx_next")
a.subi(2, 1)
a.jnz("tx_loop")

# Shift in 8 bits from world_in[0] MSB-first into R1
a.set_in(0)
a.ldi(1, 0)
a.ldi(2, 8)
a.label("rx_loop")
a.ldi(0, 0x02)          # CLK=1
a.shl(1, 3)             # R1 = (R1 << 1) | world_in[0]
a.ldi(0, 0x00)          # CLK=0
a.subi(2, 1)
a.jnz("rx_loop")
```

### Splitting a Byte into High and Low Nibbles (No Bitwise AND/OR)

This is the technique used to drive a 4-bit HD44780 LCD over a PCF8574 backpack:

```python
# Input:  R6 = 0xAB
# Output: R1 = 0xA0 (high nibble in [7:4]), R6 = 0xB0 (low nibble in [7:4])
a.ldi(1, 0)
a.ldi(2, 4)
a.label("split4")
a.shl(6, 0)             # MSB of R6 -> flag_c
a.shl(1, 2)             # flag_c -> LSB of R1
a.subi(2, 1)
a.jnz("split4")
# R1 is now 0x0A, R6 is now 0xB0. Shift R1 left 4 times -> 0xA0:
a.shl(1, 0)
a.shl(1, 0)
a.shl(1, 0)
a.shl(1, 0)
```

Because the lower 4 bits of `0xA0` and `0xB0` are `0000`, adding control bits (e.g., `ADDI R1, 0x0D` for `BL=1, EN=1, RW=0, RS=1`) produces the exact same result as a bitwise OR.

### Binary-to-ASCII Decimal Conversion

Repeated subtraction converts an 8-bit unsigned value (`0..255`) into three ASCII digits (`'0'..'9'`):

```python
# Input: R3 = binary value (0..255)
# Emits hundreds digit in R5
a.ldi(5, ord('0'))
a.label("hund_loop")
a.cmpi(3, 100)          # flag_c = 1 iff R3 >= 100
a.jnc("hund_done")
a.subi(3, 100)
a.addi(5, 1)
a.jmp("hund_loop")
a.label("hund_done")
# Repeat with 10 for tens, then ADDI R3, ord('0') for ones.
```

---

## 4. Complete Example: Building a New Application

To run a completely different application on the same `state_engine_core.v`, write a Python script using the `Assembler` class from `assemble_program.py`, generate a new `.hex` file, and pass it via the `PROG_FILE` parameter.

### Example: Button-Triggered 8-Bit Binary Counter on LEDs

Suppose `world_in[0]` is a push-button (active high) and `world_out[7:0]` drives 8 LEDs. Each rising edge on `world_in[0]` increments the LED count by 1.

```python
from assemble_program import Assembler, OP_REG, SUB_HALT, PROG_DEPTH

R_LED = 0  # R0 routed to world_out[7:0]

def build_led_counter():
    a = Assembler()

    a.label("start")
    a.set_out(R_LED)        # world_out = R0
    a.set_in(0)             # world_bit = world_in[0] (button)
    a.ldi(R_LED, 0)         # Clear LEDs

    # Wait for button press (world_in[0] == 1)
    a.label("wait_press")
    a.jwin0("wait_press")

    # Increment counter on rising edge
    a.addi(R_LED, 1)

    # Wait for button release (world_in[0] == 0)
    a.label("wait_release")
    a.jwin1("wait_release")

    a.jmp("wait_press")
    return a

if __name__ == "__main__":
    words = build_led_counter().encode()
    halt_word = (OP_REG << 12) | SUB_HALT
    with open("led_counter.hex", "w") as f:
        for i in range(PROG_DEPTH):
            f.write(f"{(words[i] if i < len(words) else halt_word):04x}\n")
```

Instantiate the unchanged core IP in your top-level or testbench with the new hex file:

```verilog
state_engine_core #(
    .PROG_FILE("led_counter.hex")
) u_led_counter (
    .clk       (clk),
    .rst_n     (rst_n),
    .world_in  ({7'b0, button_in}),
    .world_out (leds_out)
);
```

---

## 5. Build, Simulation, and Synthesis Workflow

1. **Assemble your program** into a 512-line hex file (unused entries padded with `4009` = `HALT`):
   ```bash
   python3 assemble_program.py
   ```
2. **Simulate with Icarus Verilog**:
   ```bash
   iverilog -g2005 -Wall -o sim.vvp state_engine_core.v i2c_eeprom_model.v i2c_lcd_model.v tb_system.v
   vvp sim.vvp
   ```
3. **Synthesize with Yosys** (example for Lattice iCE40 or Xilinx 7-Series):
   ```bash
   yosys -p "read_verilog state_engine_core.v; synth_ice40 -top state_engine_core; stat"
   yosys -p "read_verilog state_engine_core.v; synth_xilinx -family xc7 -top state_engine_core; stat"
   ```

---

## 6. Practical Tips & Limits

- **Program size**: Default `PROG_DEPTH = 512` (`PC_WIDTH = 9`). If a program needs more than 512 instructions, widen `PC_WIDTH` and `PROG_DEPTH` (and widen branch target fields accordingly).
- **Stack depth**: Default `STACK_DEPTH = 8`. Exceeding 8 simultaneous nested `CALL`s wraps the 3-bit stack pointer `sp`; use tail-call `JMP` where possible (as `lcd_send_cmd` and `lcd_send_data` do).
- **Glitch-free `world_out`**: Point `out_sel_reg` to one dedicated I/O register (e.g., `R0`) at startup with `SET_OUT R0` and update `R0` atomically with `LDI` so external serial lines (`SCL`, `SDA`) never glitch between instructions.
- **Preserving `state_op_reg`**: Subroutines that only use `LDI`, `ADDI`/`SUBI`, `CMPI`, and `SHL` (such as `i2c_tx_byte`) do not modify `state_op_reg`, letting callers keep a temporary value there across calls.
