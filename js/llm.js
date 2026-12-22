/* Local AI clients: LM Studio (OpenAI-compatible) and Ollama (native API). */
(function () {
  'use strict';
  const ST = (window.ST = window.ST || {});

  const PROVIDERS = {
    lmstudio: { label: 'LM Studio', defaultUrl: 'http://localhost:1234' },
    ollama: { label: 'Ollama', defaultUrl: 'http://localhost:11434' },
  };

  const CORS_HINT = {
    lmstudio: 'Is LM Studio running with the server started? In LM Studio open the Developer tab, start the server and turn on "Enable CORS" in Server Settings.',
    ollama: 'Is Ollama running? Browsers can only reach Ollama from this page if it allows other origins: run  setx OLLAMA_ORIGINS "*"  in a terminal, then quit Ollama from the tray icon and start it again.',
  };

  class LlmError extends Error {}

  const trimUrl = (u) => String(u || '').trim().replace(/\/+$/, '');

  async function request(provider, url, init) {
    let res;
    try {
      res = await fetch(url, init);
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      throw new LlmError(`Could not reach ${PROVIDERS[provider].label} at ${url}. ${CORS_HINT[provider]}`);
    }
    const body = await res.text();
    let json = null;
    try { json = JSON.parse(body); } catch (e) { /* not JSON */ }
    if (!res.ok) {
      const msg = (json && (json.error && (json.error.message || json.error))) || body || res.statusText;
      throw new LlmError(`${PROVIDERS[provider].label} returned ${res.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
    }
    if (json === null) throw new LlmError(`${PROVIDERS[provider].label} returned an unexpected response.`);
    return json;
  }

  /** Returns { models: [names], active: name|null } */
  async function listModels(provider, baseUrl) {
    const base = trimUrl(baseUrl);
    if (provider === 'ollama') {
      const tags = await request(provider, base + '/api/tags');
      const models = (tags.models || []).map((m) => m.name);
      let active = null;
      try {
        const ps = await request(provider, base + '/api/ps');
        active = (ps.models || []).map((m) => m.name).find((n) => models.includes(n)) || null;
      } catch (e) { /* older Ollama: no /api/ps */ }
      return { models, active };
    }
    // LM Studio: the REST API (/api/v0/models) tells which model is loaded.
    try {
      const v0 = await request(provider, base + '/api/v0/models');
      const list = (v0.data || []).filter((m) => m.type !== 'embeddings');
      if (list.length) {
        const loaded = list.find((m) => m.state === 'loaded');
        return { models: list.map((m) => m.id), active: loaded ? loaded.id : null };
      }
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      if (/Could not reach/.test(e.message)) throw e;
    }
    const v1 = await request(provider, base + '/v1/models');
    const models = (v1.data || []).map((m) => m.id).filter((id) => !/embed/i.test(id));
    return { models, active: models[0] || null };
  }

  // Reasoning models wrap their thoughts in <think>…</think>; drop them.
  const stripThinking = (s) => String(s || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '').trim();

  /**
   * Send a chat request and return the assistant's text.
   * settings: { provider, baseUrl, model, numCtx, temperature }
   */
  async function chat(settings, messages, signal) {
    const { provider, model } = settings;
    const base = trimUrl(settings.baseUrl);
    if (!model) throw new LlmError('Choose a model first (click Connect).');
    const temperature = Number.isFinite(settings.temperature) ? settings.temperature : 0.3;
    if (provider === 'ollama') {
      const payload = {
        model, messages, stream: false, think: false,
        options: { temperature, num_ctx: settings.numCtx || 8192 },
      };
      const init = (p) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p), signal });
      let json;
      try {
        json = await request(provider, base + '/api/chat', init(payload));
      } catch (e) {
        if (!(e instanceof LlmError) || !/think/i.test(e.message)) throw e;
        delete payload.think; // older Ollama versions or models without a thinking toggle
        json = await request(provider, base + '/api/chat', init(payload));
      }
      return stripThinking(json.message && json.message.content);
    }
    const json = await request(provider, base + '/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages, temperature, stream: false }),
      signal,
    });
    const choice = json.choices && json.choices[0];
    return stripThinking(choice && choice.message && choice.message.content);
  }

  ST.llm = { PROVIDERS, CORS_HINT, LlmError, listModels, chat, stripThinking };
})();
