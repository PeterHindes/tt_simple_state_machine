`timescale 1ns/1ps

// =============================================================================
// General-Purpose Programmable State Engine Core IP
// =============================================================================
// Architecture directly implements the block diagram:
//   - State Block (micro-sequencer, programmable ROM, flags, operand latch)
//   - R Bank      (general-purpose register bank)
//   - Adder       (pure add/sub/carry unit coupled to State Block)
//   - 4 Muxes:
//       1. in_mux       : World -> State Block
//       2. wr_mux       : State Block -> R Bank
//       3. rbank_rd_mux : R Bank -> State Block
//       4. out_mux      : R Bank -> World
//
// Application-agnostic: changing the application only requires providing a
// different PROG_FILE hex image and external hardware on world_in / world_out.
// =============================================================================

module state_engine_core #(
    parameter integer DATA_WIDTH  = 8,
    parameter integer REG_ADDR_W  = 3,   // 8 registers (R0..R7)
    parameter integer IN_WIDTH    = 8,   // World input width
    parameter integer IN_SEL_W    = 3,   // log2(IN_WIDTH)
    parameter integer PC_WIDTH    = 9,   // Up to 512 program states
    parameter integer PROG_DEPTH  = 512,
    parameter integer STACK_DEPTH = 8,   // Nested CALL/RET depth
    parameter         PROG_FILE   = "program.hex"
) (
    input  wire                  clk,
    input  wire                  rst_n,
    input  wire [IN_WIDTH-1:0]   world_in,
    output wire [DATA_WIDTH-1:0] world_out
);

    localparam integer NUM_REGS = (1 << REG_ADDR_W);

    // -------------------------------------------------------------------------
    // Instruction Opcodes (16-bit instruction word)
    // -------------------------------------------------------------------------
    localparam [3:0] OP_LDI    = 4'h0; // R[rd] <= imm8
    localparam [3:0] OP_ADDI   = 4'h1; // R[rd] <= R[rd] +/- imm8 (bit[8]=sub)
    localparam [3:0] OP_CMPI   = 4'h2; // flags <= R[rd] - imm8
    localparam [3:0] OP_SHL    = 4'h3; // R[rd] <= R[rd] + R[rd] + cin_mode
    localparam [3:0] OP_REG    = 4'h4; // Register / control sub-operations
    localparam [3:0] OP_JMP    = 4'h5; // PC <= addr9
    localparam [3:0] OP_CALL   = 4'h6; // push PC+1; PC <= addr9
    localparam [3:0] OP_JZ     = 4'h7; // if (flag_z) PC <= addr9
    localparam [3:0] OP_JNZ    = 4'h8; // if (!flag_z) PC <= addr9
    localparam [3:0] OP_JC     = 4'h9; // if (flag_c) PC <= addr9
    localparam [3:0] OP_JNC    = 4'hA; // if (!flag_c) PC <= addr9
    localparam [3:0] OP_JWIN1  = 4'hB; // if (world_bit) PC <= addr9
    localparam [3:0] OP_JWIN0  = 4'hC; // if (!world_bit) PC <= addr9

    // OP_REG sub-opcodes (instr[3:0])
    localparam [3:0] SUB_LOAD_OP   = 4'h0; // state_op_reg <= R[rd]
    localparam [3:0] SUB_ADD_OP    = 4'h1; // R[rd] <= R[rd] + state_op_reg
    localparam [3:0] SUB_SUB_OP    = 4'h2; // R[rd] <= R[rd] - state_op_reg
    localparam [3:0] SUB_CMP_OP    = 4'h3; // flags <= R[rd] - state_op_reg
    localparam [3:0] SUB_MOV_OP    = 4'h4; // R[rd] <= state_op_reg
    localparam [3:0] SUB_RD_WORLD  = 4'h5; // R[rd] <= world_in
    localparam [3:0] SUB_SET_OUT   = 4'h6; // out_sel_reg <= rd
    localparam [3:0] SUB_SET_IN    = 4'h7; // in_sel_reg  <= rd
    localparam [3:0] SUB_RET       = 4'h8; // pop PC
    localparam [3:0] SUB_HALT      = 4'h9; // hold PC

    // -------------------------------------------------------------------------
    // Programmable State Memory (ROM inside State Block)
    // -------------------------------------------------------------------------
    reg [15:0] prog_rom [0:PROG_DEPTH-1];
    initial begin
        $readmemh(PROG_FILE, prog_rom);
    end

    // -------------------------------------------------------------------------
    // State Block Internal Registers
    // -------------------------------------------------------------------------
    reg [PC_WIDTH-1:0]   pc;
    reg [PC_WIDTH-1:0]   call_stack [0:STACK_DEPTH-1];
    reg [2:0]            sp;
    reg                  flag_z;
    reg                  flag_c;
    reg [DATA_WIDTH-1:0] state_op_reg;
    reg [REG_ADDR_W-1:0] out_sel_reg;
    reg [IN_SEL_W-1:0]   in_sel_reg;

    wire [15:0] instr = prog_rom[pc];
    wire [3:0]  opcode  = instr[15:12];
    wire [2:0]  rd_idx  = instr[11:9];
    wire        sub_bit = instr[8];
    wire [7:0]  imm8    = instr[7:0];
    wire [3:0]  subop   = instr[3:0];
    wire [PC_WIDTH-1:0] target_addr = instr[PC_WIDTH-1:0];
    wire [PC_WIDTH-1:0] stack_top   = call_stack[sp - 3'd1];

    // -------------------------------------------------------------------------
    // 1. Bottom Mux (in_mux): World -> State Block
    // -------------------------------------------------------------------------
    wire world_bit = world_in[in_sel_reg];

    // -------------------------------------------------------------------------
    // 2. R Bank (Register Bank)
    // -------------------------------------------------------------------------
    reg [DATA_WIDTH-1:0] r_bank [0:NUM_REGS-1];

    // -------------------------------------------------------------------------
    // 3. Top-Left Mux (rbank_rd_mux): R Bank -> State Block
    // -------------------------------------------------------------------------
    wire [REG_ADDR_W-1:0] rd_mux_sel   = rd_idx;
    wire [DATA_WIDTH-1:0] rbank_rd_val = r_bank[rd_mux_sel];

    // -------------------------------------------------------------------------
    // 4. Top-Right Mux (out_mux): R Bank -> World
    // -------------------------------------------------------------------------
    wire [REG_ADDR_W-1:0] out_mux_sel = out_sel_reg;
    assign world_out = r_bank[out_mux_sel];

    // -------------------------------------------------------------------------
    // 5. Adder Block (right of State Block)
    //    Computes: {adder_cout, adder_sum} = adder_a + adder_b_eff + adder_cin
    // -------------------------------------------------------------------------
    reg  [DATA_WIDTH-1:0] adder_a;
    reg  [DATA_WIDTH-1:0] adder_b;
    reg                   adder_sub;
    reg                   adder_cin;

    wire [DATA_WIDTH-1:0] adder_b_eff = adder_sub ? ~adder_b : adder_b;
    wire [DATA_WIDTH:0]   adder_full  = {1'b0, adder_a} + {1'b0, adder_b_eff} + {{DATA_WIDTH{1'b0}}, adder_cin};
    wire [DATA_WIDTH-1:0] adder_sum   = adder_full[DATA_WIDTH-1:0];
    wire                  adder_cout  = adder_full[DATA_WIDTH];
    wire                  adder_zero  = (adder_sum == {DATA_WIDTH{1'b0}});

    // -------------------------------------------------------------------------
    // 6. Middle Mux (wr_mux): State Block -> R Bank
    //    wr_mux_sel:
    //      2'd0: immediate from State Block
    //      2'd1: adder_sum from Adder
    //      2'd2: state_op_reg from State Block
    //      2'd3: world_in (parallel input path)
    // -------------------------------------------------------------------------
    reg  [1:0]            wr_mux_sel;
    reg                   rbank_we;
    reg  [DATA_WIDTH-1:0] wr_mux_out;

    always @(*) begin
        case (wr_mux_sel)
            2'd0:    wr_mux_out = imm8;
            2'd1:    wr_mux_out = adder_sum;
            2'd2:    wr_mux_out = state_op_reg;
            2'd3:    wr_mux_out = world_in[DATA_WIDTH-1:0];
            default: wr_mux_out = {DATA_WIDTH{1'b0}};
        endcase
    end

    // -------------------------------------------------------------------------
    // State Block Combinational Decode (controls Adder, wr_mux, and next PC)
    // -------------------------------------------------------------------------
    reg update_flags;
    reg [PC_WIDTH-1:0] next_pc;
    reg do_push;
    reg do_pop;

    always @(*) begin
        // Defaults
        adder_a      = rbank_rd_val;
        adder_b      = imm8;
        adder_sub    = 1'b0;
        adder_cin    = 1'b0;
        wr_mux_sel   = 2'd0;
        rbank_we     = 1'b0;
        update_flags = 1'b0;
        next_pc      = pc + {{(PC_WIDTH-1){1'b0}}, 1'b1};
        do_push      = 1'b0;
        do_pop       = 1'b0;

        case (opcode)
            OP_LDI: begin
                wr_mux_sel = 2'd0;
                rbank_we   = 1'b1;
            end

            OP_ADDI: begin
                adder_a      = rbank_rd_val;
                adder_b      = imm8;
                adder_sub    = sub_bit;
                adder_cin    = sub_bit; // +1 for two's complement subtraction
                wr_mux_sel   = 2'd1;
                rbank_we     = 1'b1;
                update_flags = 1'b1;
            end

            OP_CMPI: begin
                adder_a      = rbank_rd_val;
                adder_b      = imm8;
                adder_sub    = 1'b1;
                adder_cin    = 1'b1;
                update_flags = 1'b1;
            end

            OP_SHL: begin
                adder_a      = rbank_rd_val;
                adder_b      = rbank_rd_val; // x + x = x << 1
                adder_sub    = 1'b0;
                case (instr[1:0])
                    2'd0: adder_cin = 1'b0;
                    2'd1: adder_cin = 1'b1;
                    2'd2: adder_cin = flag_c;
                    2'd3: adder_cin = world_bit;
                endcase
                wr_mux_sel   = 2'd1;
                rbank_we     = 1'b1;
                update_flags = 1'b1;
            end

            OP_REG: begin
                case (subop)
                    SUB_LOAD_OP: begin
                        // Handled in sequential block
                    end
                    SUB_ADD_OP: begin
                        adder_a      = rbank_rd_val;
                        adder_b      = state_op_reg;
                        adder_sub    = 1'b0;
                        adder_cin    = 1'b0;
                        wr_mux_sel   = 2'd1;
                        rbank_we     = 1'b1;
                        update_flags = 1'b1;
                    end
                    SUB_SUB_OP: begin
                        adder_a      = rbank_rd_val;
                        adder_b      = state_op_reg;
                        adder_sub    = 1'b1;
                        adder_cin    = 1'b1;
                        wr_mux_sel   = 2'd1;
                        rbank_we     = 1'b1;
                        update_flags = 1'b1;
                    end
                    SUB_CMP_OP: begin
                        adder_a      = rbank_rd_val;
                        adder_b      = state_op_reg;
                        adder_sub    = 1'b1;
                        adder_cin    = 1'b1;
                        update_flags = 1'b1;
                    end
                    SUB_MOV_OP: begin
                        wr_mux_sel   = 2'd2;
                        rbank_we     = 1'b1;
                    end
                    SUB_RD_WORLD: begin
                        wr_mux_sel   = 2'd3;
                        rbank_we     = 1'b1;
                    end
                    SUB_RET: begin
                        do_pop  = 1'b1;
                        next_pc = stack_top;
                    end
                    SUB_HALT: begin
                        next_pc = pc;
                    end
                    default: ;
                endcase
            end

            OP_JMP: begin
                next_pc = target_addr;
            end

            OP_CALL: begin
                do_push = 1'b1;
                next_pc = target_addr;
            end

            OP_JZ: begin
                if (flag_z) next_pc = target_addr;
            end

            OP_JNZ: begin
                if (!flag_z) next_pc = target_addr;
            end

            OP_JC: begin
                if (flag_c) next_pc = target_addr;
            end

            OP_JNC: begin
                if (!flag_c) next_pc = target_addr;
            end

            OP_JWIN1: begin
                if (world_bit) next_pc = target_addr;
            end

            OP_JWIN0: begin
                if (!world_bit) next_pc = target_addr;
            end

            default: ;
        endcase
    end

    // -------------------------------------------------------------------------
    // Sequential State & R Bank Updates
    // -------------------------------------------------------------------------
    integer i;
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            pc           <= {PC_WIDTH{1'b0}};
            sp           <= 3'd0;
            flag_z       <= 1'b0;
            flag_c       <= 1'b0;
            state_op_reg <= {DATA_WIDTH{1'b0}};
            out_sel_reg  <= {REG_ADDR_W{1'b0}};
            in_sel_reg   <= {IN_SEL_W{1'b0}};
            for (i = 0; i < NUM_REGS; i = i + 1)
                r_bank[i] <= {DATA_WIDTH{1'b0}};
            for (i = 0; i < STACK_DEPTH; i = i + 1)
                call_stack[i] <= {PC_WIDTH{1'b0}};
        end else begin
            pc <= next_pc;

            if (do_push) begin
                call_stack[sp] <= pc + {{(PC_WIDTH-1){1'b0}}, 1'b1};
                sp             <= sp + 3'd1;
            end else if (do_pop) begin
                sp             <= sp - 3'd1;
            end

            if (update_flags) begin
                flag_z <= adder_zero;
                flag_c <= adder_cout;
            end

            if (rbank_we) begin
                r_bank[rd_idx] <= wr_mux_out;
            end

            if (opcode == OP_REG) begin
                case (subop)
                    SUB_LOAD_OP: state_op_reg <= rbank_rd_val;
                    SUB_SET_OUT: out_sel_reg  <= rd_idx;
                    SUB_SET_IN:  in_sel_reg   <= rd_idx[IN_SEL_W-1:0];
                    default: ;
                endcase
            end
        end
    end

endmodule
