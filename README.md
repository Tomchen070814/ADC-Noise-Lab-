# ADC Noise Lab

![ADC Noise Lab icon](desktop/icon.png)

ADC Noise Lab is a local-first waveform and ADC noise-analysis workstation.
It runs as a normal web application during development and can be compiled into
a standalone Windows x64 executable that opens in the user's default browser.

The application does not require ChatGPT, a VPN, an account, or an internet
connection. Imported measurements remain on the local computer unless a future
API endpoint is explicitly configured.

## Features

- CSV, TSV, and semicolon-delimited file import
- Automatic signal-column detection, including `x0000`/`y0000` captures
- Time-domain waveform with zoom and stock-chart-style crosshair
- Histogram and statistical summary
- Welch spectrum with selectable window and segment size
- Square-root PSD (ASD) display in `unit/√Hz`
- dBFS spectral display
- Peak detection and pinned markers showing frequency and measured value
- Primary/comparison capture overlay
- CSV spectrum export and clipboard summary
- Typed REST analysis adapter reserved for future server integration
- Offline Windows x64 packaging

## PSD terminology

The internal Welch calculation produces power spectral density:

```text
PSD unit = input-unit² / Hz
```

The default user-facing graph displays its square root, also called amplitude
spectral density:

```text
ASD = √PSD
ASD unit = input-unit / √Hz
```

This distinction matters: a graph labeled `µV/√Hz` is ASD (square-root PSD),
not raw PSD.

## Quick start

Requirements:

- Node.js 22 or newer
- npm

```bash
git clone https://github.com/Tomchen070814/ADC-Noise-Lab-.git
cd ADC-Noise-Lab-
npm ci
npm run dev
```

Open the local URL printed by Vite.

On macOS or Linux, use `npm ci --force` because the repository intentionally
includes the Windows x64 Bun runtime package for cross-compilation:

```bash
npm ci --force
npm run dev
```

## Validation

```bash
npm run check
```

This runs TypeScript checking, a synthetic `x0000`/`y0000` CSV regression
test, and the production web build.

## Build the Windows executable

The build cross-compiles the local web application and its Bun launcher into a
Windows x64 GUI executable:

```bash
npm ci
npm run build:windows
```

Use `npm ci --force` for the first command when building from macOS or Linux.

Output:

```text
release/ADC-Noise-Lab-Windows-x64.exe
```

Double-clicking the executable starts a private server on `127.0.0.1`, opens
the application in the default browser, and stops the process after the browser
has been closed for approximately two minutes.

GitHub Actions can also build the executable. Run the **Windows release**
workflow manually, or push a tag such as `v1.0.0` to create a GitHub Release.

## CSV format

The importer accepts a header row or numeric-only input. For example:

```csv
x0000,y0000
0,0.00000124
1,0.00000091
2,-0.00000108
```

`x0000` is treated as a likely sample/index column, while `y0000` is treated as
the likely measurement column. Users can still choose another numeric column
manually after import.

## API extension point

The application currently performs all analysis in the browser. The typed
adapter in [`src/lib/api-adapter.ts`](src/lib/api-adapter.ts) reserves this
contract:

- `GET /health`
- `POST /v1/analysis/spectrum`
- contract header: `X-ADC-Noise-Lab-Contract: v1`
- optional bearer authentication
- request timeout and abort handling

See [API integration](docs/api-integration.md) for request/response details.
No remote request is sent by the current UI.

## Keysight 34470A over USB

A browser should not talk directly to a USBTMC instrument in production.
The recommended implementation is a local VISA/SCPI bridge:

```text
Keysight 34470A → USBTMC/VISA → local bridge → WebSocket → ADC Noise Lab
```

See [Keysight 34470A USB integration](docs/keysight-34470a-usb.md). This bridge
is an integration plan and is not implemented in the current release.

## Project structure

```text
src/
  App.tsx                 analysis UI and signal processing
  lib/csv-parser.ts       delimited-file parser and signal detection
  lib/api-adapter.ts      reserved REST integration contract
desktop/
  server.ts               offline Windows launcher/server
scripts/
  test-csv-import.ts      parser regression test
  smoke-test.mjs          packaged-app smoke test
```

## License

[MIT](LICENSE)
