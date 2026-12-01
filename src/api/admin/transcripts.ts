import { z } from 'zod';
import type { AnalysisEnv } from '../../operations.ts';
import { authenticateAdmin } from './auth.ts';
import { startPendingTranscriptEvolutions } from '../../agents/company/earnings/start.ts';
import { listTranscripts, syncTranscript, transcriptDetail, upsertManualTranscript } from '../../agents/company/earnings/transcripts/library.ts';
import { json } from './http.ts';

const importSchema = z.object({
  ticker: z.string().trim().regex(/^[A-Z][A-Z0-9.-]{0,11}$/),
  periodEnd: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
  fiscalYear: z.number().int().min(2000).max(2100).optional(),
  fiscalQuarter: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
  title: z.string().trim().max(240).optional(),
  sourceUrl: z.string().trim().url().max(1000).optional(),
  content: z.string().min(1500).max(300_000),
  accession: z.string().trim().max(64).optional(),
  triggerEvolution: z.boolean().optional().default(true),
});

const syncSchema = z.object({
  ticker: z.string().trim().regex(/^[A-Z][A-Z0-9.-]{0,11}$/).optional(),
  periodEnd: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  force: z.boolean().optional().default(true),
  triggerEvolution: z.boolean().optional().default(true),
});

export async function handleTranscriptAdminRequest(request: Request, env: AnalysisEnv): Promise<Response> {
  if (!await authenticateAdmin(request, env.REPORT_ADMIN_PASSWORD)) return json({ error: '请登录财报管理后台。' }, 401);
  if (!env.DB) return json({ error: '数据服务暂时不可用。' }, 503);
  const url = new URL(request.url);
  if (request.method === 'GET') {
    if (url.pathname === '/admin/transcripts') return json(await listTranscripts(env, url));
    const id = decodeURIComponent(url.pathname.slice('/admin/transcripts/'.length));
    const detail = await transcriptDetail(env, id);
    return detail ? json(detail) : json({ error: '未找到该 Transcript。' }, 404);
  }
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  try {
    if (url.pathname === '/admin/transcripts') {
      const parsed = importSchema.parse(await request.json());
      const saved = await upsertManualTranscript(env, parsed);
      const evolution = parsed.triggerEvolution
        ? await startPendingTranscriptEvolutions(env, saved.ticker, { periodEnd: saved.periodEnd, requestedBy: 'manual', force: true })
        : null;
      return json({ status: 'ready', ...saved, evolution }, 200);
    }
    if (url.pathname === '/admin/transcripts/sync') {
      const parsed = syncSchema.parse(await request.json().catch(() => ({})));
      const sync = await syncTranscript(env, new Date(), fetch, null, {
        ...(parsed.ticker ? { ticker: parsed.ticker } : {}),
        ...(parsed.periodEnd ? { periodEnd: parsed.periodEnd } : {}),
        force: parsed.force,
      });
      const ticker = 'ticker' in sync && typeof sync.ticker === 'string' ? sync.ticker : parsed.ticker;
      const periodEnd = 'period' in sync && typeof sync.period === 'string' ? sync.period : parsed.periodEnd;
      const evolution = parsed.triggerEvolution && sync.status === 'ready' && ticker
        ? await startPendingTranscriptEvolutions(env, ticker, { ...(periodEnd ? { periodEnd } : {}), requestedBy: 'manual', force: true })
        : null;
      return json({ sync, evolution }, 200);
    }
    return json({ error: 'Not found' }, 404);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Transcript 请求无效' }, 400);
  }
}
