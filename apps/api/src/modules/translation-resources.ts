import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Glossary, GlossaryTerm, Prisma, TranslationMemoryEntry } from '@xy/database';
import {
  createGlossaryBody,
  createTmEntryBody,
  glossaryDto,
  glossaryTermBody,
  glossaryTermDto,
  importBody,
  importResult,
  tmEntryDto,
  tmImportBody,
  tmListQuery,
  tmSearchBody,
  updateGlossaryBody,
  updateGlossaryTermBody,
  type GlossaryDto,
  type GlossaryTermDto,
  type TmEntryDto,
} from '@xy/shared';
import { findTmMatches, normalizeLanguage, parseImport, tmHash, toCsv, toTmx, tryNormalizeLanguage } from '@xy/translation';
import { AppError, badRequest, notFound } from '../lib/errors';
import { decodeCursor, pageOf } from '../lib/pagination';
import { requireTenant } from '../plugins/auth';
import { audit } from '../services/audit';

/** Glossaries and translation memory, per organization (dashboard API, camelCase). */

const MAX_TERMS_PER_GLOSSARY = 20_000;

function code(raw: string, field: string): string {
  const n = tryNormalizeLanguage(raw);
  if (!n) throw new AppError('UNSUPPORTED_LANGUAGE', `${field}: "${raw}" is not a valid language code`);
  return n.code;
}

const toGlossaryDto = (g: Glossary & { _count: { terms: number } }): GlossaryDto => ({
  id: g.id,
  name: g.name,
  description: g.description,
  sourceLang: g.sourceLang,
  targetLang: g.targetLang,
  termCount: g._count.terms,
  createdAt: g.createdAt.toISOString(),
  updatedAt: g.updatedAt.toISOString(),
});

const toTermDto = (t: GlossaryTerm): GlossaryTermDto => ({
  id: t.id,
  sourceTerm: t.sourceTerm,
  targetTerm: t.targetTerm,
  caseSensitive: t.caseSensitive,
  doNotTranslate: t.doNotTranslate,
  notes: t.notes,
  updatedAt: t.updatedAt.toISOString(),
});

const toTmDto = (e: TranslationMemoryEntry, score: number | null = null): TmEntryDto => ({
  id: e.id,
  sourceLang: e.sourceLang,
  targetLang: e.targetLang,
  sourceText: e.sourceText,
  targetText: e.targetText,
  domain: e.domain,
  origin: e.origin,
  usageCount: e.usageCount,
  score,
  updatedAt: e.updatedAt.toISOString(),
});

export const translationResourceRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app.deps;
  const tags = ['translation-resources'];
  const idParams = z.object({ id: z.uuid() });
  const termParams = z.object({ id: z.uuid(), termId: z.uuid() });

  async function findGlossary(orgId: string, id: string) {
    const g = await db.glossary.findFirst({ where: { id, organizationId: orgId }, include: { _count: { select: { terms: true } } } });
    if (!g) throw notFound('Glossary');
    return g;
  }

  // ------------------------------------------------------------ glossaries

  app.get(
    '/translation/glossaries',
    { schema: { tags, summary: 'List glossaries', response: { 200: z.object({ data: z.array(glossaryDto) }) } } },
    async (request) => {
      const t = await requireTenant(request, 'translation:use', { allowApiKey: true });
      const rows = await db.glossary.findMany({
        where: { organizationId: t.organizationId },
        include: { _count: { select: { terms: true } } },
        orderBy: { name: 'asc' },
      });
      return { data: rows.map(toGlossaryDto) };
    },
  );

  app.post(
    '/translation/glossaries',
    { schema: { tags, summary: 'Create a glossary for a language pair', body: createGlossaryBody, response: { 201: glossaryDto } } },
    async (request, reply) => {
      const t = await requireTenant(request, 'translation:manage');
      const b = request.body;
      const g = await db.glossary.create({
        data: { organizationId: t.organizationId, name: b.name, description: b.description ?? null, sourceLang: code(b.sourceLang, 'sourceLang'), targetLang: code(b.targetLang, 'targetLang') },
        include: { _count: { select: { terms: true } } },
      });
      await audit(request, { organizationId: t.organizationId, action: 'glossary.created', targetType: 'glossary', targetId: g.id, metadata: { name: g.name } });
      return reply.status(201).send(toGlossaryDto(g));
    },
  );

  app.get(
    '/translation/glossaries/:id',
    { schema: { tags, summary: 'Get a glossary', params: idParams, response: { 200: glossaryDto } } },
    async (request) => {
      const t = await requireTenant(request, 'translation:use', { allowApiKey: true });
      return toGlossaryDto(await findGlossary(t.organizationId, request.params.id));
    },
  );

  app.patch(
    '/translation/glossaries/:id',
    { schema: { tags, summary: 'Update a glossary', params: idParams, body: updateGlossaryBody, response: { 200: glossaryDto } } },
    async (request) => {
      const t = await requireTenant(request, 'translation:manage');
      await findGlossary(t.organizationId, request.params.id);
      const b = request.body;
      const g = await db.glossary.update({
        where: { id: request.params.id },
        data: {
          name: b.name,
          description: b.description,
          sourceLang: b.sourceLang ? code(b.sourceLang, 'sourceLang') : undefined,
          targetLang: b.targetLang ? code(b.targetLang, 'targetLang') : undefined,
        },
        include: { _count: { select: { terms: true } } },
      });
      await audit(request, { organizationId: t.organizationId, action: 'glossary.updated', targetType: 'glossary', targetId: g.id });
      return toGlossaryDto(g);
    },
  );

  app.delete(
    '/translation/glossaries/:id',
    { schema: { tags, summary: 'Delete a glossary and its terms', params: idParams, response: { 204: z.null() } } },
    async (request, reply) => {
      const t = await requireTenant(request, 'translation:manage');
      const g = await findGlossary(t.organizationId, request.params.id);
      await db.glossary.delete({ where: { id: g.id } });
      await audit(request, { organizationId: t.organizationId, action: 'glossary.deleted', targetType: 'glossary', targetId: g.id, metadata: { name: g.name } });
      return reply.status(204).send(null);
    },
  );

  app.get(
    '/translation/glossaries/:id/terms',
    {
      schema: {
        tags,
        summary: 'List glossary terms',
        params: idParams,
        querystring: z.object({ q: z.string().max(300).optional(), cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }),
        response: { 200: z.object({ data: z.array(glossaryTermDto), nextCursor: z.string().nullable() }) },
      },
    },
    async (request) => {
      const t = await requireTenant(request, 'translation:use', { allowApiKey: true });
      const g = await findGlossary(t.organizationId, request.params.id);
      const q = request.query;
      const cursor = decodeCursor<{ s: string; id: string }>(q.cursor);
      const rows = await db.glossaryTerm.findMany({
        where: {
          glossaryId: g.id,
          ...(q.q ? { OR: [{ sourceTerm: { contains: q.q, mode: 'insensitive' } }, { targetTerm: { contains: q.q, mode: 'insensitive' } }] } : {}),
          ...(cursor ? { AND: [{ OR: [{ sourceTerm: { gt: cursor.s } }, { sourceTerm: cursor.s, id: { gt: cursor.id } }] }] } : {}),
        },
        orderBy: [{ sourceTerm: 'asc' }, { id: 'asc' }],
        take: q.limit + 1,
      });
      const page = pageOf(rows, q.limit, (last) => ({ s: last.sourceTerm, id: last.id }));
      return { data: page.data.map(toTermDto), nextCursor: page.nextCursor };
    },
  );

  app.post(
    '/translation/glossaries/:id/terms',
    { schema: { tags, summary: 'Add a term', params: idParams, body: glossaryTermBody, response: { 201: glossaryTermDto } } },
    async (request, reply) => {
      const t = await requireTenant(request, 'translation:manage');
      const g = await findGlossary(t.organizationId, request.params.id);
      if (g._count.terms >= MAX_TERMS_PER_GLOSSARY) throw new AppError('PAYLOAD_TOO_LARGE', `A glossary can have at most ${MAX_TERMS_PER_GLOSSARY} terms`);
      const b = request.body;
      if (!b.doNotTranslate && !b.targetTerm) throw badRequest('targetTerm is required unless doNotTranslate is set');
      const term = await db.glossaryTerm.create({
        data: {
          glossaryId: g.id,
          organizationId: t.organizationId,
          sourceTerm: b.sourceTerm,
          targetTerm: b.doNotTranslate ? b.sourceTerm : b.targetTerm,
          caseSensitive: b.caseSensitive,
          doNotTranslate: b.doNotTranslate,
          notes: b.notes ?? null,
        },
      });
      await db.glossary.update({ where: { id: g.id }, data: { updatedAt: new Date() } });
      return reply.status(201).send(toTermDto(term));
    },
  );

  app.patch(
    '/translation/glossaries/:id/terms/:termId',
    { schema: { tags, summary: 'Update a term', params: termParams, body: updateGlossaryTermBody, response: { 200: glossaryTermDto } } },
    async (request) => {
      const t = await requireTenant(request, 'translation:manage');
      const g = await findGlossary(t.organizationId, request.params.id);
      const term = await db.glossaryTerm.findFirst({ where: { id: request.params.termId, glossaryId: g.id } });
      if (!term) throw notFound('Term');
      const b = request.body;
      const dnt = b.doNotTranslate ?? term.doNotTranslate;
      const source = b.sourceTerm ?? term.sourceTerm;
      const target = dnt ? source : (b.targetTerm ?? term.targetTerm);
      if (!target) throw badRequest('targetTerm is required unless doNotTranslate is set');
      const updated = await db.glossaryTerm.update({
        where: { id: term.id },
        data: { sourceTerm: source, targetTerm: target, caseSensitive: b.caseSensitive, doNotTranslate: dnt, notes: b.notes },
      });
      return toTermDto(updated);
    },
  );

  app.delete(
    '/translation/glossaries/:id/terms/:termId',
    { schema: { tags, summary: 'Delete a term', params: termParams, response: { 204: z.null() } } },
    async (request, reply) => {
      const t = await requireTenant(request, 'translation:manage');
      const g = await findGlossary(t.organizationId, request.params.id);
      const res = await db.glossaryTerm.deleteMany({ where: { id: request.params.termId, glossaryId: g.id } });
      if (res.count === 0) throw notFound('Term');
      return reply.status(204).send(null);
    },
  );

  app.post(
    '/translation/glossaries/:id/import',
    {
      bodyLimit: 12 * 1024 * 1024,
      schema: { tags, summary: 'Import terms (CSV/TSV with optional header, JSON or TMX)', params: idParams, body: importBody, response: { 200: importResult } },
    },
    async (request) => {
      const t = await requireTenant(request, 'translation:manage');
      const g = await findGlossary(t.organizationId, request.params.id);
      const b = request.body;
      const parsed = parseImport(b.format, b.content, { sourceLang: g.sourceLang, targetLang: g.targetLang });
      const errors = [...parsed.errors];
      const rows = new Map<string, (typeof parsed.rows)[number]>();
      for (const r of parsed.rows) {
        if (r.source.length > 300 || r.target.length > 300) {
          errors.push(`"${r.source.slice(0, 40)}…": terms are limited to 300 characters`);
          continue;
        }
        if (!r.doNotTranslate && !r.target) {
          errors.push(`"${r.source.slice(0, 60)}": missing target term`);
          continue;
        }
        rows.set(r.source, r);
      }
      const existingCount = b.replace ? 0 : g._count.terms;
      if (existingCount + rows.size > MAX_TERMS_PER_GLOSSARY) throw new AppError('PAYLOAD_TOO_LARGE', `A glossary can have at most ${MAX_TERMS_PER_GLOSSARY} terms`);
      let imported = 0;
      let updated = 0;
      await db.$transaction(
        async (tx) => {
          if (b.replace) await tx.glossaryTerm.deleteMany({ where: { glossaryId: g.id } });
          const existing = new Set(
            b.replace ? [] : (await tx.glossaryTerm.findMany({ where: { glossaryId: g.id, sourceTerm: { in: [...rows.keys()] } }, select: { sourceTerm: true } })).map((x) => x.sourceTerm),
          );
          for (const r of rows.values()) {
            const data = {
              targetTerm: r.doNotTranslate ? r.source : r.target,
              doNotTranslate: !!r.doNotTranslate,
              caseSensitive: !!r.caseSensitive,
              notes: r.notes?.slice(0, 500) ?? null,
            };
            if (existing.has(r.source)) {
              await tx.glossaryTerm.update({ where: { glossaryId_sourceTerm: { glossaryId: g.id, sourceTerm: r.source } }, data });
              updated++;
            } else {
              await tx.glossaryTerm.create({ data: { glossaryId: g.id, organizationId: t.organizationId, sourceTerm: r.source, ...data } });
              imported++;
            }
          }
          await tx.glossary.update({ where: { id: g.id }, data: { updatedAt: new Date() } });
        },
        { timeout: 120_000 },
      );
      await audit(request, { organizationId: t.organizationId, action: 'glossary.imported', targetType: 'glossary', targetId: g.id, metadata: { imported, updated, format: b.format } });
      return { imported, updated, skipped: parsed.rows.length - rows.size + parsed.errors.length, errors: errors.slice(0, 100) };
    },
  );

  app.get(
    '/translation/glossaries/:id/export',
    { schema: { tags, summary: 'Export terms as CSV', params: idParams } },
    async (request, reply) => {
      const t = await requireTenant(request, 'translation:use');
      const g = await findGlossary(t.organizationId, request.params.id);
      const terms = await db.glossaryTerm.findMany({ where: { glossaryId: g.id }, orderBy: { sourceTerm: 'asc' } });
      const csv = toCsv(
        ['source', 'target', 'do_not_translate', 'case_sensitive', 'notes'],
        terms.map((x) => [x.sourceTerm, x.targetTerm, x.doNotTranslate ? 'true' : 'false', x.caseSensitive ? 'true' : 'false', x.notes ?? '']),
      );
      const name = g.name.replace(/[^\w.-]+/g, '_').slice(0, 60) || 'glossary';
      return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${name}.csv"`).send(csv);
    },
  );

  // ------------------------------------------------------------ translation memory

  app.get(
    '/translation/memory',
    { schema: { tags, summary: 'List translation memory entries', querystring: tmListQuery, response: { 200: z.object({ data: z.array(tmEntryDto), nextCursor: z.string().nullable() }) } } },
    async (request) => {
      const t = await requireTenant(request, 'translation:use');
      const q = request.query;
      const cursor = decodeCursor<{ u: string; id: string }>(q.cursor);
      const where: Prisma.TranslationMemoryEntryWhereInput = {
        organizationId: t.organizationId,
        ...(q.sourceLang ? { sourceLang: code(q.sourceLang, 'sourceLang') } : {}),
        ...(q.targetLang ? { targetLang: code(q.targetLang, 'targetLang') } : {}),
        ...(q.q ? { OR: [{ sourceText: { contains: q.q, mode: 'insensitive' } }, { targetText: { contains: q.q, mode: 'insensitive' } }] } : {}),
        ...(cursor ? { AND: [{ OR: [{ updatedAt: { lt: new Date(cursor.u) } }, { updatedAt: new Date(cursor.u), id: { lt: cursor.id } }] }] } : {}),
      };
      const rows = await db.translationMemoryEntry.findMany({ where, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: q.limit + 1 });
      const page = pageOf(rows, q.limit, (last) => ({ u: last.updatedAt.toISOString(), id: last.id }));
      return { data: page.data.map((e) => toTmDto(e)), nextCursor: page.nextCursor };
    },
  );

  app.post(
    '/translation/memory',
    { schema: { tags, summary: 'Add or update a translation memory entry', body: createTmEntryBody, response: { 201: tmEntryDto } } },
    async (request, reply) => {
      const t = await requireTenant(request, 'translation:manage');
      const b = request.body;
      const sourceLang = code(b.sourceLang, 'sourceLang');
      const targetLang = code(b.targetLang, 'targetLang');
      const sourceHash = tmHash(b.sourceText);
      const e = await db.translationMemoryEntry.upsert({
        where: { organizationId_sourceLang_targetLang_sourceHash: { organizationId: t.organizationId, sourceLang, targetLang, sourceHash } },
        create: { organizationId: t.organizationId, sourceLang, targetLang, sourceText: b.sourceText, targetText: b.targetText, sourceHash, origin: 'MANUAL', domain: b.domain ?? null },
        update: { targetText: b.targetText, domain: b.domain ?? undefined, origin: 'MANUAL' },
      });
      return reply.status(201).send(toTmDto(e));
    },
  );

  app.patch(
    '/translation/memory/:id',
    {
      schema: {
        tags,
        summary: 'Edit a translation memory entry',
        params: idParams,
        body: z.object({ targetText: z.string().min(1).max(10_000).optional(), domain: z.string().max(100).nullable().optional() }),
        response: { 200: tmEntryDto },
      },
    },
    async (request) => {
      const t = await requireTenant(request, 'translation:manage');
      const e = await db.translationMemoryEntry.findFirst({ where: { id: request.params.id, organizationId: t.organizationId } });
      if (!e) throw notFound('Entry');
      return toTmDto(await db.translationMemoryEntry.update({ where: { id: e.id }, data: { targetText: request.body.targetText, domain: request.body.domain } }));
    },
  );

  app.delete(
    '/translation/memory/:id',
    { schema: { tags, summary: 'Delete a translation memory entry', params: idParams, response: { 204: z.null() } } },
    async (request, reply) => {
      const t = await requireTenant(request, 'translation:manage');
      const res = await db.translationMemoryEntry.deleteMany({ where: { id: request.params.id, organizationId: t.organizationId } });
      if (res.count === 0) throw notFound('Entry');
      return reply.status(204).send(null);
    },
  );

  app.post(
    '/translation/memory/search',
    { schema: { tags, summary: 'Fuzzy search (trigram similarity) for a source text', body: tmSearchBody, response: { 200: z.object({ data: z.array(tmEntryDto) }) } } },
    async (request) => {
      const t = await requireTenant(request, 'translation:use', { allowApiKey: true });
      const b = request.body;
      const source = normalizeLanguage(b.sourceLang);
      const target = normalizeLanguage(b.targetLang);
      const matches = await findTmMatches(db, t.organizationId, source.sourceCandidates, target.targetCandidates, b.text, b.minScore, b.limit);
      const rows = await db.translationMemoryEntry.findMany({ where: { id: { in: matches.map((m) => m.id) } } });
      const byId = new Map(rows.map((r) => [r.id, r]));
      return { data: matches.flatMap((m) => (byId.has(m.id) ? [toTmDto(byId.get(m.id)!, m.score)] : [])) };
    },
  );

  app.post(
    '/translation/memory/import',
    { bodyLimit: 12 * 1024 * 1024, schema: { tags, summary: 'Import translation memory (TMX, CSV, TSV or JSON)', body: tmImportBody, response: { 200: importResult } } },
    async (request) => {
      const t = await requireTenant(request, 'translation:manage');
      const b = request.body;
      const defaultSource = b.sourceLang ? code(b.sourceLang, 'sourceLang') : undefined;
      const defaultTarget = b.targetLang ? code(b.targetLang, 'targetLang') : undefined;
      const parsed = parseImport(b.format, b.content, { sourceLang: defaultSource, targetLang: defaultTarget });
      const errors = [...parsed.errors];
      let imported = 0;
      let updated = 0;
      let skipped = parsed.errors.length;
      const seen = new Set<string>();
      for (const [i, r] of parsed.rows.entries()) {
        const sourceLang = tryNormalizeLanguage(r.sourceLang ?? defaultSource ?? '')?.code;
        const targetLang = tryNormalizeLanguage(r.targetLang ?? defaultTarget ?? '')?.code;
        if (!sourceLang || !targetLang) {
          skipped++;
          if (errors.length < 100) errors.push(`Entry ${i + 1}: unknown language (send sourceLang and targetLang)`);
          continue;
        }
        if (!r.target || r.source.length > 10_000 || r.target.length > 10_000) {
          skipped++;
          continue;
        }
        const sourceHash = tmHash(r.source);
        const key = `${sourceLang}|${targetLang}|${sourceHash}`;
        if (seen.has(key)) {
          skipped++;
          continue;
        }
        seen.add(key);
        const where = { organizationId_sourceLang_targetLang_sourceHash: { organizationId: t.organizationId, sourceLang, targetLang, sourceHash } };
        const exists = await db.translationMemoryEntry.findUnique({ where, select: { id: true } });
        await db.translationMemoryEntry.upsert({
          where,
          create: { organizationId: t.organizationId, sourceLang, targetLang, sourceText: r.source, targetText: r.target, sourceHash, origin: 'IMPORT', domain: b.domain ?? null },
          update: { targetText: r.target, ...(b.domain ? { domain: b.domain } : {}) },
        });
        if (exists) updated++;
        else imported++;
      }
      await audit(request, { organizationId: t.organizationId, action: 'translation_memory.imported', metadata: { imported, updated, skipped, format: b.format } });
      return { imported, updated, skipped, errors: errors.slice(0, 100) };
    },
  );

  app.get(
    '/translation/memory/export',
    {
      schema: {
        tags,
        summary: 'Export translation memory as TMX',
        querystring: z.object({ sourceLang: z.string().max(35), targetLang: z.string().max(35) }),
      },
    },
    async (request, reply) => {
      const t = await requireTenant(request, 'translation:use');
      const sourceLang = code(request.query.sourceLang, 'sourceLang');
      const targetLang = code(request.query.targetLang, 'targetLang');
      const rows = await db.translationMemoryEntry.findMany({
        where: { organizationId: t.organizationId, sourceLang, targetLang },
        orderBy: { createdAt: 'asc' },
        take: 200_000,
      });
      const tmx = toTmx(rows.map((r) => ({ sourceLang: r.sourceLang, targetLang: r.targetLang, source: r.sourceText, target: r.targetText })), sourceLang);
      return reply
        .header('content-type', 'application/x-tmx+xml; charset=utf-8')
        .header('content-disposition', `attachment; filename="tm-${sourceLang}-${targetLang}.tmx"`)
        .send(tmx);
    },
  );
};
