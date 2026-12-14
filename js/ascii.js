/* Hovering a song (anything with [data-ascii]) shows its album cover
   redrawn as dense ASCII next to the pointer, moving the way the art
   suggests.

   - Every cover is read by js/ascii-auto.js, from the pixels alone (no
     AI, no network): wheels and records spin, a subject breaking a
     pattern of lines holds still with a wake behind it, standout lines
     get a light running along them, striped art flows.
   - js/ascii-presets.json can override that for a cover, keyed by its
     Spotify image id, for when the automatic read gets it wrong or a
     cover deserves exact placement (Currents is the example). It also
     has sway, for hair, trees or flags, which can't be detected.
   - Whatever is left ripples along its own lines; flat areas stay still.

   Mouse only; touch and keyboard users just follow the link. */
(function () {
  'use strict';

  if (!matchMedia('(hover: hover) and (pointer: fine)').matches) return;

  var COLS = 96, ROWS = 48;           // characters are 1:2, so this reads square
  var CW = 3.5, CH = 7;               // cell size in CSS pixels
  var S = 192;                        // working resolution of the cover
  var RAMP = ' .,:;-~=+*oaO#%@';
  var NOISE = '!<>-_\\/[]{}=+*^?#@$%&';
  var FPS = 30;
  var TAU = Math.PI * 2;
  var calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  var presets = {}, presetsReady = !window.fetch;
  if (window.fetch) {
    fetch('/js/ascii-presets.json')
      .then(function (r) { return r.ok ? r.json() : {}; })
      .then(function (p) { presets = p || {}; })
      .catch(function () { /* no presets: every cover gets the automatic motion */ })
      .then(function () { presetsReady = true; cache = {}; });
  }

  /* ---------- popup ---------- */

  var box = document.createElement('div');
  box.className = 'ascii';
  box.setAttribute('aria-hidden', 'true');
  var canvas = document.createElement('canvas');
  var W = COLS * CW, H = ROWS * CH;
  var dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  canvas.style.width = W + 'px';
  canvas.style.height = H + 'px';
  var cap = document.createElement('span');
  cap.className = 'ascii__cap';
  box.appendChild(canvas);
  box.appendChild(cap);
  document.body.appendChild(box);

  var ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.font = '700 6.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';

  /* ---------- reading a cover ---------- */

  var work = document.createElement('canvas');
  work.width = work.height = S;
  var wctx = work.getContext('2d', { willReadFrequently: true });
  var cache = {};

  // Spotify ids look like ab67616d0000XXXX + a 24 character image id,
  // where XXXX is the size. Ask for the 300px one so detail survives.
  function spotifyId(src) {
    var m = /\/image\/ab67616d0000[0-9a-f]{4}([0-9a-f]{24})/.exec(src);
    return m ? m[1] : null;
  }
  function bigger(src) {
    return src.replace(/(\/image\/ab67616d0000)[0-9a-f]{4}/, '$11e02');
  }

  function load(src, done) {
    if (cache[src]) return done(cache[src]);
    var img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = function () {
      try {
        var a = analyse(img, presets[spotifyId(src)] || 'auto');
        if (presetsReady) cache[src] = a;   // otherwise redo once presets arrive
        done(a);
      }
      catch (e) { /* tainted canvas: no preview */ }
    };
    img.src = bigger(src);
  }

  function analyse(img, preset) {
    wctx.drawImage(img, 0, 0, S, S);
    var px = wctx.getImageData(0, 0, S, S).data;
    var n = S * S, R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n), L = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      R[i] = px[i * 4]; G[i] = px[i * 4 + 1]; B[i] = px[i * 4 + 2];
      L[i] = (0.2126 * R[i] + 0.7152 * G[i] + 0.0722 * B[i]) / 255;
    }

    // A preset can be a full description, or "auto" plus a correction
    // (flip: wheels turn the other way, for a vehicle facing left).
    var p = preset === 'auto' || preset.auto ? (window.asciiAuto ? window.asciiAuto(R, G, B, L, S) : {}) : preset;
    if (preset.flip && p.spin) p.spin.forEach(function (s) { s.speed = -s.speed; });
    var flow = p.flow && p.flow.amp > 0 ? p.flow : null;
    var still = p.still || [], spin = p.spin || [], sway = p.sway || [];
    var pulses = (p.pulse || []).map(measurePath);

    var cells = [];
    for (var y = 0; y < ROWS; y++) {
      for (var x = 0; x < COLS; x++) {
        var u = (x + 0.5) / COLS, v = (y + 0.5) / ROWS;
        var c = { u: u, v: v, hold: 1, wake: 0, delay: Math.random() * 220 };
        lineDirection(L, u, v, c);

        // Held still around each subject, swaying more further out, with
        // a rougher wake downstream of it when the preset asks for one.
        still.forEach(function (s) {
          var d = Math.hypot(u - s.x, v - s.y);
          c.hold = Math.min(c.hold, smooth(s.r * 1.02, s.r * 1.7, d));
          if (s.wake && flow) {
            var down = (u - s.x) * flow.dir[0] + (v - s.y) * flow.dir[1];
            if (down > 0) c.wake += s.wake * Math.exp(-d / 0.25);
          }
        });

        // Inside something that spins: remember where, in its own units.
        spin.forEach(function (s) {
          var lx = (u - s.x) / s.rx, ly = (v - s.y) / s.ry;
          if (lx * lx + ly * ly > 1) return;
          c.hold = 0;
          if (!hiddenPart(s, lx, ly)) { c.spin = s; c.lx = lx; c.ly = ly; }
        });

        sway.forEach(function (s) {
          var lx = (u - s.x) / s.rx, ly = (v - s.y) / s.ry;
          var w = 1 - smooth(0.6, 1, Math.sqrt(lx * lx + ly * ly));
          if (w > 0) (c.sways = c.sways || []).push({ s: s, w: w });
        });

        // On a pulse line: how far along it this cell sits (0..1).
        pulses.forEach(function (pl) {
          var hit = nearest(pl, u, v);
          if (hit.d < pl.width && c.hold > 0.5) { c.pulse = pl; c.along = hit.t; }
        });

        cells.push(c);
      }
    }
    return { R: R, G: G, B: B, cells: cells, flow: flow };
  }

  // Is this point (in the wheel's own units) in the part cut off by the
  // frame or hidden behind something?
  function hiddenPart(s, lx, ly) {
    return !!s.cut && lx * s.cut.dx + ly * s.cut.dy > s.cut.d;
  }

  // Which way the lines run around a cell (structure tensor of the
  // brightness), and how line-like the area is.
  function lineDirection(L, u, v, c) {
    var cx = Math.round(u * S), cy = Math.round(v * S), rad = 4;
    var jxx = 0, jyy = 0, jxy = 0;
    for (var dy = -rad; dy <= rad; dy++) {
      for (var dx = -rad; dx <= rad; dx++) {
        var sx = clamp(cx + dx, 1, S - 2), sy = clamp(cy + dy, 1, S - 2);
        var gx = L[sy * S + sx + 1] - L[sy * S + sx - 1];
        var gy = L[(sy + 1) * S + sx] - L[(sy - 1) * S + sx];
        jxx += gx * gx; jyy += gy * gy; jxy += gx * gy;
      }
    }
    var th = 0.5 * Math.atan2(2 * jxy, jxx - jyy);   // across the lines
    var tr = jxx + jyy;
    var coh = tr > 1e-4 ? Math.sqrt((jxx - jyy) * (jxx - jyy) + 4 * jxy * jxy) / tr : 0;
    c.nx = Math.cos(th); c.ny = Math.sin(th);
    c.sway = coh * Math.min(1, tr * 6);
  }

  function measurePath(p) {
    var pts = p.points, len = [0];
    for (var i = 1; i < pts.length; i++) {
      len.push(len[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    }
    return { pts: pts, len: len, total: len[len.length - 1] || 1, width: p.width || 0.02, period: p.period || 2.4 };
  }

  function nearest(pl, u, v) {
    var best = { d: Infinity, t: 0 };
    for (var i = 1; i < pl.pts.length; i++) {
      var a = pl.pts[i - 1], b = pl.pts[i];
      var ex = b[0] - a[0], ey = b[1] - a[1], l2 = ex * ex + ey * ey || 1e-9;
      var k = clamp(((u - a[0]) * ex + (v - a[1]) * ey) / l2, 0, 1);
      var d = Math.hypot(u - a[0] - ex * k, v - a[1] - ey * k);
      if (d < best.d) best = { d: d, t: (pl.len[i - 1] + k * Math.sqrt(l2)) / pl.total };
    }
    return best;
  }

  // Bilinear sample of the working cover, clamped to its edges.
  function sample(R, G, B, x, y) {
    x = clamp(x, 0, S - 1.001); y = clamp(y, 0, S - 1.001);
    var x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
    var i = y0 * S + x0, j = i + S;
    function mix(A) {
      return (A[i] * (1 - fx) + A[i + 1] * fx) * (1 - fy) + (A[j] * (1 - fx) + A[j + 1] * fx) * fy;
    }
    return [mix(R), mix(G), mix(B)];
  }

  function clamp(a, lo, hi) { return a < lo ? lo : a > hi ? hi : a; }
  function smooth(a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }

  /* ---------- drawing ---------- */

  var current = null, art = null, start = 0, raf = 0, last = 0;

  function draw(now) {
    raf = calm ? 0 : requestAnimationFrame(draw);
    if (!calm && now - last < 1000 / FPS) return;
    last = now;
    var t = calm ? 1e9 : now - start;
    var sec = calm ? 0 : t / 1000;
    var fl = art.flow;
    var amp = fl ? fl.amp : 1.1;

    ctx.clearRect(0, 0, W, H);
    for (var k = 0; k < art.cells.length; k++) {
      var c = art.cells[k];
      var x = (k % COLS), y = (k / COLS) | 0;
      var cx = x * CW + CW / 2, cy = y * CH + CH / 2;

      // Scramble in along a diagonal sweep, in the site's pink.
      var settle = (x + y * 2) * 4 + c.delay;
      if (!calm && t < settle) {
        if (t > settle - 200) {
          ctx.fillStyle = '#C60078';
          ctx.fillText(NOISE.charAt((Math.random() * NOISE.length) | 0), cx, cy);
        }
        continue;
      }

      var sx = c.u, sy = c.v;
      if (c.spin) {
        // Turn the contents of the wheel (or record, or sun) about its centre.
        // Reading from the point turned back by the angle shows the picture
        // turned forward by it, so the sign is flipped here: a positive
        // speed turns the picture clockwise on screen.
        var ang = -sec * c.spin.speed * TAU, co = Math.cos(ang), si = Math.sin(ang);
        var rx = c.lx * co - c.ly * si, ry = c.lx * si + c.ly * co;
        // Turning would bring in the hidden part: take the opposite side,
        // which is on show, so the frame never rotates into the wheel.
        if (hiddenPart(c.spin, rx, ry)) { rx = -rx; ry = -ry; }
        if (!hiddenPart(c.spin, rx, ry)) {
          sx = c.spin.x + rx * c.spin.rx;
          sy = c.spin.y + ry * c.spin.ry;
        }
      } else if (!c.pulse) {
        // Sway across the lines with a wave that travels along them (or
        // along the preset's current), so the lines look like they flow.
        var along = fl ? c.u * fl.dir[0] + c.v * fl.dir[1] : c.u * -c.ny + c.v * c.nx;
        var off = amp * c.sway * c.hold * (1 + c.wake) * Math.sin(along * 14 - sec * 2.6 + c.v * 3) / S;
        sx += c.nx * off; sy += c.ny * off;
        if (c.sways) {
          for (var q = 0; q < c.sways.length; q++) {
            var s = c.sways[q].s;
            sx += s.amp * c.sways[q].w * Math.sin(sec * s.speed * TAU + c.v * 6) / S;
          }
        }
      }

      var col = sample(art.R, art.G, art.B, sx * S, sy * S);
      var r = col[0], g = col[1], b = col[2];
      var lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

      if (c.pulse && !calm) {
        // A light running along the line, start to end, then again.
        var pos = ((sec / c.pulse.period) % 1) * 1.3 - 0.15;
        var glow = Math.exp(-Math.pow((c.along - pos) / 0.06, 2));
        r += (255 - r) * glow; g += (240 - g) * glow * 0.9; b += (200 - b) * glow * 0.6;
        lum = Math.min(1, lum + glow * 0.6);
      }

      var ch = RAMP.charAt(Math.round(Math.pow(lum, 0.8) * (RAMP.length - 1)));
      if (ch === ' ') continue;
      // Brighten a touch so dark covers still read on the dark panel.
      ctx.fillStyle = 'rgb(' + lift(r) + ',' + lift(g) + ',' + lift(b) + ')';
      ctx.fillText(ch, cx, cy);
    }
  }

  function lift(c) { return Math.round(Math.min(255, c * 1.15 + 18)); }

  function show(el, e) {
    var src = el.getAttribute('data-ascii');
    current = el;
    cap.textContent = el.getAttribute('data-ascii-title') || '';
    move(e);
    load(src, function (a) {
      if (current !== el) return;
      art = a;
      cancelAnimationFrame(raf);
      start = performance.now();
      last = 0;
      draw(start);
      box.classList.add('is-on');
    });
  }

  function hide() {
    current = null;
    cancelAnimationFrame(raf);
    box.classList.remove('is-on');
  }

  // Sit below and to the right of the pointer, flipping to stay on screen.
  function move(e) {
    var w = box.offsetWidth, h = box.offsetHeight;
    var x = e.clientX + 16, y = e.clientY + 20;
    if (x + w > innerWidth - 12) x = e.clientX - w - 16;
    if (y + h > innerHeight - 12) y = e.clientY - h - 20;
    box.style.transform = 'translate(' + Math.max(12, x) + 'px,' + Math.max(12, y) + 'px)';
  }

  // Delegated, since the songs are added after the Spotify fetch returns.
  document.addEventListener('pointerover', function (e) {
    if (e.pointerType !== 'mouse') return;
    var el = e.target.closest && e.target.closest('[data-ascii]');
    if (el && el !== current) show(el, e);
  });
  document.addEventListener('pointerout', function (e) {
    if (!current) return;
    if (!e.relatedTarget || !current.contains(e.relatedTarget)) hide();
  });
  document.addEventListener('pointermove', function (e) { if (current) move(e); });
  addEventListener('scroll', hide, { passive: true });
})();
