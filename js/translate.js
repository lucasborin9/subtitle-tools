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

  // The five brief sections. `key` is what we look for to check a section exists.
  const BRIEF_SECTIONS = [
    { heading: 'PLOT', key: /^PLOT\b/, guide: () => '(2-4 sentences: what happens in the film.)' },
    { heading: 'CHARACTERS', key: /^(MAIN )?CHARACTERS\b/, guide: () => '(One line per main character: Name - gender - role and relationships - formal or informal way of talking to others. At most 10 lines.)' },
    { heading: 'GROUPS AND PRONOUNS', key: /^(GROUPS|PRONOUNS)\b/, guide: (lang) => `(Who "they", "you" (singular or plural), "guys", "everyone" refer to in the scenes, and that group's gender, so ${lang} gender agreement is right. Example: "the girls / they" = a group of women, feminine plural ("elas" in Portuguese). At most 6 lines.)` },
    { heading: 'AMBIGUOUS WORDS AND TERMS', key: /^(AMBIGUOUS|KEY TERMS|TERMS)\b/, guide: (lang) => `(One line per word: "word" - its meaning in THIS film - suggested ${lang} translation. Include words with two meanings (example: "fan" = admirer or cooling device), slang, nicknames, places and objects that must stay consistent. At most 10 lines.)` },
    { heading: 'TONE', key: /^TONE\b/, guide: () => '(1-2 sentences: genre, formality, slang level, profanity.)' },
  ];

  function briefTemplate(lang, sections) {
    return (sections || BRIEF_SECTIONS).map((s) => `## ${s.heading}\n${s.guide(lang)}`).join('\n\n');
  }

  // Put the template at the END of the user message, right before the model starts writing.
  function briefInstruction(lang, what) {
    return `Now write ${what}. Copy the template below and fill in ALL FIVE sections, in this order, each starting with its "##" heading. Replace the text in parentheses with your notes. Keep each section short so that all five fit. If a section has nothing to report, write "None." under its heading. Do not stop before the TONE section.

${briefTemplate(lang)}`;
  }

  function briefSystem(lang) {
    return `You are a professional film subtitle translator preparing to translate a movie's subtitles into ${lang}.
Before translating anything, you read the WHOLE dialogue to understand the story, who is speaking to whom, and what each word means in context.
Your job now is to write a TRANSLATION BRIEF that a translator will follow. Do NOT translate the dialogue. Write the brief in English, about 250-400 words in total.
The brief always has exactly five sections: ${BRIEF_SECTIONS.map((s) => s.heading).join(', ')}. A brief missing any section is useless.`;
  }

  /** Returns the sections whose heading is not found at the start of a line. */
  function missingBriefSections(text) {
    // "## Plot", "**PLOT:** text", "1. Plot -" all count.
    const starts = String(text).split('\n')
      .map((l) => l.replace(/^[\s#*_\d.)\-]+/, '').toUpperCase())
      .filter(Boolean);
    return BRIEF_SECTIONS.filter((s) => !starts.some((l) => s.key.test(l)));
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

    const system = { role: 'system', content: briefSystem(lang) };

    // Ask for a five-section brief; if sections are missing, ask for just those and append them.
    async function completeBrief(userContent) {
      const user = { role: 'user', content: userContent };
      let text = (await chat(settings, [system, user], signal)).trim();
      let missing = missingBriefSections(text);
      if (missing.length) {
        status(`Brief is missing ${missing.map((s) => s.heading).join(', ')}; asking for ${missing.length > 1 ? 'them' : 'it'}…`);
        const extra = (await chat(settings, [
          system,
          user,
          { role: 'assistant', content: text || '(empty)' },
          {
            role: 'user',
            content: `Your brief is missing ${missing.length > 1 ? 'these sections' : 'this section'}: ${missing.map((s) => s.heading).join(', ')}. Write ONLY the missing ${missing.length > 1 ? 'sections' : 'section'} now, using this template:\n\n${briefTemplate(lang, missing)}`,
          },
        ], signal)).trim();
        // Keep sections in the standard order: rebuild from both answers.
        text = mergeBriefSections(text, extra);
      }
      return text;
    }

    if (chunks.length === 1) {
      status('Reading the whole dialogue…');
      return completeBrief(`FULL DIALOGUE:\n${chunks[0].join('\n')}\n\n${briefInstruction(lang, 'the translation brief for this film')}`);
    }

    let notes = '';
    for (let k = 0; k < chunks.length; k++) {
      status(`Reading part ${k + 1} of ${chunks.length} of the dialogue…`);
      const earlier = notes
        ? `YOUR BRIEF FROM PARTS 1-${k}:\n${notes}\n\nKeep everything in it that is still true, and add or correct what this part reveals. The result must again be a COMPLETE brief with all five sections, not only the new information.\n\n`
        : '';
      notes = await completeBrief(`The dialogue is too long to read at once, so you are reading it in ${chunks.length} parts. This is PART ${k + 1} OF ${chunks.length}.\n\n${earlier}DIALOGUE PART ${k + 1}:\n${chunks[k].join('\n')}\n\n${briefInstruction(lang, k ? `the updated brief covering parts 1-${k + 1}` : 'the brief for this part')}`);
    }
    return notes;
  }

  /** Split a brief into its sections (by heading) and join two briefs in standard order. */
  function splitBriefSections(text) {
    const found = {};
    let current = null;
    String(text).split('\n').forEach((line) => {
      const start = line.replace(/^[\s#*_\d.)\-]+/, '').toUpperCase();
      const s = BRIEF_SECTIONS.find((sec) => sec.key.test(start));
      if (s) { current = s.heading; found[current] = (found[current] ? found[current] + '\n' : '') + line; }
      else if (current) found[current] += '\n' + line;
    });
    return found;
  }

  function mergeBriefSections(first, second) {
    const a = splitBriefSections(first), b = splitBriefSections(second);
    const parts = BRIEF_SECTIONS.map((s) => (a[s.heading] || b[s.heading] || '').trim()).filter(Boolean);
    // The model ignored the headings both times: keep its first answer (or the second if the first was empty).
    return parts.length ? parts.join('\n\n') : (first || second);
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

  ST.translate = { protect, restore, parseReply, buildBrief, translateAll, translateSystem, briefSystem, briefTemplate, missingBriefSections, mergeBriefSections };
})();
