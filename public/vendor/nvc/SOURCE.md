# NVC for the browser (WebAssembly)

NVC is a VHDL compiler and simulator by Nick Gasson and contributors. These files run it inside the browser:

| File | What it is |
| --- | --- |
| `nvc.mjs`, `nvc.wasm` | NVC r1.23.1, linked with zlib 1.3.1 and zstd 1.5.7 |
| `nvc-libs-core.bin` | the STD, IEEE, NVC and Synopsys libraries for VHDL-2008, compiled by that same `nvc.wasm` |
| `nvc-libs-fixed.bin` | the IEEE fixed and floating point packages, loaded only for designs that use them |

- Licence: GNU GPL version 3 or later. `NOTICES.txt` holds its text and the notices of everything linked in.
- Source: https://github.com/nickg/nvc, tag `r1.23.1` (commit `fab54a9e96964b431050d837e163c22282a1df6c`), with
  `build/patches/nvc-1.23.1-wasm.patch`; https://github.com/madler/zlib `v1.3.1`; https://github.com/facebook/zstd `v1.5.7`.
- The port and the build scripts in `build/` come from https://github.com/noslacklabs/engine-recipe, commit `e68aceb`,
  folder `engines/nvc`, which also keeps copies of the source archives.
- `SHA256SUMS` lists the hashes. They match the ones that project publishes.

To rebuild (about two minutes):

```bash
docker run --rm -v "$PWD/build:/recipe:ro" -v "$PWD/out:/out" -e WORK=/tmp/work -e EMSDK=/emsdk emscripten/emsdk:6.0.6 bash -c \
  "apt-get update && apt-get install -y autoconf automake bison flex make python3 git pkg-config && bash /recipe/build-nvc-wasm.sh /out"
```

Then copy the four files here, update `SHA256SUMS` and run `npm test`.
