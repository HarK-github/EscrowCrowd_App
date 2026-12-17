// Accord landing: sticky nav, ASCII hands, scroll reveals, and parallax.
(() => {
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const mobile = window.matchMedia('(max-width: 860px)');

  // ─── ASCII hands ──────────────────────────────────────────────────────────
  // Hand art from hands.js: '.' is empty, '0'-'9' are pale shade levels and 'a'-'j'
  // orange ones. Each level maps to a glyph on the ramp and an opacity. Painted once per
  // resize; scroll and float motion move the canvases, not the glyphs.
  const RAMP = ' .,:;i1tfLCG08@';
  const hands = [
    { el: document.querySelector('.hand__art--left'), grid: window.ASCII_HAND_LEFT },
    { el: document.querySelector('.hand__art--right'), grid: window.ASCII_HAND_RIGHT },
  ];

  function paintHands() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    for (const { el, grid } of hands) {
      if (!el || !grid) continue;
      const rows = grid.length;
      const cols = grid[0].length;
      const cssW = el.parentElement.clientWidth;
      const cellW = cssW / cols;
      const cellH = cellW * 1.18;
      el.width = Math.round(cssW * dpr);
      el.height = Math.round(rows * cellH * dpr);
      const ctx = el.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = `500 ${Math.max(5.5, cellW * 1.38).toFixed(1)}px monospace`;
      ctx.textBaseline = 'top';
      for (let r = 0; r < rows; r++) {
        const line = grid[r];
        for (let c = 0; c < cols; c++) {
          const ch = line.charCodeAt(c);
          if (ch === 46) continue; // '.'
          const warm = ch >= 97;
          const lvl = warm ? ch - 97 : ch - 48;
          const glyph = RAMP[Math.min(RAMP.length - 1, Math.max(1, Math.round((lvl / 9) * (RAMP.length - 1))))];
          const alpha = 0.18 + (lvl / 9) * 0.72;
          ctx.fillStyle = warm
            ? `rgba(232, 176, 75, ${Math.min(0.88, alpha * 0.92).toFixed(3)})`
            : `rgba(226, 226, 232, ${Math.min(0.82, alpha * 0.8).toFixed(3)})`;
          ctx.fillText(glyph, c * cellW, r * cellH);
        }
      }
    }
  }
  paintHands();

  // ─── Reveal on scroll ─────────────────────────────────────────────────────
  const revealables = document.querySelectorAll('.reveal');
  if (reduceMotion || !('IntersectionObserver' in window)) {
    revealables.forEach((el) => el.classList.add('is-in'));
  } else {
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-in');
            io.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.15, rootMargin: '0px 0px -40px 0px' }
    );
    revealables.forEach((el) => io.observe(el));
  }

  // ─── Scroll-driven motion ─────────────────────────────────────────────────
  // Eased toward the real scroll position each frame, so motion keeps a little inertia.
  const nav = document.getElementById('nav');
  const heroContent = document.getElementById('heroContent');
  const leftHand = document.querySelector('.hand--left');
  const rightHand = document.querySelector('.hand--right');
  const cards = [...document.querySelectorAll('[data-parallax]')];

  function render(y) {
    nav.classList.toggle('is-scrolled', y > 24);
    if (reduceMotion) return;

    const vh = window.innerHeight;
    const p = Math.min(1, Math.max(0, y / 680));

    // Hands reach toward each other, turn slightly and fade as the hero scrolls away.
    const reach = p * (mobile.matches ? 28 : 96);
    const tilt = p * 5.2;
    const fade = Math.max(0.18, 1 - p * 0.72).toFixed(3);
    leftHand.style.transform = `translate3d(${reach}px, ${p * 78}px, 0) rotate(${tilt}deg)`;
    rightHand.style.transform = `translate3d(${-reach}px, ${p * -48}px, 0) rotate(${-tilt}deg)`;
    leftHand.style.opacity = fade;
    rightHand.style.opacity = fade;

    // Headline sinks and fades under the next section.
    const hp = Math.min(1, y / 580);
    heroContent.style.transform = `translate3d(0, ${(y * 0.5).toFixed(1)}px, 0) scale(${(1 - hp * 0.05).toFixed(4)})`;
    heroContent.style.opacity = Math.max(0, 1 - hp * 1.15).toFixed(3);

    // Cards drift in opposite directions.
    for (const el of cards) {
      if (mobile.matches) {
        el.style.transform = '';
        continue;
      }
      const r = el.getBoundingClientRect();
      if (r.bottom < -200 || r.top > vh + 200) continue;
      const fromCenter = r.top + r.height / 2 - vh / 2;
      el.style.transform = `translate3d(0, ${(-fromCenter * Number(el.dataset.parallax)).toFixed(1)}px, 0)`;
    }
  }

  let target = window.scrollY;
  let current = target;
  let raf = null;
  const step = () => {
    current += (target - current) * 0.14;
    if (Math.abs(target - current) < 0.15) current = target;
    render(current);
    raf = current === target ? null : requestAnimationFrame(step);
  };

  window.addEventListener(
    'scroll',
    () => {
      target = window.scrollY;
      if (!raf) raf = requestAnimationFrame(step);
    },
    { passive: true }
  );

  let resizeRaf = null;
  window.addEventListener('resize', () => {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => {
      paintHands();
      render(window.scrollY);
    });
  });

  render(current);
})();
