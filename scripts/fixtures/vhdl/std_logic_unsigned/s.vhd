library ieee; use ieee.std_logic_1164.all; use ieee.std_logic_unsigned.all;
entity s is port (a, b : in std_logic_vector(3 downto 0); y : out std_logic_vector(3 downto 0)); end; architecture r of s is begin y <= a + b; end;
