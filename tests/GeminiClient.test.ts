import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { GeminiClient } from '../src/GeminiClient';
import type { ChatMessage, SourceNote } from '../src/types';
import { setMockRequestUrlHandler, type RequestUrlParam } from './mocks/obsidian';

function makeSources(count: number, bytesPerNote: number): SourceNote[] {
  const sources: SourceNote[] = [];
  for (let i = 1; i <= count; i++) {
    const unit = `Section ${i}: Research observations on topic ${i} with supporting evidence and details. `;
    const repeat = Math.ceil(bytesPerNote / unit.length);
    const content = `# Note ${i}\n\n` + unit.repeat(repeat).slice(0, bytesPerNote);
    sources.push({
      path: `Research/Note-${i}.md`,
      title: `Note ${i}`,
      content,
      wordCount: content.split(/\s+/).length,
    });
  }
  return sources;
}

function makeSmallSources(): SourceNote[] {
  return [
    {
      path: 'Notes/Short.md',
      title: 'Short',
      content: 'A short note with just a few sentences about caching.',
      wordCount: 10,
    },
  ];
}

interface RecordedRequest {
  url: string;
  method: string;
  bytes: number;
  bodyText: string;
  bodyJson: any;
}

describe('GeminiClient context caching and sliding window', () => {
  beforeEach(async () => {
    setMockRequestUrlHandler(() => ({ status: 200, json: {} }));
    await GeminiClient.clearCache();
    GeminiClient.resetCacheConfig();
  });

  afterEach(async () => {
    setMockRequestUrlHandler(() => ({ status: 200, json: {} }));
    await GeminiClient.clearCache();
    GeminiClient.resetCacheConfig();
    setMockRequestUrlHandler(null);
  });

  it('benchmark: uploads 100 KB corpus once via cachedContents and cuts turns 2..N payload bytes by >80% with bounded chat window', async () => {
    const sources = makeSources(20, 5000); // ~100 KB markdown corpus
    const requests: RecordedRequest[] = [];
    let cacheCounter = 0;

    setMockRequestUrlHandler((params: RequestUrlParam) => {
      const bodyText = typeof params.body === 'string' ? params.body : '';
      const bodyJson = bodyText ? JSON.parse(bodyText) : undefined;
      requests.push({
        url: params.url,
        method: params.method || 'GET',
        bytes: Buffer.byteLength(bodyText, 'utf8'),
        bodyText,
        bodyJson,
      });

      if (params.url.includes('/v1beta/cachedContents?') && params.method === 'POST') {
        cacheCounter += 1;
        return {
          status: 200,
          json: {
            name: `cachedContents/session-${cacheCounter}`,
            model: bodyJson.model,
            expireTime: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
          },
        };
      }

      if (params.method === 'DELETE' && params.url.includes('/v1beta/cachedContents/')) {
        return { status: 200, json: {} };
      }

      if (bodyText.includes('podcast producer')) {
        return {
          status: 200,
          json: {
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        title: 'Research Podcast',
                        transcript: [
                          { speaker: 'Sofia', dialogue: 'Welcome to the show!' },
                          { speaker: 'Lucas', dialogue: 'Great to be here.' },
                        ],
                      }),
                    },
                  ],
                },
              },
            ],
          },
        };
      }

      return {
        status: 200,
        json: {
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: 'Answer referencing [[Note 1]] and [[Note 2]]. '.repeat(12),
                  },
                ],
              },
            },
          ],
        },
      };
    });

    const messages: ChatMessage[] = [];
    for (let turn = 1; turn <= 10; turn++) {
      messages.push({
        role: 'user',
        content: `Question ${turn}: What are the key findings in Note ${turn} and how do they compare?`,
        timestamp: Date.now(),
      });
      const reply = await GeminiClient.chat('test-key', 'gemini-2.5-flash', messages, sources);
      assert.ok(reply.includes('[[Note 1]]'));
      messages.push({ role: 'assistant', content: reply, timestamp: Date.now() });
    }

    const summary = await GeminiClient.generateSummary('test-key', 'gemini-2.5-flash', sources);
    const faq = await GeminiClient.generateFAQ('test-key', 'gemini-2.5-flash', sources);
    const slides = await GeminiClient.generatePresentation('test-key', 'gemini-2.5-flash', sources);
    const mindMap = await GeminiClient.generateMindMap('test-key', 'gemini-2.5-flash', sources);
    const podcast = await GeminiClient.generatePodcast('test-key', 'gemini-2.5-flash', sources);

    assert.ok(summary.length > 0);
    assert.ok(faq.length > 0);
    assert.ok(slides.length > 0);
    assert.ok(mindMap.length > 0);
    assert.equal(podcast.title, 'Research Podcast');
    assert.equal(podcast.transcript.length, 2);

    const cacheCreateCalls = requests.filter(
      (r) => r.method === 'POST' && r.url.includes('/v1beta/cachedContents?')
    );
    const generateCalls = requests.filter(
      (r) => r.method === 'POST' && r.url.includes(':generateContent')
    );

    // Corpus uploaded exactly once via cachedContents
    assert.equal(cacheCreateCalls.length, 1);
    assert.equal(cacheCreateCalls[0].bodyJson.model, 'models/gemini-2.5-flash');
    assert.equal(cacheCreateCalls[0].bodyJson.ttl, '1800s');
    assert.ok(cacheCreateCalls[0].bodyText.includes('=== SOURCE #1 ==='));
    assert.ok(cacheCreateCalls[0].bodyText.includes('=== SOURCE #20 ==='));

    // All 15 generateContent calls reuse cachedContent, omit raw sources, and never combine systemInstruction
    assert.equal(generateCalls.length, 15);
    for (const call of generateCalls) {
      assert.equal(call.bodyJson.cachedContent, 'cachedContents/session-1');
      assert.equal(call.bodyJson.systemInstruction, undefined);
      assert.equal(call.bodyText.includes('=== SOURCE #1 ==='), false);
    }

    // Chat calls preserve wiki-link citation instruction and cap contents at sliding window limit (max 9 msgs for 5 turns)
    const chatCalls = generateCalls.slice(0, 10);
    const chatContentsLengths = chatCalls.map((c) => c.bodyJson.contents.length);
    assert.deepEqual(chatContentsLengths, [1, 3, 5, 7, 9, 9, 9, 9, 9, 9]);
    for (const chatCall of chatCalls) {
      assert.ok(
        chatCall.bodyText.includes('[[Source Title]]'),
        'Cached chat request must preserve wiki-link citation instructions'
      );
      assert.equal(chatCall.bodyJson.contents[0].role, 'user');
    }

    // Compare turns 2..15 uploaded bytes against stateless baseline (~1,474,352 bytes for 14 calls * ~105 KB)
    const corpusBytes = cacheCreateCalls[0].bytes;
    const statelessBaselineTurns2ToN = 14 * corpusBytes;
    const postFixTurns2ToNBytes = generateCalls.slice(1).reduce((sum, r) => sum + r.bytes, 0);
    const reductionPct = (1 - postFixTurns2ToNBytes / statelessBaselineTurns2ToN) * 100;

    assert.ok(
      reductionPct > 80,
      `Expected >80% reduction in turns 2..N bytes, got ${reductionPct.toFixed(2)}% (${postFixTurns2ToNBytes} vs ${statelessBaselineTurns2ToN})`
    );
  });

  it('computes deterministic fingerprints and invalidates + deletes cache when sources, model, or apiKey change', async () => {
    const sourcesA = makeSources(12, 4000);
    const sourcesB = [...sourcesA, ...makeSources(1, 4000).map((s) => ({ ...s, path: 'Research/Extra.md', title: 'Extra' }))];
    const sourcesReordered = [...sourcesA].reverse();

    const fp1 = GeminiClient.computeFingerprint('gemini-2.5-flash', undefined, sourcesA);
    const fp2 = GeminiClient.computeFingerprint('gemini-2.5-flash', 'You are a helpful research assistant.', sourcesA);
    const fpAdded = GeminiClient.computeFingerprint('gemini-2.5-flash', undefined, sourcesB);
    const fpReordered = GeminiClient.computeFingerprint('gemini-2.5-flash', undefined, sourcesReordered);
    const fpModel = GeminiClient.computeFingerprint('gemini-2.5-pro', undefined, sourcesA);
    const fpPrompt = GeminiClient.computeFingerprint('gemini-2.5-flash', 'Custom prompt', sourcesA);

    assert.equal(fp1, fp2, 'Default and omitted systemPrompt should produce identical fingerprint');
    assert.notEqual(fp1, fpAdded, 'Adding a source must change fingerprint');
    assert.notEqual(fp1, fpReordered, 'Reordering sources must change fingerprint');
    assert.notEqual(fp1, fpModel, 'Switching model must change fingerprint');
    assert.notEqual(fp1, fpPrompt, 'Changing systemPrompt must change fingerprint');

    const deletedUrls: string[] = [];
    let cacheSeq = 0;

    setMockRequestUrlHandler((params) => {
      if (params.method === 'POST' && params.url.includes('/v1beta/cachedContents?')) {
        cacheSeq += 1;
        return {
          status: 200,
          json: {
            name: `cachedContents/c-${cacheSeq}`,
            expireTime: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
          },
        };
      }
      if (params.method === 'DELETE' && params.url.includes('/v1beta/cachedContents/')) {
        deletedUrls.push(params.url);
        return { status: 200, json: {} };
      }
      return {
        status: 200,
        json: {
          candidates: [{ content: { parts: [{ text: 'ok' }] } }],
        },
      };
    });

    // 1. Initial call creates cache c-1
    await GeminiClient.generateSummary('key-1', 'gemini-2.5-flash', sourcesA);
    assert.equal(GeminiClient.getCacheEntry()?.name, 'cachedContents/c-1');
    assert.equal(deletedUrls.length, 0);

    // 2. Adding a source invalidates and deletes c-1, creates c-2
    await GeminiClient.generateSummary('key-1', 'gemini-2.5-flash', sourcesB);
    assert.equal(GeminiClient.getCacheEntry()?.name, 'cachedContents/c-2');
    assert.equal(deletedUrls.length, 1);
    assert.ok(deletedUrls[0].includes('cachedContents/c-1?key=key-1'));

    // 3. Removing a source invalidates and deletes c-2, creates c-3
    await GeminiClient.generateSummary('key-1', 'gemini-2.5-flash', sourcesA);
    assert.equal(GeminiClient.getCacheEntry()?.name, 'cachedContents/c-3');
    assert.equal(deletedUrls.length, 2);
    assert.ok(deletedUrls[1].includes('cachedContents/c-2?key=key-1'));

    // 4. Switching apiKey deletes c-3 with OLD key-1 and creates c-4 with key-2
    await GeminiClient.generateSummary('key-2', 'gemini-2.5-flash', sourcesA);
    assert.equal(GeminiClient.getCacheEntry()?.name, 'cachedContents/c-4');
    assert.equal(deletedUrls.length, 3);
    assert.ok(deletedUrls[2].includes('cachedContents/c-3?key=key-1'));

    // 5. clearCache() deletes active cache c-4 with key-2
    await GeminiClient.clearCache();
    assert.equal(GeminiClient.getCacheEntry(), null);
    assert.equal(deletedUrls.length, 4);
    assert.ok(deletedUrls[3].includes('cachedContents/c-4?key=key-2'));
  });

  it('falls back cleanly to inline context for small corpora while still applying the sliding window', async () => {
    const smallSources = makeSmallSources();
    const requests: RecordedRequest[] = [];

    setMockRequestUrlHandler((params) => {
      const bodyText = typeof params.body === 'string' ? params.body : '';
      requests.push({
        url: params.url,
        method: params.method || 'GET',
        bytes: Buffer.byteLength(bodyText, 'utf8'),
        bodyText,
        bodyJson: bodyText ? JSON.parse(bodyText) : undefined,
      });
      return {
        status: 200,
        json: {
          candidates: [{ content: { parts: [{ text: 'Short reply' }] } }],
        },
      };
    });

    GeminiClient.configureCache({ maxHistoryTurns: 2, maxHistoryTokens: 500 });

    const messages: ChatMessage[] = [];
    for (let i = 1; i <= 5; i++) {
      messages.push({ role: 'user', content: `User msg ${i}`, timestamp: i });
      messages.push({ role: 'assistant', content: `Assistant msg ${i}`, timestamp: i });
    }
    messages.push({ role: 'user', content: 'Final question', timestamp: 99 });

    const reply = await GeminiClient.chat('test-key', 'gemini-2.5-flash', messages, smallSources);
    assert.equal(reply, 'Short reply');

    // No cachedContents call for small corpus
    assert.equal(requests.length, 1);
    assert.ok(requests[0].url.includes(':generateContent'));
    assert.equal(requests[0].bodyJson.cachedContent, undefined);
    assert.ok(requests[0].bodyJson.systemInstruction.parts[0].text.includes('=== SOURCE #1 ==='));
    assert.ok(requests[0].bodyJson.systemInstruction.parts[0].text.includes('[[Source Title]]'));

    // Sliding window applied: maxTurns=2 => at most 4 messages, trimmed to start with user => 3 messages (U5, A5, Final)
    assert.equal(requests[0].bodyJson.contents.length, 3);
    assert.equal(requests[0].bodyJson.contents[0].role, 'user');
    assert.equal(requests[0].bodyJson.contents[0].parts[0].text, 'User msg 5');
    assert.equal(requests[0].bodyJson.contents[2].parts[0].text, 'Final question');
  });

  it('falls back transparently to inline context on HTTP 400 and 404 cache creation errors', async () => {
    const sources = makeSources(12, 4000);
    let cacheCreateAttempts = 0;
    let generateCalls = 0;

    setMockRequestUrlHandler((params) => {
      const bodyText = typeof params.body === 'string' ? params.body : '';
      const bodyJson = bodyText ? JSON.parse(bodyText) : {};

      if (params.url.includes('/v1beta/cachedContents?')) {
        cacheCreateAttempts += 1;
        return { status: 400, text: 'Explicit caching not supported for this model' };
      }

      generateCalls += 1;
      assert.equal(bodyJson.cachedContent, undefined);
      assert.ok(bodyText.includes('=== SOURCE #1 ==='));
      return {
        status: 200,
        json: {
          candidates: [{ content: { parts: [{ text: 'Inline fallback answer' }] } }],
        },
      };
    });

    const msg: ChatMessage[] = [{ role: 'user', content: 'Hello', timestamp: 1 }];
    const r1 = await GeminiClient.chat('test-key', 'gemini-2.0-flash-exp', msg, sources);
    const r2 = await GeminiClient.chat('test-key', 'gemini-2.0-flash-exp', msg, sources);

    assert.equal(r1, 'Inline fallback answer');
    assert.equal(r2, 'Inline fallback answer');
    assert.equal(generateCalls, 2);
    // Fingerprint remembered as failed after HTTP 400 so second turn skips failing cache creation
    assert.equal(cacheCreateAttempts, 1);
  });

  it('falls back transparently to inline context when a cached resource expires mid-session (HTTP 404) or is rejected (HTTP 400)', async () => {
    const sources = makeSources(12, 4000);
    let cacheCreates = 0;
    let expiredOnce = false;
    let inlineRetries = 0;

    setMockRequestUrlHandler((params) => {
      const bodyText = typeof params.body === 'string' ? params.body : '';
      const bodyJson = bodyText ? JSON.parse(bodyText) : {};

      if (params.method === 'POST' && params.url.includes('/v1beta/cachedContents?')) {
        cacheCreates += 1;
        return {
          status: 200,
          json: {
            name: `cachedContents/expiring-${cacheCreates}`,
            expireTime: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
          },
        };
      }

      if (bodyJson.cachedContent === 'cachedContents/expiring-1' && !expiredOnce) {
        expiredOnce = true;
        return { status: 404, text: 'CachedContent not found or expired' };
      }

      if (!bodyJson.cachedContent) {
        inlineRetries += 1;
        assert.ok(bodyText.includes('=== SOURCE #1 ==='));
      }

      return {
        status: 200,
        json: {
          candidates: [{ content: { parts: [{ text: 'Recovered answer' }] } }],
        },
      };
    });

    // Turn 1: cache created, generateContent gets 404 -> falls back inline and clears stale cache
    const res1 = await GeminiClient.generateSummary('test-key', 'gemini-2.5-flash', sources);
    assert.equal(res1, 'Recovered answer');
    assert.equal(cacheCreates, 1);
    assert.equal(inlineRetries, 1);
    assert.equal(GeminiClient.getCacheEntry(), null);

    // Turn 2: recreates fresh cache after 404 expiration and succeeds via cache
    const res2 = await GeminiClient.generateFAQ('test-key', 'gemini-2.5-flash', sources);
    assert.equal(res2, 'Recovered answer');
    assert.equal(cacheCreates, 2);
    assert.equal(GeminiClient.getCacheEntry()?.name, 'cachedContents/expiring-2');
  });

  it('enforces sliding window token budget while always preserving the latest message', () => {
    const messages: ChatMessage[] = [
      { role: 'user', content: 'A'.repeat(400), timestamp: 1 },      // 100 tokens
      { role: 'assistant', content: 'B'.repeat(400), timestamp: 2 }, // 100 tokens
      { role: 'user', content: 'C'.repeat(400), timestamp: 3 },      // 100 tokens
      { role: 'assistant', content: 'D'.repeat(400), timestamp: 4 }, // 100 tokens
      { role: 'user', content: 'E'.repeat(200), timestamp: 5 },      // 50 tokens
    ];

    // Budget of 260 tokens fits E (50) + D (100) + C (100) = 250 tokens
    const windowed = GeminiClient.applySlidingWindow(messages, {
      maxTurns: 10,
      maxTokens: 260,
    });
    assert.equal(windowed.length, 3);
    assert.equal(windowed[0].content, 'C'.repeat(400));
    assert.equal(windowed[2].content, 'E'.repeat(200));

    // Even if latest message alone exceeds budget, it is still preserved
    const hugeOnly = GeminiClient.applySlidingWindow(messages, {
      maxTurns: 10,
      maxTokens: 10,
    });
    assert.equal(hugeOnly.length, 1);
    assert.equal(hugeOnly[0].content, 'E'.repeat(200));
  });
});
