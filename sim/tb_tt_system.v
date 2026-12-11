`timescale 1ns/1ps

// =============================================================================
// Tiny Tapeout System Testbench:
//   tt_um_state_machine (ASIC)
//     + Emulated RP2040 State-Table Server on ui_in[7:0] / uo_out[7:0]
//     + Emulated I2C EEPROM (0x50) & Arduino I2C LCD (0x27) directly on uio[1:0]
// =============================================================================

module tb_tt_system;

    reg        clk;
    reg        rst_n;
    reg        ena;
    reg  [7:0] ui_in;
    wire [7:0] uo_out;
    wire [7:0] uio_in;
    wire [7:0] uio_out;
    wire [7:0] uio_oe;

    // -------------------------------------------------------------------------
    // Bidirectional IO Pads (exact Tiny Tapeout tristate pad model)
    //   uio[0] = I2C SDA (pulled up via tri1)
    //   uio[1] = I2C SCL (pulled up via tri1)
    //   uio[2] = DONE flag (driven high by ASIC when finished)
    // -------------------------------------------------------------------------
    tri1 [7:0] uio_pad;
    genvar g;
    generate
        for (g = 0; g < 8; g = g + 1) begin : gen_uio
            assign uio_pad[g] = uio_oe[g] ? uio_out[g] : 1'bz;
            assign uio_in[g]  = (uio_pad[g] !== 1'b0);
        end
    endgenerate

    wire done_flag = uio_oe[2] && uio_out[2];

    // Tiny Tapeout ASIC DUT
    tt_um_state_machine #(
        .DATA_WIDTH  (8),
        .REG_ADDR_W  (4),
        .STATE_WIDTH (8),
        .COND_WIDTH  (8)
    ) dut (
        .ui_in   (ui_in),
        .uo_out  (uo_out),
        .uio_in  (uio_in),
        .uio_out (uio_out),
        .uio_oe  (uio_oe),
        .ena     (ena),
        .clk     (clk),
        .rst_n   (rst_n)
    );

    // Emulated external peripherals directly on uio_pad[1:0] (no glue logic!)
    i2c_eeprom_model #(.I2C_ADDR(7'h50)) u_eeprom (
        .scl (uio_pad[1]),
        .sda (uio_pad[0])
    );

    i2c_lcd_model #(.I2C_ADDR(7'h27)) u_lcd (
        .scl (uio_pad[1]),
        .sda (uio_pad[0])
    );

    // -------------------------------------------------------------------------
    // Emulated RP2040 State-Table Server (serves 64K x 36-bit table over ui/uo)
    // -------------------------------------------------------------------------
    reg [35:0] rp2040_table [0:65535];
    reg [15:0] rp2040_addr;
    wire [3:0] bus_phase  = uo_out[7:4];
    wire [3:0] bus_nibble = uo_out[3:0];

    initial begin
        $readmemh("tt_state_table.hex", rp2040_table);
    end

    // RP2040 captures the 4 address nibbles on posedge clk during phases 0..3
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            rp2040_addr <= 16'd0;
        end else begin
            case (bus_phase)
                4'd0: rp2040_addr[3:0]   <= bus_nibble;
                4'd1: rp2040_addr[7:4]   <= bus_nibble;
                4'd2: rp2040_addr[11:8]  <= bus_nibble;
                4'd3: rp2040_addr[15:12] <= bus_nibble;
                default: ;
            endcase
        end
    end

    // RP2040 drives the 36-bit state word bytes onto ui_in during phases 4..8
    wire [35:0] rp2040_word = rp2040_table[rp2040_addr];
    always @(*) begin
        case (bus_phase)
            4'd4:    ui_in = rp2040_word[7:0];
            4'd5:    ui_in = rp2040_word[15:8];
            4'd6:    ui_in = rp2040_word[23:16];
            4'd7:    ui_in = rp2040_word[31:24];
            4'd8:    ui_in = {4'b0, rp2040_word[35:32]};
            default: ui_in = 8'd0;
        endcase
    end

    // 50 MHz Tiny Tapeout clock (20 ns period)
    initial clk = 1'b0;
    always #10 clk = ~clk;

    integer pass_cnt;
    integer fail_cnt;
    integer cycle_cnt;

    task run_test(
        input [255:0] test_name,
        input [7:0]   ctr_val,
        input [7:0]   len_val,
        input integer expected_total_len
    );
        integer k;
        integer mismatch;
        reg [7:0] expected_buf [0:255];
        integer   c_hund, c_tens, c_ones;
        begin
            c_hund = ctr_val / 100;
            c_tens = (ctr_val % 100) / 10;
            c_ones = ctr_val % 10;
            expected_buf[0] = 8'h30 + c_hund[7:0];
            expected_buf[1] = 8'h30 + c_tens[7:0];
            expected_buf[2] = 8'h30 + c_ones[7:0];
            expected_buf[3] = ":";
            expected_buf[4] = " ";
            for (k = 0; k < len_val && k < 128; k = k + 1)
                expected_buf[5 + k] = u_eeprom.mem[2 + k];

            u_eeprom.mem[0] = ctr_val;
            u_eeprom.mem[1] = len_val;

            u_lcd.reset_lcd();
            rst_n = 1'b0;
            repeat (4) @(posedge clk);
            rst_n = 1'b1;

            cycle_cnt = 0;
            while (!done_flag && cycle_cnt < 1000000) begin
                @(posedge clk);
                cycle_cnt = cycle_cnt + 1;
            end
            repeat (20) @(posedge clk);

            mismatch = 0;
            if (!done_flag) begin
                $display("[FAIL] %0s: Timeout after %0d cycles!", test_name, cycle_cnt);
                mismatch = 1;
            end
            if (!u_lcd.mode_4bit || !u_lcd.display_on || !u_lcd.backlight_on) begin
                $display("[FAIL] %0s: LCD init flags invalid (4bit=%b, disp=%b, bl=%b)",
                         test_name, u_lcd.mode_4bit, u_lcd.display_on, u_lcd.backlight_on);
                mismatch = 1;
            end
            if (u_lcd.char_count != expected_total_len) begin
                $display("[FAIL] %0s: Char count mismatch: got %0d, expected %0d",
                         test_name, u_lcd.char_count, expected_total_len);
                mismatch = 1;
            end else begin
                for (k = 0; k < expected_total_len; k = k + 1) begin
                    if (u_lcd.char_log[k] !== expected_buf[k]) begin
                        $display("[FAIL] %0s: Char[%0d] mismatch: got 0x%02x, expected 0x%02x",
                                 test_name, k, u_lcd.char_log[k], expected_buf[k]);
                        mismatch = 1;
                    end
                end
            end

            if (mismatch == 0) begin
                $write("[PASS] %0s (%0d clks / %0d states, %0d chars): \"",
                       test_name, cycle_cnt, cycle_cnt / 9, u_lcd.char_count);
                for (k = 0; k < u_lcd.char_count; k = k + 1)
                    $write("%c", u_lcd.char_log[k]);
                $display("\"");
                pass_cnt = pass_cnt + 1;
            end else begin
                fail_cnt = fail_cnt + 1;
            end
        end
    endtask

    integer idx;
    reg [8*13-1:0] msg1;

    initial begin
        pass_cnt = 0;
        fail_cnt = 0;
        ena      = 1'b1;
        rst_n    = 1'b0;

        $display("====================================================================");
        $display(" Tiny Tapeout Simulation: tt_um_state_machine + RP2040 + EEPROM/LCD");
        $display("====================================================================");

        msg1 = "Hello, World!";
        for (idx = 0; idx < 13; idx = idx + 1)
            u_eeprom.mem[2 + idx] = msg1[8*(12 - idx) +: 8];
        run_test("Test1_HelloWorld", 8'd42, 8'd13, 5 + 13);

        for (idx = 0; idx < 128; idx = idx + 1)
            u_eeprom.mem[2 + idx] = 8'h21 + (idx % 94);
        run_test("Test2_Max128Chars", 8'd255, 8'd128, 5 + 128);

        run_test("Test3_ZeroLength", 8'd0, 8'd0, 5);

        $display("====================================================================");
        $display(" Simulation Summary: %0d PASSED, %0d FAILED", pass_cnt, fail_cnt);
        $display("====================================================================");
        if (fail_cnt != 0)
            $fatal(1, "One or more tests failed.");
        $finish;
    end

endmodule
