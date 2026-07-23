# Keysight 34470A USB integration

## Recommended architecture

The Keysight 34470A exposes USBTMC/SCPI. Direct WebUSB access is not a reliable
cross-platform production architecture because browser support, permissions,
drivers, and USBTMC behavior vary.

Use a local bridge:

```text
Keysight 34470A
    ↓ USB
Keysight IO Libraries Suite or NI-VISA
    ↓ VISA/SCPI
Local acquisition bridge
    ↓ WebSocket on 127.0.0.1
ADC Noise Lab
```

The bridge can be written in Python with PyVISA or in another language with a
VISA library.

## Minimum bridge responsibilities

- enumerate VISA resources;
- verify the instrument identity with `*IDN?`;
- configure function, range, NPLC, trigger, and sample count;
- initiate acquisition and fetch readings;
- attach sampling metadata and units;
- stream numeric batches to the application;
- expose connection and instrument errors without hiding them;
- bind only to `127.0.0.1` by default.

## Example discovery sequence

The exact resource string depends on the instrument and installed VISA
backend. Typical SCPI flow:

```text
*IDN?
SYST:ERR?
CONF:VOLT:DC
VOLT:DC:NPLC 10
TRIG:SOUR IMM
SAMP:COUN 1000
INIT
FETC?
```

Do not copy these commands into a production acquisition routine without
checking the Keysight 34470A programming guide. Sampling rate, aperture, auto
zero, trigger delay, range, input impedance, and NPLC can materially change the
noise result.

## Proposed WebSocket message

```json
{
  "type": "samples",
  "instrument": "Keysight 34470A",
  "sampleRate": 20,
  "unit": "V",
  "sequence": 12,
  "values": [0.0000012, 0.0000011, 0.0000013]
}
```

Add timestamps only when their meaning is well defined. A software receive
timestamp is not automatically the ADC aperture time.

## Status

The current repository contains the browser-side REST extension contract but
does not yet include the VISA/SCPI bridge or live WebSocket stream. This
document defines the intended boundary for that future work.

