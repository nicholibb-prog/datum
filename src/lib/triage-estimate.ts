/**
 * t2548: cost of the cheap triage lane. Pure arithmetic, no clock, no file,
 * so the guard and the spend test can share it.
 *
 * A row over the whole lane costs about $4e-5: DeepSeek Flash reads 45 prompt
 * tokens and writes 30 completion tokens per row ($0.28 / $0.42 per 1M), and
 * only the rows the local model marks escalate/important/ambiguous go there.
 */
export interface SpendInputs {
  /** New rows per hour. */
  itemsPerHour: number;
  /** Share of rows the Okkin lane marks escalate/important/ambiguous. */
  escalateShare: number;
  /** Rows per Okkin call (batch). */
  okkinBatchSize: number;
  /** Rows per DeepSeek call (batch), many rows per call. */
  deepseekBatchSize: number;
  /** Prompt tokens a DeepSeek batch spends per row (id, outlet, title). */
  promptTokensPerRow: number;
  /** Prompt tokens the batch instruction adds to every call. */
  promptOverheadTokens: number;
  /** Completion tokens a DeepSeek batch writes per row. */
  completionTokensPerRow: number;
  inputPerM: number;
  outputPerM: number;
}

export interface SpendEstimate {
  okkinCallsPerHour: number;
  deepseekCallsPerHour: number;
  deepseekRowsPerHour: number;
  usdPerHour: number;
  usdPerDay: number;
}

const round = (value: number, places: number): number => Math.round(value * 10 ** places) / 10 ** places;

export function estimateSpend(inputs: SpendInputs): SpendEstimate {
  const okkinCallsPerHour = inputs.itemsPerHour / Math.max(1, inputs.okkinBatchSize);
  const deepseekRowsPerHour = inputs.itemsPerHour * Math.max(0, Math.min(1, inputs.escalateShare));
  const deepseekCallsPerHour = deepseekRowsPerHour / Math.max(1, inputs.deepseekBatchSize);
  const promptTokens = deepseekRowsPerHour * inputs.promptTokensPerRow + deepseekCallsPerHour * inputs.promptOverheadTokens;
  const completionTokens = deepseekRowsPerHour * inputs.completionTokensPerRow;
  const usdPerHour = (promptTokens * inputs.inputPerM + completionTokens * inputs.outputPerM) / 1_000_000;
  return {
    okkinCallsPerHour: round(okkinCallsPerHour, 0),
    deepseekCallsPerHour: round(deepseekCallsPerHour, 1),
    deepseekRowsPerHour: round(deepseekRowsPerHour, 0),
    usdPerHour: round(usdPerHour, 5),
    usdPerDay: round(usdPerHour * 24, 4),
  };
}

/**
 * The conservative cost one DeepSeek batch of `rows` may take, reserved before
 * the call. It counts every row at the full 45+30 tokens and adds a 120-token
 * instruction: deliberately a little above the measured batch cost.
 */
export function batchEstimateUsd(rows: number, inputPerM: number, outputPerM: number): number {
  const prompt = 45 * rows + 120;
  const completion = 30 * rows;
  return round((prompt / 1e6) * inputPerM + (completion / 1e6) * outputPerM, 4);
}
