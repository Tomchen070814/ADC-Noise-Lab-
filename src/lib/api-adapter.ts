export const API_CONTRACT_VERSION = "v1";

export type RemoteAnalysisRequest = {
  contractVersion: typeof API_CONTRACT_VERSION;
  capture: {
    name: string;
    sampleRate: number;
    inputUnit: "V" | "mV" | "µV" | "nV";
    values: number[];
  };
  spectrum: {
    window: "hann" | "hamming" | "blackman-harris" | "rectangular";
    segmentSize: number;
    overlap: 0.5;
    outputUnit: "V" | "mV" | "µV" | "nV";
  };
};

export type RemoteAnalysisResponse = {
  contractVersion: typeof API_CONTRACT_VERSION;
  analysisId: string;
  status: "completed" | "queued";
  result?: {
    frequencies: number[];
    asd: number[];
    psd: number[];
    warnings: string[];
  };
};

export type ApiAdapterConfig = {
  baseUrl: string;
  bearerToken?: string;
  timeoutMs?: number;
};

export interface AnalysisApiAdapter {
  health(signal?: AbortSignal): Promise<boolean>;
  analyze(
    request: RemoteAnalysisRequest,
    signal?: AbortSignal,
  ): Promise<RemoteAnalysisResponse>;
}

function normalizedBaseUrl(baseUrl: string) {
  return baseUrl.replace(/\/+$/, "");
}

async function parseJsonOrThrow<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `Analysis API returned ${response.status}${
        detail ? `: ${detail.slice(0, 240)}` : ""
      }`,
    );
  }
  return (await response.json()) as T;
}

export function createAnalysisApiAdapter(
  config: ApiAdapterConfig,
): AnalysisApiAdapter {
  const baseUrl = normalizedBaseUrl(config.baseUrl);
  const timeoutMs = config.timeoutMs ?? 15000;
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
    "X-ADC-Noise-Lab-Contract": API_CONTRACT_VERSION,
  };
  if (config.bearerToken) {
    headers.Authorization = `Bearer ${config.bearerToken}`;
  }

  const withTimeout = (externalSignal?: AbortSignal) => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
    const abort = () => controller.abort();
    externalSignal?.addEventListener("abort", abort, { once: true });
    return {
      signal: controller.signal,
      done: () => {
        window.clearTimeout(timeout);
        externalSignal?.removeEventListener("abort", abort);
      },
    };
  };

  return {
    async health(externalSignal) {
      const request = withTimeout(externalSignal);
      try {
        const response = await fetch(`${baseUrl}/health`, {
          headers,
          method: "GET",
          signal: request.signal,
        });
        return response.ok;
      } finally {
        request.done();
      }
    },

    async analyze(payload, externalSignal) {
      const request = withTimeout(externalSignal);
      try {
        const response = await fetch(`${baseUrl}/v1/analysis/spectrum`, {
          body: JSON.stringify(payload),
          headers,
          method: "POST",
          signal: request.signal,
        });
        return await parseJsonOrThrow<RemoteAnalysisResponse>(response);
      } finally {
        request.done();
      }
    },
  };
}
