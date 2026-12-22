/* Translation engine: protect markup, build a context brief, translate in
 * numbered batches with validation/retry, and restore markup. */
(function () {
  'use strict';
  const ST = (window.ST = window.ST || {});

  // ---------- markup protection ----------

  const TAG_RE = /<[^>]*>|\{[^}]*\}/g;

  /** "<i>Hi\nthere</i>" -> { text: "⟦1⟧Hi <br> there⟦2⟧", tokens: ["<i>","</i>"] } */
  function protect(text) {
    const tokens = [];
    let out = text.replace(TAG_RE, (tag) => { tokens.push(tag); return `⟦${tokens.length}⟧`; });
    out = out.replace(/[ \t]*\n[ \t]*/g, ' <br> ').replace(/[ \t]+/g, ' ').trim();
    return { text: out, tokens };
  }

  function restore(translated, prot) {
    let t = String(translated)
      .replace(/\s*<\s*br\s*\/?\s*>\s*/gi, '\n')
      .replace(/[ \t]+/g, ' ')
      .trim();
    const tokens = prot.tokens;
    if (!tokens.length) return t.replace(/⟦\d+⟧/g, '');
    const seen = new Set((t.match(/⟦(\d+)⟧/g) || []).map((m) => m));
    const allPresent = tokens.every((_, i) => seen.has(`⟦${i + 1}⟧`));
    if (allPresent) return t.replace(/⟦(\d+)⟧/g, (m, n) => tokens[Number(n) - 1] || '');
    // Tokens got lost: keep tags that wrapped the start/end of the line, drop the rest.
    const src = prot.text;
    const lead = (src.match(/^(?:⟦\d+⟧)+/) || [''])[0];
    const trail = (src.match(/(?:⟦\d+⟧)+$/) || [''])[0];
    const swap = (s) => s.replace(/⟦(\d+)⟧/g, (m, n) => tokens[Number(n) - 1] || '');
    return swap(lead) + t.replace(/⟦\d+⟧/g, '').trim() + swap(trail);
  }

  // ---------- prompts ----------

  const BRIEF_SECTIONS = (lang) => `Use these sections:
1. PLOT: 2-4 sentences about what happens.
2. CHARACTERS: name - gender - role and relationships - how they address each other (formal or informal).
3. GROUPS AND PRONOUNS: who "they", "you" (singular or plural), "guys", "everyone" etc. refer to in the scenes, and that group's gender, so ${lang} gender agreement is right (for example a group of girls needs the feminine plural, like "elas" in Portuguese).
4. AMBIGUOUS WORDS AND RECURRING TERMS: words with more than one possible meaning and the meaning they have in this film (for example "fan" can be an admirer or a cooling device), slang, nicknames, places and objects that must be translated consistently, with a suggested ${lang} translation for each.
5. TONE: genre, formality, slang level, profanity.`;

  function briefSystem(lang) {
    return `You are a professional film subtitle translator preparing to translate a movie's subtitles into ${lang}.
Before translating anything, you read the WHOLE dialogue to understand the story, who is speaking to whom, and what each word means in context.
Now write a TRANSLATION BRIEF that a translator will follow. Do NOT translate the dialogue. Write the brief in English, at most about 350 words.
${BRIEF_SECTIONS(lang)}`;
  }

  function translateSystem(lang, brief, extra) {
    return `You are a professional film subtitle translator. Translate subtitle lines into ${lang}.

FILM CONTEXT BRIEF (read it, and follow it for meanings, genders and terminology):
${brief || '(none)'}
${extra ? `\nEXTRA INSTRUCTIONS FROM THE USER:\n${extra}\n` : ''}
RULES:
1. Reply ONLY with the translated lines, in the exact format "[id] translation", one line per input line, using the same ids in the same order. No explanations, no notes, no extra lines.
2. Use the brief and the surrounding lines to pick the right meaning of each word, the right gender and number agreement (for example a group of girls = "elas" in Portuguese), and formal or informal address.
3. Keep markers like ⟦1⟧ and <br> in the right place in the translated sentence. Never translate or remove them.
4. Write natural, concise ${lang} that reads well as subtitles. Keep character names unchanged.
5. A sentence may continue across several lines: translate it so each line still holds its own part. Never merge or split lines.
6. Lines marked as context are there only to help you understand. Do not translate them or include them in your reply.`;
  }

  function linesBlock(cues, indices, getText) {
    return indices.map((i) => `[${i + 1}] ${getText(i)}`).join('\n');
  }

  // ---------- reply parsing ----------

  /** Parse "[12] text" lines. Unnumbered lines continue the previous entry. */
  function parseReply(reply) {
    const map = new Map();
    let last = null;
    String(reply)
      .replace(/```[a-z]*\n?/gi, '')
      .split('\n')
      .forEach((raw) => {
        const line = raw.replace(/^\s*[-*]\s+/, '').replace(/\*\*/g, '');
        const m = line.match(/^\s*\[(\d+)\]\s?(.*)$/);
        if (m) {
          last = Number(m[1]);
          map.set(last, m[2].trim());
        } else if (last !== null && line.trim()) {
          map.set(last, (map.get(last) + ' <br> ' + line.trim()).trim());
        }
      });
    return map;
  }

  // ---------- context brief ----------

  const charsPerToken = 3.2;

  async function buildBrief(settings, cues, lang, opts) {
    const rawChat = (opts && opts.chat) || ST.llm.chat;
    const chat = async (...args) => ST.llm.stripThinking(await rawChat(...args));
    const signal = opts && opts.signal;
    const status = (opts && opts.onStatus) || (() => {});
    const numbered = cues.map((c, i) => `${i + 1}: ${ST.formats.plainText(c.text).replace(/\s*\n\s*/g, ' / ')}`);
    // Leave room for the system prompt and the answer.
    const budgetChars = Math.max(2000, Math.floor((settings.numCtx || 8192) * 0.55 * charsPerToken));
    const chunks = [];
    let cur = [];
    let size = 0;
    numbered.forEach((line) => {
      if (size + line.length > budgetChars && cur.length) { chunks.push(cur); cur = []; size = 0; }
      cur.push(line);
      size += line.length + 1;
    });
    if (cur.length) chunks.push(cur);

    if (chunks.length === 1) {
      status('Reading the whole dialogue…');
      return chat(settings, [
        { role: 'system', content: briefSystem(lang) },
        { role: 'user', content: `FULL DIALOGUE:\n${chunks[0].join('\n')}\n\nNow write the translation brief.` },
      ], signal);
    }

    const notes = [];
    for (let k = 0; k < chunks.length; k++) {
      status(`Reading part ${k + 1} of ${chunks.length} of the dialogue…`);
      const note = await chat(settings, [
        { role: 'system', content: briefSystem(lang) },
        {
          role: 'user',
          content: `This is PART ${k + 1} OF ${chunks.length} of the dialogue.${notes.length ? `\n\nNotes from the earlier parts:\n${notes[notes.length - 1]}` : ''}\n\nDIALOGUE PART ${k + 1}:\n${chunks[k].join('\n')}\n\nWrite brief notes covering everything so far (update the earlier notes with this part).`,
        },
      ], signal);
      notes.push(note);
    }
    status('Combining notes into one brief…');
    return chat(settings, [
      { role: 'system', content: briefSystem(lang) },
      { role: 'user', content: `Here are your notes after reading the entire film in ${chunks.length} parts:\n\n${notes[notes.length - 1]}\n\nWrite the final translation brief from them.` },
    ], signal);
  }

  // ---------- batch translation ----------

  /**
   * Translate every cue whose results[i] is empty.
   * opts: { batchSize, contextLines, extra, signal, chat, onProgress(results, info) }
   * results: array of { text, failed } or null, updated in place.
   */
  async function translateAll(settings, cues, lang, brief, results, opts) {
    opts = opts || {};
    const chat = opts.chat || ST.llm.chat;
    const batchSize = Math.max(1, opts.batchSize || 40);
    const ctxN = opts.contextLines == null ? 5 : opts.contextLines;
    const prot = cues.map((c) => protect(c.text));
    const system = translateSystem(lang, brief, opts.extra);
    const progress = opts.onProgress || (() => {});
    const done = () => results.filter(Boolean).length;

    async function callModel(indices) {
      const first = indices[0], last = indices[indices.length - 1];
      const before = [];
      for (let i = Math.max(0, first - ctxN); i < first; i++) before.push(i);
      const after = [];
      for (let i = last + 1; i < Math.min(cues.length, last + 1 + ctxN); i++) after.push(i);
      let user = '';
      if (before.length) {
        user += `PREVIOUS LINES (context only, do not translate):\n${linesBlock(cues, before, (i) => (results[i] ? results[i].proto : prot[i].text))}\n\n`;
      }
      if (after.length) {
        user += `FOLLOWING LINES (context only, do not translate):\n${linesBlock(cues, after, (i) => prot[i].text)}\n\n`;
      }
      user += `TRANSLATE THESE ${indices.length} LINES into ${lang}:\n${linesBlock(cues, indices, (i) => prot[i].text)}`;
      const reply = await chat(settings, [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ], opts.signal);
      return parseReply(ST.llm.stripThinking(reply));
    }

    function accept(i, translated) {
      results[i] = { text: restore(translated, prot[i]), proto: translated, failed: false };
    }

    async function runBatch(indices, retried) {
      const parsed = await callModel(indices);
      const missing = [];
      indices.forEach((i) => {
        const t = parsed.get(i + 1);
        if (t && t.replace(/⟦\d+⟧|<br>/g, '').trim()) accept(i, t);
        else missing.push(i);
      });
      progress(results, { done: done(), total: cues.length });
      if (!missing.length) return;
      if (missing.length < indices.length) return runBatch(missing, false);
      if (!retried) return runBatch(indices, true);
      if (indices.length > 1) {
        const mid = Math.ceil(indices.length / 2);
        await runBatch(indices.slice(0, mid), false);
        await runBatch(indices.slice(mid), false);
        return;
      }
      const i = indices[0];
      results[i] = { text: cues[i].text, proto: prot[i].text, failed: true };
      progress(results, { done: done(), total: cues.length });
    }

    const pending = [];
    cues.forEach((_, i) => { if (!results[i]) pending.push(i); });
    for (let k = 0; k < pending.length; k += batchSize) {
      await runBatch(pending.slice(k, k + batchSize), false);
    }
    return results;
  }

  ST.translate = { protect, restore, parseReply, buildBrief, translateAll, translateSystem, briefSystem };
})();
