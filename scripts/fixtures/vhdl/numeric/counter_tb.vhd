library ieee; use ieee.std_logic_1164.all;
entity counter_tb is end;
architecture s of counter_tb is signal clk, rst : std_logic := '1'; signal q : std_logic_vector(4 downto 0); signal bus1 : std_logic := 'Z'; signal n : integer := 3; begin clk <= not clk after 5 ns; rst <= '0' after 12 ns; bus1 <= '1' after 20 ns, 'Z' after 40 ns, '0' after 60 ns; n <= -2 after 50 ns; d : entity work.counter generic map (5) port map (clk, rst, q);
process begin wait for 30 ns; report "q is " & integer'image(n); assert q = "11111" report "not yet" severity warning; wait; end process; end;
