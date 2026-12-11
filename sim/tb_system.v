`timescale 1ns/1ps

// =============================================================================
// System Testbench:
//   General-Purpose state_engine_core + Emulated I2C EEPROM (0x50)
//                                     + Emulated Arduino I2C LCD (0x27)
// =============================================================================
// Notice that state_engine_core is instantiated completely unchanged; all
// application behavior comes from program.hex and the surrounding hardware.
// =============================================================================

module tb_system;

    reg clk;
    reg rst_n;

    wire [7:0] world_in;
    wire [7:0] world_out;

    // Open-drain I2C bus with pull-ups (tri1)
    tri1 i2c_sda;
    tri1 i2c_scl;

    assign i2c_sda = (world_out[0] == 1'b0) ? 1'b0 : 1'bz;
    assign i2c_scl = (world_out[1] == 1'b0) ? 1'b0 : 1'bz;
    wire   done_flag = world_out[2];

    assign world_in = {7'b0, (i2c_sda !== 1'b0)};

    // Core IP (unchanged across applications)
    state_engine_core #(
        .DATA_WIDTH (8),
        .REG_ADDR_W (3),
        .IN_WIDTH   (8),
        .IN_SEL_W   (3),
        .PC_WIDTH   (9),
        .PROG_DEPTH (512),
        .STACK_DEPTH(8),
        .PROG_FILE  ("program.hex")
    ) dut (
        .clk       (clk),
        .rst_n     (rst_n),
        .world_in  (world_in),
        .world_out (world_out)
    );

    // Emulated external peripherals on the I2C bus
    i2c_eeprom_model #(.I2C_ADDR(7'h50)) u_eeprom (
        .scl (i2c_scl),
        .sda (i2c_sda)
    );

    i2c_lcd_model #(.I2C_ADDR(7'h27)) u_lcd (
        .scl (i2c_scl),
        .sda (i2c_sda)
    );

    // 10 MHz clock (100 ns period)
    initial clk = 1'b0;
    always #50 clk = ~clk;

    integer pass_cnt;
    integer fail_cnt;
    integer cycle_cnt;

    // Helper task to run one complete EEPROM -> LCD test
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
            // Build expected LCD output string: "DDD: <ascii>"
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

            // Load EEPROM header
            u_eeprom.mem[0] = ctr_val;
            u_eeprom.mem[1] = len_val;

            // Reset LCD model and DUT
            u_lcd.reset_lcd();
            rst_n = 1'b0;
            repeat (4) @(posedge clk);
            rst_n = 1'b1;

            // Run until program asserts DONE (world_out[2]) or timeout
            cycle_cnt = 0;
            while (!done_flag && cycle_cnt < 500000) begin
                @(posedge clk);
                cycle_cnt = cycle_cnt + 1;
            end
            repeat (10) @(posedge clk);

            // Verify results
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
                        $display("[FAIL] %0s: Char[%0d] mismatch: got 0x%02x ('%c'), expected 0x%02x ('%c')",
                                 test_name, k, u_lcd.char_log[k], u_lcd.char_log[k],
                                 expected_buf[k], expected_buf[k]);
                        mismatch = 1;
                    end
                end
            end

            if (mismatch == 0) begin
                $write("[PASS] %0s (%0d cycles, %0d cmds, %0d chars): \"",
                       test_name, cycle_cnt, u_lcd.cmd_count, u_lcd.char_count);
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
        rst_n    = 1'b0;

        $display("=================================================================");
        $display(" Starting System Simulation: State Engine + I2C EEPROM + I2C LCD");
        $display("=================================================================");

        // Test 1: Normal string + counter = 42
        msg1 = "Hello, World!";
        for (idx = 0; idx < 13; idx = idx + 1)
            u_eeprom.mem[2 + idx] = msg1[8*(12 - idx) +: 8];
        run_test("Test1_HelloWorld", 8'd42, 8'd13, 5 + 13);

        // Test 2: Max 128-character ASCII string + counter = 255
        for (idx = 0; idx < 128; idx = idx + 1)
            u_eeprom.mem[2 + idx] = 8'h21 + (idx % 94); // Printable ASCII '!'..'~'
        run_test("Test2_Max128Chars", 8'd255, 8'd128, 5 + 128);

        // Test 3: Boundary case - length = 0, counter = 0
        run_test("Test3_ZeroLength", 8'd0, 8'd0, 5);

        $display("=================================================================");
        $display(" Simulation Summary: %0d PASSED, %0d FAILED", pass_cnt, fail_cnt);
        $display("=================================================================");
        if (fail_cnt != 0)
            $fatal(1, "One or more tests failed.");
        $finish;
    end

endmodule
