/* Subtitle formats: decode, detect, parse and serialize.
 *
 * Common model:
 *   { format, cues: [{ start, end, text, extra? }], meta }
 *   start/end are milliseconds. text uses "\n" for line breaks and SRT-style
 *   HTML tags (<i>, <b>, <u>, <font ...>) for formatting. ASS override blocks
 *   that have no HTML equivalent (e.g. {\pos(10,20)}) stay in the text as-is.
 */
(function () {
  'use strict';
  const ST = (window.ST = window.ST || {});

  // ---------- encoding ----------

  function decodeBuffer(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'UTF-16 LE' };
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'UTF-16 BE' };
    try {
      let text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      return { text, encoding: 'UTF-8' };
    } catch (e) {
      return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'Windows-1252' };
    }
  }

  // ---------- time helpers ----------

  const pad = (n, w = 2) => String(Math.floor(n)).padStart(w, '0');

  function splitMs(ms) {
    ms = Math.max(0, Math.round(ms));
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    return { h, m, s, ms: ms % 1000 };
  }

  // Parse "1:02:03,456", "02:03.4", "1:02:03:12" (frames, if fps given), etc.
  function parseClock(str, fps) {
    str = String(str).trim();
    const frameMatch = fps && str.match(/^(\d+):(\d{1,2}):(\d{1,2}):(\d{1,2})$/);
    if (frameMatch) {
      const [, h, m, s, f] = frameMatch.map(Number);
      return ((h * 60 + m) * 60 + s) * 1000 + (f / fps) * 1000;
    }
    const m = str.match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,:](\d+))?$/);
    if (!m) return NaN;
    const h = Number(m[1] || 0), min = Number(m[2]), s = Number(m[3]);
    const frac = m[4] ? Number('0.' + m[4]) * 1000 : 0;
    return ((h * 60 + min) * 60 + s) * 1000 + frac;
  }

  const fmt = {
    srt: (ms) => { const t = splitMs(ms); return `${pad(t.h)}:${pad(t.m)}:${pad(t.s)},${pad(t.ms, 3)}`; },
    vtt: (ms) => { const t = splitMs(ms); return `${pad(t.h)}:${pad(t.m)}:${pad(t.s)}.${pad(t.ms, 3)}`; },
    ass: (ms) => { const t = splitMs(Math.round(ms / 10) * 10); return `${t.h}:${pad(t.m)}:${pad(t.s)}.${pad(t.ms / 10)}`; },
    sbv: (ms) => { const t = splitMs(ms); return `${t.h}:${pad(t.m)}:${pad(t.s)}.${pad(t.ms, 3)}`; },
    subviewer: (ms) => { const t = splitMs(Math.round(ms / 10) * 10); return `${pad(t.h)}:${pad(t.m)}:${pad(t.s)}.${pad(t.ms / 10)}`; },
    lrc: (ms) => { const t = splitMs(Math.round(ms / 10) * 10); return `${pad(t.h * 60 + t.m)}:${pad(t.s)}.${pad(t.ms / 10)}`; },
    display: (ms) => { const sign = ms < 0 ? '-' : ''; const t = splitMs(Math.abs(ms)); return `${sign}${pad(t.h)}:${pad(t.m)}:${pad(t.s)}.${pad(t.ms, 3)}`; },
  };

  // ---------- text helpers ----------

  const normalizeNewlines = (s) => s.replace(/\r\n?/g, '\n');

  function decodeEntities(s) {
    return s
      .replace(/&nbsp;/gi, ' ')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
      .replace(/&amp;/gi, '&');
  }

  const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // Strip every tag/override, keep line breaks.
  const plainText = (s) => s.replace(/<[^>]*>/g, '').replace(/\{[^}]*\}/g, '');

  // Keep only the simple HTML tags SRT players understand.
  function simpleHtml(s) {
    return s
      .replace(/\{\\[^}]*\}/g, '')
      .replace(/<(?!\/?(?:i|b|u|font)\b)[^>]*>/gi, '');
  }

  function htmlToAss(s) {
    return s
      .replace(/<i>/gi, '{\\i1}').replace(/<\/i>/gi, '{\\i0}')
      .replace(/<b>/gi, '{\\b1}').replace(/<\/b>/gi, '{\\b0}')
      .replace(/<u>/gi, '{\\u1}').replace(/<\/u>/gi, '{\\u0}')
      .replace(/<[^>]*>/g, '')
      .replace(/\n/g, '\\N');
  }

  function assToHtml(s) {
    // Split override blocks: {\i1\pos(1,2)} -> <i>{\pos(1,2)}
    s = s.replace(/\{([^}]*)\}/g, (whole, inner) => {
      if (!inner.includes('\\')) return ''; // comment block
      let html = '';
      const rest = inner.replace(/\\([ibu])([01])(?![0-9])/g, (_, tag, on) => {
        html += on === '1' ? `<${tag}>` : `</${tag}>`;
        return '';
      });
      return html + (/\\/.test(rest) ? `{${rest}}` : '');
    });
    return s.replace(/\\N/g, '\n').replace(/\\n/g, '\n').replace(/\\h/g, ' ');
  }

  // ---------- SRT ----------

  const SRT_TIME = /(\d+:\d{1,2}:\d{1,2}(?:[.,]\d+)?|\d{1,2}:\d{1,2}[.,]\d+)\s*-->\s*(\d+:\d{1,2}:\d{1,2}(?:[.,]\d+)?|\d{1,2}:\d{1,2}[.,]\d+)/;

  function parseSrt(text) {
    const lines = normalizeNewlines(text).split('\n');
    const cues = [];
    let cur = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const m = line.match(SRT_TIME);
      if (m) {
        // Drop a numeric index we may have taken as text of the previous cue.
        if (cur && cur.lines.length && /^\d+$/.test(cur.lines[cur.lines.length - 1].trim())) cur.lines.pop();
        cur = { start: parseClock(m[1]), end: parseClock(m[2]), lines: [] };
        cues.push(cur);
      } else if (cur) {
        cur.lines.push(line);
      }
    }
    return {
      cues: cues.map((c) => {
        while (c.lines.length && !c.lines[c.lines.length - 1].trim()) c.lines.pop();
        while (c.lines.length && !c.lines[0].trim()) c.lines.shift();
        return { start: c.start, end: c.end, text: c.lines.join('\n') };
      }),
      meta: {},
    };
  }

  function serializeSrt(model) {
    return model.cues
      .map((c, i) => `${i + 1}\n${fmt.srt(c.start)} --> ${fmt.srt(c.end)}\n${simpleHtml(c.text)}`)
      .join('\n\n') + '\n';
  }

  // ---------- WebVTT ----------

  function parseVtt(text) {
    const blocks = normalizeNewlines(text).split(/\n{2,}/);
    const cues = [];
    const headerBlocks = [];
    blocks.forEach((block, bi) => {
      const lines = block.split('\n');
      const ti = lines.findIndex((l) => l.includes('-->'));
      if (ti === -1) {
        if (cues.length === 0 && block.trim()) headerBlocks.push(block); // WEBVTT, STYLE, REGION, NOTE
        return;
      }
      const m = lines[ti].match(/^\s*(\S+)\s*-->\s*(\S+)(.*)$/);
      if (!m) return;
      cues.push({
        start: parseClock(m[1]),
        end: parseClock(m[2]),
        text: lines.slice(ti + 1).join('\n').trim(),
        extra: { vttId: ti > 0 ? lines.slice(0, ti).join(' ').trim() : '', vttSettings: m[3].trim() },
      });
    });
    return { cues, meta: { vttHeader: headerBlocks.join('\n\n') } };
  }

  function serializeVtt(model) {
    const header = model.format === 'vtt' && model.meta.vttHeader ? model.meta.vttHeader : 'WEBVTT';
    const body = model.cues.map((c) => {
      const ex = model.format === 'vtt' ? c.extra || {} : {};
      const id = ex.vttId ? ex.vttId + '\n' : '';
      const settings = ex.vttSettings ? ' ' + ex.vttSettings : '';
      const text = model.format === 'vtt' ? c.text : simpleHtml(c.text).replace(/<\/?font[^>]*>/gi, '');
      return `${id}${fmt.vtt(c.start)} --> ${fmt.vtt(c.end)}${settings}\n${text}`;
    });
    return header + '\n\n' + body.join('\n\n') + '\n';
  }

  // ---------- ASS / SSA ----------

  const DEFAULT_ASS_HEADER = [
    '[Script Info]',
    'ScriptType: v4.00+',
    'PlayResX: 1920',
    'PlayResY: 1080',
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,Arial,64,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,3,1,2,60,60,50,1',
  ].join('\n');

  function parseAss(text) {
    const lines = normalizeNewlines(text).split('\n');
    const cues = [];
    let eventsIdx = lines.findIndex((l) => /^\s*\[events\]\s*$/i.test(l));
    if (eventsIdx === -1) eventsIdx = lines.length;
    let format = ['Layer', 'Start', 'End', 'Style', 'Name', 'MarginL', 'MarginR', 'MarginV', 'Effect', 'Text'];
    const isSsa = /ScriptType:\s*v4\.00\s*$/im.test(text) || /^\s*\[V4 Styles\]/im.test(text);
    for (let i = eventsIdx + 1; i < lines.length; i++) {
      const line = lines[i];
      const fm = line.match(/^\s*Format\s*:\s*(.*)$/i);
      if (fm) { format = fm[1].split(',').map((s) => s.trim()); continue; }
      const dm = line.match(/^\s*(Dialogue|Comment)\s*:\s*(.*)$/i);
      if (!dm) continue;
      const parts = dm[2].split(',');
      const fields = parts.slice(0, format.length - 1);
      fields.push(parts.slice(format.length - 1).join(','));
      const get = (name) => fields[format.findIndex((f) => f.toLowerCase() === name.toLowerCase())];
      if (dm[1].toLowerCase() === 'comment') continue;
      cues.push({
        start: parseClock(get('Start')),
        end: parseClock(get('End')),
        text: assToHtml(get('Text') || ''),
        extra: { assFields: fields },
      });
    }
    return {
      cues,
      meta: { assHeader: lines.slice(0, eventsIdx).join('\n').trim(), assFormat: format, isSsa },
    };
  }

  function serializeAss(model) {
    const fromAss = model.format === 'ass' && model.meta.assHeader;
    const header = fromAss ? model.meta.assHeader : DEFAULT_ASS_HEADER;
    const format = fromAss ? model.meta.assFormat : ['Layer', 'Start', 'End', 'Style', 'Name', 'MarginL', 'MarginR', 'MarginV', 'Effect', 'Text'];
    const idx = (name) => format.findIndex((f) => f.toLowerCase() === name);
    const out = [header, '', '[Events]', 'Format: ' + format.join(', ')];
    model.cues.forEach((c) => {
      let fields = fromAss && c.extra && c.extra.assFields ? c.extra.assFields.slice() : null;
      if (!fields) {
        fields = format.map((f) => {
          const k = f.toLowerCase();
          if (k === 'layer') return '0';
          if (k === 'style') return 'Default';
          if (k.startsWith('margin')) return '0';
          if (k === 'marked') return 'Marked=0';
          return '';
        });
      }
      fields[idx('start')] = fmt.ass(c.start);
      fields[idx('end')] = fmt.ass(c.end);
      fields[idx('text')] = htmlToAss(c.text);
      out.push('Dialogue: ' + fields.join(','));
    });
    return out.join('\n') + '\n';
  }

  // ---------- MicroDVD (.sub, frame-based) ----------

  function parseMicroDvd(text, fps) {
    const lines = normalizeNewlines(text).split('\n');
    let rate = fps || 23.976;
    const raw = [];
    lines.forEach((line) => {
      const m = line.match(/^\s*\{(\d+)\}\{(\d*)\}(.*)$/);
      if (m) raw.push({ a: Number(m[1]), b: m[2] === '' ? null : Number(m[2]), t: m[3] });
    });
    // Optional frame-rate line: {1}{1}23.976
    if (raw.length && /^\d+(\.\d+)?$/.test(raw[0].t.trim()) && raw[0].a <= 1) {
      const declared = Number(raw[0].t.trim());
      if (declared > 1 && declared < 200) rate = declared;
      raw.shift();
    }
    const cues = raw.map((r, i) => {
      let t = r.t;
      let italic = false;
      t = t.replace(/\{[yY]:([^}]*)\}/g, (_, styles) => { if (/i/i.test(styles)) italic = true; return ''; });
      t = t.replace(/\{[^}]*\}/g, '');
      t = t.split('|').map((part) => {
        if (part.startsWith('/')) return '<i>' + part.slice(1) + '</i>';
        return part;
      }).join('\n');
      if (italic) t = '<i>' + t + '</i>';
      const start = (r.a / rate) * 1000;
      const nextA = raw[i + 1] ? raw[i + 1].a : r.a + rate * 3;
      const end = ((r.b == null ? nextA : r.b) / rate) * 1000;
      return { start, end, text: t };
    });
    return { cues, meta: { fps: rate } };
  }

  function serializeMicroDvd(model, opts) {
    const rate = (opts && opts.fps) || model.meta.fps || 23.976;
    const lines = [`{1}{1}${rate}`];
    model.cues.forEach((c) => {
      let t = simpleHtml(c.text);
      let prefix = '';
      if (/^<i>[\s\S]*<\/i>$/i.test(t.trim()) && (t.match(/<i>/gi) || []).length === 1) prefix = '{y:i}';
      t = plainText(t).replace(/\n/g, '|');
      lines.push(`{${Math.round((c.start / 1000) * rate)}}{${Math.round((c.end / 1000) * rate)}}${prefix}${t}`);
    });
    return lines.join('\n') + '\n';
  }

  // ---------- SubViewer (.sub) and YouTube SBV (.sbv) ----------

  const SUBVIEWER_TIME = /^\s*(\d+:\d{1,2}:\d{1,2}[.,]\d+)\s*,\s*(\d+:\d{1,2}:\d{1,2}[.,]\d+)\s*$/;

  function parseSubViewer(text) {
    const lines = normalizeNewlines(text).split('\n');
    const cues = [];
    const headerLines = [];
    let cur = null;
    let variant = 'sbv';
    lines.forEach((line) => {
      const m = line.match(SUBVIEWER_TIME);
      if (m) {
        if (/\.\d{2}$/.test(m[1])) variant = 'subviewer';
        cur = { start: parseClock(m[1]), end: parseClock(m[2]), lines: [] };
        cues.push(cur);
      } else if (cur) {
        if (line.trim() === '') cur = null;
        else cur.lines.push(line);
      } else if (cues.length === 0) {
        headerLines.push(line);
      }
    });
    if (headerLines.some((l) => /^\[INFORMATION\]/i.test(l))) variant = 'subviewer';
    return {
      cues: cues.map((c) => ({ start: c.start, end: c.end, text: c.lines.join('\n').replace(/\[br\]/gi, '\n') })),
      meta: { variant, subviewerHeader: headerLines.join('\n').trim() },
    };
  }

  function serializeSbv(model) {
    return model.cues.map((c) => `${fmt.sbv(c.start)},${fmt.sbv(c.end)}\n${plainText(c.text)}`).join('\n\n') + '\n';
  }

  function serializeSubViewer(model) {
    const header = model.meta.variant === 'subviewer' && model.meta.subviewerHeader
      ? model.meta.subviewerHeader
      : '[INFORMATION]\n[TITLE]\n[AUTHOR]\n[SOURCE]\n[PRG]\n[FILEPATH]\n[DELAY]0\n[CD TRACK]0\n[COMMENT]\n[END INFORMATION]\n[SUBTITLE]\n[COLF]&HFFFFFF,[STYLE]bd,[SIZE]18,[FONT]Arial';
    const body = model.cues.map((c) => `${fmt.subviewer(c.start)},${fmt.subviewer(c.end)}\n${plainText(c.text).replace(/\n/g, '[br]')}`);
    return header + '\n\n' + body.join('\n\n') + '\n';
  }

  // ---------- SAMI (.smi) ----------

  function parseSami(text) {
    const syncs = [];
    const re = /<sync\s+start\s*=\s*["']?(\d+)["']?[^>]*>([\s\S]*?)(?=<sync|<\/body|$)/gi;
    let m;
    while ((m = re.exec(text))) {
      // Newlines in the source markup are not line breaks; only <br> is.
      const joined = decodeEntities(m[2].replace(/<\/?p[^>]*>/gi, '').replace(/[\r\n]+/g, ' ').replace(/<br\s*\/?>/gi, '\n').replace(/<(?!\/?(?:i|b|u|font)\b)[^>]*>/gi, ''))
        .split('\n').map((s) => s.replace(/\s+/g, ' ').trim()).join('\n').trim();
      syncs.push({ start: Number(m[1]), text: joined });
    }
    const cues = [];
    syncs.forEach((s, i) => {
      if (!s.text) return;
      const next = syncs[i + 1];
      cues.push({ start: s.start, end: next ? next.start : s.start + 3000, text: s.text });
    });
    return { cues, meta: {} };
  }

  function serializeSami(model) {
    const out = [
      '<SAMI>', '<HEAD>', '<TITLE></TITLE>', '<STYLE TYPE="text/css">', '<!--',
      'P { font-family: Arial; font-size: 20pt; text-align: center; }',
      '.SUBTTL { Name: Subtitles; lang: en-US; }', '-->', '</STYLE>', '</HEAD>', '<BODY>',
    ];
    model.cues.forEach((c, i) => {
      const text = simpleHtml(c.text).split(/(<[^>]*>)/).map((part) => (part.startsWith('<') ? part : escapeXml(part))).join('').replace(/\n/g, '<br>');
      out.push(`<SYNC Start=${Math.round(c.start)}><P Class=SUBTTL>${text}`);
      const next = model.cues[i + 1];
      if (!next || next.start > c.end) out.push(`<SYNC Start=${Math.round(c.end)}><P Class=SUBTTL>&nbsp;`);
    });
    out.push('</BODY>', '</SAMI>');
    return out.join('\n') + '\n';
  }

  // ---------- TTML / DFXP ----------

  function parseTtmlTime(value, ctx) {
    if (!value) return NaN;
    value = value.trim();
    let m = value.match(/^([\d.]+)(h|m|s|ms|f|t)$/);
    if (m) {
      const n = Number(m[1]);
      switch (m[2]) {
        case 'h': return n * 3600000;
        case 'm': return n * 60000;
        case 's': return n * 1000;
        case 'ms': return n;
        case 'f': return (n / ctx.frameRate) * 1000;
        case 't': return (n / ctx.tickRate) * 1000;
      }
    }
    return parseClock(value, ctx.frameRate);
  }

  function parseTtml(text) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('Invalid TTML/XML file');
    const tt = doc.documentElement;
    const attr = (el, local) => {
      for (const a of el.attributes) if (a.localName === local) return a.value;
      return null;
    };
    const frameRate = Number(attr(tt, 'frameRate')) || 30;
    const mult = (attr(tt, 'frameRateMultiplier') || '1 1').split(/\s+/).map(Number);
    const ctx = { frameRate: frameRate * (mult[0] / (mult[1] || 1)), tickRate: Number(attr(tt, 'tickRate')) || 10000000 };
    const cues = [];
    const ps = doc.getElementsByTagNameNS('*', 'p');
    for (const p of ps) {
      // Inherit begin offsets from parent <div>/<body> if present.
      let offset = 0;
      for (let el = p.parentElement; el; el = el.parentElement) {
        const b = attr(el, 'begin');
        if (b) offset += parseTtmlTime(b, ctx) || 0;
      }
      const start = parseTtmlTime(attr(p, 'begin'), ctx) + offset;
      let end = parseTtmlTime(attr(p, 'end'), ctx) + offset;
      const dur = attr(p, 'dur');
      if (isNaN(end) && dur) end = start + parseTtmlTime(dur, ctx);
      if (isNaN(start)) continue;
      const walk = (node) => {
        let out = '';
        node.childNodes.forEach((n) => {
          if (n.nodeType === 3) out += n.nodeValue.replace(/\s+/g, ' ');
          else if (n.nodeType === 1) {
            if (n.localName === 'br') out += '\n';
            else {
              const inner = walk(n);
              const italic = attr(n, 'fontStyle') === 'italic';
              const bold = attr(n, 'fontWeight') === 'bold';
              out += (italic ? '<i>' : '') + (bold ? '<b>' : '') + inner + (bold ? '</b>' : '') + (italic ? '</i>' : '');
            }
          }
        });
        return out;
      };
      let t = walk(p).split('\n').map((s) => s.trim()).join('\n').trim();
      if (attr(p, 'fontStyle') === 'italic') t = '<i>' + t + '</i>';
      cues.push({ start, end: isNaN(end) ? start + 3000 : end, text: t });
    }
    return { cues, meta: {} };
  }

  function serializeTtml(model) {
    const toTime = (ms) => fmt.vtt(ms);
    const body = model.cues.map((c) => {
      const inner = simpleHtml(c.text)
        .replace(/<\/?font[^>]*>/gi, '')
        .split(/(<[^>]*>)/)
        .map((part) => {
          if (/^<i>$/i.test(part)) return '<span tts:fontStyle="italic">';
          if (/^<b>$/i.test(part)) return '<span tts:fontWeight="bold">';
          if (/^<u>$/i.test(part)) return '<span tts:textDecoration="underline">';
          if (/^<\/[ibu]>$/i.test(part)) return '</span>';
          if (part.startsWith('<')) return '';
          return escapeXml(part);
        })
        .join('')
        .replace(/\n/g, '<br/>');
      return `      <p begin="${toTime(c.start)}" end="${toTime(c.end)}">${inner}</p>`;
    });
    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:tts="http://www.w3.org/ns/ttml#styling" xml:lang="">',
      '  <body>',
      '    <div>',
      ...body,
      '    </div>',
      '  </body>',
      '</tt>',
    ].join('\n') + '\n';
  }

  // ---------- LRC ----------

  function parseLrc(text) {
    const entries = [];
    const metaLines = [];
    normalizeNewlines(text).split('\n').forEach((line) => {
      const times = [];
      let rest = line;
      let m;
      while ((m = rest.match(/^\s*\[(\d+):(\d{1,2})(?:[.:](\d+))?\]/))) {
        times.push(Number(m[1]) * 60000 + Number(m[2]) * 1000 + (m[3] ? Number('0.' + m[3]) * 1000 : 0));
        rest = rest.slice(m[0].length);
      }
      if (times.length) times.forEach((t) => entries.push({ start: t, text: rest.trim() }));
      else if (/^\s*\[[a-z]+:.*\]\s*$/i.test(line)) metaLines.push(line.trim());
    });
    entries.sort((a, b) => a.start - b.start);
    const cues = [];
    entries.forEach((e, i) => {
      if (!e.text) return;
      const next = entries[i + 1];
      cues.push({ start: e.start, end: next ? next.start : e.start + 4000, text: e.text });
    });
    return { cues, meta: { lrcMeta: metaLines } };
  }

  function serializeLrc(model) {
    const meta = model.format === 'lrc' && model.meta.lrcMeta ? model.meta.lrcMeta : [];
    const out = meta.slice();
    model.cues.forEach((c, i) => {
      out.push(`[${fmt.lrc(c.start)}]${plainText(c.text).replace(/\n/g, ' ')}`);
      const next = model.cues[i + 1];
      if (!next || next.start - c.end > 500) out.push(`[${fmt.lrc(c.end)}]`);
    });
    return out.join('\n') + '\n';
  }

  // ---------- registry ----------

  const FORMATS = {
    srt: { label: 'SubRip (.srt)', ext: 'srt', parse: parseSrt, serialize: serializeSrt },
    vtt: { label: 'WebVTT (.vtt)', ext: 'vtt', parse: parseVtt, serialize: serializeVtt },
    ass: { label: 'Advanced SubStation (.ass)', ext: 'ass', parse: parseAss, serialize: serializeAss },
    microdvd: { label: 'MicroDVD (.sub)', ext: 'sub', parse: parseMicroDvd, serialize: serializeMicroDvd, frameBased: true },
    subviewer: { label: 'SubViewer 2 (.sub)', ext: 'sub', parse: parseSubViewer, serialize: serializeSubViewer },
    sbv: { label: 'YouTube SBV (.sbv)', ext: 'sbv', parse: parseSubViewer, serialize: serializeSbv },
    smi: { label: 'SAMI (.smi)', ext: 'smi', parse: parseSami, serialize: serializeSami },
    ttml: { label: 'TTML / DFXP (.ttml)', ext: 'ttml', parse: parseTtml, serialize: serializeTtml },
    lrc: { label: 'LRC lyrics (.lrc)', ext: 'lrc', parse: parseLrc, serialize: serializeLrc },
  };

  const ACCEPT = '.srt,.vtt,.webvtt,.ass,.ssa,.sub,.sbv,.smi,.sami,.ttml,.dfxp,.xml,.lrc,.txt';

  function detectFormat(text, filename) {
    const head = text.slice(0, 4000);
    const ext = (filename || '').toLowerCase().split('.').pop();
    if (/^\s*WEBVTT/.test(head)) return 'vtt';
    if (/^\s*\[Script Info\]/im.test(head) || /^\s*Dialogue\s*:/im.test(text.slice(0, 20000))) return 'ass';
    if (/<sami[\s>]/i.test(head)) return 'smi';
    if (/<tt[\s>]/i.test(head) || /<tt:tt[\s>]/i.test(head)) return 'ttml';
    if (/^\s*\{\d+\}\{\d*\}/m.test(head)) return 'microdvd';
    if (/^\s*\d+:\d{1,2}:\d{1,2}[.,]\d+\s*,\s*\d+:\d{1,2}:\d{1,2}[.,]\d+\s*$/m.test(head)) {
      return ext === 'sbv' ? 'sbv' : /^\s*\d+:\d{1,2}:\d{1,2}\.\d{2}\s*,/m.test(head) || ext === 'sub' ? 'subviewer' : 'sbv';
    }
    if (SRT_TIME.test(head)) return 'srt';
    if (/^\s*\[\d+:\d{1,2}(?:[.:]\d+)?\]/m.test(head)) return 'lrc';
    const byExt = { srt: 'srt', vtt: 'vtt', webvtt: 'vtt', ass: 'ass', ssa: 'ass', sbv: 'sbv', smi: 'smi', sami: 'smi', ttml: 'ttml', dfxp: 'ttml', lrc: 'lrc' };
    return byExt[ext] || null;
  }

  // Parse a subtitle file. opts.fps is used for frame-based formats.
  function parse(text, filename, opts) {
    const format = detectFormat(text, filename);
    if (!format) throw new Error('Could not recognize this subtitle format.');
    const result = FORMATS[format].parse(text, opts && opts.fps);
    const cues = result.cues
      .filter((c) => !isNaN(c.start) && !isNaN(c.end))
      .map((c) => ({ ...c, end: Math.max(c.end, c.start) }));
    if (!cues.length) throw new Error('No subtitle lines found in this file.');
    return { format, cues, meta: result.meta };
  }

  // Serialize a model to the target format (defaults to the model's own format).
  function serialize(model, targetFormat, opts) {
    const target = targetFormat || model.format;
    const f = FORMATS[target];
    if (!f) throw new Error('Unknown format: ' + target);
    let text = f.serialize(model, opts || {});
    if (text.includes('\n')) text = text.replace(/\n/g, '\r\n'); // Windows players prefer CRLF
    return text;
  }

  function cloneModel(model) {
    return { format: model.format, meta: model.meta, cues: model.cues.map((c) => ({ ...c })) };
  }

  ST.formats = {
    FORMATS, ACCEPT, decodeBuffer, detectFormat, parse, serialize, cloneModel,
    parseClock, fmt, plainText, simpleHtml,
  };
})();
