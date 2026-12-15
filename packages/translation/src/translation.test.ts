import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { corpusChrf, sentenceChrf } from './chrf';
import { extractJson, parseModelJson } from './json';
import { matchLanguage, normalizeLanguage, tryNormalizeLanguage } from './languages';
import { compareMarkup, DEFAULT_PROTECTION, encode, protect, restore, splitRuns, type ProtectConfig } from './protect';
import { runQaChecks } from './qa';
import { countWords, finishLine, prepareSegment, splitSentences } from './segments';
import { signWebhook, verifyWebhookSignature } from './webhooks';

const cfg = (over: Partial<ProtectConfig> = {}): ProtectConfig => ({ format: 'auto', options: DEFAULT_PROTECTION, ...over });

describe('languages', () => {
  it('canonicalizes codes and aliases', () => {
    expect(normalizeLanguage('EN').code).toBe('en');
    expect(normalizeLanguage('pt_br').code).toBe('pt-BR');
    expect(normalizeLanguage('iw').code).toBe('he');
    expect(normalizeLanguage('zh-hant').code).toBe('zh-Hant');
    expect(tryNormalizeLanguage('xx-not-a-lang!')).toBeNull();
  });

  it('lets a source drop its region but never maps Traditional Chinese to plain zh', () => {
    const ptBr = normalizeLanguage('pt-BR');
    expect(ptBr.sourceCandidates).toContain('pt');
    const zhHant = normalizeLanguage('zh-Hant');
    expect(zhHant.targetCandidates).not.toContain('zh');
    const zhHans = normalizeLanguage('zh-Hans');
    expect(matchLanguage(zhHans.targetCandidates, new Set(['zh']))).toBe('zh');
  });

  it('maps Norwegian variants and Filipino/Tagalog', () => {
    expect(matchLanguage(normalizeLanguage('nb').sourceCandidates, new Set(['no']))).toBe('no');
    expect(matchLanguage(normalizeLanguage('fil').sourceCandidates, new Set(['tl']))).toBe('tl');
  });
});

describe('protect / restore', () => {
  it('replaces paired tags with shared-slot sentinels and restores them', () => {
    const p = protect('Click <b>Save</b> to continue.', cfg());
    expect(encode(p)).toBe('Click <x1>Save</x1> to continue.');
    const r = restore('Klicken Sie auf <x1>Speichern</x1>, um fortzufahren.', p);
    expect(r.valid).toBe(true);
    expect(r.text).toBe('Klicken Sie auf <b>Speichern</b>, um fortzufahren.');
  });

  it('protects placeholders, ICU arguments, printf, URLs and emails', () => {
    const text = 'Hi {name}, you have %d messages. See https://example.com/a?b=1 or mail help@example.com.';
    const p = protect(text, cfg());
    const kinds = p.spans.map((s) => s.kind);
    expect(kinds).toEqual(expect.arrayContaining(['placeholder', 'format', 'url', 'email']));
    const enc = encode(p);
    expect(enc).not.toContain('{name}');
    expect(enc).not.toContain('https://');
    expect(enc).toContain('<x1/>');
  });

  it('keeps self-closing and void tags standalone', () => {
    const p = protect('Line one<br/>line two <img src="a.png">', cfg());
    expect(encode(p)).toBe('Line one<x1/>line two <x2/>');
  });

  it('rejects missing, duplicated, unknown and misnested sentinels', () => {
    const p = protect('<b>Bold</b> and <i>italic</i>', cfg());
    expect(encode(p)).toBe('<x1>Bold</x1> and <x2>italic</x2>');
    expect(restore('<x1>Fett</x1> und kursiv', p).issues.map((i) => i.code)).toContain('TAG_MISSING');
    expect(restore('<x1>Fett</x1> <x1>und</x1> <x2>kursiv</x2>', p).issues.map((i) => i.code)).toContain('TAG_DUPLICATED');
    expect(restore('<x1>Fett</x1> und <x2>kursiv</x2> <x9/>', p).issues.map((i) => i.code)).toContain('TAG_UNKNOWN');
    expect(restore('<x1>Fett <x2>und</x1> kursiv</x2>', p).valid).toBe(false);
    expect(restore('<x1>Fett</x1> und <x2>kursiv</x2', p).valid).toBe(false);
  });

  it('tolerates sentinel spacing variants engines produce', () => {
    const p = protect('Press <kbd>Enter</kbd>', cfg());
    const r = restore('Drücken Sie < x1 >Enter</ x1 >', p);
    expect(r.valid).toBe(true);
    expect(r.text).toBe('Drücken Sie <kbd>Enter</kbd>');
  });

  it('tidies spaces engines add inside tags', () => {
    const p = protect('Hello <b>world</b>!', cfg());
    const r = restore('Hallo <x1> Welt </x1>!', p);
    expect(r.text).toBe('Hallo <b>Welt</b>!');
  });

  it('split fallback translates only text runs and keeps every span', () => {
    const p = protect('Open <a href="/x">settings</a> now', cfg());
    const plan = splitRuns(p);
    expect(plan.runs).toEqual(['Open', 'settings', 'now']);
    expect(plan.assemble(['Öffnen', 'Einstellungen', 'jetzt'])).toBe('Öffnen <a href="/x">Einstellungen</a> jetzt');
    // A full stop the engine added to a fragment is dropped; one the source had is kept.
    const hello = splitRuns(protect('Hello {name}, welcome back.', cfg()));
    expect(hello.assemble(['Guten Tag.', ', willkommen zurück.'])).toBe('Guten Tag {name}, willkommen zurück.');
    const open = splitRuns(protect('Open the <b>settings page</b> now', cfg()));
    expect(open.assemble(['ouvrir le', 'Page de configuration.', 'maintenant'])).toBe('Ouvrir le <b>Page de configuration</b> maintenant');
  });

  it('rejects a tag pair the engine emptied', () => {
    const p = protect('Open the <b>settings page</b> and choose <i>Export</i>.', cfg());
    const moved = restore('Ouvrez la page de paramètres <x1></x1> et choisissez <x2>Exporter</x2>.', p);
    expect(moved.valid).toBe(false);
    expect(moved.issues.map((i) => i.code)).toEqual(['TAG_EMPTIED']);
    expect(restore('Ouvrez la <x1>page de paramètres</x1> et choisissez <x2>Exporter</x2>.', p).valid).toBe(true);
    // A pair that was empty in the source may stay empty.
    expect(restore('Texte <x1></x1> ici.', protect('Text <span></span> here.', cfg())).valid).toBe(true);
  });

  it('enforces glossary targets and do-not-translate terms through spans', () => {
    const p = protect('Open the Dashboard in XY Cloud', cfg({
      glossary: [
        { source: 'Dashboard', target: 'Übersicht', doNotTranslate: false, caseSensitive: false },
        { source: 'XY Cloud', target: 'XY Cloud', doNotTranslate: true, caseSensitive: true },
      ],
    }));
    expect(p.spans.map((s) => s.kind)).toEqual(['glossary', 'term']);
    const r = restore('Öffnen Sie <x1/> in <x2/>', p);
    expect(r.valid).toBe(true);
    expect(r.text).toBe('Öffnen Sie Übersicht in XY Cloud');
  });

  it('does not treat comparison operators or prose braces as tags', () => {
    const p = protect('If a < b and c > d then', cfg());
    expect(p.spans.filter((s) => s.kind.startsWith('tag'))).toHaveLength(0);
  });

  it('handles XLIFF inline elements', () => {
    const text = 'Total: <ph id="1">{0}</ph> items <g id="2">now</g>';
    const p = protect(text, cfg({ format: 'xliff' }));
    const enc = encode(p);
    expect(enc).not.toContain('<ph');
    expect(enc).toContain('<x');
    const restored = restore(enc, p);
    expect(restored.valid).toBe(true);
    expect(restored.text).toBe(text);
  });
});

describe('segments', () => {
  it('protects and restores line by line, keeping line breaks exact', () => {
    const seg = prepareSegment('1', 'Hello <b>world</b>\r\nSecond line', cfg(), true);
    expect(seg.lines).toHaveLength(2);
    expect(seg.breaks).toEqual(['\r\n']);
    const out = finishLine(seg.lines[0]!, 'Hallo <x1>Welt</x1>');
    expect(out.valid).toBe(true);
    expect(out.text).toBe('Hello <b>world</b>'.replace('Hello', 'Hallo').replace('world', 'Welt'));
  });

  it('splits lines into sentences for MT, keeping the whitespace between them', () => {
    const text = 'Dr. Smith arrived at noon. He was late again.  Click <b>Save now. Then close it.</b>';
    const { pieces, seps } = splitSentences(text, cfg(), 'en');
    expect(pieces).toEqual(['Dr. Smith arrived at noon.', 'He was late again.', 'Click <b>Save now.', 'Then close it.</b>']);
    expect(seps).toEqual([' ', '  ', ' ']);
    const seg = prepareSegment('1', `${text}\nSecond line here. And one more sentence.`, cfg(), true, 'en');
    expect(seg.lines.map((l) => l.input)).toEqual([
      'Dr. Smith arrived at noon.',
      'He was late again.',
      'Click <x1/>Save now.',
      'Then close it.<x1/>',
      'Second line here.',
      'And one more sentence.',
    ]);
    expect(seg.breaks).toEqual([' ', '  ', ' ', '\n', ' ']);
    const out = seg.lines.map((l) => finishLine(l, l.input.toUpperCase().replace(/<X1\/>/g, '<x1/>')));
    expect(out.every((o) => o.valid)).toBe(true);
    expect(out[2]!.text + seg.breaks[2] + out[3]!.text).toBe('CLICK <b>SAVE NOW. THEN CLOSE IT.</b>');
  });

  it('splits inside a long tag pair, and never inside an ICU message', () => {
    const long = '<p>The first sentence is here. The second sentence follows it. The third one ends it.</p>';
    const { pieces } = splitSentences(long, cfg(), 'en');
    expect(pieces).toHaveLength(3);
    const seg = prepareSegment('1', long, cfg(), true, 'en');
    expect(seg.lines[0]!.input).toBe('<x1/>The first sentence is here.');
    expect(seg.lines[2]!.input).toBe('The third one ends it.<x1/>');
    const icu = '{count, plural, one {You have one file. It is ready to use.} other {You have # files. They are ready.}}';
    expect(splitSentences(icu, cfg({ format: 'icu' }), 'en').pieces).toEqual([icu]);
    const cases = '{n, plural, one {One file is ready.} other {All # files are ready.}} You can close this window now.';
    expect(splitSentences(cases, cfg({ format: 'icu' }), 'en').pieces).toEqual([cases]);
  });

  it('counts words in scripts without spaces', () => {
    expect(countWords('Hello brave new world')).toBe(4);
    expect(countWords('我喜欢学习中文')).toBeGreaterThan(1);
  });
});

describe('compareMarkup', () => {
  it('flags tags and placeholders that changed in a finished translation', () => {
    const issues = compareMarkup('Hi {name}, <b>welcome</b>!', 'Hallo {nom}, <b>willkommen!', cfg());
    const codes = issues.map((i) => i.code);
    expect(codes).toContain('TAG_MISSING');
    expect(codes).toContain('TAG_UNKNOWN');
  });

  it('accepts reordered but intact markup', () => {
    expect(compareMarkup('<b>A</b> and {x}', '{x} und <b>A</b>', cfg())).toEqual([]);
  });

  it('flags changed line breaks', () => {
    expect(compareMarkup('a\nb', 'a b', cfg()).map((i) => i.code)).toContain('LINE_BREAKS_MISMATCH');
  });
});

describe('qa', () => {
  const base = { sourceLang: 'en', targetLang: 'de', glossary: [], protect: cfg() };

  it('reports number, glossary and empty problems', () => {
    const issues = runQaChecks({
      ...base,
      source: 'Order 25 units of Widget Pro',
      target: 'Bestellen Sie 52 Einheiten',
      glossary: [{ source: 'Widget Pro', target: 'Widget Pro', doNotTranslate: true, caseSensitive: true }],
    });
    const codes = issues.map((i) => i.code);
    expect(codes).toContain('NUMBER_MISSING');
    expect(codes).toContain('GLOSSARY_DNT_VIOLATED');
    expect(runQaChecks({ ...base, source: 'Hello', target: ' ' }).some((i) => i.code === 'EMPTY_TRANSLATION' && i.severity === 'error')).toBe(true);
  });

  it('treats differently formatted numbers as equal', () => {
    const issues = runQaChecks({ ...base, source: 'Pay 1,234.50 EUR', target: 'Zahlen Sie 1.234,50 EUR' });
    expect(issues.map((i) => i.code)).not.toContain('NUMBER_MISSING');
  });

  it('enforces a hard maximum length', () => {
    const issues = runQaChecks({ ...base, source: 'Save', target: 'Speichern', maxLength: 5 });
    expect(issues.find((i) => i.code === 'LENGTH_EXCEEDED')?.severity).toBe('error');
  });
});

describe('json', () => {
  it('extracts JSON from fenced or chatty model output', () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Sure! Here it is: {"a": {"b": "}"}} Hope that helps')).toEqual({ a: { b: '}' } });
    expect(parseModelJson('{"translations":[{"id":1,"translation":"x"}]}', z.object({ translations: z.array(z.object({ id: z.coerce.string(), translation: z.string() })) }))).toEqual({
      translations: [{ id: '1', translation: 'x' }],
    });
    expect(() => extractJson('no json here')).toThrow();
  });
});

describe('chrF', () => {
  it('is 100 for identical text and lower for different text', () => {
    expect(sentenceChrf('the cat sat on the mat', 'the cat sat on the mat')).toBeCloseTo(100, 5);
    const partial = sentenceChrf('the cat sat on a mat', 'the cat sat on the mat');
    expect(partial).toBeGreaterThan(50);
    expect(partial).toBeLessThan(100);
    expect(corpusChrf(['abc'], ['xyz'])).toBeLessThan(1);
  });

  it('matches sacreBLEU 2.6.0 (CHRF() defaults)', () => {
    const hyp = ['The cat sat on the mat.', 'Der Hund bellt laut im Garten', '我喜欢学习中文', 'Click Save now', 'completely different words here', ''];
    const ref = ['The cat is sitting on the mat.', 'Der Hund bellte laut im Garten.', '我很喜欢学中文', 'Click Save now', 'nothing in common at all', 'empty hypothesis'];
    // Values printed by sacrebleu.metrics.CHRF().corpus_score / sentence_score.
    expect(corpusChrf(hyp, ref)).toBeCloseTo(48.33273300238737, 9);
    const expected = [49.6485170311433, 81.60188089144707, 25.952380952380956, 100.0, 10.956301473972516, 0.0];
    hyp.forEach((h, i) => expect(sentenceChrf(h, ref[i]!)).toBeCloseTo(expected[i]!, 9));
  });
});

describe('webhook signatures', () => {
  it('verifies its own signatures and rejects tampering and stale timestamps', () => {
    const now = Date.now();
    const t = Math.floor(now / 1000);
    const sig = signWebhook('s3cret-s3cret-s3cret', '{"a":1}', t);
    expect(verifyWebhookSignature('s3cret-s3cret-s3cret', '{"a":1}', sig, 300, now)).toBe(true);
    expect(verifyWebhookSignature('s3cret-s3cret-s3cret', '{"a":2}', sig, 300, now)).toBe(false);
    expect(verifyWebhookSignature('other-secret-value!!', '{"a":1}', sig, 300, now)).toBe(false);
    expect(verifyWebhookSignature('s3cret-s3cret-s3cret', '{"a":1}', sig, 300, now + 3_600_000)).toBe(false);
  });
});

describe('imports', () => {
  it('parses CSV with a header, quotes and embedded newlines', async () => {
    const { parseImport } = await import('./import');
    const csv = 'source,target,dnt\n"Save, now",Speichern,\n"multi\nline","a ""quoted"" word",yes\n,missing,\n';
    const r = parseImport('csv', csv);
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]).toMatchObject({ source: 'Save, now', target: 'Speichern', doNotTranslate: false });
    expect(r.rows[1]).toMatchObject({ source: 'multi\nline', target: 'a "quoted" word', doNotTranslate: true });
    expect(r.errors).toHaveLength(1);
  });

  it('parses TMX and picks variants by language', async () => {
    const { parseImport, toTmx } = await import('./import');
    const tmx = `<?xml version="1.0"?><tmx version="1.4"><header srclang="en-US"/><body>
      <tu><tuv xml:lang="en-US"><seg>Hello &amp; welcome</seg></tuv><tuv xml:lang="de-DE"><seg>Hallo &amp; willkommen</seg></tuv><tuv xml:lang="fr-FR"><seg>Bonjour</seg></tuv></tu>
      <tu><tuv xml:lang="en-US"><seg>Click <bpt i="1">&lt;b&gt;</bpt>here<ept i="1">&lt;/b&gt;</ept></seg></tuv><tuv xml:lang="fr-FR"><seg>Cliquez <bpt i="1">&lt;b&gt;</bpt>ici<ept i="1">&lt;/b&gt;</ept></seg></tuv></tu>
    </body></tmx>`;
    const fr = parseImport('tmx', tmx, { sourceLang: 'en', targetLang: 'fr' });
    expect(fr.rows.map((r) => r.target)).toEqual(['Bonjour', 'Cliquez <b>ici</b>']);
    const de = parseImport('tmx', tmx, { targetLang: 'de' });
    expect(de.rows).toHaveLength(1);
    expect(de.rows[0]).toMatchObject({ source: 'Hello & welcome', target: 'Hallo & willkommen', sourceLang: 'en-US' });
    const round = parseImport('tmx', toTmx([{ sourceLang: 'en', targetLang: 'de', source: 'a < b', target: 'a < b' }], 'en'));
    expect(round.rows[0]).toMatchObject({ source: 'a < b', target: 'a < b' });
  });
});
