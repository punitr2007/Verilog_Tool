library ieee; use ieee.std_logic_1164.all; use ieee.fixed_pkg.all;
entity f_tb is end; architecture s of f_tb is signal a : sfixed(3 downto -4) := to_sfixed(1.25, 3, -4); signal y : std_logic_vector(7 downto 0); begin d : entity work.f port map (a, y); process begin wait for 10 ns; a <= to_sfixed(-2.5, 3, -4); wait for 10 ns; wait; end process; end;
