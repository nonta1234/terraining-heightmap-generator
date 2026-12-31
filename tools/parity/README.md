# Parity tools

Development checks that the pipeline stages give the same heights everywhere they run (ADR 0015 / 0009 / 0021).
Nothing here is part of the app build.

| Check | What it compares | Runs in |
|---|---|---|
| `parity:preview` | Preview (TerrainView: GLSL passes, erosion in Wasm from the GPU readback) vs DL (`runChunkStages`, undivided grid) | headless Chrome (WebGL2) |
| `parity:split` | DL with an undivided plan (1 × 1) vs a split plan (2 chunks along the longer side by default), including the seam crossfade | Node |

Both use the same synthetic world (`world.ts`: hills, a coast, a lake, a river narrower than the grid, a waterway
line, a seabed, depth correction points) and the same cases (`cases.ts`). Fetching and resampling are not part of
the check: every grid gets the world's values directly.

## Running

Build the Wasm first if `wasm/pipeline_lib/pkg` is missing or out of date (`npm run wasm:pipeline`).

```sh
npm run parity:split                                   # n=1024 km=14.336 angle=17 sampling=vertex cols=2
npm run parity:split -- n=1001 km=57.344 sampling=cell-center
npm run parity:split -- n=1025 h=513 cols=3             # a rectangle
npm run parity:preview                                 # n=512 km=10 angle=0 sampling=vertex pad=1800
npm run parity:preview -- n=257 km=2 angle=-140
npm run parity:preview -- n=257 h=513                   # a rectangle
```

Options (`key=value`): `n` (width, px), `h` (height, px; default `n`), `km` (width), `angle`, `sampling` (`vertex` / `cell-center`), `tolerance` (m, default 0.05),
`only` (cases whose name contains the text), `part` (`k/n`: every n-th case from the k-th on, to run the parts at the same time); `cols` (chunks along the longer side) for the split check; `pad` (padding in m) for the preview
check. `CHROME=<path>` sets the browser for the preview check (default: Google Chrome on macOS).

The exit code is 1 when a checked case is over the tolerance.

## Reading the result

Each line gives the largest difference (m) and where it is (core sample x, y), the mean, the 99th percentile, the
share of samples with no difference, and NaN samples.

- `PASS` / `FAIL`: cases without hydraulic erosion. They match to about 0.01 m or better. What is left comes from
  float32 rounding (GPU vs Wasm, and the shoreline edges in each chunk's own coordinates).
- `INFO`: cases with hydraulic erosion. These are reported only, because droplet paths branch on tiny differences
  in their input. The preview check prints this sensitivity: the same erosion on the DEM and on the DEM ± 0.0001 m
  differs by tens of meters at a few samples. So the preview and the DL can differ locally by a few meters
  (ADR 0021).
- In the split check, erosion lines also show the mean height step across the seams and away from them, for the
  split and the undivided output. A step much larger at the seam than away from it would be a visible seam.
