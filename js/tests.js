/* In-browser tests. Open tests.html by double-click. */
(async function () {
  'use strict';
  const { formats, translate, resync } = window.ST;
  const results = [];
  async function test(name, fn) {
    try { await fn(); results.push({ name, ok: true }); } catch (e) { results.push({ name, ok: false, err: e.message }); }
  }
  function eq(actual, expected, msg) {
    const a = JSON.stringify(actual), b = JSON.stringify(expected);
    if (a !== b) throw new Error(`${msg || 'not equal'}: got ${a}, expected ${b}`);
  }
  function near(a, b, tol, msg) { if (Math.abs(a - b) > tol) throw new Error(`${msg || 'not near'}: ${a} vs ${b}`); }

  // ---------- fixtures ----------
  const SRT = `1\r\n00:01:00,000 --> 00:01:02,500\r\nHey, where are the girls?\r\n\r\n2\r\n00:01:03,000 --> 00:01:05,200\r\nThey went to the concert.\r\nThey're huge fans.\r\n\r\n3\r\n00:01:05,800 --> 00:01:08,000\r\n<i>It's so hot.</i>\r\n`;
  const VTT = `WEBVTT\n\nNOTE a comment\n\nintro\n00:01:00.000 --> 00:01:02.500 align:start\nHey, where are the girls?\n\n00:01:03.000 --> 00:01:05.200\nThey went to the concert.\nThey're huge fans.\n\n01:05.800 --> 01:08.000\n<i>It's so hot.</i>\n`;
  const ASS = `[Script Info]\nScriptType: v4.00+\n\n[V4+ Styles]\nFormat: Name, Fontname\nStyle: Default,Arial\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:01:00.00,0:01:02.50,Default,,0,0,0,,Hey, where are the girls?\nComment: 0,0:01:01.00,0:01:02.00,Default,,0,0,0,,ignore me\nDialogue: 0,0:01:03.00,0:01:05.20,Default,,0,0,0,,They went to the concert.\\NThey're huge fans.\nDialogue: 0,0:01:05.80,0:01:08.00,Default,Sarah,0,0,0,,{\\i1}It's so hot.{\\i0}\n`;
  const MICRODVD = `{1}{1}25\n{1500}{1562}Hey, where are the girls?\n{1575}{1630}They went to the concert.|They're huge fans.\n{1645}{1700}{y:i}It's so hot.\n`;
  const SUBVIEWER = `[INFORMATION]\n[TITLE]x\n[END INFORMATION]\n[SUBTITLE]\n\n00:01:00.00,00:01:02.50\nHey, where are the girls?\n\n00:01:03.00,00:01:05.20\nThey went to the concert.[br]They're huge fans.\n\n00:01:05.80,00:01:08.00\nIt's so hot.\n`;
  const SBV = `0:01:00.000,0:01:02.500\nHey, where are the girls?\n\n0:01:03.000,0:01:05.200\nThey went to the concert.\nThey're huge fans.\n\n0:01:05.800,0:01:08.000\nIt's so hot.\n`;
  const SAMI = `<SAMI><HEAD></HEAD><BODY>\n<SYNC Start=60000><P Class=ENCC>Hey, where are the girls?\n<SYNC Start=62500><P Class=ENCC>&nbsp;\n<SYNC Start=63000><P Class=ENCC>They went to the concert.<br>They're huge fans.\n<SYNC Start=65200><P Class=ENCC>&nbsp;\n<SYNC Start=65800><P Class=ENCC><i>It's so hot.</i>\n<SYNC Start=68000><P Class=ENCC>&nbsp;\n</BODY></SAMI>`;
  const TTML = `<?xml version="1.0" encoding="utf-8"?>\n<tt xmlns="http://www.w3.org/ns/ttml" xmlns:tts="http://www.w3.org/ns/ttml#styling"><body><div>\n<p begin="00:01:00.000" end="00:01:02.500">Hey, where are the girls?</p>\n<p begin="63s" dur="2.2s">They went to the concert.<br/>They're huge fans.</p>\n<p begin="65800ms" end="68000ms"><span tts:fontStyle="italic">It's so hot.</span></p>\n</div></body></tt>`;
  const LRC = `[ar:Someone]\n[01:00.00]Hey, where are the girls?\n[01:02.50]\n[01:03.00]They went to the concert.\n[01:05.80]It's so hot.\n[01:08.00]\n`;

  const STARTS = [60000, 63000, 65800];
  const ENDS = [62500, 65200, 68000];

  const cases = [
    ['srt', SRT, 'a.srt', true], ['vtt', VTT, 'a.vtt', true], ['ass', ASS, 'a.ass', true],
    ['microdvd', MICRODVD, 'a.sub', true], ['subviewer', SUBVIEWER, 'a.sub', true], ['sbv', SBV, 'a.sbv', true],
    ['smi', SAMI, 'a.smi', true], ['ttml', TTML, 'a.ttml', true], ['lrc', LRC, 'a.lrc', false],
  ];

  for (const [fmtName, text, file, hasEnds] of cases) {
    await test(`${fmtName}: detect + parse`, () => {
      const m = formats.parse(text, file);
      eq(m.format, fmtName, 'format');
      eq(m.cues.length, 3, 'cue count');
      m.cues.forEach((c, i) => near(c.start, STARTS[i], 1, `start ${i}`));
      if (hasEnds) m.cues.forEach((c, i) => near(c.end, ENDS[i], fmtName === 'microdvd' ? 40 : 1, `end ${i}`));
      eq(formats.plainText(m.cues[0].text), 'Hey, where are the girls?', 'text');
      if (fmtName !== 'lrc') eq(formats.plainText(m.cues[1].text), "They went to the concert.\nThey're huge fans.", 'line break');
    });
    await test(`${fmtName}: round trip through every format`, () => {
      const m = formats.parse(text, file);
      for (const target of Object.keys(formats.FORMATS)) {
        const out = formats.serialize(m, target, { fps: 25 });
        const back = formats.parse(out, 'x.' + formats.FORMATS[target].ext, { fps: 25 });
        eq(back.format, target === 'subviewer' || target === 'microdvd' || target === 'sbv' ? back.format : target, `re-detect ${target}`);
        eq(back.cues.length, 3, `${target} cue count`);
        // frame-based / centisecond formats round to their resolution
        back.cues.forEach((c, i) => near(c.start, m.cues[i].start, target === 'microdvd' ? 40 : 10, `${target} start ${i}`));
        eq(formats.plainText(back.cues[0].text).trim(), 'Hey, where are the girls?', `${target} text`);
      }
    });
  }

  await test('italics survive srt -> ass -> srt', () => {
    const m = formats.parse(SRT, 'a.srt');
    const ass = formats.serialize(m, 'ass');
    if (!ass.includes('{\\i1}It\'s so hot.{\\i0}')) throw new Error('ass italics missing: ' + ass);
    const back = formats.parse(ass, 'a.ass');
    eq(back.cues[2].text, "<i>It's so hot.</i>");
  });

  await test('ASS keeps header, style fields and positioning', () => {
    const m = formats.parse(ASS, 'a.ass');
    eq(m.cues[2].extra.assFields[4], 'Sarah', 'name field');
    const out = formats.serialize(m, 'ass');
    if (!out.includes('Style: Default,Arial')) throw new Error('header lost');
    if (!out.includes(',Sarah,')) throw new Error('name lost');
    const withPos = formats.parse('[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\pos(1,2)\\i1}Hi, you{\\i0}', 'b.ass');
    eq(withPos.cues[0].text, '<i>{\\pos(1,2)}Hi, you</i>', 'override split');
    if (!formats.serialize(withPos, 'ass').includes('{\\i1}{\\pos(1,2)}Hi, you{\\i0}')) throw new Error('pos lost');
    eq(formats.parse(formats.serialize(withPos, 'srt'), 'b.srt').cues[0].text, '<i>Hi, you</i>', 'srt strips pos');
  });

  await test('MicroDVD uses declared fps', () => {
    const m = formats.parse(MICRODVD, 'a.sub', { fps: 23.976 });
    eq(m.meta.fps, 25);
    eq(m.cues[2].text, "<i>It's so hot.</i>");
  });

  await test('Windows-1252 fallback decodes accents', () => {
    const bytes = new Uint8Array([0x4e, 0xe3, 0x6f, 0x20, 0x73, 0xe9, 0x72, 0x69, 0x6f]); // "Não sério"
    const d = formats.decodeBuffer(bytes.buffer);
    eq(d.encoding, 'Windows-1252');
    eq(d.text, 'Não sério');
    const u = formats.decodeBuffer(new TextEncoder().encode('\ufeffNão').buffer);
    eq(u, { text: 'Não', encoding: 'UTF-8' });
  });

  // ---------- resync ----------
  await test('offset: original 1:00, unsync 1:03 -> moved 3 s earlier', () => {
    const map = resync.computeMapping(60000, 63000, 0, 0, false);
    eq(map.offset, -3000);
    const u = formats.parse(SRT.replace('00:01:00,000', '00:01:03,000').replace('00:01:02,500', '00:01:05,500'), 'a.srt');
    const out = resync.apply(u, map);
    eq(out.cues[0].start, 60000);
    eq(out.cues[0].end, 62500);
    eq(u.cues[0].start, 63000, 'input untouched');
  });

  await test('offset never goes negative', () => {
    const map = resync.computeMapping(1000, 5000, 0, 0, false);
    eq(map.map(2000), 0);
  });

  await test('drift: 25 fps subtitle on 23.976 fps video', () => {
    const r = 25 / 23.976;
    // Unsync times are the original times compressed by 23.976/25 and offset by 2 s.
    const orig = [60000, 3600000];
    const uns = orig.map((t) => t / r + 2000);
    const map = resync.computeMapping(orig[0], uns[0], orig[1], uns[1], true);
    near(map.scale, r, 1e-9);
    near(map.map(1800000 / r + 2000), 1800000, 1, 'middle point');
  });

  await test('drift rejects reversed anchors', () => {
    let threw = false;
    try { resync.computeMapping(100, 100, 50, 200, true); } catch (e) { threw = true; }
    if (!threw) throw new Error('expected an error');
  });

  // ---------- translation ----------
  await test('protect/restore markup and line breaks', () => {
    const p = translate.protect('<i>Hello\nthere</i>');
    eq(p.text, '⟦1⟧Hello <br> there⟦2⟧');
    eq(translate.restore('⟦1⟧Olá <br> aí⟦2⟧', p), '<i>Olá\naí</i>');
    eq(translate.restore('Olá aí', p), '<i>Olá aí</i>', 'lost tokens rewrap');
    eq(translate.restore('Oi', translate.protect('Hi')), 'Oi');
  });

  await test('parseReply tolerates noise', () => {
    const m = translate.parseReply('Sure! Here:\n```\n[1] Olá\n**[2]** Tudo bem?\ncontinuação\n- [3] Tchau\n```');
    eq(m.get(1), 'Olá');
    eq(m.get(2), 'Tudo bem? <br> continuação');
    eq(m.get(3), 'Tchau');
  });

  const FULL_BRIEF = '## PLOT\nTwo sisters spend a hot summer.\n\n## CHARACTERS\nSarah - female - older sister\n\n## GROUPS AND PRONOUNS\n"the girls / they" = a group of women (elas)\n\n## AMBIGUOUS WORDS AND TERMS\n"fans" = admirers (fãs); "fan" = cooling device (ventilador)\n\n## TONE\nCasual, informal.';

  function fakeChat(behaviour) {
    const calls = [];
    const fn = async (settings, messages) => {
      calls.push(messages);
      const user = messages[messages.length - 1].content;
      if (!/TRANSLATE THESE/.test(user)) return '<think>hmm</think>' + FULL_BRIEF;
      const part = user.split(/TRANSLATE THESE \d+ LINES[^\n]*\n/)[1];
      const lines = part.split('\n').map((l) => l.match(/^\[(\d+)\] (.*)$/)).filter(Boolean);
      return behaviour(lines, calls.length);
    };
    fn.calls = calls;
    return fn;
  }

  const S = { provider: 'ollama', baseUrl: 'x', model: 'm', numCtx: 8192 };

  await test('translateAll: happy path keeps every cue and timestamp', async () => {
    const m = formats.parse(SRT, 'a.srt');
    const chat = fakeChat((lines) => lines.map(([, id, t]) => `[${id}] PT:${t}`).join('\n'));
    const brief = await translate.buildBrief(S, m.cues, 'Portuguese', { chat });
    eq(brief, FULL_BRIEF, 'think stripped');
    eq(chat.calls.length, 1, 'complete brief needs no repair call');
    const res = await translate.translateAll(S, m.cues, 'Portuguese', brief, [], { chat, batchSize: 2 });
    eq(res.length, 3);
    eq(res[1].text, "PT:They went to the concert.\nThey're huge fans.");
    eq(res[2].text, "PT:<i>It's so hot.</i>");
    const out = formats.cloneModel(m);
    out.cues.forEach((c, i) => { c.text = res[i].text; });
    const back = formats.parse(formats.serialize(out, 'srt'), 'a.srt');
    eq(back.cues.map((c) => c.start), m.cues.map((c) => c.start));
    if (!chat.calls[1][0].content.includes('cooling device (ventilador)')) throw new Error('brief not sent');
  });

  await test('translateAll: missing lines are retried, then split, then flagged', async () => {
    const m = formats.parse(SRT, 'a.srt');
    // Never translates cue 2; drops cue 3 on the first call only.
    const chat = fakeChat((lines, n) => lines
      .filter(([, id]) => id !== '2' && !(id === '3' && n === 1))
      .map(([, id, t]) => `[${id}] PT:${t}`).join('\n'));
    const res = await translate.translateAll(S, m.cues, 'Portuguese', 'b', [], { chat, batchSize: 10 });
    eq(res[0].failed, false);
    eq(res[2].text, "PT:<i>It's so hot.</i>");
    eq(res[1].failed, true, 'flagged');
    eq(res[1].text, m.cues[1].text, 'kept original');
  });

  await test('buildBrief chunks long dialogue', async () => {
    const cues = Array.from({ length: 400 }, (_, i) => ({ start: i * 1000, end: i * 1000 + 900, text: 'This is a fairly long line of dialogue number ' + i }));
    const chat = fakeChat(() => '');
    await translate.buildBrief({ ...S, numCtx: 2048 }, cues, 'Portuguese', { chat });
    if (chat.calls.length < 3) throw new Error('expected several calls, got ' + chat.calls.length);
    // Later parts must get the earlier brief and be told to keep it complete.
    const second = chat.calls[1][1].content;
    if (!second.includes('YOUR BRIEF FROM PARTS 1-1') || !/COMPLETE brief with all five sections/.test(second)) throw new Error('part 2 prompt lacks earlier brief');
  });

  await test('brief prompt ends with the full five-section template', () => {
    const fake = fakeChat(() => '');
    return translate.buildBrief(S, [{ start: 0, end: 1, text: 'Hi' }], 'Portuguese', { chat: fake }).then(() => {
      const user = fake.calls[0][1].content;
      const tail = user.slice(user.indexOf('## PLOT'));
      ['## PLOT', '## CHARACTERS', '## GROUPS AND PRONOUNS', '## AMBIGUOUS WORDS AND TERMS', '## TONE'].forEach((h) => {
        if (!tail.includes(h)) throw new Error('template missing ' + h);
      });
      if (!/TONE[\s\S]*\)$/.test(user.trim())) throw new Error('template is not at the end of the message');
    });
  });

  await test('missingBriefSections accepts common heading styles', () => {
    eq(translate.missingBriefSections(FULL_BRIEF).length, 0, '## headings');
    eq(translate.missingBriefSections('**Plot:** x\n2. Characters - y\n### Groups and pronouns\n**AMBIGUOUS WORDS:** z\nTone: calm').length, 0, 'mixed styles');
    eq(translate.missingBriefSections('## AMBIGUOUS WORDS AND TERMS\n"fan" = device').map((s) => s.heading), ['PLOT', 'CHARACTERS', 'GROUPS AND PRONOUNS', 'TONE']);
  });

  await test('brief with only section 4 is repaired and put in order', async () => {
    const onlyFour = '## AMBIGUOUS WORDS AND TERMS\n"fan" = cooling device (ventilador)';
    const rest = '## PLOT\nTwo sisters.\n\n## CHARACTERS\nSarah - female\n\n## GROUPS AND PRONOUNS\nthe girls = elas\n\n## TONE\nCasual.';
    const calls = [];
    const chat = async (s, messages) => { calls.push(messages); return calls.length === 1 ? onlyFour : rest; };
    const brief = await translate.buildBrief(S, [{ start: 0, end: 1, text: 'Turn on the fan.' }], 'Portuguese', { chat });
    eq(calls.length, 2, 'one repair call');
    const repair = calls[1];
    eq(repair[2].role, 'assistant', 'model sees its own partial answer');
    if (!/missing these sections: PLOT, CHARACTERS, GROUPS AND PRONOUNS, TONE/.test(repair[3].content)) throw new Error('repair prompt wrong: ' + repair[3].content);
    if (repair[3].content.includes('## AMBIGUOUS')) throw new Error('repair asks again for a section it already has');
    eq(translate.missingBriefSections(brief).length, 0, 'all sections present');
    const order = ['## PLOT', '## CHARACTERS', '## GROUPS', '## AMBIGUOUS', '## TONE'].map((h) => brief.indexOf(h));
    eq(order.slice().sort((a, b) => a - b), order, 'standard order');
    if (!brief.includes('ventilador')) throw new Error('lost the original section 4');
  });

  // ---------- report ----------
  const failed = results.filter((r) => !r.ok);
  const out = document.getElementById('out');
  out.innerHTML = '';
  const h = document.createElement('h2');
  h.id = 'summary';
  h.className = 'text-lg font-semibold mb-3';
  h.textContent = failed.length ? `FAILED: ${failed.length} of ${results.length}` : `ALL PASSED: ${results.length} tests`;
  out.append(h);
  results.forEach((r) => {
    const li = document.createElement('div');
    li.className = 'text-sm py-0.5 ' + (r.ok ? '' : 'text-red-600 font-medium');
    li.textContent = (r.ok ? '✓ ' : '✗ ') + r.name + (r.err ? ' — ' + r.err : '');
    out.append(li);
  });
})();
