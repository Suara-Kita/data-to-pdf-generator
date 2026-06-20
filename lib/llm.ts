const logger = { warn: console.warn, error: console.error };

export interface FilterParams {
  status_in?: string[] | null;
  status_not_in?: string[] | null;
  constituency_like?: string | null;
  raw_language_in?: string[] | null;
  primary_category_in?: string[] | null;
  urgency_in?: string[] | null;
  voter_sentiment_in?: string[] | null;
  scope_in?: string[] | null;
  response_text_is_null?: boolean | null;
  response_text_is_not_null?: boolean | null;
  ingested_at_after?: string | null;
  ingested_at_before?: string | null;
  text_search?: string | null;
}

export interface LlmFilterResult {
  filters: FilterParams;
  sort: { column: string; direction: string };
  limit: number;
  error?: string;
}

const SYSTEM_PROMPT = `You translate natural language requests into database filters for the "interactions" table in a voter intelligence system.

Available columns for filtering:
- status: workflow state. Values: "pending", "approved", "dispatched", "noise", "dispatch_error", "rejected"
- constituency: text field, e.g. "P.141 Sekijang - N.04 Kemelah" or just "Kemelah"
- raw_language: "malay", "english", "mandarin", "tamil", "other"
- primary_category: "infrastructure", "economy_and_labor", "welfare_and_aid", "education", "healthcare", "religion_and_community", "other"
- urgency: "low", "medium", "high"
- voter_sentiment: "supportive", "frustrated", "neutral", "demanding"
- scope: "local", "state", "national"
- response_text: response from admin (NULL = no response yet)
- ingested_at: timestamp when submitted

Interpret common phrases:
- "no response" → response_text IS NULL
- "has response" → response_text IS NOT NULL
- "not yet responded" → response_text IS NULL AND status = 'pending'
- location names like "Kemelah", "Pemanis", "Sekijang" → constituency LIKE search
- status keywords like "pending", "approved", "dispatched" → status IN filter
- "this week", "today", "last month" → ingested_at range
- "urgent", "high priority" → urgency = 'high'
- language mentions → raw_language IN filter
- "Malay", "English", "Chinese" → raw_language = "malay"/"english"/"mandarin"
- category mentions like "infrastructure", "economy" → primary_category IN filter

Return ONLY valid JSON in this exact structure:
{
  "filters": {
    "status_in": null,
    "status_not_in": null,
    "constituency_like": null,
    "raw_language_in": null,
    "primary_category_in": null,
    "urgency_in": null,
    "voter_sentiment_in": null,
    "scope_in": null,
    "response_text_is_null": null,
    "response_text_is_not_null": null,
    "ingested_at_after": null,
    "ingested_at_before": null,
    "text_search": null
  },
  "sort": { "column": "ingested_at", "direction": "desc" },
  "limit": 200
}

Set unused filter fields to null. If the request is unclear or empty, return { "error": "Could not understand the request. Please be more specific." }`;

function buildMessages(prompt: string) {
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: prompt },
  ];
}

export async function promptToFilters(
  baseUrl: string,
  apiKey: string,
  model: string,
  prompt: string,
): Promise<LlmFilterResult> {
  const messages = buildMessages(prompt);

  for (let attempt = 0; attempt < 3; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 60000);

    try {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ model, messages }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const text = await response.text();
        if (attempt < 2) continue;
        throw new Error(`LLM request failed (${response.status}): ${text}`);
      }

      const data = await response.json() as { choices: Array<{ message: { content: string } }> };
      const content = data.choices[0]?.message?.content;
      if (!content) {
        if (attempt < 2) continue;
        throw new Error('LLM returned no content');
      }

      let parsed: LlmFilterResult;
      try {
        parsed = JSON.parse(content) as LlmFilterResult;
      } catch {
        if (attempt < 2) {
          messages.push({ role: 'assistant', content });
          messages.push({
            role: 'user',
            content: `Response was not valid JSON: ${content.slice(0, 100)}. Respond with ONLY valid JSON.`,
          });
          continue;
        }
        logger.warn({ content }, 'LLM returned invalid JSON on final attempt');
        return {
          filters: {},
          sort: { column: 'ingested_at', direction: 'desc' },
          limit: 100,
          error: 'Failed to parse request. Please try rephrasing.',
        };
      }

      if ((parsed as any).error) {
        return parsed;
      }

      return parsed;
    } catch (e) {
      if (attempt < 2) continue;
      logger.error({ err: e }, 'LLM call failed');
      return {
        filters: {},
        sort: { column: 'ingested_at', direction: 'desc' },
        limit: 100,
        error: 'LLM service unavailable. Try again later.',
      };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  return {
    filters: {},
    sort: { column: 'ingested_at', direction: 'desc' },
    limit: 100,
    error: 'Failed to process request after retries.',
  };
}
