# Subtitle Tools

A small local tool for subtitles, written in plain HTML, CSS and JavaScript. It needs no install, no build step and no server: just open `index.html` in your browser.

- **Translate**: translates a subtitle with a local AI (LM Studio or Ollama). The AI first reads the whole dialogue, so it understands the story, the characters and what ambiguous words mean.
- **Resync**: fixes a subtitle that is out of sync by lining it up with a subtitle that has the right timing.

Supported formats: SRT, WebVTT, ASS/SSA, MicroDVD `.sub`, SubViewer `.sub`, YouTube `.sbv`, SAMI `.smi`, TTML/DFXP and LRC. You can read any of these and save to any of them.

## Getting started

1. Download or clone this repository.
2. Double-click `index.html`. It works offline, because Tailwind is stored in `vendor/`.

## Setting up the local AI (one time)

This page talks to the AI program through its local server. Browsers block that by default, so allow it once:

**LM Studio** (default address `http://localhost:1234`)
1. Load a model.
2. Open the **Developer** tab and start the server.
3. Open **Server Settings** and turn on **Enable CORS**.

**Ollama** (default address `http://localhost:11434`)
1. In a terminal, run:
   ```
   setx OLLAMA_ORIGINS "*"
   ```
2. Quit Ollama from the tray icon and start it again.
3. Make sure a model is installed, for example `ollama pull qwen2.5:7b`.

Then, in the page, pick the program, click **Connect** and choose the model. The model and its settings stay in the AI program; the page only sends text to it.

## How translation works

1. The file is split into cues (timestamps + text). **The AI never sees the timestamps**, so it can't break them.
2. **Context brief.** The AI reads all the dialogue and writes a short brief with these sections:
   - the plot
   - the characters, with their genders and how they address each other
   - who "they" or "you" refers to, so pronouns get the right gender (for example "the girls" becomes *elas*)
   - ambiguous words (for example *fan* as an admirer or as a cooling device)
   - the tone

   The AI fills in a template with the five sections, and the tool checks that all five are there. If the AI leaves some out, it is asked for just the missing ones. The brief appears in a text box. You can edit it before translating. If the film is too long for the model's context, the AI reads it in parts and combines its notes into one brief.
3. **Batches.** Lines are sent in numbered batches, like `[12] text`, together with the brief and a few lines before and after each batch for context. The AI must answer with the same numbers.
4. **Checks.** Lines missing from an answer are asked for again. If they are still missing, the batch is split into smaller requests. A line that still fails keeps the original text and shows in red.
5. **Rebuild.** The translations are put back on the original timestamps. Italics and other formatting are kept, and the file is saved as UTF-8.

During and after translation:
- You can edit any translated line in the result table.
- **Cancel** stops the translation. Clicking **Translate** again continues where it stopped.

Tips:
- Small models (7–8B) work better with 20–30 lines per request (Advanced settings).
- In Ollama, the **Context** setting is sent with every request. In LM Studio, set the context length when loading the model, and enter the same number here.

## How resync works

1. Upload the **original** subtitle, which has the correct timing.
2. Upload the subtitle to **fix**.
3. The first line of each file is chosen as the sync point. If one file starts with a credit such as "Subtitles by…", choose a different line.
4. Click **Resync**. The subtitle is moved by the difference between the two lines. For example, if the original starts at 1:00 and the translation starts at 1:03, the translation is moved 3 s earlier.
5. **Also fix speed drift** helps when the subtitle starts in sync but slowly drifts, for example a 25 fps subtitle on a 23.976 fps video. Pick a second matching line near the end of both files, and the timing is stretched between the two points.
6. Choose the output format and click **Download**.

## Tests

Open `tests.html` by double-click. It checks:
- parsing and conversion between every format
- the resync math
- the encoding fallback
- the translation pipeline, using a fake AI

## Files

| Path | What it does |
|---|---|
| `index.html` | the page |
| `css/styles.css` | the components (black and white, in the style of shadcn/ui) |
| `js/formats.js` | reading and writing each format, encoding detection |
| `js/llm.js` | the LM Studio and Ollama clients |
| `js/translate.js` | the context brief, the batches, the checks, restoring formatting |
| `js/resync.js` | the offset and drift math |
| `js/app.js` | connects the interface to the code above |
| `samples/` | small example files to try |
