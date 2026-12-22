/* UI wiring for the Translate and Resync tabs. */
(function () {
  'use strict';
  const { formats, llm, translate, resync } = window.ST;
  const $ = (id) => document.getElementById(id);

  // ---------- small helpers ----------

  const store = {
    get(key, fallback) { try { const v = localStorage.getItem('st.' + key); return v === null ? fallback : JSON.parse(v); } catch (e) { return fallback; } },
    set(key, value) { try { localStorage.setItem('st.' + key, JSON.stringify(value)); } catch (e) { /* private mode */ } },
  };

  function show(el, visible) { el.classList.toggle('hidden', !visible); }

  function showError(el, err) {
    if (!err) { show(el, false); el.textContent = ''; return; }
    el.textContent = err.message || String(err);
    show(el, true);
  }

  const baseName = (name) => name.replace(/\.[^.]+$/, '');
  const shorten = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const oneLine = (text) => formats.plainText(text).replace(/\s*\n\s*/g, ' / ');

  function download(text, filename) {
    // UTF-8 with BOM so old Windows players detect accents correctly.
    const blob = new Blob(['\ufeff' + text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function fillFormatSelect(select, selected) {
    select.innerHTML = '';
    Object.entries(formats.FORMATS).forEach(([key, f]) => select.add(new Option(f.label, key)));
    if (selected) select.value = selected;
  }

  async function readFile(file) {
    try {
      return formats.decodeBuffer(await file.arrayBuffer());
    } catch (e) {
      throw new Error('Could not read the file.');
    }
  }

  function setupDrop(drop, input, onFile) {
    input.accept = formats.ACCEPT;
    drop.addEventListener('click', () => input.click());
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
    input.addEventListener('change', () => { if (input.files[0]) onFile(input.files[0]); input.value = ''; });
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('drag'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('drag'); }));
    drop.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) onFile(f); });
  }

  function renderFileInfo(drop, loaded) {
    drop.classList.add('loaded');
    const m = loaded.model;
    const first = m.cues[0];
    drop.innerHTML = '';
    const top = document.createElement('div');
    top.className = 'flex items-center justify-between gap-2';
    const name = document.createElement('p');
    name.className = 'text-sm font-medium truncate';
    name.textContent = loaded.name;
    const change = document.createElement('span');
    change.className = 'hint shrink-0';
    change.textContent = 'Change';
    top.append(name, change);
    const badges = document.createElement('div');
    badges.className = 'flex flex-wrap gap-1.5 mt-2';
    [formats.FORMATS[m.format].label, `${m.cues.length} lines`, loaded.encoding].forEach((t) => {
      const b = document.createElement('span');
      b.className = 'badge';
      b.textContent = t;
      badges.append(b);
    });
    const firstLine = document.createElement('p');
    firstLine.className = 'hint mt-2';
    firstLine.textContent = `First line at ${formats.fmt.display(first.start)}: ${shorten(oneLine(first.text), 80)}`;
    drop.append(top, badges, firstLine);
  }

  async function loadSubtitle(file, fps) {
    const { text, encoding } = await readFile(file);
    const model = formats.parse(text, file.name, { fps });
    return { name: file.name, text, encoding, model };
  }

  // ---------- tabs ----------

  const tabs = [['tab-translate', 'panel-translate'], ['tab-resync', 'panel-resync']];
  function selectTab(tabId) {
    tabs.forEach(([t, p]) => {
      $(t).setAttribute('aria-selected', String(t === tabId));
      show($(p), t === tabId);
    });
    store.set('tab', tabId);
  }
  tabs.forEach(([t]) => $(t).addEventListener('click', () => selectTab(t)));
  selectTab(store.get('tab', 'tab-translate'));

  // ======================================================================
  // TRANSLATE
  // ======================================================================

  const tr = { file: null, model: null, results: [], resultLang: null, running: false, abort: null };

  // ---- AI settings ----

  function provider() { return document.querySelector('input[name="provider"]:checked').value; }

  function loadProviderUrl() {
    const p = provider();
    $('ai-url').value = store.get('url.' + p, llm.PROVIDERS[p].defaultUrl);
  }

  function aiSettings() {
    return {
      provider: provider(),
      baseUrl: $('ai-url').value,
      model: $('ai-model').value,
      numCtx: Number($('ai-ctx').value) || 8192,
      temperature: Number($('ai-temp').value),
    };
  }

  function resetModels(msg) {
    const sel = $('ai-model');
    sel.innerHTML = '';
    sel.add(new Option(msg || 'Click Connect to list models', ''));
    sel.disabled = true;
    updateTranslateButtons();
  }

  async function connect() {
    const p = provider();
    store.set('url.' + p, $('ai-url').value.trim());
    $('ai-status').textContent = 'Connecting…';
    $('ai-connect').disabled = true;
    try {
      const { models, active } = await llm.listModels(p, $('ai-url').value);
      const sel = $('ai-model');
      sel.innerHTML = '';
      if (!models.length) {
        resetModels('No models found');
        $('ai-status').textContent = p === 'ollama' ? 'Connected, but no models are installed. Run e.g. "ollama pull llama3.1" first.' : 'Connected, but no models are downloaded in LM Studio.';
        return;
      }
      models.forEach((m) => sel.add(new Option(m === active ? `${m}  (loaded)` : m, m)));
      const saved = store.get('model.' + p, null);
      sel.value = active || (models.includes(saved) ? saved : models[0]);
      sel.disabled = false;
      $('ai-status').textContent = `Connected to ${llm.PROVIDERS[p].label} · ${models.length} model${models.length > 1 ? 's' : ''}${active ? '' : ' · none loaded yet (it loads on first request)'}`;
    } catch (e) {
      resetModels('Not connected');
      $('ai-status').textContent = e.message;
    } finally {
      $('ai-connect').disabled = false;
      updateTranslateButtons();
    }
  }

  document.querySelectorAll('input[name="provider"]').forEach((r) => r.addEventListener('change', () => {
    store.set('provider', provider());
    loadProviderUrl();
    resetModels();
    $('ai-status').textContent = '';
  }));
  $('ai-connect').addEventListener('click', connect);
  $('ai-url').addEventListener('keydown', (e) => { if (e.key === 'Enter') connect(); });
  $('ai-model').addEventListener('change', () => store.set('model.' + provider(), $('ai-model').value));
  [['ai-ctx', 'ctx'], ['ai-batch', 'batch'], ['ai-temp', 'temp'], ['tr-lang', 'lang'], ['tr-extra', 'extra']].forEach(([id, key]) => {
    const saved = store.get(key, null);
    if (saved !== null) $(id).value = saved;
    $(id).addEventListener('change', () => store.set(key, $(id).value));
  });
  $('tr-lang').addEventListener('input', updateTranslateButtons);

  const savedProvider = store.get('provider', 'lmstudio');
  $('prov-' + savedProvider).checked = true;
  loadProviderUrl();

  // ---- file ----

  fillFormatSelect($('tr-outfmt'), 'srt');

  function updateFpsVisibility() {
    const relevant = (tr.model && tr.model.format === 'microdvd') || $('tr-outfmt').value === 'microdvd';
    show($('tr-fps-wrap'), relevant);
  }

  async function loadTranslateFile(file) {
    showError($('tr-error'), null);
    try {
      const loaded = await loadSubtitle(file, Number($('tr-fps').value));
      tr.file = loaded;
      tr.model = loaded.model;
      if (tr.model.meta.fps) $('tr-fps').value = tr.model.meta.fps;
      tr.results = [];
      tr.resultLang = null;
      $('tr-brief').value = '';
      $('tr-outfmt').value = tr.model.format;
      renderFileInfo($('tr-drop'), loaded);
      renderPreview();
      setProgress();
      $('tr-status').textContent = '';
      show($('tr-result'), true);
    } catch (e) {
      showError($('tr-error'), e);
    }
    updateFpsVisibility();
    updateTranslateButtons();
  }

  setupDrop($('tr-drop'), $('tr-file'), loadTranslateFile);
  $('tr-outfmt').addEventListener('change', updateFpsVisibility);
  $('tr-fps').addEventListener('change', async () => {
    if (tr.file && tr.model.format === 'microdvd') {
      tr.model = formats.parse(tr.file.text, tr.file.name, { fps: Number($('tr-fps').value) });
      tr.model.meta.fps = Number($('tr-fps').value);
      renderPreview();
    }
  });

  // ---- preview ----

  function renderPreview() {
    const body = $('tr-preview');
    body.innerHTML = '';
    const frag = document.createDocumentFragment();
    tr.model.cues.forEach((c, i) => {
      const row = document.createElement('tr');
      const num = document.createElement('td');
      num.className = 'time';
      num.textContent = i + 1;
      const time = document.createElement('td');
      time.className = 'time';
      time.textContent = formats.fmt.display(c.start);
      const orig = document.createElement('td');
      orig.textContent = c.text;
      const trCell = document.createElement('td');
      trCell.className = 'tr';
      trCell.dataset.i = i;
      row.append(num, time, orig, trCell);
      frag.append(row);
      updateRow(i, row);
    });
    body.append(frag);
  }

  function updateRow(i, row) {
    row = row || $('tr-preview').children[i];
    if (!row) return;
    const cell = row.children[3];
    const r = tr.results[i];
    if (document.activeElement === cell) return; // don't clobber an edit in progress
    row.classList.toggle('failed', !!(r && r.failed));
    cell.classList.toggle('pending', !r);
    cell.contentEditable = r ? 'true' : 'false';
    cell.textContent = r ? r.text : '…';
  }

  $('tr-preview').addEventListener('input', (e) => {
    const cell = e.target.closest('td.tr');
    if (!cell) return;
    const i = Number(cell.dataset.i);
    tr.results[i] = { ...tr.results[i], text: cell.innerText.replace(/\n+$/, ''), failed: false, edited: true };
    cell.parentElement.classList.remove('failed');
  });

  function setProgress() {
    const total = tr.model ? tr.model.cues.length : 0;
    const done = tr.results.filter(Boolean).length;
    $('tr-progress').style.width = total ? `${(done / total) * 100}%` : '0';
    const dl = $('tr-download');
    dl.disabled = done === 0;
    dl.textContent = done && done < total ? `Download partial (${done}/${total})` : 'Download';
  }

  // ---- run ----

  function updateTranslateButtons() {
    const ready = !!tr.model && !!$('ai-model').value && !tr.running;
    $('tr-start').disabled = !ready || !$('tr-lang').value.trim();
    $('tr-brief-btn').disabled = !ready || !$('tr-lang').value.trim();
    show($('tr-cancel'), tr.running);
    $('tr-file').disabled = tr.running;
  }

  function setRunning(running) {
    tr.running = running;
    tr.abort = running ? new AbortController() : null;
    updateTranslateButtons();
  }

  function handleRunError(e) {
    if (e.name === 'AbortError') {
      $('tr-status').textContent = 'Cancelled. Click Translate to continue where it stopped.';
    } else {
      $('tr-status').textContent = '';
      showError($('tr-error'), e);
    }
  }

  async function generateBrief() {
    const lang = $('tr-lang').value.trim();
    $('tr-status').textContent = 'Reading the dialogue…';
    const brief = await translate.buildBrief(aiSettings(), tr.model.cues, lang, {
      signal: tr.abort.signal,
      onStatus: (s) => { $('tr-status').textContent = s; },
    });
    $('tr-brief').value = brief.trim();
    return brief;
  }

  $('tr-brief-btn').addEventListener('click', async () => {
    showError($('tr-error'), null);
    setRunning(true);
    try {
      await generateBrief();
      $('tr-status').textContent = 'Brief ready. Review or edit it, then click Translate.';
    } catch (e) {
      handleRunError(e);
    } finally {
      setRunning(false);
    }
  });

  $('tr-start').addEventListener('click', async () => {
    showError($('tr-error'), null);
    const lang = $('tr-lang').value.trim();
    store.set('lang', lang);
    if (tr.resultLang && tr.resultLang !== lang) {
      tr.results = [];
      renderPreview();
    }
    tr.resultLang = lang;
    setRunning(true);
    try {
      if (!$('tr-brief').value.trim()) await generateBrief();
      $('tr-status').textContent = 'Translating…';
      const total = tr.model.cues.length;
      await translate.translateAll(aiSettings(), tr.model.cues, lang, $('tr-brief').value.trim(), tr.results, {
        batchSize: Number($('ai-batch').value) || 40,
        extra: $('tr-extra').value.trim(),
        signal: tr.abort.signal,
        onProgress: (results, info) => {
          results.forEach((r, i) => { if (r && !r.shown) { r.shown = true; updateRow(i); } });
          setProgress();
          $('tr-status').textContent = `Translating… ${info.done}/${total}`;
        },
      });
      const failed = tr.results.filter((r) => r && r.failed).length;
      $('tr-status').textContent = failed
        ? `Done. ${failed} line${failed > 1 ? 's' : ''} kept the original text (shown in red). You can edit them in the table.`
        : 'Done. Review the result and click Download.';
    } catch (e) {
      handleRunError(e);
    } finally {
      setRunning(false);
      setProgress();
    }
  });

  $('tr-cancel').addEventListener('click', () => { if (tr.abort) tr.abort.abort(); });

  $('tr-download').addEventListener('click', () => {
    const out = formats.cloneModel(tr.model);
    out.cues.forEach((c, i) => { if (tr.results[i]) c.text = tr.results[i].text; });
    const target = $('tr-outfmt').value;
    const text = formats.serialize(out, target, { fps: Number($('tr-fps').value) });
    const slug = (tr.resultLang || 'translated').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'translated';
    download(text, `${baseName(tr.file.name)}.${slug}.${formats.FORMATS[target].ext}`);
  });

  // ======================================================================
  // RESYNC
  // ======================================================================

  const rs = { orig: null, unsync: null, result: null };
  fillFormatSelect($('rs-outfmt'), 'srt');

  function cueLabel(c, i) {
    return `#${i + 1}  ${formats.fmt.display(c.start)}  ${shorten(oneLine(c.text), 60)}`;
  }

  function fillAnchors(prefix, model) {
    const a = $(prefix + '-a');
    const b = $(prefix + '-b');
    a.innerHTML = '';
    b.innerHTML = '';
    const n = model.cues.length;
    model.cues.slice(0, Math.min(15, n)).forEach((c, i) => a.add(new Option(cueLabel(c, i), i)));
    const startB = Math.max(0, n - 15);
    model.cues.slice(startB).forEach((c, k) => b.add(new Option(cueLabel(c, startB + k), startB + k)));
    a.value = '0';
    b.value = String(n - 1);
  }

  function updateResync() {
    const drift = $('rs-drift').checked;
    document.querySelectorAll('.rs-drift').forEach((el) => show(el, drift));
    $('rs-run').disabled = !(rs.orig && rs.unsync);
    const fpsRelevant = [rs.orig, rs.unsync].some((x) => x && x.model.format === 'microdvd') || $('rs-outfmt').value === 'microdvd';
    show($('rs-fps-wrap'), fpsRelevant);
    rs.result = null;
    $('rs-download').disabled = true;
    show($('rs-summary'), false);
    show($('rs-result'), false);
  }

  function resyncLoader(which) {
    return async (file) => {
      showError($('rs-error'), null);
      try {
        const loaded = await loadSubtitle(file, Number($('rs-fps').value));
        if (loaded.model.meta.fps) $('rs-fps').value = loaded.model.meta.fps;
        rs[which] = loaded;
        renderFileInfo($(`rs-${which}-drop`), loaded);
        fillAnchors(`rs-${which}`, loaded.model);
        show($(`rs-${which}-anchors`), true);
        if (which === 'unsync') $('rs-outfmt').value = loaded.model.format;
      } catch (e) {
        showError($('rs-error'), e);
      }
      updateResync();
    };
  }

  setupDrop($('rs-orig-drop'), $('rs-orig-file'), resyncLoader('orig'));
  setupDrop($('rs-unsync-drop'), $('rs-unsync-file'), resyncLoader('unsync'));
  $('rs-outfmt').addEventListener('change', () => {
    const fpsRelevant = [rs.orig, rs.unsync].some((x) => x && x.model.format === 'microdvd') || $('rs-outfmt').value === 'microdvd';
    show($('rs-fps-wrap'), fpsRelevant);
  });
  ['rs-drift', 'rs-orig-a', 'rs-orig-b', 'rs-unsync-a', 'rs-unsync-b'].forEach((id) => $(id).addEventListener('change', updateResync));
  $('rs-fps').addEventListener('change', () => {
    ['orig', 'unsync'].forEach((w) => {
      const x = rs[w];
      if (x && x.model.format === 'microdvd') {
        x.model = formats.parse(x.text, x.name, { fps: Number($('rs-fps').value) });
        fillAnchors(`rs-${w}`, x.model);
      }
    });
    updateResync();
  });

  function describeShift(ms) {
    const s = (Math.abs(ms) / 1000).toFixed(3);
    if (Math.round(ms) === 0) return 'No shift needed: both already start at the same time';
    return ms > 0 ? `Delayed by ${s} s` : `Moved ${s} s earlier`;
  }

  $('rs-run').addEventListener('click', () => {
    showError($('rs-error'), null);
    try {
      const o = rs.orig.model.cues, u = rs.unsync.model.cues;
      const drift = $('rs-drift').checked;
      const oA = o[$('rs-orig-a').value].start, uA = u[$('rs-unsync-a').value].start;
      const oB = o[$('rs-orig-b').value].start, uB = u[$('rs-unsync-b').value].start;
      const mapping = resync.computeMapping(oA, uA, oB, uB, drift);
      rs.result = resync.apply(rs.unsync.model, mapping);

      let summary = `${describeShift(mapping.offset)} (first line ${formats.fmt.display(uA)} → ${formats.fmt.display(oA)}).`;
      if (drift) {
        summary += ` Speed adjusted ×${mapping.scale.toFixed(5)}`;
        const ratio = 1 / mapping.scale;
        const known = [[25 / 23.976, '23.976 → 25 fps'], [23.976 / 25, '25 → 23.976 fps'], [24 / 23.976, '23.976 → 24 fps'], [23.976 / 24, '24 → 23.976 fps'], [25 / 24, '24 → 25 fps'], [24 / 25, '25 → 24 fps']]
          .find(([r]) => Math.abs(r - ratio) < 0.0004);
        summary += known ? ` (looks like a ${known[1]} conversion).` : '.';
      }
      $('rs-summary').textContent = summary;
      show($('rs-summary'), true);

      const body = $('rs-preview');
      body.innerHTML = '';
      rs.result.cues.slice(0, 50).forEach((c, i) => {
        const row = document.createElement('tr');
        [String(i + 1), formats.fmt.display(rs.unsync.model.cues[i].start), formats.fmt.display(c.start), oneLine(c.text)].forEach((t, k) => {
          const td = document.createElement('td');
          if (k < 3) td.className = 'time';
          td.textContent = t;
          row.append(td);
        });
        body.append(row);
      });
      show($('rs-result'), true);
      $('rs-download').disabled = false;
    } catch (e) {
      showError($('rs-error'), e);
    }
  });

  $('rs-download').addEventListener('click', () => {
    if (!rs.result) return;
    const target = $('rs-outfmt').value;
    const text = formats.serialize(rs.result, target, { fps: Number($('rs-fps').value) });
    download(text, `${baseName(rs.unsync.name)}.synced.${formats.FORMATS[target].ext}`);
  });
})();
