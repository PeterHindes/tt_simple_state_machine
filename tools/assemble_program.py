#!/usr/bin/env python3
"""
Assembler for the General-Purpose State Engine Core IP.

Compiles the EEPROM-to-I2C-LCD application into a 16-bit hex ROM image
(program.hex) without modifying the core IP Verilog.
"""

import os
import sys

# Opcodes (bits [15:12])
OP_LDI   = 0x0
OP_ADDI  = 0x1
OP_CMPI  = 0x2
OP_SHL   = 0x3
OP_REG   = 0x4
OP_JMP   = 0x5
OP_CALL  = 0x6
OP_JZ    = 0x7
OP_JNZ   = 0x8
OP_JC    = 0x9
OP_JNC   = 0xA
OP_JWIN1 = 0xB
OP_JWIN0 = 0xC

# OP_REG sub-opcodes (bits [3:0])
SUB_LOAD_OP  = 0x0
SUB_ADD_OP   = 0x1
SUB_SUB_OP   = 0x2
SUB_CMP_OP   = 0x3
SUB_MOV_OP   = 0x4
SUB_RD_WORLD = 0x5
SUB_SET_OUT  = 0x6
SUB_SET_IN   = 0x7
SUB_RET      = 0x8
SUB_HALT     = 0x9

PROG_DEPTH = 512

# Register aliases
R_IO    = 0  # R0: world_out -> [0]=SDA, [1]=SCL, [2]=DONE
R_TXRX  = 1  # R1: I2C shift byte (TX / RX)
R_CNT   = 2  # R2: bit / nibble loop counter
R_CTR   = 3  # R3: counter value from EEPROM[0x00]
R_LEN   = 4  # R4: string length from EEPROM[0x01] (0..128)
R_IDX   = 5  # R5: string index / decimal digit counter
R_ARG   = 6  # R6: byte argument (EEPROM addr or LCD byte)
R_RS    = 7  # R7: LCD RS flag (0=command, 1=data)


class Assembler:
    def __init__(self):
        self.items = []
        self.labels = {}

    def label(self, name):
        self.labels[name] = len(self.items)

    def emit(self, kind, *args):
        self.items.append((kind, args))

    def ldi(self, rd, imm):       self.emit("LDI", rd, imm & 0xFF)
    def addi(self, rd, imm):      self.emit("ADDI", rd, imm & 0xFF)
    def subi(self, rd, imm):      self.emit("SUBI", rd, imm & 0xFF)
    def cmpi(self, rd, imm):      self.emit("CMPI", rd, imm & 0xFF)
    def shl(self, rd, cin_mode):  self.emit("SHL", rd, cin_mode & 0x3)
    def load_op(self, rd):        self.emit("REG", rd, SUB_LOAD_OP)
    def add_op(self, rd):         self.emit("REG", rd, SUB_ADD_OP)
    def sub_op(self, rd):         self.emit("REG", rd, SUB_SUB_OP)
    def cmp_op(self, rd):         self.emit("REG", rd, SUB_CMP_OP)
    def mov_op(self, rd):         self.emit("REG", rd, SUB_MOV_OP)
    def rd_world(self, rd):       self.emit("REG", rd, SUB_RD_WORLD)
    def set_out(self, rd):        self.emit("REG", rd, SUB_SET_OUT)
    def set_in(self, sel):        self.emit("REG", sel, SUB_SET_IN)
    def ret(self):                self.emit("REG", 0, SUB_RET)
    def halt(self):               self.emit("REG", 0, SUB_HALT)
    def jmp(self, lbl):           self.emit("BR", OP_JMP, lbl)
    def call(self, lbl):          self.emit("BR", OP_CALL, lbl)
    def jz(self, lbl):            self.emit("BR", OP_JZ, lbl)
    def jnz(self, lbl):           self.emit("BR", OP_JNZ, lbl)
    def jc(self, lbl):            self.emit("BR", OP_JC, lbl)
    def jnc(self, lbl):           self.emit("BR", OP_JNC, lbl)
    def jwin1(self, lbl):         self.emit("BR", OP_JWIN1, lbl)
    def jwin0(self, lbl):         self.emit("BR", OP_JWIN0, lbl)

    def encode(self):
        words = []
        for idx, (kind, args) in enumerate(self.items):
            if kind == "LDI":
                rd, imm = args
                w = (OP_LDI << 12) | ((rd & 7) << 9) | (imm & 0xFF)
            elif kind == "ADDI":
                rd, imm = args
                w = (OP_ADDI << 12) | ((rd & 7) << 9) | (0 << 8) | (imm & 0xFF)
            elif kind == "SUBI":
                rd, imm = args
                w = (OP_ADDI << 12) | ((rd & 7) << 9) | (1 << 8) | (imm & 0xFF)
            elif kind == "CMPI":
                rd, imm = args
                w = (OP_CMPI << 12) | ((rd & 7) << 9) | (1 << 8) | (imm & 0xFF)
            elif kind == "SHL":
                rd, cin_mode = args
                w = (OP_SHL << 12) | ((rd & 7) << 9) | (cin_mode & 0x3)
            elif kind == "REG":
                rd, subop = args
                w = (OP_REG << 12) | ((rd & 7) << 9) | (subop & 0xF)
            elif kind == "BR":
                op, lbl = args
                if lbl not in self.labels:
                    raise KeyError(f"Undefined label: {lbl}")
                addr = self.labels[lbl]
                if addr >= PROG_DEPTH:
                    raise ValueError(f"Address {addr} exceeds PROG_DEPTH {PROG_DEPTH}")
                w = (op << 12) | (addr & 0x1FF)
            else:
                raise ValueError(f"Unknown instruction kind: {kind}")
            words.append(w)
        return words


def build_application_program():
    a = Assembler()

    # =========================================================================
    # MAIN ENTRY POINT
    # =========================================================================
    a.label("main")
    a.set_out(R_IO)        # Route R0 through out_mux to World
    a.set_in(0)            # Route world_in[0] (SDA_in) through in_mux

    # Clean I2C idle (STOP condition: SCL=1, SDA: 0 -> 1)
    a.ldi(R_IO, 0x02)      # SCL=1, SDA=0
    a.ldi(R_IO, 0x03)      # SCL=1, SDA=1 (Idle)

    # 1. Read 8-bit counter from EEPROM address 0x00 -> R_CTR
    a.ldi(R_ARG, 0x00)
    a.call("eeprom_read_byte")
    a.load_op(R_TXRX)
    a.mov_op(R_CTR)

    # 2. Read string length from EEPROM address 0x01 -> R_LEN
    a.ldi(R_ARG, 0x01)
    a.call("eeprom_read_byte")
    a.load_op(R_TXRX)
    a.mov_op(R_LEN)

    # Clamp R_LEN to max 128 characters
    a.cmpi(R_LEN, 129)     # flag_c = (R_LEN >= 129)
    a.jnc("len_ok")
    a.ldi(R_LEN, 128)
    a.label("len_ok")

    # 3. Initialize Arduino I2C LCD (PCF8574 @ 0x27 + HD44780 4-bit mode)
    a.call("lcd_init")

    # 4. Print counter as 3 ASCII decimal digits (000..255) + ": "
    # Hundreds digit
    a.ldi(R_IDX, ord('0'))
    a.label("hund_loop")
    a.cmpi(R_CTR, 100)
    a.jnc("hund_done")
    a.subi(R_CTR, 100)
    a.addi(R_IDX, 1)
    a.jmp("hund_loop")
    a.label("hund_done")
    a.load_op(R_IDX)
    a.mov_op(R_ARG)
    a.call("lcd_send_data")

    # Tens digit
    a.ldi(R_IDX, ord('0'))
    a.label("tens_loop")
    a.cmpi(R_CTR, 10)
    a.jnc("tens_done")
    a.subi(R_CTR, 10)
    a.addi(R_IDX, 1)
    a.jmp("tens_loop")
    a.label("tens_done")
    a.load_op(R_IDX)
    a.mov_op(R_ARG)
    a.call("lcd_send_data")

    # Ones digit
    a.addi(R_CTR, ord('0'))
    a.load_op(R_CTR)
    a.mov_op(R_ARG)
    a.call("lcd_send_data")

    # Separator ": "
    a.ldi(R_ARG, ord(':'))
    a.call("lcd_send_data")
    a.ldi(R_ARG, ord(' '))
    a.call("lcd_send_data")

    # 5. Stream ASCII string from EEPROM[0x02 .. 0x02+R_LEN-1] to I2C LCD
    a.ldi(R_IDX, 0)
    a.label("str_loop")
    a.load_op(R_LEN)
    a.cmp_op(R_IDX)        # flag_c = (R_IDX >= R_LEN)
    a.jc("str_done")

    a.load_op(R_IDX)
    a.mov_op(R_ARG)
    a.addi(R_ARG, 2)       # EEPROM address = 2 + idx
    a.call("eeprom_read_byte")

    a.load_op(R_TXRX)
    a.mov_op(R_ARG)
    a.call("lcd_send_data")

    a.addi(R_IDX, 1)
    a.jmp("str_loop")

    a.label("str_done")
    a.ldi(R_IO, 0x07)      # SCL=1, SDA=1, DONE=1
    a.halt()

    # =========================================================================
    # SUBROUTINE: eeprom_read_byte
    #   Input : R_ARG = 8-bit EEPROM memory address
    #   Output: R_TXRX = byte read from EEPROM (0x50)
    # =========================================================================
    a.label("eeprom_read_byte")
    a.call("i2c_start")
    a.ldi(R_TXRX, 0xA0)    # 0x50 << 1 | W(0)
    a.call("i2c_tx_byte")
    a.load_op(R_ARG)
    a.mov_op(R_TXRX)       # Memory address byte
    a.call("i2c_tx_byte")

    # Repeated START + Read address
    a.call("i2c_start")
    a.ldi(R_TXRX, 0xA1)    # 0x50 << 1 | R(1)
    a.call("i2c_tx_byte")
    a.call("i2c_rx_byte_nack")
    a.call("i2c_stop")
    a.ret()

    # =========================================================================
    # SUBROUTINE: lcd_init
    #   Initializes HD44780 via PCF8574 (0x27) into 4-bit, 2-line, display ON
    # =========================================================================
    a.label("lcd_init")
    # 8-bit -> 4-bit startup nibbles: 0x3, 0x3, 0x3, 0x2
    a.ldi(R_RS, 0)
    a.call("i2c_start")
    a.ldi(R_TXRX, 0x4E)    # 0x27 << 1 | W(0)
    a.call("i2c_tx_byte")

    for nib in (0x30, 0x30, 0x30, 0x20):
        a.ldi(R_ARG, nib)
        a.load_op(R_ARG)
        a.call("lcd_pulse_nibble")

    a.call("i2c_stop")

    # Standard HD44780 4-bit commands
    a.ldi(R_ARG, 0x28)     # Function set: 4-bit, 2-line, 5x8
    a.call("lcd_send_cmd")
    a.ldi(R_ARG, 0x0C)     # Display ON, cursor OFF
    a.call("lcd_send_cmd")
    a.ldi(R_ARG, 0x06)     # Entry mode: increment
    a.call("lcd_send_cmd")
    a.ldi(R_ARG, 0x01)     # Clear display
    a.call("lcd_send_cmd")
    a.ret()

    # =========================================================================
    # SUBROUTINES: lcd_send_cmd / lcd_send_data (tail-call lcd_send_byte)
    #   Input: R_ARG = 8-bit command or ASCII character
    # =========================================================================
    a.label("lcd_send_cmd")
    a.ldi(R_RS, 0)
    a.jmp("lcd_send_byte")

    a.label("lcd_send_data")
    a.ldi(R_RS, 1)
    # fall-through to lcd_send_byte

    a.label("lcd_send_byte")
    # Start I2C transaction to PCF8574 (0x27)
    a.call("i2c_start")
    a.ldi(R_TXRX, 0x4E)
    a.call("i2c_tx_byte")

    # Split R_ARG into high nibble (R_TXRX) and low nibble (R_ARG) using Adder shifts:
    # Loop 4x: shift MSB of R_ARG into carry, shift carry into LSB of R_TXRX.
    a.ldi(R_TXRX, 0)
    a.ldi(R_CNT, 4)
    a.label("nib_split_loop")
    a.shl(R_ARG, 0)        # MSB of R_ARG -> flag_c; R_ARG <<= 1
    a.shl(R_TXRX, 2)       # R_TXRX = (R_TXRX << 1) | flag_c
    a.subi(R_CNT, 1)
    a.jnz("nib_split_loop")
    # Now R_ARG = {low_nib, 4'b0000}, R_TXRX = {4'b0000, high_nib}
    # Shift R_TXRX left 4x so R_TXRX = {high_nib, 4'b0000}
    a.shl(R_TXRX, 0)
    a.shl(R_TXRX, 0)
    a.shl(R_TXRX, 0)
    a.shl(R_TXRX, 0)

    # Pulse high nibble (held in state_op_reg)
    a.load_op(R_TXRX)
    a.call("lcd_pulse_nibble")

    # Pulse low nibble (held in state_op_reg)
    a.load_op(R_ARG)
    a.call("lcd_pulse_nibble")

    a.call("i2c_stop")
    a.ret()

    # =========================================================================
    # SUBROUTINE: lcd_pulse_nibble
    #   Input: state_op_reg = {nibble[3:0], 4'b0000}, R_RS = 0 (cmd) or 1 (data)
    #   Sends EN=1 byte then EN=0 byte over active I2C transaction (BL=1, RW=0).
    #   Preserves state_op_reg across i2c_tx_byte calls!
    # =========================================================================
    a.label("lcd_pulse_nibble")
    # Send EN=1 (0x0C for cmd, 0x0D for data)
    a.mov_op(R_TXRX)
    a.cmpi(R_RS, 0)
    a.jz("nib_en1_cmd")
    a.addi(R_TXRX, 0x0D)   # BL=1, EN=1, RW=0, RS=1
    a.jmp("nib_en1_tx")
    a.label("nib_en1_cmd")
    a.addi(R_TXRX, 0x0C)   # BL=1, EN=1, RW=0, RS=0
    a.label("nib_en1_tx")
    a.call("i2c_tx_byte")

    # Send EN=0 (0x08 for cmd, 0x09 for data)
    a.mov_op(R_TXRX)
    a.cmpi(R_RS, 0)
    a.jz("nib_en0_cmd")
    a.addi(R_TXRX, 0x09)   # BL=1, EN=0, RW=0, RS=1
    a.jmp("nib_en0_tx")
    a.label("nib_en0_cmd")
    a.addi(R_TXRX, 0x08)   # BL=1, EN=0, RW=0, RS=0
    a.label("nib_en0_tx")
    a.call("i2c_tx_byte")
    a.ret()

    # =========================================================================
    # I2C BIT-BANGING PRIMITIVES (open-drain on R_IO: bit0=SDA, bit1=SCL)
    # =========================================================================
    a.label("i2c_start")
    a.ldi(R_IO, 0x01)      # SCL=0, SDA=1 (safe setup for repeated START)
    a.ldi(R_IO, 0x03)      # SCL=1, SDA=1
    a.ldi(R_IO, 0x02)      # SCL=1, SDA=0 (START)
    a.ldi(R_IO, 0x00)      # SCL=0, SDA=0
    a.ret()

    a.label("i2c_stop")
    a.ldi(R_IO, 0x00)      # SCL=0, SDA=0
    a.ldi(R_IO, 0x02)      # SCL=1, SDA=0
    a.ldi(R_IO, 0x03)      # SCL=1, SDA=1 (STOP)
    a.ret()

    # i2c_tx_byte: shifts R_TXRX MSB-first, clocks ACK bit
    a.label("i2c_tx_byte")
    a.ldi(R_CNT, 8)
    a.label("tx_bit_loop")
    a.shl(R_TXRX, 0)       # MSB -> flag_c
    a.jc("tx_bit_1")
    a.ldi(R_IO, 0x00)      # SCL=0, SDA=0
    a.ldi(R_IO, 0x02)      # SCL=1, SDA=0
    a.ldi(R_IO, 0x00)      # SCL=0, SDA=0
    a.jmp("tx_bit_next")
    a.label("tx_bit_1")
    a.ldi(R_IO, 0x01)      # SCL=0, SDA=1
    a.ldi(R_IO, 0x03)      # SCL=1, SDA=1
    a.ldi(R_IO, 0x01)      # SCL=0, SDA=1
    a.label("tx_bit_next")
    a.subi(R_CNT, 1)
    a.jnz("tx_bit_loop")
    # 9th clock: release SDA for slave ACK
    a.ldi(R_IO, 0x01)      # SCL=0, SDA=1 (released)
    a.ldi(R_IO, 0x03)      # SCL=1, SDA=1 (slave drives ACK low)
    a.ldi(R_IO, 0x01)      # SCL=0, SDA=1
    a.ret()

    # i2c_rx_byte_nack: reads 8 bits from world_in[0] (SDA_in) into R_TXRX, sends NACK
    a.label("i2c_rx_byte_nack")
    a.ldi(R_TXRX, 0)
    a.ldi(R_CNT, 8)
    a.label("rx_bit_loop")
    a.ldi(R_IO, 0x01)      # SCL=0, SDA=1 (release SDA for slave)
    a.ldi(R_IO, 0x03)      # SCL=1, SDA=1 (sample SDA_in)
    a.shl(R_TXRX, 3)       # R_TXRX = (R_TXRX << 1) | world_bit (SDA_in)
    a.ldi(R_IO, 0x01)      # SCL=0, SDA=1
    a.subi(R_CNT, 1)
    a.jnz("rx_bit_loop")
    # 9th clock: send NACK (SDA=1)
    a.ldi(R_IO, 0x01)      # SCL=0, SDA=1
    a.ldi(R_IO, 0x03)      # SCL=1, SDA=1 (NACK)
    a.ldi(R_IO, 0x00)      # SCL=0, SDA=0 (ready for STOP)
    a.ret()

    return a


def main():
    asm = build_application_program()
    words = asm.encode()
    out_dir = os.path.dirname(os.path.abspath(__file__))
    out_path = os.path.join(out_dir, "program.hex")

    # Pad unused ROM entries with HALT (0x4009)
    halt_word = (OP_REG << 12) | SUB_HALT
    with open(out_path, "w") as f:
        for i in range(PROG_DEPTH):
            w = words[i] if i < len(words) else halt_word
            f.write(f"{w:04x}\n")

    print(f"Assembled {len(words)} instructions ({len(words)*16} bits) -> {out_path}")
    for name, addr in sorted(asm.labels.items(), key=lambda kv: kv[1]):
        print(f"  {addr:3d} (0x{addr:03x}): {name}")


if __name__ == "__main__":
    main()
