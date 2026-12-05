/* Hovering a song (anything with [data-ascii]) shows its album cover
   redrawn as animated ASCII next to the pointer. The characters scramble
   in, settle into the cover, then ripple gently while you hover.
   Mouse only; touch and keyboard users just follow the link. */
(function () {
  'use strict';

  if (!matchMedia('(hover: hover) and (pointer: fine)').matches) return;

  var COLS = 44, ROWS = 22;           // characters are ~2:1, so this reads square
  var CW = 6, CH = 12;                // cell size in CSS pixels
  var RAMP = ' .\'`^,:;Il!i><~+_-?][}{1)(|/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$';
  var NOISE = '!<>-_\\/[]{}=+*^?#@$%&';
  var calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  var box = document.createElement('div');
  box.className = 'ascii';
  box.setAttribute('aria-hidden', 'true');
  var canvas = document.createElement('canvas');
  var dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = COLS * CW * dpr;
  canvas.height = ROWS * CH * dpr;
  canvas.style.width = COLS * CW + 'px';
  canvas.style.height = ROWS * CH + 'px';
  var cap = document.createElement('span');
  cap.className = 'ascii__cap';
  box.appendChild(canvas);
  box.appendChild(cap);
  document.body.appendChild(box);

  var ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'center';

  // Sample a cover down to one pixel per character: colour + brightness.
  var sampler = document.createElement('canvas');
  sampler.width = COLS; sampler.height = ROWS;
  var sctx = sampler.getContext('2d', { willReadFrequently: true });
  var cache = {};

  function load(src, done) {
    if (cache[src]) return done(cache[src]);
    var img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = function () {
      try {
        sctx.clearRect(0, 0, COLS, ROWS);
        sctx.drawImage(img, 0, 0, COLS, ROWS);
        var px = sctx.getImageData(0, 0, COLS, ROWS).data;
        var cells = [];
        for (var i = 0; i < COLS * ROWS; i++) {
          var r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
          var lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
          // Lift dark colours a little so they stay visible on the dark panel.
          var k = 0.35 + 0.65 * (1 - lum) * 0.6;
          cells.push({
            lum: lum,
            color: 'rgb(' + lift(r, k) + ',' + lift(g, k) + ',' + lift(b, k) + ')',
            delay: Math.random() * 260
          });
        }
        cache[src] = cells;
        done(cells);
      } catch (e) { /* tainted canvas: no preview */ }
    };
    img.src = src;
  }

  function lift(c, k) { return Math.round(c + (255 - c) * k * 0.5); }

  function glyph(lum) {
    var i = Math.round(Math.max(0, Math.min(1, lum)) * (RAMP.length - 1));
    return RAMP.charAt(i);
  }

  var current = null, cells = null, start = 0, raf = 0;

  function frame(now) {
    var t = now - start;
    ctx.clearRect(0, 0, COLS * CW, ROWS * CH);
    for (var y = 0; y < ROWS; y++) {
      for (var x = 0; x < COLS; x++) {
        var c = cells[y * COLS + x];
        // A diagonal sweep reveals the cover, each cell a little jittered.
        var settle = (x + y * 2) * 9 + c.delay;
        var ch, color = c.color;
        if (!calm && t < settle) {
          if (t < settle - 220) continue;
          ch = NOISE.charAt((Math.random() * NOISE.length) | 0);
          color = '#C60078';
        } else {
          // Once settled, a slow wave nudges brightness so it shimmers.
          var wave = calm ? 0 : Math.sin(x * 0.35 + y * 0.6 - t / 380) * 0.09;
          ch = glyph(c.lum + wave);
        }
        if (ch === ' ') continue;
        ctx.fillStyle = color;
        ctx.fillText(ch, x * CW + CW / 2, y * CH);
      }
    }
    if (!calm) raf = requestAnimationFrame(frame);
  }

  function show(el, e) {
    var src = el.getAttribute('data-ascii');
    current = el;
    cap.textContent = el.getAttribute('data-ascii-title') || '';
    move(e);
    load(src, function (c) {
      if (current !== el) return;
      cells = c;
      cancelAnimationFrame(raf);
      start = performance.now();
      frame(start);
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
