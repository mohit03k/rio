// Token limits, keyed by the provider names accepted by getProvider().
// These are configured defaults; refresh them when changing endpoints/models.
export const contextLimits: Record<string, Record<string, number>> = {
  "openai": {
    "gpt-6.3-astra": 1_050_000,
    "gpt-6.2-sol": 1_050_000,
    "gpt-6.1-terra": 1_050_000,
    "gpt-6-luna": 1_050_000,
    "gpt-6-sol": 1_050_000
  },
  "anthropic": {
    // https://platform.claude.com/docs/en/models/overview
    "claude-opus-5-5": 1_000_000,
    "claude-sonnet-5-5": 1_000_000,
    "claude-haiku-5-5": 1_000_000,
  },
  "google": {
    // https://ai.google.dev/gemini-api/docs/models/gemini-2.5-flash
    "gemini-2.5-flash": 1_048_576,
  },
  "groq": {
    // https://console.groq.com/docs/model/qwen/qwen3.8-27b
    "qwen/qwen3.8-27b": 131_072,
  },
  "openrouter": {
    // Conservative default: many endpoints serve 262,144, some serve more.
    // https://openrouter.ai/api/v1/models/qwen/qwen3.8-27b/endpoints
    "qwen/qwen3.8-27b": 262_144,
  },
  "nvidia": {
    // Published ceiling; override if your deployment uses a smaller window.
    // https://docs.api.nvidia.com/nim/reference/nvidia-nemotron-3_5-super-vl-120b-a12b
    "nvidia/nemotron-3.5-super-vl-120b-a12b": 1_000_000,
  },
};
