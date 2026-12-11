`timescale 1ns/1ps

// =============================================================================
// General-Purpose Architectural State Machine Core IP (Table-Driven ROM FSM)
// =============================================================================
// Directly implements the hand-drawn block diagram:
//   - State Block : 8-bit state bubble register + 64K-entry state transition
//                   table indexed by {cond_byte[7:0], state_reg[7:0]}, where
//                   cond_byte is selected by the mux selects latched on the
//                   previous clock cycle.
//   - R Bank      : 16 x 8-bit general-purpose register bank (R0..R15).
//   - Adder       : Pure 8-bit add/sub/carry unit coupled to State Block.
//   - 4 Muxes     :
//       1. in_mux       : World -> State Block
//       2. wr_mux       : State Block -> R Bank
//       3. rbank_rd_mux : R Bank -> State Block
//       4. out_mux      : R Bank -> World
//
// No opcodes, no instruction decoder, no call stack, and zero application-
// specific logic. Changing the application only requires loading a different
// STATE_TABLE_FILE hex image and swapping the external peripherals.
// =============================================================================

module state_machine_core #(
    parameter integer DATA_WIDTH       = 8,
    parameter integer REG_ADDR_W       = 4,   // 16 registers (R0..R15)
    parameter integer IN_WIDTH         = 8,   // World input width
    parameter integer IN_SEL_W         = 3,   // log2(IN_WIDTH)
    parameter integer STATE_WIDTH      = 8,   // 256 state bubbles
    parameter integer COND_WIDTH       = 8,   // 8-bit condition/input index
    parameter         STATE_TABLE_FILE = "state_table.hex"
) (
    input  wire                  clk,
    input  wire                  rst_n,
    input  wire [IN_WIDTH-1:0]   world_in,
    output wire [DATA_WIDTH-1:0] world_out
);

    localparam integer NUM_REGS   = (1 << REG_ADDR_W);
    localparam integer ROM_DEPTH  = (1 << (STATE_WIDTH + COND_WIDTH)); // 65536
    localparam integer ROM_WIDTH  = 36;

    // -------------------------------------------------------------------------
    // State Transition Table ROM (65536 x 36-bit)
    // Address = { cond_byte[7:0], state_reg[7:0] }
    //
    // Word bit layout:
    //   [7:0]   next_state      : Next 8-bit state bubble
    //   [15:8]  imm8            : 8-bit constant (wr_mux or Adder B operand)
    //   [19:16] wr_reg          : Destination register in R Bank (or mux sel)
    //   [20]    wr_en           : R Bank write enable
    //   [22:21] wr_mux_sel      : 0=imm8, 1=adder_sum, 2=rbank_rd_val, 3=world_in
    //   [25:23] adder_mode      : 0=a+imm, 1=a-imm, 2=a+a+0, 3=a+a+c,
    //                             4=a+a+world_bit, 5=a+op_b, 6=a-op_b, 7=load op_b
    //   [29:26] next_rd_mux_sel : R Bank register to select on next clock cycle
    //   [31:30] next_cond_sel   : 0=rbank_rd_val, 1=world_in, 2={7'b0,world_bit}, 3={7'b0,flag_c}
    //   [33:32] io_sel_mode     : 0=hold, 1=out_mux_sel<=wr_reg, 2=in_mux_sel<=wr_reg[2:0]
    //   [34]    flag_we         : 1=latch adder_cout into flag_c
    //   [35]    reserved
    // -------------------------------------------------------------------------
    reg [ROM_WIDTH-1:0] state_rom [0:ROM_DEPTH-1];
    initial begin
        $readmemh(STATE_TABLE_FILE, state_rom);
    end

    // -------------------------------------------------------------------------
    // State Block Registers (latched from previous clock cycle)
    // -------------------------------------------------------------------------
    reg [STATE_WIDTH-1:0] state_reg;
    reg [REG_ADDR_W-1:0]  rd_mux_sel_reg;
    reg [REG_ADDR_W-1:0]  out_mux_sel_reg;
    reg [IN_SEL_W-1:0]    in_mux_sel_reg;
    reg [1:0]             cond_sel_reg;
    reg [DATA_WIDTH-1:0]  op_b_reg;
    reg                   flag_c;

    // -------------------------------------------------------------------------
    // 1. Bottom Mux (in_mux): World -> State Block
    // -------------------------------------------------------------------------
    wire world_bit = world_in[in_mux_sel_reg];

    // -------------------------------------------------------------------------
    // 2. R Bank (Register Bank)
    // -------------------------------------------------------------------------
    reg [DATA_WIDTH-1:0] r_bank [0:NUM_REGS-1];

    // -------------------------------------------------------------------------
    // 3. Top-Left Mux (rbank_rd_mux): R Bank -> State Block
    // -------------------------------------------------------------------------
    wire [DATA_WIDTH-1:0] rbank_rd_val = r_bank[rd_mux_sel_reg];

    // -------------------------------------------------------------------------
    // 4. Top-Right Mux (out_mux): R Bank -> World
    // -------------------------------------------------------------------------
    assign world_out = r_bank[out_mux_sel_reg];

    // -------------------------------------------------------------------------
    // State Table Address: { cond_byte[7:0], state_reg[7:0] }
    // -------------------------------------------------------------------------
    reg [COND_WIDTH-1:0] cond_byte;
    always @(*) begin
        case (cond_sel_reg)
            2'd0:    cond_byte = rbank_rd_val;
            2'd1:    cond_byte = world_in[COND_WIDTH-1:0];
            2'd2:    cond_byte = {{(COND_WIDTH-1){1'b0}}, world_bit};
            2'd3:    cond_byte = {{(COND_WIDTH-1){1'b0}}, flag_c};
            default: cond_byte = {COND_WIDTH{1'b0}};
        endcase
    end

    wire [STATE_WIDTH+COND_WIDTH-1:0] rom_addr = {cond_byte, state_reg};
    wire [ROM_WIDTH-1:0]              rom_word = state_rom[rom_addr];

    // Direct field extraction (no opcode decoder)
    wire [STATE_WIDTH-1:0] next_state      = rom_word[7:0];
    wire [DATA_WIDTH-1:0]  imm8            = rom_word[15:8];
    wire [REG_ADDR_W-1:0]  wr_reg          = rom_word[19:16];
    wire                   wr_en           = rom_word[20];
    wire [1:0]             wr_mux_sel      = rom_word[22:21];
    wire [2:0]             adder_mode      = rom_word[25:23];
    wire [REG_ADDR_W-1:0]  next_rd_mux_sel = rom_word[29:26];
    wire [1:0]             next_cond_sel   = rom_word[31:30];
    wire [1:0]             io_sel_mode     = rom_word[33:32];
    wire                   flag_we         = rom_word[34];

    // -------------------------------------------------------------------------
    // 5. Adder Block (right of State Block)
    // -------------------------------------------------------------------------
    reg [DATA_WIDTH-1:0] adder_b;
    reg                  adder_sub;
    reg                  adder_cin;

    always @(*) begin
        adder_b   = imm8;
        adder_sub = 1'b0;
        adder_cin = 1'b0;
        case (adder_mode)
            3'd0: begin // a + imm8
                adder_b   = imm8;
                adder_sub = 1'b0;
                adder_cin = 1'b0;
            end
            3'd1: begin // a - imm8
                adder_b   = imm8;
                adder_sub = 1'b1;
                adder_cin = 1'b1;
            end
            3'd2: begin // a + a + 0 (SHL 0)
                adder_b   = rbank_rd_val;
                adder_sub = 1'b0;
                adder_cin = 1'b0;
            end
            3'd3: begin // a + a + flag_c (SHL C)
                adder_b   = rbank_rd_val;
                adder_sub = 1'b0;
                adder_cin = flag_c;
            end
            3'd4: begin // a + a + world_bit (SHL world_bit)
                adder_b   = rbank_rd_val;
                adder_sub = 1'b0;
                adder_cin = world_bit;
            end
            3'd5: begin // a + op_b_reg
                adder_b   = op_b_reg;
                adder_sub = 1'b0;
                adder_cin = 1'b0;
            end
            3'd6: begin // a - op_b_reg
                adder_b   = op_b_reg;
                adder_sub = 1'b1;
                adder_cin = 1'b1;
            end
            default: begin
                adder_b   = {DATA_WIDTH{1'b0}};
                adder_sub = 1'b0;
                adder_cin = 1'b0;
            end
        endcase
    end

    wire [DATA_WIDTH-1:0] adder_b_eff = adder_sub ? ~adder_b : adder_b;
    wire [DATA_WIDTH:0]   adder_full  = {1'b0, rbank_rd_val} + {1'b0, adder_b_eff} + {{DATA_WIDTH{1'b0}}, adder_cin};
    wire [DATA_WIDTH-1:0] adder_sum   = adder_full[DATA_WIDTH-1:0];
    wire                  adder_cout  = adder_full[DATA_WIDTH];

    // -------------------------------------------------------------------------
    // 6. Middle Mux (wr_mux): State Block -> R Bank
    // -------------------------------------------------------------------------
    reg [DATA_WIDTH-1:0] wr_mux_out;
    always @(*) begin
        case (wr_mux_sel)
            2'd0:    wr_mux_out = imm8;
            2'd1:    wr_mux_out = adder_sum;
            2'd2:    wr_mux_out = rbank_rd_val;
            2'd3:    wr_mux_out = world_in[DATA_WIDTH-1:0];
            default: wr_mux_out = {DATA_WIDTH{1'b0}};
        endcase
    end

    // -------------------------------------------------------------------------
    // Sequential State & R Bank Updates
    // -------------------------------------------------------------------------
    integer i;
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            state_reg       <= {STATE_WIDTH{1'b0}};
            rd_mux_sel_reg  <= {REG_ADDR_W{1'b0}};
            out_mux_sel_reg <= {REG_ADDR_W{1'b0}};
            in_mux_sel_reg  <= {IN_SEL_W{1'b0}};
            cond_sel_reg    <= 2'd0;
            op_b_reg        <= {DATA_WIDTH{1'b0}};
            flag_c          <= 1'b0;
            for (i = 0; i < NUM_REGS; i = i + 1)
                r_bank[i] <= {DATA_WIDTH{1'b0}};
        end else begin
            state_reg      <= next_state;
            rd_mux_sel_reg <= next_rd_mux_sel;
            cond_sel_reg   <= next_cond_sel;

            if (io_sel_mode == 2'd1)
                out_mux_sel_reg <= wr_reg;
            else if (io_sel_mode == 2'd2)
                in_mux_sel_reg  <= wr_reg[IN_SEL_W-1:0];

            if (adder_mode == 3'd7)
                op_b_reg <= rbank_rd_val;

            if (flag_we)
                flag_c <= adder_cout;

            if (wr_en)
                r_bank[wr_reg] <= wr_mux_out;
        end
    end

endmodule
