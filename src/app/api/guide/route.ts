/**
 * Optional AI guide (Claude).
 *   GET  /api/guide → GuideStatus { available, model }   (available = GUIDE_ENABLED=1 AND ANTHROPIC_API_KEY is set;
 *                                                         the key is never exposed)
 *
 * SWITCHED OFF BY DEFAULT. The guide only runs when the owner sets GUIDE_ENABLED=1 as well as the key, so adding a key
 * alone (or a leftover key in an environment) never turns on a paid feature. While off, the app hides the button and
 * POST answers 503.
 *   POST /api/guide  body: GuideRequest (≤ 30 KB, application/json, same site) → text/plain stream of the briefing
 *
 * Errors before streaming → JSON (400 / 403 / 413 / 415 / 429 / 503). Once streaming, API errors, refusals
 * and the deadline are reported as a short apology line at the end of the text stream.
 *
 * Every accepted POST spends the owner's Anthropic credit, so it is guarded by a same-site check, a
 * per-IP limit and a daily cap. Those counters live in memory: on serverless each instance keeps its
 * own, so they slow abuse down rather than enforce a hard quota. A spend limit on the Anthropic
 * workspace (or a Vercel firewall rate-limit rule) is the real backstop.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { NextRequest } from 'next/server';
import type { GuideStatus } from '@/lib/types';
import {
  GUIDE_APOLOGY,
  GUIDE_MAX_BODY_BYTES,
  GUIDE_MAX_TOKENS,
  GUIDE_MODEL,
  GUIDE_RATE_LIMIT,
  GUIDE_SYSTEM_PROMPT,
  buildGuideUserMessage,
  createVerdictGuard,
  guideDailyCap,
  sanitizeGuideRequest,
} from '@/lib/server/guide';
import {
  DailyCap,
  NO_STORE,
  RateLimiter,
  clientIp,
  isJsonContentType,
  isSameSiteRequest,
  jsonError,
  jsonResponse,
  readBodyCapped,
} from '@/lib/server/http';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
// Time budget: the platform kills the function at maxDuration. We stop ourselves 10 s earlier so the
// user always gets the apology (or the "cut short" marker) instead of a dead connection. Each SDK
// attempt may wait up to 45 s for the response to start; with one retry that still fits in the
// deadline. A normal briefing streams within 10–40 s.
export const maxDuration = 120;
const DEADLINE_MS = (maxDuration - 10) * 1000;

const guideEnabled = () => process.env.GUIDE_ENABLED?.trim() === '1';
// '' while the guide is switched off, so every check below treats it exactly like a missing key.
const apiKey = () => (guideEnabled() ? process.env.ANTHROPIC_API_KEY?.trim() || '' : '');

// Created lazily so a missing key never crashes the module at import time.
let client: Anthropic | null = null;
function getClient(key: string): Anthropic {
  if (!client) client = new Anthropic({ apiKey: key, maxRetries: 1, timeout: 45_000 });
  return client;
}

const ipLimiter = new RateLimiter({ ...GUIDE_RATE_LIMIT, maxKeys: 5000 });
const dailyCap = new DailyCap();

function tooMany(message: string, retryAfterSec: number): Response {
  const res = jsonError(429, message, { retryAfter: retryAfterSec });
  res.headers.set('Retry-After', String(retryAfterSec));
  return res;
}

export async function GET() {
  const status: GuideStatus = { available: !!apiKey(), model: GUIDE_MODEL };
  return jsonResponse(status, NO_STORE);
}

export async function POST(request: NextRequest) {
  const key = apiKey();
  if (!key) return jsonError(503, guideEnabled() ? 'AI guide is not configured (ANTHROPIC_API_KEY missing)' : 'The AI guide is switched off');

  // JSON only: a cross-site page can then not send it without a CORS preflight, which we never grant.
  if (!isJsonContentType(request.headers)) return jsonError(415, 'Body must be application/json');
  if (!isSameSiteRequest(request.headers)) return jsonError(403, 'The AI guide can only be used from the app');

  const perIp = ipLimiter.take(clientIp(request.headers));
  if (!perIp.ok) {
    const min = Math.ceil(perIp.retryAfterSec / 60);
    return tooMany(`You have asked the AI guide a lot in a short time. Try again in ${min} min.`, perIp.retryAfterSec);
  }

  const tooLarge = () => jsonError(413, `Request body too large (max ${GUIDE_MAX_BODY_BYTES} bytes)`);
  const declared = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > GUIDE_MAX_BODY_BYTES) return tooLarge();
  const read = await readBodyCapped(request, GUIDE_MAX_BODY_BYTES);
  if (!read.ok) return read.status === 413 ? tooLarge() : jsonError(400, 'Could not read request body');

  let raw: unknown;
  try {
    raw = JSON.parse(read.text);
  } catch {
    return jsonError(400, 'Body must be JSON (GuideRequest)');
  }
  const req = sanitizeGuideRequest(raw);
  if (!req) return jsonError(400, 'Body must contain tour.name and risk');

  // Counted last, so only requests that really reach Claude use up the day's budget.
  const daily = dailyCap.take(guideDailyCap());
  if (!daily.ok) {
    console.warn('[api/guide] daily cap reached');
    return tooMany('The AI guide has answered all it can for today. Try again tomorrow.', daily.retryAfterSec);
  }

  const userMessage = buildGuideUserMessage(req);
  const guard = createVerdictGuard(req);
  const anthropic = getClient(key);
  const encoder = new TextEncoder();
  let sdkStream: ReturnType<typeof anthropic.beta.messages.stream> | null = null;
  let deadline: ReturnType<typeof setTimeout> | undefined;

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      let wrote = false;
      let closed = false;
      let timedOut = false;
      const write = (s: string) => {
        if (closed || !s) return;
        try {
          controller.enqueue(encoder.encode(s));
          wrote = true;
        } catch {
          closed = true; // client went away
        }
      };
      const apologise = (line: string) => write((wrote ? '\n\n' : '') + line + '\n');

      deadline = setTimeout(() => {
        timedOut = true;
        sdkStream?.abort();
      }, DEADLINE_MS);

      try {
        sdkStream = anthropic.beta.messages.stream({
          model: GUIDE_MODEL,
          max_tokens: GUIDE_MAX_TOKENS,
          // Server-side refusal fallback: on a policy decline the API re-runs the request on
          // Anthropic's recommended fallback model inside the same stream.
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          // Thinking stays adaptive (model default); medium effort keeps latency reasonable.
          output_config: { effort: 'medium' },
          system: GUIDE_SYSTEM_PROMPT,
          messages: [{ role: 'user', content: userMessage }],
        });

        for await (const event of sdkStream) {
          if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            write(guard.push(event.delta.text));
          } else if (event.type === 'content_block_start' && event.content_block.type === 'fallback') {
            // The fallback model writes its own briefing from the start: check its verdict line too.
            write(guard.restart());
            if (wrote) write('\n\n');
          }
        }
        write(guard.flush());
        const final = await sdkStream.finalMessage();
        if (final.stop_reason === 'refusal') apologise(GUIDE_APOLOGY.refusal);
        else if (final.stop_reason === 'max_tokens') write(`\n${GUIDE_APOLOGY.truncated}\n`);
        else if (!wrote) apologise(GUIDE_APOLOGY.generic);
      } catch (err) {
        write(guard.flush());
        if (timedOut) {
          console.error('[api/guide] deadline reached after', DEADLINE_MS, 'ms');
          if (wrote) write(`\n${GUIDE_APOLOGY.truncated}\n`);
          else apologise(GUIDE_APOLOGY.timeout);
        } else if (err instanceof Anthropic.APIUserAbortError) {
          // client disconnected — nothing to report
        } else {
          logError(err);
          apologise(apologyFor(err));
        }
      } finally {
        clearTimeout(deadline);
        if (guard.overridden) {
          console.warn('[api/guide] verdict raised to the engine floor', { floor: guard.floor, model: guard.overridden });
        }
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        }
      }
    },
    cancel() {
      clearTimeout(deadline);
      sdkStream?.abort();
    },
  });

  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': NO_STORE,
      'X-Content-Type-Options': 'nosniff',
      'X-Accel-Buffering': 'no',
    },
  });
}

function apologyFor(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return GUIDE_APOLOGY.config;
  if (err instanceof Anthropic.NotFoundError || err instanceof Anthropic.BadRequestError) return GUIDE_APOLOGY.generic;
  if (err instanceof Anthropic.RateLimitError) return GUIDE_APOLOGY.busy;
  if (err instanceof Anthropic.APIConnectionError) return GUIDE_APOLOGY.network; // includes timeouts
  if (err instanceof Anthropic.APIError && (err.status === 529 || err.status === 503)) return GUIDE_APOLOGY.busy;
  return GUIDE_APOLOGY.generic;
}

function logError(err: unknown) {
  if (err instanceof Anthropic.APIError) {
    console.error('[api/guide] Anthropic API error', err.status, err.name, err.message);
  } else {
    console.error('[api/guide]', (err as Error)?.message ?? err);
  }
}
