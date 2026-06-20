import { NextRequest, NextResponse } from 'next/server';
import jsPDF from 'jspdf';
import 'jspdf-autotable';
import { query } from '@/lib/db';
import { promptToFilters, type FilterParams, type LlmFilterResult } from '@/lib/llm';

export const dynamic = 'force-dynamic';

const VALID_SORT_COLUMNS = new Set([
  'ingested_at', 'status', 'constituency', 'raw_language',
  'primary_category', 'urgency', 'voter_sentiment', 'scope',
]);

function checkPassword(password: string): boolean {
  const today = new Date();
  const y = today.getFullYear();
  const m = String(today.getMonth() + 1).padStart(2, '0');
  const d = String(today.getDate()).padStart(2, '0');
  return password === `${y}${m}${d}`;
}

function buildWhereClauses(filters: FilterParams): { conditions: string[]; params: unknown[] } {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters.status_in && Array.isArray(filters.status_in) && filters.status_in.length > 0) {
    conditions.push(`status = ANY($${params.length + 1}::text[])`);
    params.push(filters.status_in);
  }

  if (filters.status_not_in && Array.isArray(filters.status_not_in) && filters.status_not_in.length > 0) {
    conditions.push(`NOT (status = ANY($${params.length + 1}::text[]))`);
    params.push(filters.status_not_in);
  }

  if (filters.constituency_like) {
    conditions.push(`constituency ILIKE $${params.length + 1}`);
    params.push(`%${filters.constituency_like}%`);
  }

  if (filters.raw_language_in && Array.isArray(filters.raw_language_in) && filters.raw_language_in.length > 0) {
    conditions.push(`raw_language = ANY($${params.length + 1}::text[])`);
    params.push(filters.raw_language_in);
  }

  if (filters.primary_category_in && Array.isArray(filters.primary_category_in) && filters.primary_category_in.length > 0) {
    conditions.push(`primary_category = ANY($${params.length + 1}::text[])`);
    params.push(filters.primary_category_in);
  }

  if (filters.urgency_in && Array.isArray(filters.urgency_in) && filters.urgency_in.length > 0) {
    conditions.push(`urgency = ANY($${params.length + 1}::text[])`);
    params.push(filters.urgency_in);
  }

  if (filters.voter_sentiment_in && Array.isArray(filters.voter_sentiment_in) && filters.voter_sentiment_in.length > 0) {
    conditions.push(`voter_sentiment = ANY($${params.length + 1}::text[])`);
    params.push(filters.voter_sentiment_in);
  }

  if (filters.scope_in && Array.isArray(filters.scope_in) && filters.scope_in.length > 0) {
    conditions.push(`scope = ANY($${params.length + 1}::text[])`);
    params.push(filters.scope_in);
  }

  if (filters.response_text_is_null === true) {
    conditions.push(`response_text IS NULL`);
  }

  if (filters.response_text_is_not_null === true) {
    conditions.push(`response_text IS NOT NULL`);
  }

  if (filters.ingested_at_after) {
    conditions.push(`ingested_at >= $${params.length + 1}::timestamptz`);
    params.push(filters.ingested_at_after);
  }

  if (filters.ingested_at_before) {
    conditions.push(`ingested_at <= $${params.length + 1}::timestamptz`);
    params.push(filters.ingested_at_before);
  }

  if (filters.text_search) {
    conditions.push(`raw_text ILIKE $${params.length + 1}`);
    params.push(`%${filters.text_search}%`);
  }

  return { conditions, params };
}

function generatePdf(rows: Record<string, unknown>[], prompt: string): ArrayBuffer {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

  doc.setFontSize(16);
  doc.setTextColor(0, 210, 253);
  doc.text('Project Synchro — Voter Data Report', 14, 20);

  doc.setFontSize(10);
  doc.setTextColor(180, 180, 180);
  const dateStr = new Date().toISOString().split('T')[0];
  doc.text(`Generated: ${dateStr}`, 14, 28);
  doc.text(`Filter: ${prompt}`, 14, 34);

  const head = [['Summary', 'Constituency', 'Response', 'Category', 'Language', 'Date']];
  const body = rows.map((r) => [
    String(r.cleaned_summary || ''),
    String(r.constituency || ''),
    String(r.response_text || ''),
    String(r.primary_category || ''),
    String(r.raw_language || ''),
    r.ingested_at ? new Date(r.ingested_at as string).toLocaleDateString('en-MY') : '',
  ]);

  if (body.length === 0) {
    doc.setFontSize(12);
    doc.setTextColor(200, 200, 200);
    doc.text('No results found for this query.', 14, 48);
  } else {
    (doc as any).autoTable({
      head,
      body,
      startY: 40,
      styles: { fontSize: 7, cellPadding: 2, textColor: [0, 0, 0] },
      headStyles: { fillColor: [0, 178, 253], textColor: [0, 0, 0], fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [230, 240, 255] },
      tableLineColor: [50, 50, 55],
      tableLineWidth: 0.1,
    });
  }

  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFontSize(8);
    doc.setTextColor(100, 100, 100);
    doc.text(`Page ${i} of ${totalPages}`, 190, 290, { align: 'right' });
  }

  return doc.output('arraybuffer');
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({})) as { password?: string; prompt?: string };
    const { password, prompt } = body;

    if (!password || !checkPassword(password)) {
      return NextResponse.json({ error: 'Invalid password' }, { status: 401 });
    }

    if (!prompt || !prompt.trim()) {
      return NextResponse.json({ error: 'Prompt is required' }, { status: 400 });
    }

    const baseUrl = process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1';
    const apiKey = process.env.OPENROUTER_API_KEY || '';
    const model = process.env.LLM_MODEL || 'openai/gpt-oss-120b';

    const filterResult: LlmFilterResult = await promptToFilters(baseUrl, apiKey, model, prompt.trim());

    if (filterResult.error) {
      return NextResponse.json({ error: filterResult.error }, { status: 400 });
    }

    const sortCol = filterResult.sort?.column && VALID_SORT_COLUMNS.has(filterResult.sort.column)
      ? filterResult.sort.column
      : 'ingested_at';
    const sortDir = filterResult.sort?.direction === 'asc' ? 'ASC' : 'DESC';
    const limit = Math.min(Math.max(filterResult.limit || 100, 1), 1000);

    const { conditions, params } = buildWhereClauses(filterResult.filters);

    const whereSQL = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const sql = `SELECT cleaned_summary, constituency, response_text, primary_category, raw_language, ingested_at FROM interactions ${whereSQL} ORDER BY ${sortCol} ${sortDir} LIMIT ${limit}`;

    const rows = await query(sql, params);

    const pdfData = generatePdf(rows, prompt);

    return new Response(pdfData, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="voter-report-${new Date().toISOString().split('T')[0]}.pdf"`,
      },
    });
  } catch (e) {
    console.error('Generate API error:', e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Internal server error' },
      { status: 500 },
    );
  }
}
