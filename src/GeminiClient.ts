import { requestUrl, RequestUrlResponse } from 'obsidian';
import { ChatMessage, SourceNote, PodcastTranscript } from './types';

export interface CachedContextEntry {
  name: string;
  fingerprint: string;
  model: string;
  apiKey: string;
  expireTimeMs: number;
}

export interface SlidingWindowOptions {
  maxTurns: number;
  maxTokens: number;
}

export interface CacheConfig {
  ttlSeconds: number;
  minCacheTokens?: number;
  maxHistoryTurns: number;
  maxHistoryTokens: number;
}

const DEFAULT_SYSTEM_PROMPT = 'You are a helpful research assistant.';
const DEFAULT_CACHE_TTL_SECONDS = 1800; // 30 minutes
const DEFAULT_MIN_CACHE_TOKENS = 2048;
const PRO_MIN_CACHE_TOKENS = 4096;
const DEFAULT_MAX_HISTORY_TURNS = 5;
const DEFAULT_MAX_HISTORY_TOKENS = 4000;
const CACHE_EXPIRY_BUFFER_MS = 30_000;
const MAX_FAILED_FINGERPRINTS = 50;

const CHAT_CITATION_INSTRUCTION =
  'Citation instruction: Cite the source note you are referencing by using Obsidian wiki-links (e.g. [[Source Title]]) so the user can click them to navigate directly to their note. Only reference the source titles exactly as listed in the context, without extensions.';

// Pure-TypeScript SHA-256 (FIPS 180-4) so fingerprinting works deterministically
// in Obsidian desktop, Obsidian mobile, and Node without runtime crypto dependencies.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buffer = new Uint8Array(paddedLen);
  buffer.set(bytes);
  buffer[bytes.length] = 0x80;

  const view = new DataView(buffer.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, '0'))
    .join('');
}

function getErrorStatus(error: unknown): number | undefined {
  if (error && typeof error === 'object' && 'status' in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === 'number') {
      return status;
    }
  }
  return undefined;
}

export class GeminiClient {
  private static activeCache: CachedContextEntry | null = null;
  private static failedFingerprints: Set<string> = new Set();
  private static cacheConfig: CacheConfig = {
    ttlSeconds: DEFAULT_CACHE_TTL_SECONDS,
    maxHistoryTurns: DEFAULT_MAX_HISTORY_TURNS,
    maxHistoryTokens: DEFAULT_MAX_HISTORY_TOKENS,
  };

  private static getApiUrl(model: string, apiKey: string): string {
    return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
  }

  private static getCachedContentsUrl(apiKey: string): string {
    return `https://generativelanguage.googleapis.com/v1beta/cachedContents?key=${apiKey}`;
  }

  private static getCachedContentResourceUrl(cacheName: string, apiKey: string): string {
    const normalizedName = cacheName.startsWith('/') ? cacheName.slice(1) : cacheName;
    return `https://generativelanguage.googleapis.com/v1beta/${normalizedName}?key=${apiKey}`;
  }

  static configureCache(config: Partial<CacheConfig>): void {
    this.cacheConfig = {
      ...this.cacheConfig,
      ...config,
    };
  }

  static resetCacheConfig(): void {
    this.cacheConfig = {
      ttlSeconds: DEFAULT_CACHE_TTL_SECONDS,
      maxHistoryTurns: DEFAULT_MAX_HISTORY_TURNS,
      maxHistoryTokens: DEFAULT_MAX_HISTORY_TOKENS,
    };
  }

  static getCacheEntry(): CachedContextEntry | null {
    return this.activeCache ? { ...this.activeCache } : null;
  }

  static estimateTokens(text: string): number {
    if (!text) return 0;
    return Math.ceil(text.length / 4);
  }

  private static getMinCacheTokens(model: string): number {
    if (this.cacheConfig.minCacheTokens !== undefined) {
      return this.cacheConfig.minCacheTokens;
    }
    return model.toLowerCase().includes('pro')
      ? PRO_MIN_CACHE_TOKENS
      : DEFAULT_MIN_CACHE_TOKENS;
  }

  private static normalizeSystemPrompt(systemPrompt?: string): string {
    return (systemPrompt || DEFAULT_SYSTEM_PROMPT).trim() || DEFAULT_SYSTEM_PROMPT;
  }

  private static buildBaseGroundingInstruction(systemPrompt?: string): string {
    const basePrompt = this.normalizeSystemPrompt(systemPrompt);
    return `${basePrompt}\n\nCRITICAL: Base your responses ONLY on the source documents provided in the context. If the answer cannot be found in the sources, state that clearly rather than inventing facts.`;
  }

  static computeFingerprint(
    model: string,
    systemPrompt: string | undefined,
    sources: SourceNote[]
  ): string {
    const normalizedSystemPrompt = this.normalizeSystemPrompt(systemPrompt);
    const serialized = JSON.stringify([
      model,
      normalizedSystemPrompt,
      sources.map((src) => [src.path, src.title, src.content]),
    ]);
    return sha256Hex(serialized);
  }

  static applySlidingWindow(
    messages: ChatMessage[],
    options?: Partial<SlidingWindowOptions>
  ): ChatMessage[] {
    if (messages.length === 0) return [];

    const maxTurns = Math.max(1, options?.maxTurns ?? this.cacheConfig.maxHistoryTurns);
    const maxTokens = Math.max(1, options?.maxTokens ?? this.cacheConfig.maxHistoryTokens);
    const maxMessages = maxTurns * 2;

    const selectedReversed: ChatMessage[] = [];
    let usedTokens = 0;

    // Always include the latest message even if it exceeds maxTokens on its own.
    const latest = messages[messages.length - 1];
    selectedReversed.push(latest);
    usedTokens += this.estimateTokens(latest.content);

    for (let i = messages.length - 2; i >= 0; i--) {
      if (selectedReversed.length >= maxMessages) {
        break;
      }
      const msg = messages[i];
      const msgTokens = this.estimateTokens(msg.content);
      if (usedTokens + msgTokens > maxTokens) {
        break;
      }
      selectedReversed.push(msg);
      usedTokens += msgTokens;
    }

    const windowed = selectedReversed.reverse();

    // Ensure Gemini contents start with a user turn whenever possible.
    while (windowed.length > 1 && windowed[0].role !== 'user') {
      windowed.shift();
    }

    return windowed;
  }

  private static rememberFailedFingerprint(fingerprint: string): void {
    if (this.failedFingerprints.size >= MAX_FAILED_FINGERPRINTS) {
      const oldest = this.failedFingerprints.values().next().value;
      if (oldest !== undefined) {
        this.failedFingerprints.delete(oldest);
      }
    }
    this.failedFingerprints.add(fingerprint);
  }

  private static async deleteRemoteCache(entry: CachedContextEntry): Promise<void> {
    if (!entry.name || !entry.apiKey) return;
    if (Date.now() >= entry.expireTimeMs) return;

    try {
      await requestUrl({
        url: this.getCachedContentResourceUrl(entry.name, entry.apiKey),
        method: 'DELETE',
        throw: false,
      });
    } catch (e) {
      console.warn('Failed to delete Gemini cached content:', e);
    }
  }

  static async clearCache(): Promise<void> {
    const entry = this.activeCache;
    this.activeCache = null;
    this.failedFingerprints.clear();
    if (entry) {
      await this.deleteRemoteCache(entry);
    }
  }

  private static async ensureCache(
    apiKey: string,
    model: string,
    sources: SourceNote[],
    systemPrompt?: string
  ): Promise<CachedContextEntry | null> {
    if (sources.length === 0) {
      if (this.activeCache) {
        const previous = this.activeCache;
        this.activeCache = null;
        await this.deleteRemoteCache(previous);
      }
      return null;
    }

    const fingerprint = this.computeFingerprint(model, systemPrompt, sources);

    if (this.activeCache) {
      const matches =
        this.activeCache.fingerprint === fingerprint &&
        this.activeCache.apiKey === apiKey;

      if (matches && Date.now() < this.activeCache.expireTimeMs - CACHE_EXPIRY_BUFFER_MS) {
        return this.activeCache;
      }

      const previous = this.activeCache;
      this.activeCache = null;

      if (previous.apiKey !== apiKey) {
        this.failedFingerprints.clear();
      }

      if (!matches) {
        await this.deleteRemoteCache(previous);
      }
    }

    const sourcesContext = this.formatSourcesContext(sources);
    const baseInstruction = this.buildBaseGroundingInstruction(systemPrompt);
    const estimatedCorpusTokens =
      this.estimateTokens(baseInstruction) + this.estimateTokens(sourcesContext);

    if (estimatedCorpusTokens < this.getMinCacheTokens(model)) {
      return null;
    }

    if (this.failedFingerprints.has(fingerprint)) {
      return null;
    }

    const cachePayload = {
      model: model.startsWith('models/') ? model : `models/${model}`,
      systemInstruction: {
        parts: [{ text: baseInstruction }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: sourcesContext }],
        },
      ],
      ttl: `${this.cacheConfig.ttlSeconds}s`,
    };

    try {
      const response = await requestUrl({
        url: this.getCachedContentsUrl(apiKey),
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(cachePayload),
        throw: false,
      });

      if (response.status === 200 && response.json?.name) {
        const parsedExpire = response.json.expireTime
          ? Date.parse(response.json.expireTime)
          : NaN;
        const expireTimeMs = Number.isFinite(parsedExpire)
          ? parsedExpire
          : Date.now() + this.cacheConfig.ttlSeconds * 1000;

        this.activeCache = {
          name: response.json.name,
          fingerprint,
          model,
          apiKey,
          expireTimeMs,
        };
        return this.activeCache;
      }

      if (response.status === 400 || response.status === 404) {
        this.rememberFailedFingerprint(fingerprint);
      }
      return null;
    } catch (error) {
      const status = getErrorStatus(error);
      if (status === 400 || status === 404) {
        this.rememberFailedFingerprint(fingerprint);
      }
      console.warn('Gemini context cache creation failed, falling back to inline context:', error);
      return null;
    }
  }

  private static async generateWithCacheFallback(
    apiKey: string,
    model: string,
    sources: SourceNote[],
    systemPrompt: string | undefined,
    buildCachedPayload: (cacheName: string) => Record<string, unknown>,
    buildInlinePayload: () => Record<string, unknown>
  ): Promise<RequestUrlResponse> {
    const url = this.getApiUrl(model, apiKey);
    const cacheEntry = await this.ensureCache(apiKey, model, sources, systemPrompt);

    if (cacheEntry) {
      try {
        const cachedResponse = await requestUrl({
          url,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(buildCachedPayload(cacheEntry.name)),
          throw: false,
        });

        if (cachedResponse.status === 200) {
          return cachedResponse;
        }

        if (cachedResponse.status === 400 || cachedResponse.status === 404) {
          this.activeCache = null;
          if (cachedResponse.status === 400) {
            this.rememberFailedFingerprint(cacheEntry.fingerprint);
          }
          // Fall through to inline request
        } else {
          return cachedResponse;
        }
      } catch (error) {
        const status = getErrorStatus(error);
        if (status === 400 || status === 404) {
          this.activeCache = null;
          if (status === 400) {
            this.rememberFailedFingerprint(cacheEntry.fingerprint);
          }
          // Fall through to inline request
        } else {
          throw error;
        }
      }
    }

    return await requestUrl({
      url,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(buildInlinePayload()),
      throw: false,
    });
  }

  static async validateApiKey(apiKey: string, model: string = 'gemini-2.5-flash'): Promise<boolean> {
    try {
      const url = this.getApiUrl(model, apiKey);
      const payload = {
        contents: [{ role: 'user', parts: [{ text: 'ping' }] }]
      };

      const response = await requestUrl({
        url,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        throw: false,
      });

      return response.status === 200;
    } catch (e) {
      console.error('API key validation error:', e);
      return false;
    }
  }

  private static formatSourcesContext(sources: SourceNote[]): string {
    if (sources.length === 0) return '';

    let context = "Here are the source documents provided by the user for grounding:\n\n";
    sources.forEach((source, index) => {
      context += `=== SOURCE #${index + 1} ===\n`;
      context += `Title: ${source.title}\n`;
      context += `Path: ${source.path}\n`;
      context += `Content:\n${source.content}\n`;
      context += `=== END OF SOURCE #${index + 1} ===\n\n`;
    });

    return context;
  }

  static async chat(
    apiKey: string,
    model: string,
    messages: ChatMessage[],
    sources: SourceNote[],
    systemPrompt?: string
  ): Promise<string> {
    const windowedMessages = this.applySlidingWindow(messages);

    const buildCachedPayload = (cacheName: string) => {
      const contents = windowedMessages.map((msg) => ({
        role: msg.role === 'user' ? 'user' : 'model',
        parts: [{ text: msg.content }],
      }));

      // Pass task-specific citation instruction inside contents (never systemInstruction with cachedContent)
      if (contents.length > 0) {
        let targetIdx = contents.length - 1;
        for (let i = contents.length - 1; i >= 0; i--) {
          if (contents[i].role === 'user') {
            targetIdx = i;
            break;
          }
        }
        contents[targetIdx] = {
          ...contents[targetIdx],
          parts: [
            { text: CHAT_CITATION_INSTRUCTION },
            ...contents[targetIdx].parts,
          ],
        };
      }

      return {
        cachedContent: cacheName,
        contents,
        generationConfig: {
          temperature: 0.3,
        },
      };
    };

    const buildInlinePayload = () => {
      const sourcesContext = this.formatSourcesContext(sources);
      const fullSystemInstruction =
        (systemPrompt || DEFAULT_SYSTEM_PROMPT) +
        (sourcesContext
          ? `\n\n${sourcesContext}\n\nCRITICAL: Answer the user's questions based ONLY on the source documents provided above. If the answer cannot be found in the sources, state that clearly rather than inventing facts.\n\n${CHAT_CITATION_INSTRUCTION}`
          : '');

      const contents = windowedMessages.map((msg) => ({
        role: msg.role === 'user' ? 'user' : 'model',
        parts: [{ text: msg.content }],
      }));

      return {
        contents,
        systemInstruction: {
          parts: [{ text: fullSystemInstruction }],
        },
        generationConfig: {
          temperature: 0.3,
        },
      };
    };

    try {
      const response = await this.generateWithCacheFallback(
        apiKey,
        model,
        sources,
        systemPrompt,
        buildCachedPayload,
        buildInlinePayload
      );

      if (response.status !== 200) {
        throw new Error(`Gemini API returned error code ${response.status}: ${response.text}`);
      }

      const responseJson = response.json;
      const textResponse = responseJson.candidates?.[0]?.content?.parts?.[0]?.text;

      if (!textResponse) {
        throw new Error('No response content returned from Gemini API');
      }

      return textResponse;
    } catch (error) {
      console.error('Gemini chat error:', error);
      throw error;
    }
  }

  static async generateSummary(
    apiKey: string,
    model: string,
    sources: SourceNote[]
  ): Promise<string> {
    const buildCachedPayload = (cacheName: string) => ({
      cachedContent: cacheName,
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: `You are a research expert. Provide a highly detailed, professional, and comprehensive executive summary and structured outline based ONLY on the source documents provided in the cached context. Organize your response in clear sections using Markdown.

Summary and Outline:`,
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.2,
      },
    });

    const buildInlinePayload = () => {
      const sourcesContext = this.formatSourcesContext(sources);
      const prompt = `You are a research expert. Provide a highly detailed, professional, and comprehensive executive summary and structured outline based ONLY on the sources below. Organize your response in clear sections using Markdown.

${sourcesContext}

Summary and Outline:`;

      return {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.2,
        },
      };
    };

    try {
      const response = await this.generateWithCacheFallback(
        apiKey,
        model,
        sources,
        undefined,
        buildCachedPayload,
        buildInlinePayload
      );

      if (response.status !== 200) {
        throw new Error(`Gemini API error ${response.status}`);
      }

      return response.json.candidates?.[0]?.content?.parts?.[0]?.text || '';
    } catch (e) {
      console.error('Error generating summary:', e);
      throw e;
    }
  }

  static async generateFAQ(
    apiKey: string,
    model: string,
    sources: SourceNote[]
  ): Promise<string> {
    const buildCachedPayload = (cacheName: string) => ({
      cachedContent: cacheName,
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: `Based ONLY on the source documents provided in the cached context, compile a list of the most important Frequently Asked Questions (FAQs) and their corresponding answers. The FAQs should cover the key facts, themes, and details in the sources. Format the output in Markdown with bold questions and clean bullet points or paragraphs for answers.

Frequently Asked Questions:`,
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.3,
      },
    });

    const buildInlinePayload = () => {
      const sourcesContext = this.formatSourcesContext(sources);
      const prompt = `Based ONLY on the sources provided below, compile a list of the most important Frequently Asked Questions (FAQs) and their corresponding answers. The FAQs should cover the key facts, themes, and details in the sources. Format the output in Markdown with bold questions and clean bullet points or paragraphs for answers.

${sourcesContext}

Frequently Asked Questions:`;

      return {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.3,
        },
      };
    };

    try {
      const response = await this.generateWithCacheFallback(
        apiKey,
        model,
        sources,
        undefined,
        buildCachedPayload,
        buildInlinePayload
      );

      if (response.status !== 200) {
        throw new Error(`Gemini API error ${response.status}`);
      }

      return response.json.candidates?.[0]?.content?.parts?.[0]?.text || '';
    } catch (e) {
      console.error('Error generating FAQ:', e);
      throw e;
    }
  }

  static async generatePodcast(
    apiKey: string,
    model: string,
    sources: SourceNote[]
  ): Promise<PodcastTranscript> {
    const buildCachedPayload = (cacheName: string) => ({
      cachedContent: cacheName,
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: `You are an AI podcast producer. Create a highly engaging, professional podcast transcript where two speakers, Sofia (the inquisitive host) and Lucas (the domain expert), discuss the source materials provided in the cached context.
    
Guidelines:
1. Make the conversation flow naturally, with banter, verbal agreements (like "exactly", "wow", "right"), and intuitive explanations.
2. Translate complex topics from the sources into digestible metaphors and analogies.
3. The conversation should have a clear structure: introduction, exploration of key concepts from the sources, practical implications, and a concluding wrap-up.
4. Ensure the content is grounded STRICTLY in the source text.
5. Format the output strictly as a JSON object with a 'title' key and a 'transcript' key containing an array of dialogue entries.

Remember: You MUST return a valid JSON object matching the schema below. Do not include markdown codeblocks or thinking blocks in the output, just the raw JSON object.
JSON Schema:
{
  "title": "Podcast Title",
  "transcript": [
    {
      "speaker": "Sofia",
      "dialogue": "Welcome to the show. Today we're diving into..."
    },
    {
      "speaker": "Lucas",
      "dialogue": "Thanks, Sofia. Yes, this material is fascinating because..."
    }
  ]
}`,
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.6,
        responseMimeType: 'application/json',
      },
    });

    const buildInlinePayload = () => {
      const sourcesContext = this.formatSourcesContext(sources);
      const prompt = `You are an AI podcast producer. Create a highly engaging, professional podcast transcript where two speakers, Sofia (the inquisitive host) and Lucas (the domain expert), discuss the source materials provided.
    
Guidelines:
1. Make the conversation flow naturally, with banter, verbal agreements (like "exactly", "wow", "right"), and intuitive explanations.
2. Translate complex topics from the sources into digestible metaphors and analogies.
3. The conversation should have a clear structure: introduction, exploration of key concepts from the sources, practical implications, and a concluding wrap-up.
4. Ensure the content is grounded STRICTLY in the source text.
5. Format the output strictly as a JSON object with a 'title' key and a 'transcript' key containing an array of dialogue entries.

${sourcesContext}

Remember: You MUST return a valid JSON object matching the schema below. Do not include markdown codeblocks or thinking blocks in the output, just the raw JSON object.
JSON Schema:
{
  "title": "Podcast Title",
  "transcript": [
    {
      "speaker": "Sofia",
      "dialogue": "Welcome to the show. Today we're diving into..."
    },
    {
      "speaker": "Lucas",
      "dialogue": "Thanks, Sofia. Yes, this material is fascinating because..."
    }
  ]
}`;

      return {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.6,
          responseMimeType: 'application/json',
        },
      };
    };

    try {
      const response = await this.generateWithCacheFallback(
        apiKey,
        model,
        sources,
        undefined,
        buildCachedPayload,
        buildInlinePayload
      );

      if (response.status !== 200) {
        throw new Error(`Gemini API error ${response.status}: ${response.text}`);
      }

      const parsed: PodcastTranscript = JSON.parse(
        response.json.candidates?.[0]?.content?.parts?.[0]?.text || '{}'
      );

      if (!parsed.transcript || !Array.isArray(parsed.transcript)) {
        throw new Error('Invalid podcast JSON structure returned');
      }

      return parsed;
    } catch (e) {
      console.error('Error generating podcast script:', e);
      throw e;
    }
  }

  static async generatePresentation(
    apiKey: string,
    model: string,
    sources: SourceNote[]
  ): Promise<string> {
    const buildCachedPayload = (cacheName: string) => ({
      cachedContent: cacheName,
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: `Based ONLY on the source documents provided in the cached context, generate a professional slide presentation in Markdown.
    Use Obsidian's slide separator "---" on a new line to separate each slide.
    Each slide should have:
    1. A clear header (e.g. "# Slide Title")
    2. Bullet points outlining key facts, arguments, or examples.
    Keep slides concise and focused. Do not add conversational text, just the slide content.

Slide Presentation in Markdown:`,
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.4,
      },
    });

    const buildInlinePayload = () => {
      const sourcesContext = this.formatSourcesContext(sources);
      const prompt = `Based ONLY on the sources provided below, generate a professional slide presentation in Markdown.
    Use Obsidian's slide separator "---" on a new line to separate each slide.
    Each slide should have:
    1. A clear header (e.g. "# Slide Title")
    2. Bullet points outlining key facts, arguments, or examples.
    Keep slides concise and focused. Do not add conversational text, just the slide content.

${sourcesContext}

Slide Presentation in Markdown:`;

      return {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.4,
        },
      };
    };

    try {
      const response = await this.generateWithCacheFallback(
        apiKey,
        model,
        sources,
        undefined,
        buildCachedPayload,
        buildInlinePayload
      );

      if (response.status !== 200) {
        throw new Error(`Gemini API error ${response.status}`);
      }

      return response.json.candidates?.[0]?.content?.parts?.[0]?.text || '';
    } catch (e) {
      console.error('Error generating presentation:', e);
      throw e;
    }
  }

  static async generateMindMap(
    apiKey: string,
    model: string,
    sources: SourceNote[]
  ): Promise<string> {
    const buildCachedPayload = (cacheName: string) => ({
      cachedContent: cacheName,
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: `Based ONLY on the source documents provided in the cached context, construct a visual Mind Map using Mermaid.js syntax.
    Use the Mermaid.js "mindmap" keyword. For example:
    \`\`\`mermaid
    mindmap
      root((Central Topic))
        Topic A
          Subtopic A1
          Subtopic A2
        Topic B
          Subtopic B1
    \`\`\`
    Make it highly detailed, capturing all primary themes and branches from the sources. Return ONLY the mermaid code block. Do not write introductory or explanatory text.

Mermaid Mind Map:`,
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.3,
      },
    });

    const buildInlinePayload = () => {
      const sourcesContext = this.formatSourcesContext(sources);
      const prompt = `Based ONLY on the sources provided below, construct a visual Mind Map using Mermaid.js syntax.
    Use the Mermaid.js "mindmap" keyword. For example:
    \`\`\`mermaid
    mindmap
      root((Central Topic))
        Topic A
          Subtopic A1
          Subtopic A2
        Topic B
          Subtopic B1
    \`\`\`
    Make it highly detailed, capturing all primary themes and branches from the sources. Return ONLY the mermaid code block. Do not write introductory or explanatory text.

${sourcesContext}

Mermaid Mind Map:`;

      return {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.3,
        },
      };
    };

    try {
      const response = await this.generateWithCacheFallback(
        apiKey,
        model,
        sources,
        undefined,
        buildCachedPayload,
        buildInlinePayload
      );

      if (response.status !== 200) {
        throw new Error(`Gemini API error ${response.status}`);
      }

      return response.json.candidates?.[0]?.content?.parts?.[0]?.text || '';
    } catch (e) {
      console.error('Error generating mind map:', e);
      throw e;
    }
  }
}
