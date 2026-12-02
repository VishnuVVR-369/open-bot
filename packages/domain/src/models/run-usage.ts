/**
 * What a run used, as each reply's footer shows it: tokens (input, which includes cached, plus
 * output) and what it cost on the API key. `estimated` when some of it is an estimate: an API key
 * request that ended without reporting its usage (`estimateUsage`).
 */
export interface RunUsage {
  tokens: number;
  costMicros: number;
  estimated: boolean;
}
