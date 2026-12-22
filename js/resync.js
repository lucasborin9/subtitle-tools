/* Resync: shift (and optionally stretch) one subtitle's timing to match another. */
(function () {
  'use strict';
  const ST = (window.ST = window.ST || {});

  /**
   * Build the time mapping.
   *   offset mode: t' = t + (oA - uA)
   *   drift mode:  t' = oA + (t - uA) * (oB - oA) / (uB - uA)
   * oA/uA = start of the first anchor cue in original/unsync,
   * oB/uB = start of the last anchor cue (drift only).
   */
  function computeMapping(oA, uA, oB, uB, useDrift) {
    let scale = 1;
    if (useDrift) {
      if (!(uB > uA) || !(oB > oA)) throw new Error('For drift correction the last anchor must come after the first anchor in both files.');
      scale = (oB - oA) / (uB - uA);
    }
    return {
      offset: oA - uA,
      scale,
      map: (t) => Math.max(0, Math.round(oA + (t - uA) * scale)),
    };
  }

  function apply(model, mapping) {
    const out = ST.formats.cloneModel(model);
    out.cues.forEach((c) => {
      c.start = mapping.map(c.start);
      c.end = Math.max(c.start, mapping.map(c.end));
    });
    return out;
  }

  ST.resync = { computeMapping, apply };
})();
