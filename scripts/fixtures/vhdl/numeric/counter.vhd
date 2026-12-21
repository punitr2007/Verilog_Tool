library ieee; use ieee.std_logic_1164.all; use ieee.numeric_std.all;
entity counter is generic (N : positive := 4); port (clk, rst : in std_logic; q : out std_logic_vector(N-1 downto 0)); end;
architecture r of counter is signal c : unsigned(N-1 downto 0); begin process (clk, rst) begin if rst = '1' then c <= (others => '0'); elsif rising_edge(clk) then c <= c + 1; end if; end process; q <= std_logic_vector(c); end;
