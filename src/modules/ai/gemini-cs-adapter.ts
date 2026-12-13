import { z } from 'zod';

export interface AiGenerateReplyInput {
  systemPrompt: string;
  userMessage: string;
}

export type AiGenerateReplyResult =
  | { ok: true; text: string; model: string }
  | {
      ok: false;
      reason: 'NOT_CONFIGURED' | 'RATE_LIMITED' | 'TIMEOUT' | 'UPSTREAM_ERROR' | 'INVALID_RESPONSE';
      detail: string;
    };

export interface AiCsModelAdapter {
  readonly isConfigured: boolean;
  readonly modelName: string;
  generateReply(input: AiGenerateReplyInput): Promise<AiGenerateReplyResult>;
}

const geminiResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z
          .object({
            parts: z.array(z.object({ text: z.string().optional() })).optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});

export class HttpGeminiCsAdapter implements AiCsModelAdapter {
  private readonly apiKey: string | undefined;
  public readonly modelName: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  public constructor(options: {
    apiKey?: string;
    modelName?: string;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  }) {
    this.apiKey = options.apiKey?.trim() || undefined;
    this.modelName = options.modelName?.trim() || 'gemini-3.5-flash-lite';
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  public get isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  public async generateReply(input: AiGenerateReplyInput): Promise<AiGenerateReplyResult> {
    if (!this.apiKey) {
      return {
        ok: false,
        reason: 'NOT_CONFIGURED',
        detail: 'GEMINI_API_KEY is not configured',
      };
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.modelName)}:generateContent`;

    try {
      const response = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.apiKey,
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: input.systemPrompt }],
          },
          contents: [
            {
              role: 'user',
              parts: [{ text: input.userMessage }],
            },
          ],
          generationConfig: {
            temperature: 0.4,
            maxOutputTokens: 320,
          },
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (response.status === 429) {
        return { ok: false, reason: 'RATE_LIMITED', detail: 'Gemini API rate limited (429)' };
      }
      if (!response.ok) {
        return {
          ok: false,
          reason: 'UPSTREAM_ERROR',
          detail: `Gemini API returned HTTP ${response.status}`,
        };
      }

      const json: unknown = await response.json().catch(() => null);
      const parsed = geminiResponseSchema.safeParse(json);
      if (!parsed.success) {
        return { ok: false, reason: 'INVALID_RESPONSE', detail: 'Gemini response schema mismatch' };
      }

      const parts = parsed.data.candidates?.[0]?.content?.parts ?? [];
      const text = parts
        .map((p) => p.text ?? '')
        .join('')
        .trim();

      if (!text) {
        return { ok: false, reason: 'INVALID_RESPONSE', detail: 'Gemini returned empty text' };
      }

      return {
        ok: true,
        text: text.slice(0, 1500),
        model: this.modelName,
      };
    } catch (error) {
      const isTimeout =
        error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      return {
        ok: false,
        reason: isTimeout ? 'TIMEOUT' : 'UPSTREAM_ERROR',
        detail: isTimeout ? 'Gemini API request timed out' : 'Network error calling Gemini API',
      };
    }
  }
}
