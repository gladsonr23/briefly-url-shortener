(() => {
  const canvas = document.querySelector('[data-glyph-field]');
  if (!canvas) return;

  const context = canvas.getContext('2d', { alpha: true });
  if (!context) return;

  const characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#$%&*+=<>?!';
  const accent = [124, 134, 255];
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const state = {
    width: 0,
    height: 0,
    ratio: 1,
    cells: [],
    pointer: { x: -1000, y: -1000, active: false },
    bursts: [],
    time: 0,
    lastFrame: 0,
    raf: 0,
    visible: !document.hidden
  };

  const random = max => Math.floor(Math.random() * max);

  function resize() {
    const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
    state.width = window.innerWidth;
    state.height = window.innerHeight;
    state.ratio = ratio;
    canvas.width = Math.round(state.width * ratio);
    canvas.height = Math.round(state.height * ratio);
    canvas.style.width = `${state.width}px`;
    canvas.style.height = `${state.height}px`;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);

    const cellSize = state.width < 520 ? 27 : 25;
    const columns = Math.ceil(state.width / cellSize);
    const rows = Math.ceil(state.height / cellSize);
    state.cells = [];
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        if (Math.random() > 0.085) continue;
        state.cells.push({
          x: column * cellSize + cellSize / 2,
          y: row * cellSize + cellSize / 2,
          size: cellSize,
          phase: Math.random() * Math.PI * 2,
          drift: 1 + Math.random() * 3,
          alpha: 0.12 + Math.random() * 0.2,
          glyph: characters[random(characters.length)],
          changedAt: Math.random() * 2.5
        });
      }
    }
    draw();
  }

  function draw() {
    const { width, height, time, pointer } = state;
    context.clearRect(0, 0, width, height);
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.font = '12px "JetBrains Mono", ui-monospace, monospace';

    for (const cell of state.cells) {
      const step = Math.floor((time + cell.changedAt) / 2.8);
      if (step !== cell.lastStep) {
        cell.glyph = characters[random(characters.length)];
        cell.lastStep = step;
      }

      const y = (cell.y + time * cell.drift) % (height + cell.size);
      const dx = pointer.x - cell.x;
      const dy = pointer.y - y;
      const distance = Math.hypot(dx, dy);
      const focus = pointer.active ? Math.max(0, 1 - distance / 148) : 0;
      let pulse = 0;
      for (const burst of state.bursts) {
        const age = time - burst.started;
        const ring = age * 210;
        const spread = Math.abs(Math.hypot(cell.x - burst.x, y - burst.y) - ring);
        pulse = Math.max(pulse, Math.max(0, 1 - spread / 42) * Math.max(0, 1 - age / 1.15));
      }

      const twinkle = 0.72 + Math.sin(time * 1.1 + cell.phase) * 0.22;
      const alpha = Math.min(0.58, cell.alpha * twinkle + focus * 0.3 + pulse * 0.34);
      if (alpha < 0.025) continue;
      context.fillStyle = `rgba(${accent[0]}, ${accent[1]}, ${accent[2]}, ${alpha})`;
      context.fillText(cell.glyph, cell.x, y);
    }
  }

  function animate(timestamp) {
    state.raf = 0;
    if (!state.visible || document.hidden) return;
    if (timestamp - state.lastFrame < 32) {
      state.raf = requestAnimationFrame(animate);
      return;
    }
    const elapsed = state.lastFrame ? Math.min((timestamp - state.lastFrame) / 1000, 0.05) : 0;
    state.lastFrame = timestamp;
    if (!reducedMotion.matches) state.time += elapsed;
    state.bursts = state.bursts.filter(burst => state.time - burst.started < 1.15);
    draw();
    state.raf = requestAnimationFrame(animate);
  }

  function wake() {
    if (!state.raf && state.visible && !document.hidden && !reducedMotion.matches) {
      state.raf = requestAnimationFrame(animate);
    } else if (reducedMotion.matches) {
      draw();
    }
  }

  window.addEventListener('resize', resize, { passive: true });
  window.addEventListener('pointermove', event => {
    state.pointer.x = event.clientX;
    state.pointer.y = event.clientY;
    state.pointer.active = true;
    wake();
  }, { passive: true });
  window.addEventListener('pointerdown', event => {
    if (reducedMotion.matches || event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest('a, button, input, textarea, select, label, [role="button"]')) return;
    state.bursts.push({ x: event.clientX, y: event.clientY, started: state.time });
    state.bursts = state.bursts.slice(-4);
    wake();
  });
  document.documentElement.addEventListener('pointerleave', () => {
    state.pointer.active = false;
    wake();
  });
  document.addEventListener('visibilitychange', () => {
    state.visible = !document.hidden;
    state.lastFrame = 0;
    if (state.visible) wake();
    else if (state.raf) {
      cancelAnimationFrame(state.raf);
      state.raf = 0;
    }
  });
  reducedMotion.addEventListener?.('change', () => {
    state.lastFrame = 0;
    if (reducedMotion.matches && state.raf) {
      cancelAnimationFrame(state.raf);
      state.raf = 0;
      draw();
    } else wake();
  });

  resize();
  wake();
})();
