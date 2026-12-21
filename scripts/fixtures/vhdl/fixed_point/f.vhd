library ieee; use ieee.std_logic_1164.all; use ieee.fixed_pkg.all;
entity f is port (a : in sfixed(3 downto -4); y : out std_logic_vector(7 downto 0)); end;
architecture r of f is begin y <= to_slv(resize(a * to_sfixed(1.5, 3, -4), 3, -4)); end;
