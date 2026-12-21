library ieee; use ieee.std_logic_1164.all;
entity s_tb is end; architecture t of s_tb is signal a, b, y : std_logic_vector(3 downto 0) := "0011"; begin d : entity work.s port map (a, b, y); process begin wait for 10 ns; b <= "0111"; wait for 10 ns; wait; end process; end;
