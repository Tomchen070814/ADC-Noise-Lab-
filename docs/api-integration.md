# API integration

ADC Noise Lab currently runs its analysis locally. The REST adapter is a typed
extension point for a future remote or LAN analysis service.

## Contract

All requests use:

```http
X-ADC-Noise-Lab-Contract: v1
Content-Type: application/json
```

Optional authentication:

```http
Authorization: Bearer <token>
```

Do not embed a production token in client-side source. For a desktop
deployment, retrieve it from an operating-system credential store or place
authentication in a trusted local bridge.

## Health check

```http
GET /health
```

A successful `2xx` response means the service is available.

## Spectrum analysis

```http
POST /v1/analysis/spectrum
```

Example request:

```json
{
  "contractVersion": "v1",
  "capture": {
    "name": "capture.csv",
    "sampleRate": 500,
    "inputUnit": "µV",
    "values": [0.12, -0.08, 0.03]
  },
  "spectrum": {
    "window": "hann",
    "segmentSize": 1024,
    "overlap": 0.5,
    "outputUnit": "µV"
  }
}
```

Example response:

```json
{
  "contractVersion": "v1",
  "analysisId": "analysis-123",
  "status": "completed",
  "result": {
    "frequencies": [0, 0.48828125],
    "asd": [0.0021, 0.0018],
    "psd": [0.00000441, 0.00000324],
    "warnings": []
  }
}
```

`asd[i]` must equal `sqrt(psd[i])`, within floating-point tolerance. Returned
units must match the requested output unit:

- `psd`: `outputUnit²/Hz`
- `asd`: `outputUnit/√Hz`

## Recommended integration sequence

1. Implement and test the service contract independently.
2. Add endpoint configuration without committing credentials.
3. Call `health()` before enabling remote analysis.
4. Keep local analysis as a fallback.
5. Validate remote results against deterministic sine-wave and white-noise
   fixtures before using them for hardware decisions.

