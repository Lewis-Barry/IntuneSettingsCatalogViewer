/** The one place the scripts call an AI model. DeepSeek and OpenAI share the same chat-completions API. */

export interface ProviderCfg {
  name: string;
  apiKey: string;
  model: string;
  baseUrl: string; // OpenAI-compatible base URL
  reasoningEffort?: 'low' | 'high'; // DeepSeek only: thinking defaults to 'high' and can eat the whole token budget
}

export function deepSeek(reasoningEffort: ProviderCfg['reasoningEffort'] = 'low'): ProviderCfg | null {
  if (!process.env.DEEPSEEK_API_KEY) return null;
  return { name: 'deepseek', baseUrl: 'https://api.deepseek.com', apiKey: process.env.DEEPSEEK_API_KEY, model: process.env.DEEPSEEK_MODEL ?? 'deepseek-flash', reasoningEffort };
}

/** Asks for a JSON answer and returns its text. Throws when the request fails or the answer is empty. */
export async function callModel(system: string, user: string, cfg: ProviderCfg, maxTokens?: number): Promise<string> {
  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${cfg.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: cfg.model,
      max_tokens: maxTokens, // generous: reasoning models burn tokens on thinking before answering
      response_format: { type: 'json_object' },
      ...(cfg.reasoningEffort && { reasoning_effort: cfg.reasoningEffort }),
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    }),
  });
  if (!res.ok) throw new Error(`${cfg.name} API ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const body = await res.json();

  const choice = body.choices?.[0];
  const text = choice?.message?.content ?? '';
  if (!text) {
    throw new Error(
      `${cfg.model} returned empty content (finish_reason=${choice?.finish_reason ?? '?'}, ` +
        `reasoning_content=${choice?.message?.reasoning_content ? 'present' : 'none'})`,
    );
  }
  return text;
}
