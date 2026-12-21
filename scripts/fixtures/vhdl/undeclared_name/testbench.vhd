library ieee; use ieee.std_logic_1164.all;
entity testbench is end; architecture s of testbench is signal a, y : std_logic; begin d : entity work.top port map (a, y); end;
