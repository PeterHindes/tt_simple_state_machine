#!/usr/bin/env python3
"""
Compiles the EEPROM-to-Arduino-I2C-LCD state table for Tiny Tapeout
(tt_um_state_machine.v) using true open-drain direction control on uio_oe[1:0]
and push-pull DONE output on uio[2].
"""

import os
from compile_fsm import (
    FSMCompiler,
    WR_IMM, WR_ADDER, WR_RBANK,
    ADD_IMM, SUB_IMM, SHL_0, SHL_C, SHL_WBIT, SUB_OP_B, LOAD_OP_B,
    COND_RBANK, COND_FLAG_C,
    IO_HOLD, IO_SET_OUT, IO_SET_IN,
)

IO_SET_OE = 3  # oe_mux_sel <= wr_reg (drives uio_oe[7:0] from R Bank!)

# Register allocation in R Bank (R0..R15)
R_OE      = 0   # Drives uio_oe[7:0]: bit0=SDA_drive_low, bit1=SCL_drive_low, bit2=DONE_oe
R_TXRX    = 1   # I2C TX/RX byte
R_CNT     = 2   # Bit / nibble loop counter
R_CTR     = 3   # Counter from EEPROM[0x00]
R_LEN     = 4   # String length from EEPROM[0x01] (0..128)
R_IDX     = 5   # String index / decimal digit
R_ARG     = 6   # EEPROM addr / LCD byte / low nibble
R_RS      = 7   # LCD RS flag (0=cmd, 1=data)
R_NIB_HI  = 8   # Saved high nibble
R_NIB_CUR = 9   # Current nibble being pulsed
R_RET_TOP = 10  # Return ID for EEPROM_READ / LCD_SEND
R_RET_NIB = 11  # Return ID for LCD_PULSE_NIB
R_RET_I2C = 12  # Return ID for I2C_TX_BYTE
R_OUT     = 13  # Drives uio_out[7:0]: constant 0x04 (SDA_out=0, SCL_out=0, DONE_out=1)

# True open-drain I2C values written to R_OE (since R_OUT[1:0] == 2'b00):
#   bit0=1 -> uio_oe[0]=1 -> drives SDA=0;  bit0=0 -> uio_oe[0]=0 -> SDA Hi-Z (1)
#   bit1=1 -> uio_oe[1]=1 -> drives SCL=0;  bit1=0 -> uio_oe[1]=0 -> SCL Hi-Z (1)
#   bit2=1 -> uio_oe[2]=1 -> drives DONE=1 (since R_OUT[2]==1)
OE_SCL1_SDA1 = 0x00  # Both released (Hi-Z -> pulled high)
OE_SCL1_SDA0 = 0x01  # SCL=1 (Hi-Z), SDA=0 (driven low)
OE_SCL0_SDA1 = 0x02  # SCL=0 (driven low), SDA=1 (Hi-Z)
OE_SCL0_SDA0 = 0x03  # Both driven low
OE_DONE      = 0x04  # SCL=1, SDA=1, DONE=1 (driven high)


def build_tt_eeprom_lcd_fsm():
    f = FSMCompiler()

    ret_top_map = {}
    ret_nib_map = {}
    ret_i2c_map = {}

    def reg_ret(rmap, target_name):
        rid = len(rmap)
        rmap[rid] = target_name
        return rid

    # =========================================================================
    # 1. STARTUP: configure out_mux -> R_OUT (0x04), oe_mux -> R_OE, in_mux -> 0
    # =========================================================================
    f.seq("S_RST_0",    "S_RST_1",    wr_en=True, wr_reg=R_OUT, wr_src=WR_IMM, imm=0x04)
    f.seq("S_RST_1",    "S_RST_2",    wr_reg=R_OUT, io_mode=IO_SET_OUT)
    f.seq("S_RST_2",    "S_RST_3",    wr_reg=R_OE,  io_mode=IO_SET_OE)
    f.seq("S_RST_3",    "S_I2C_IDL0", wr_reg=0,     io_mode=IO_SET_IN)
    f.seq("S_I2C_IDL0", "S_I2C_IDL1", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL1_SDA0)
    f.seq("S_I2C_IDL1", "S_RD_CTR0",  wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL1_SDA1)

    # Read counter from EEPROM[0x00]
    rid_ctr = reg_ret(ret_top_map, "S_SAVE_CTR")
    f.seq("S_RD_CTR0",  "S_RD_CTR1",   wr_en=True, wr_reg=R_ARG,     wr_src=WR_IMM, imm=0x00)
    f.seq("S_RD_CTR1",  "EE_START0",   wr_en=True, wr_reg=R_RET_TOP, wr_src=WR_IMM, imm=rid_ctr)
    f.seq("S_SAVE_CTR", "S_RD_LEN0",   rd_reg=R_TXRX, wr_en=True, wr_reg=R_CTR, wr_src=WR_RBANK)

    # Read string length from EEPROM[0x01]
    rid_len = reg_ret(ret_top_map, "S_SAVE_LEN")
    f.seq("S_RD_LEN0",  "S_RD_LEN1",   wr_en=True, wr_reg=R_ARG,     wr_src=WR_IMM, imm=0x01)
    f.seq("S_RD_LEN1",  "EE_START0",   wr_en=True, wr_reg=R_RET_TOP, wr_src=WR_IMM, imm=rid_len)
    f.seq("S_SAVE_LEN", "S_CLAMP_LEN", rd_reg=R_TXRX, wr_en=True, wr_reg=R_LEN, wr_src=WR_RBANK)

    f.add_state("S_CLAMP_LEN", rd_reg=R_LEN, cond_src=COND_RBANK, fn=lambda c:
        dict(next="LCD_INIT_ST0", wr_en=True, wr_reg=R_LEN, wr_src=WR_IMM, imm=128)
        if c > 128 else
        dict(next="LCD_INIT_ST0")
    )

    # LCD 4-bit initialization
    f.seq("LCD_INIT_ST0", "LCD_INIT_ST1", wr_en=True, wr_reg=R_RS, wr_src=WR_IMM, imm=0)
    f.seq("LCD_INIT_ST1", "LCD_INIT_ST2", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL0_SDA1)
    f.seq("LCD_INIT_ST2", "LCD_INIT_ST3", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL1_SDA1)
    f.seq("LCD_INIT_ST3", "LCD_INIT_ST4", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL1_SDA0)
    f.seq("LCD_INIT_ST4", "LCD_INIT_ADDR0", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL0_SDA0)

    rid_i2c_init = reg_ret(ret_i2c_map, "LCD_INIT_N0A")
    f.seq("LCD_INIT_ADDR0", "LCD_INIT_ADDR1", wr_en=True, wr_reg=R_TXRX,    wr_src=WR_IMM, imm=0x4E)
    f.seq("LCD_INIT_ADDR1", "I2C_TX_INIT",    wr_en=True, wr_reg=R_RET_I2C, wr_src=WR_IMM, imm=rid_i2c_init)

    init_nibs = [(0x30, "N0", "N1"), (0x30, "N1", "N2"), (0x30, "N2", "N3"), (0x20, "N3", "STOP")]
    for nib, cur_tag, nxt_tag in init_nibs:
        nxt_state = "LCD_INIT_STOP0" if nxt_tag == "STOP" else f"LCD_INIT_{nxt_tag}A"
        rid = reg_ret(ret_nib_map, nxt_state)
        f.seq(f"LCD_INIT_{cur_tag}A", f"LCD_INIT_{cur_tag}B", wr_en=True, wr_reg=R_NIB_CUR, wr_src=WR_IMM, imm=nib)
        f.seq(f"LCD_INIT_{cur_tag}B", "LCD_PULSE_EN1",        wr_en=True, wr_reg=R_RET_NIB, wr_src=WR_IMM, imm=rid)

    f.seq("LCD_INIT_STOP0", "LCD_INIT_STOP1", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL0_SDA0)
    f.seq("LCD_INIT_STOP1", "LCD_INIT_STOP2", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL1_SDA0)
    f.seq("LCD_INIT_STOP2", "LCD_CMD_0A",     wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL1_SDA1)

    for cmd_val, ci in [(0x28, 0), (0x0C, 1), (0x06, 2), (0x01, 3)]:
        nxt_after = "S_HUND_INIT" if ci == 3 else f"LCD_CMD_{ci+1}A"
        rid = reg_ret(ret_top_map, nxt_after)
        f.seq(f"LCD_CMD_{ci}A", f"LCD_CMD_{ci}B", wr_en=True, wr_reg=R_ARG,     wr_src=WR_IMM, imm=cmd_val)
        f.seq(f"LCD_CMD_{ci}B", "LCD_SEND_CMD",   wr_en=True, wr_reg=R_RET_TOP, wr_src=WR_IMM, imm=rid)

    # Decimal counter digits + ": "
    f.seq("S_HUND_INIT", "S_HUND_LOOP", wr_en=True, wr_reg=R_IDX, wr_src=WR_IMM, imm=ord('0'))
    f.add_state("S_HUND_LOOP", rd_reg=R_CTR, cond_src=COND_RBANK, fn=lambda c:
        dict(next="S_HUND_INC", wr_en=True, wr_reg=R_CTR, wr_src=WR_ADDER, adder=SUB_IMM, imm=100)
        if c >= 100 else
        dict(next="S_HUND_SEND0")
    )
    f.seq("S_HUND_INC", "S_HUND_LOOP", rd_reg=R_IDX, wr_en=True, wr_reg=R_IDX, wr_src=WR_ADDER, adder=ADD_IMM, imm=1)
    rid_hund = reg_ret(ret_top_map, "S_TENS_INIT")
    f.seq("S_HUND_SEND0", "S_HUND_SEND1", rd_reg=R_IDX, wr_en=True, wr_reg=R_ARG,     wr_src=WR_RBANK)
    f.seq("S_HUND_SEND1", "LCD_SEND_DATA",              wr_en=True, wr_reg=R_RET_TOP, wr_src=WR_IMM, imm=rid_hund)

    f.seq("S_TENS_INIT", "S_TENS_LOOP", wr_en=True, wr_reg=R_IDX, wr_src=WR_IMM, imm=ord('0'))
    f.add_state("S_TENS_LOOP", rd_reg=R_CTR, cond_src=COND_RBANK, fn=lambda c:
        dict(next="S_TENS_INC", wr_en=True, wr_reg=R_CTR, wr_src=WR_ADDER, adder=SUB_IMM, imm=10)
        if c >= 10 else
        dict(next="S_TENS_SEND0")
    )
    f.seq("S_TENS_INC", "S_TENS_LOOP", rd_reg=R_IDX, wr_en=True, wr_reg=R_IDX, wr_src=WR_ADDER, adder=ADD_IMM, imm=1)
    rid_tens = reg_ret(ret_top_map, "S_ONES_SEND0")
    f.seq("S_TENS_SEND0", "S_TENS_SEND1", rd_reg=R_IDX, wr_en=True, wr_reg=R_ARG,     wr_src=WR_RBANK)
    f.seq("S_TENS_SEND1", "LCD_SEND_DATA",              wr_en=True, wr_reg=R_RET_TOP, wr_src=WR_IMM, imm=rid_tens)

    rid_ones = reg_ret(ret_top_map, "S_COLON_0")
    f.seq("S_ONES_SEND0", "S_ONES_SEND1", rd_reg=R_CTR, wr_en=True, wr_reg=R_ARG,     wr_src=WR_ADDER, adder=ADD_IMM, imm=ord('0'))
    f.seq("S_ONES_SEND1", "LCD_SEND_DATA",              wr_en=True, wr_reg=R_RET_TOP, wr_src=WR_IMM, imm=rid_ones)

    rid_colon = reg_ret(ret_top_map, "S_SPACE_0")
    f.seq("S_COLON_0", "S_COLON_1", wr_en=True, wr_reg=R_ARG,     wr_src=WR_IMM, imm=ord(':'))
    f.seq("S_COLON_1", "LCD_SEND_DATA", wr_en=True, wr_reg=R_RET_TOP, wr_src=WR_IMM, imm=rid_colon)

    rid_space = reg_ret(ret_top_map, "S_STR_INIT")
    f.seq("S_SPACE_0", "S_SPACE_1", wr_en=True, wr_reg=R_ARG,     wr_src=WR_IMM, imm=ord(' '))
    f.seq("S_SPACE_1", "LCD_SEND_DATA", wr_en=True, wr_reg=R_RET_TOP, wr_src=WR_IMM, imm=rid_space)

    # Stream ASCII string EEPROM[2 .. 2+R_LEN-1] -> I2C LCD
    f.seq("S_STR_INIT",     "S_STR_LOAD_LEN", wr_en=True, wr_reg=R_IDX, wr_src=WR_IMM, imm=0)
    f.seq("S_STR_LOAD_LEN", "S_STR_CMP",      rd_reg=R_LEN, adder=LOAD_OP_B)
    f.seq("S_STR_CMP",      "S_STR_BRANCH",   rd_reg=R_IDX, adder=SUB_OP_B, flag_we=True)
    f.add_state("S_STR_BRANCH", rd_reg=0, cond_src=COND_FLAG_C, fn=lambda c:
        dict(next="S_DONE") if (c & 1) else dict(next="S_STR_EE0")
    )

    rid_str_ee  = reg_ret(ret_top_map, "S_STR_LCD0")
    rid_str_lcd = reg_ret(ret_top_map, "S_STR_INC")
    f.seq("S_STR_EE0",  "S_STR_EE1",    rd_reg=R_IDX,  wr_en=True, wr_reg=R_ARG,     wr_src=WR_ADDER, adder=ADD_IMM, imm=2)
    f.seq("S_STR_EE1",  "EE_START0",                   wr_en=True, wr_reg=R_RET_TOP, wr_src=WR_IMM,   imm=rid_str_ee)
    f.seq("S_STR_LCD0", "S_STR_LCD1",   rd_reg=R_TXRX, wr_en=True, wr_reg=R_ARG,     wr_src=WR_RBANK)
    f.seq("S_STR_LCD1", "LCD_SEND_DATA",               wr_en=True, wr_reg=R_RET_TOP, wr_src=WR_IMM,   imm=rid_str_lcd)
    f.seq("S_STR_INC",  "S_STR_LOAD_LEN", rd_reg=R_IDX, wr_en=True, wr_reg=R_IDX,    wr_src=WR_ADDER, adder=ADD_IMM, imm=1)

    f.seq("S_DONE", "S_HALT", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_DONE)
    f.seq("S_HALT", "S_HALT")

    # =========================================================================
    # 2. SUB-FSM: EEPROM RANDOM READ (0x50)
    # =========================================================================
    f.seq("EE_START0", "EE_START1", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL0_SDA1)
    f.seq("EE_START1", "EE_START2", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL1_SDA1)
    f.seq("EE_START2", "EE_START3", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL1_SDA0)
    f.seq("EE_START3", "EE_WADDR0", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL0_SDA0)

    rid_ee_waddr = reg_ret(ret_i2c_map, "EE_PTR0")
    f.seq("EE_WADDR0", "EE_WADDR1",   wr_en=True, wr_reg=R_TXRX,    wr_src=WR_IMM, imm=0xA0)
    f.seq("EE_WADDR1", "I2C_TX_INIT", wr_en=True, wr_reg=R_RET_I2C, wr_src=WR_IMM, imm=rid_ee_waddr)

    rid_ee_ptr = reg_ret(ret_i2c_map, "EE_RSTART0")
    f.seq("EE_PTR0",   "EE_PTR1",     rd_reg=R_ARG, wr_en=True, wr_reg=R_TXRX,    wr_src=WR_RBANK)
    f.seq("EE_PTR1",   "I2C_TX_INIT",               wr_en=True, wr_reg=R_RET_I2C, wr_src=WR_IMM, imm=rid_ee_ptr)

    f.seq("EE_RSTART0","EE_RSTART1", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL0_SDA1)
    f.seq("EE_RSTART1","EE_RSTART2", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL1_SDA1)
    f.seq("EE_RSTART2","EE_RSTART3", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL1_SDA0)
    f.seq("EE_RSTART3","EE_RADDR0",  wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL0_SDA0)

    rid_ee_raddr = reg_ret(ret_i2c_map, "EE_RX_INIT0")
    f.seq("EE_RADDR0", "EE_RADDR1",   wr_en=True, wr_reg=R_TXRX,    wr_src=WR_IMM, imm=0xA1)
    f.seq("EE_RADDR1", "I2C_TX_INIT", wr_en=True, wr_reg=R_RET_I2C, wr_src=WR_IMM, imm=rid_ee_raddr)

    f.seq("EE_RX_INIT0","EE_RX_INIT1", wr_en=True, wr_reg=R_TXRX, wr_src=WR_IMM, imm=0)
    f.seq("EE_RX_INIT1","EE_RX_SCL0",  wr_en=True, wr_reg=R_CNT,  wr_src=WR_IMM, imm=8)
    f.seq("EE_RX_SCL0", "EE_RX_SCL1",  wr_en=True, wr_reg=R_OE,   wr_src=WR_IMM, imm=OE_SCL0_SDA1)
    f.seq("EE_RX_SCL1", "EE_RX_SAMP",  wr_en=True, wr_reg=R_OE,   wr_src=WR_IMM, imm=OE_SCL1_SDA1)
    f.seq("EE_RX_SAMP", "EE_RX_LOW",   rd_reg=R_TXRX, wr_en=True, wr_reg=R_TXRX, wr_src=WR_ADDER, adder=SHL_WBIT)
    f.seq("EE_RX_LOW",  "EE_RX_DEC",   wr_en=True, wr_reg=R_OE,   wr_src=WR_IMM, imm=OE_SCL0_SDA1)
    f.seq("EE_RX_DEC",  "EE_RX_CHK",   rd_reg=R_CNT,  wr_en=True, wr_reg=R_CNT,  wr_src=WR_ADDER, adder=SUB_IMM, imm=1)
    f.add_state("EE_RX_CHK", rd_reg=R_CNT, cond_src=COND_RBANK, fn=lambda c:
        dict(next="EE_RX_NACK0") if c == 0 else dict(next="EE_RX_SCL0")
    )
    f.seq("EE_RX_NACK0","EE_RX_NACK1", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL0_SDA1)
    f.seq("EE_RX_NACK1","EE_RX_NACK2", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL1_SDA1)
    f.seq("EE_RX_NACK2","EE_STOP0",    wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL0_SDA0)
    f.seq("EE_STOP0",   "EE_STOP1",    wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL1_SDA0)
    f.seq("EE_STOP1",   "RET_TOP",     wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL1_SDA1)

    # =========================================================================
    # 3. SUB-FSM: LCD SEND BYTE
    # =========================================================================
    f.seq("LCD_SEND_CMD",  "LCD_START0", wr_en=True, wr_reg=R_RS, wr_src=WR_IMM, imm=0)
    f.seq("LCD_SEND_DATA", "LCD_START0", wr_en=True, wr_reg=R_RS, wr_src=WR_IMM, imm=1)

    f.seq("LCD_START0", "LCD_START1", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL0_SDA1)
    f.seq("LCD_START1", "LCD_START2", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL1_SDA1)
    f.seq("LCD_START2", "LCD_START3", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL1_SDA0)
    f.seq("LCD_START3", "LCD_ADDR0",  wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL0_SDA0)

    rid_lcd_addr = reg_ret(ret_i2c_map, "LCD_SPLIT_I0")
    f.seq("LCD_ADDR0", "LCD_ADDR1",   wr_en=True, wr_reg=R_TXRX,    wr_src=WR_IMM, imm=0x4E)
    f.seq("LCD_ADDR1", "I2C_TX_INIT", wr_en=True, wr_reg=R_RET_I2C, wr_src=WR_IMM, imm=rid_lcd_addr)

    f.seq("LCD_SPLIT_I0", "LCD_SPLIT_I1", wr_en=True, wr_reg=R_NIB_HI, wr_src=WR_IMM, imm=0)
    f.seq("LCD_SPLIT_I1", "LCD_SPLIT_S0", wr_en=True, wr_reg=R_CNT,    wr_src=WR_IMM, imm=4)
    f.seq("LCD_SPLIT_S0", "LCD_SPLIT_S1", rd_reg=R_ARG,    wr_en=True, wr_reg=R_ARG,    wr_src=WR_ADDER, adder=SHL_0, flag_we=True)
    f.seq("LCD_SPLIT_S1", "LCD_SPLIT_D",  rd_reg=R_NIB_HI, wr_en=True, wr_reg=R_NIB_HI, wr_src=WR_ADDER, adder=SHL_C)
    f.seq("LCD_SPLIT_D",  "LCD_SPLIT_C",  rd_reg=R_CNT,    wr_en=True, wr_reg=R_CNT,    wr_src=WR_ADDER, adder=SUB_IMM, imm=1)
    f.add_state("LCD_SPLIT_C", rd_reg=R_CNT, cond_src=COND_RBANK, fn=lambda c:
        dict(next="LCD_SHL_HI0") if c == 0 else dict(next="LCD_SPLIT_S0")
    )
    f.seq("LCD_SHL_HI0", "LCD_SHL_HI1", rd_reg=R_NIB_HI, wr_en=True, wr_reg=R_NIB_HI, wr_src=WR_ADDER, adder=SHL_0)
    f.seq("LCD_SHL_HI1", "LCD_SHL_HI2", rd_reg=R_NIB_HI, wr_en=True, wr_reg=R_NIB_HI, wr_src=WR_ADDER, adder=SHL_0)
    f.seq("LCD_SHL_HI2", "LCD_SHL_HI3", rd_reg=R_NIB_HI, wr_en=True, wr_reg=R_NIB_HI, wr_src=WR_ADDER, adder=SHL_0)
    f.seq("LCD_SHL_HI3", "LCD_HI_NIB0", rd_reg=R_NIB_HI, wr_en=True, wr_reg=R_NIB_HI, wr_src=WR_ADDER, adder=SHL_0)

    rid_nib_hi = reg_ret(ret_nib_map, "LCD_LO_NIB0")
    rid_nib_lo = reg_ret(ret_nib_map, "LCD_STOP0")
    f.seq("LCD_HI_NIB0", "LCD_HI_NIB1", rd_reg=R_NIB_HI, wr_en=True, wr_reg=R_NIB_CUR, wr_src=WR_RBANK)
    f.seq("LCD_HI_NIB1", "LCD_PULSE_EN1",                wr_en=True, wr_reg=R_RET_NIB, wr_src=WR_IMM, imm=rid_nib_hi)
    f.seq("LCD_LO_NIB0", "LCD_LO_NIB1", rd_reg=R_ARG,    wr_en=True, wr_reg=R_NIB_CUR, wr_src=WR_RBANK)
    f.seq("LCD_LO_NIB1", "LCD_PULSE_EN1",                wr_en=True, wr_reg=R_RET_NIB, wr_src=WR_IMM, imm=rid_nib_lo)

    f.seq("LCD_STOP0", "LCD_STOP1", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL0_SDA0)
    f.seq("LCD_STOP1", "LCD_STOP2", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL1_SDA0)
    f.seq("LCD_STOP2", "RET_TOP",   wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL1_SDA1)

    # =========================================================================
    # 4. SUB-FSM: LCD PULSE NIBBLE
    # =========================================================================
    rid_en1 = reg_ret(ret_i2c_map, "LCD_PULSE_EN0")
    rid_en0 = reg_ret(ret_i2c_map, "RET_NIB")

    f.add_state("LCD_PULSE_EN1", rd_reg=R_RS, cond_src=COND_RBANK, fn=lambda c:
        dict(next="LCD_EN1_DATA") if (c & 1) else dict(next="LCD_EN1_CMD")
    )
    f.seq("LCD_EN1_CMD",  "LCD_EN1_GO", rd_reg=R_NIB_CUR, wr_en=True, wr_reg=R_TXRX, wr_src=WR_ADDER, adder=ADD_IMM, imm=0x0C)
    f.seq("LCD_EN1_DATA", "LCD_EN1_GO", rd_reg=R_NIB_CUR, wr_en=True, wr_reg=R_TXRX, wr_src=WR_ADDER, adder=ADD_IMM, imm=0x0D)
    f.seq("LCD_EN1_GO",   "I2C_TX_INIT",                  wr_en=True, wr_reg=R_RET_I2C, wr_src=WR_IMM, imm=rid_en1)

    f.add_state("LCD_PULSE_EN0", rd_reg=R_RS, cond_src=COND_RBANK, fn=lambda c:
        dict(next="LCD_EN0_DATA") if (c & 1) else dict(next="LCD_EN0_CMD")
    )
    f.seq("LCD_EN0_CMD",  "LCD_EN0_GO", rd_reg=R_NIB_CUR, wr_en=True, wr_reg=R_TXRX, wr_src=WR_ADDER, adder=ADD_IMM, imm=0x08)
    f.seq("LCD_EN0_DATA", "LCD_EN0_GO", rd_reg=R_NIB_CUR, wr_en=True, wr_reg=R_TXRX, wr_src=WR_ADDER, adder=ADD_IMM, imm=0x09)
    f.seq("LCD_EN0_GO",   "I2C_TX_INIT",                  wr_en=True, wr_reg=R_RET_I2C, wr_src=WR_IMM, imm=rid_en0)

    # =========================================================================
    # 5. SUB-FSM: I2C TX BYTE
    # =========================================================================
    f.seq("I2C_TX_INIT", "I2C_TX_BIT", wr_en=True, wr_reg=R_CNT, wr_src=WR_IMM, imm=8)
    f.add_state("I2C_TX_BIT", rd_reg=R_TXRX, cond_src=COND_RBANK, fn=lambda c:
        dict(next="I2C_TX_1A", wr_en=True, wr_reg=R_TXRX, wr_src=WR_ADDER, adder=SHL_0)
        if c >= 128 else
        dict(next="I2C_TX_0A", wr_en=True, wr_reg=R_TXRX, wr_src=WR_ADDER, adder=SHL_0)
    )
    f.seq("I2C_TX_0A", "I2C_TX_0B", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL0_SDA0)
    f.seq("I2C_TX_0B", "I2C_TX_0C", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL1_SDA0)
    f.seq("I2C_TX_0C", "I2C_TX_DEC",wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL0_SDA0)

    f.seq("I2C_TX_1A", "I2C_TX_1B", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL0_SDA1)
    f.seq("I2C_TX_1B", "I2C_TX_1C", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL1_SDA1)
    f.seq("I2C_TX_1C", "I2C_TX_DEC",wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL0_SDA1)

    f.seq("I2C_TX_DEC", "I2C_TX_CHK", rd_reg=R_CNT, wr_en=True, wr_reg=R_CNT, wr_src=WR_ADDER, adder=SUB_IMM, imm=1)
    f.add_state("I2C_TX_CHK", rd_reg=R_CNT, cond_src=COND_RBANK, fn=lambda c:
        dict(next="I2C_TX_ACK0") if c == 0 else dict(next="I2C_TX_BIT")
    )
    f.seq("I2C_TX_ACK0", "I2C_TX_ACK1", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL0_SDA1)
    f.seq("I2C_TX_ACK1", "I2C_TX_ACK2", wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL1_SDA1)
    f.seq("I2C_TX_ACK2", "RET_I2C",     wr_en=True, wr_reg=R_OE, wr_src=WR_IMM, imm=OE_SCL0_SDA1)

    # =========================================================================
    # 6. RETURN DISPATCH BUBBLES
    # =========================================================================
    f.add_state("RET_TOP", rd_reg=R_RET_TOP, cond_src=COND_RBANK,
                fn=lambda c: dict(next=ret_top_map.get(c, "S_HALT")))
    f.add_state("RET_NIB", rd_reg=R_RET_NIB, cond_src=COND_RBANK,
                fn=lambda c: dict(next=ret_nib_map.get(c, "S_HALT")))
    f.add_state("RET_I2C", rd_reg=R_RET_I2C, cond_src=COND_RBANK,
                fn=lambda c: dict(next=ret_i2c_map.get(c, "S_HALT")))

    return f


def main():
    fsm = build_tt_eeprom_lcd_fsm()
    table = fsm.compile()
    out_dir = os.path.dirname(os.path.abspath(__file__))
    out_path = os.path.join(out_dir, "tt_state_table.hex")
    with open(out_path, "w") as fp:
        for word in table:
            fp.write(f"{word:09x}\n")
    print(f"Compiled {len(fsm.order)} Tiny Tapeout state bubbles -> {out_path} ({len(table)} x 36-bit)")


if __name__ == "__main__":
    main()
