# Contributing

Contributions that improve measurement correctness, file compatibility,
instrument integration, accessibility, or documentation are welcome.

## Development

```bash
npm ci --force
npm run dev
```

Before opening a pull request:

```bash
npm run check
```

For changes to PSD, ASD, FFT scaling, window normalization, or dBFS
calculations, include:

- the mathematical definition used;
- input and expected output units;
- a reproducible synthetic signal;
- a regression test when practical.

Do not commit real measurement files unless they contain no private,
proprietary, or identifying data and their redistribution is permitted.

## Pull requests

Keep each pull request focused. Explain:

- what changed;
- why the change is needed;
- how it was validated;
- whether exported data or units changed.
