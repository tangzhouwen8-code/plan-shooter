(function () {
  "use strict";

  const W = 480;
  const H = 720;
  /** Fixed vertical lane (horizontal-only movement). */
  const PLAYER_BASE_Y = H - 94;

  const canvas = document.getElementById("game");
  const ctx = canvas.getContext("2d");
  const elScore = document.getElementById("score");
  const elLives = document.getElementById("lives");
  const elWave = document.getElementById("wave");
  const elFinalScore = document.getElementById("finalScore");
  const overlayStart = document.getElementById("overlay");
  const overlayGameOver = document.getElementById("gameover");
  const btnStart = document.getElementById("btnStart");
  const btnAgain = document.getElementById("btnAgain");
  const bgmEl = document.getElementById("bgm");

  const bgImg = new Image();
  bgImg.src = "bg.png";

  const playerImg = new Image();
  playerImg.src = "player.png";
  /** Canvas with white background removed (draw this instead of raw img when ready). */
  let playerSheet = null;
  /** On-screen sprite size (preserves aspect ratio). */
  let playerDrawW = 78;
  let playerDrawH = 104;
  /** Vertical fraction from sprite top to collision center (torso). */
  const PLAYER_TORSO_Y = 0.37;

  function buildPlayerCutout(img) {
    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    const c = document.createElement("canvas");
    c.width = nw;
    c.height = nh;
    const x = c.getContext("2d", { willReadFrequently: true });
    x.drawImage(img, 0, 0);
    const id = x.getImageData(0, 0, nw, nh);
    const d = id.data;
    const tol = 38;
    const visited = new Uint8Array(nw * nh);
    const stack = [];

    function match(pi) {
      const i = pi * 4;
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      return r >= 255 - tol && g >= 255 - tol && b >= 255 - tol;
    }

    function push(pi) {
      if (pi < 0 || pi >= nw * nh || visited[pi]) return;
      if (!match(pi)) return;
      visited[pi] = 1;
      stack.push(pi);
    }

    for (let xx = 0; xx < nw; xx++) {
      push(xx);
      push((nh - 1) * nw + xx);
    }
    for (let yy = 0; yy < nh; yy++) {
      push(yy * nw);
      push(yy * nw + (nw - 1));
    }

    while (stack.length) {
      const pi = stack.pop();
      const i = pi * 4;
      d[i + 3] = 0;
      const cx = pi % nw;
      const cy = (pi / nw) | 0;
      if (cx + 1 < nw) push(pi + 1);
      if (cx > 0) push(pi - 1);
      if (cy + 1 < nh) push(pi + nw);
      if (cy > 0) push(pi - nw);
    }

    x.putImageData(id, 0, 0);
    return c;
  }

  playerImg.onload = () => {
    playerSheet = buildPlayerCutout(playerImg);
    const nh = playerImg.naturalHeight;
    const maxH = 114;
    const sc = maxH / nh;
    playerDrawH = maxH;
    playerDrawW = playerImg.naturalWidth * sc;
  };

  if (bgmEl) bgmEl.volume = 0.38;

  let sfxCtx = null;

  function sfxAudioCtx() {
    if (!sfxCtx) sfxCtx = new (window.AudioContext || window.webkitAudioContext)();
    return sfxCtx;
  }

  function resumeSfxCtx() {
    try {
      const c = sfxAudioCtx();
      if (c.state === "suspended") c.resume();
    } catch (_) {}
  }

  function sfxEnemyHit() {
    try {
      resumeSfxCtx();
      const c = sfxAudioCtx();
      const t = c.currentTime;
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = "triangle";
      o.frequency.setValueAtTime(620, t);
      o.frequency.exponentialRampToValueAtTime(1680, t + 0.055);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.13, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
      o.connect(g);
      g.connect(c.destination);
      o.start(t);
      o.stop(t + 0.11);
    } catch (_) {}
  }

  function sfxPlayerHurt() {
    try {
      resumeSfxCtx();
      const c = sfxAudioCtx();
      const t = c.currentTime;
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = "sawtooth";
      o.frequency.setValueAtTime(200, t);
      o.frequency.exponentialRampToValueAtTime(72, t + 0.2);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.17, t + 0.025);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.26);
      o.connect(g);
      g.connect(c.destination);
      o.start(t);
      o.stop(t + 0.27);
    } catch (_) {}
  }

  function syncBgm() {
    if (!bgmEl) return;
    const want = state.phase === "play" && !state.paused;
    if (want && bgmEl.paused) bgmEl.play().catch(() => {});
    if (!want && !bgmEl.paused) bgmEl.pause();
  }

  /** Physical keys (stable across keyboard layouts / IME). */
  const keysDown = new Set();

  /** Touch: move toward finger position in canvas coordinates. */
  let touchActive = false;
  let touchCanvasX = 0;
  let touchCanvasY = 0;

  function clientToCanvas(clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    const sx = W / r.width;
    const sy = H / r.height;
    return {
      x: (clientX - r.left) * sx,
      y: (clientY - r.top) * sy,
    };
  }

  function focusGameCanvas() {
    try {
      canvas.focus({ preventScroll: true });
    } catch (_) {
      canvas.focus();
    }
  }

  const state = {
    phase: "title",
    score: 0,
    lives: 3,
    wave: 1,
    paused: false,
    player: null,
    bullets: [],
    enemyBullets: [],
    enemies: [],
    particles: [],
    stars: [],
    spawnTimer: 0,
    difficulty: 1,
    shake: 0,
    frame: 0,
  };

  function clamp(v, a, b) {
    return Math.max(a, Math.min(b, v));
  }

  function rand(a, b) {
    return a + Math.random() * (b - a);
  }

  function initStars() {
    state.stars.length = 0;
    for (let i = 0; i < 22; i++) {
      state.stars.push({
        x: Math.random() * W,
        y: Math.random() * H,
        s: rand(0.35, 1.4),
        sp: rand(0.12, 0.55),
      });
    }
  }

  function resetGame() {
    state.phase = "play";
    state.score = 0;
    state.lives = 3;
    state.wave = 1;
    state.paused = false;
    state.difficulty = 1;
    state.spawnTimer = 0;
    state.shake = 0;
    state.frame = 0;
    state.bullets.length = 0;
    state.enemyBullets.length = 0;
    state.enemies.length = 0;
    state.particles.length = 0;
    state.player = {
      x: W / 2,
      y: PLAYER_BASE_Y,
      w: 34,
      h: 40,
      vx: 0,
      vy: 0,
      fireCd: 0,
      invuln: 0,
    };
    initStars();
    overlayStart.classList.add("hidden");
    overlayGameOver.classList.add("hidden");
    syncHud();
    focusGameCanvas();
    resumeSfxCtx();
    syncBgm();
  }

  function syncHud() {
    elScore.textContent = String(state.score);
    elLives.textContent = String(state.lives);
    elWave.textContent = String(state.wave);
  }

  function gameOver() {
    state.phase = "over";
    elFinalScore.textContent = String(state.score);
    overlayGameOver.classList.remove("hidden");
    syncBgm();
  }

  function spawnEnemy() {
    const tier = Math.random() < 0.15 + state.difficulty * 0.05 ? 2 : 1;
    const w = tier === 2 ? 52 : 38;
    const h = tier === 2 ? 46 : 34;
    state.enemies.push({
      x: rand(w / 2 + 8, W - w / 2 - 8),
      y: -h,
      w,
      h,
      vy: rand(0.8, 1.4) * (0.85 + state.difficulty * 0.12),
      vx: rand(-0.35, 0.35) * state.difficulty,
      hp: tier,
      tier,
      shootCd: rand(40, 120) / state.difficulty,
      rot: rand(0, Math.PI * 2),
      spin: rand(-0.035, 0.035),
    });
  }

  function explode(x, y, color, n) {
    for (let i = 0; i < n; i++) {
      const a = rand(0, Math.PI * 2);
      const sp = rand(1, 4);
      state.particles.push({
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life: rand(12, 28),
        maxLife: 28,
        color,
      });
    }
  }

  function hurtPlayer() {
    if (state.player.invuln > 0) return;
    sfxPlayerHurt();
    state.lives -= 1;
    state.shake = 12;
    state.player.invuln = 90;
    explode(state.player.x, state.player.y, "#6cf", 18);
    syncHud();
    if (state.lives <= 0) gameOver();
  }

  function rectsOverlap(a, b) {
    return (
      Math.abs(a.x - b.x) < (a.w + b.w) / 2 &&
      Math.abs(a.y - b.y) < (a.h + b.h) / 2
    );
  }

  function updateKeys() {
    let mx = 0;
    if (keysDown.has("ArrowLeft") || keysDown.has("KeyA")) mx -= 1;
    if (keysDown.has("ArrowRight") || keysDown.has("KeyD")) mx += 1;
    if (touchActive && state.player) {
      const dx = touchCanvasX - state.player.x;
      if (Math.abs(dx) > 8) mx = clamp(dx / 72, -1, 1);
    }
    const speed = 5.35;
    state.player.vx = mx * speed;
    state.player.vy = 0;
  }

  function tryShoot() {
    if (state.player.fireCd > 0) return;
    state.player.fireCd = 8;
    const top = state.player.y - playerDrawH * PLAYER_TORSO_Y;
    state.bullets.push({
      x: state.player.x,
      y: top - 10,
      w: 6,
      h: 16,
      vy: -11,
    });
  }

  function update(dt) {
    if (state.phase === "play") syncBgm();

    const starMul =
      state.phase === "play" && !state.paused
        ? 1 + state.difficulty * 0.05
        : 0.22;
    for (const s of state.stars) {
      s.y += s.sp * starMul;
      if (s.y > H + 4) {
        s.y = -4;
        s.x = Math.random() * W;
      }
    }

    if (state.phase !== "play" || state.paused) return;

    state.frame++;
    state.difficulty = 1 + state.wave * 0.22;
    if (state.player.invuln > 0) state.player.invuln--;

    updateKeys();
    const p = state.player;
    const halfVisW = playerDrawW / 2;
    p.x = clamp(p.x + p.vx, halfVisW + 4, W - halfVisW - 4);
    p.y = PLAYER_BASE_Y;

    if (p.fireCd > 0) p.fireCd--;
    else tryShoot();

    const spawnEvery = clamp(55 - state.wave * 4, 18, 55);
    state.spawnTimer++;
    if (state.spawnTimer >= spawnEvery) {
      state.spawnTimer = 0;
      spawnEnemy();
    }

    if (state.score >= state.wave * 400) {
      state.wave++;
      syncHud();
    }

    for (let i = state.bullets.length - 1; i >= 0; i--) {
      const b = state.bullets[i];
      b.y += b.vy;
      if (b.y < -20) state.bullets.splice(i, 1);
    }

    for (let i = state.enemyBullets.length - 1; i >= 0; i--) {
      const b = state.enemyBullets[i];
      b.y += b.vy;
      b.x += b.vx || 0;
      if (b.y > H + 30 || b.x < -20 || b.x > W + 20) {
        state.enemyBullets.splice(i, 1);
        continue;
      }
      if (rectsOverlap(b, p)) {
        state.enemyBullets.splice(i, 1);
        hurtPlayer();
      }
    }

    for (let i = state.enemies.length - 1; i >= 0; i--) {
      const e = state.enemies[i];
      e.y += e.vy;
      e.x += e.vx + Math.sin(state.frame * 0.04 + i) * 0.15;
      e.x = clamp(e.x, e.w / 2 + 2, W - e.w / 2 - 2);
      e.rot += e.spin;

      e.shootCd--;
      if (e.shootCd <= 0 && e.y > 40 && e.y < H - 120) {
        e.shootCd = rand(70, 140) / state.difficulty;
        const toward = (p.x - e.x) * 0.02;
        state.enemyBullets.push({
          x: e.x,
          y: e.y + e.h / 2,
          w: 8,
          h: 14,
          vy: rand(2.5, 3.8) + state.difficulty * 0.2,
          vx: clamp(toward, -2.2, 2.2),
        });
      }

      if (e.y > H + 60) {
        state.enemies.splice(i, 1);
        continue;
      }

      if (rectsOverlap(e, p) && p.invuln <= 0) {
        state.enemies.splice(i, 1);
        explode(e.x, e.y, "#f88", 22);
        hurtPlayer();
        continue;
      }

      for (let j = state.bullets.length - 1; j >= 0; j--) {
        const b = state.bullets[j];
        if (!rectsOverlap(b, e)) continue;
        state.bullets.splice(j, 1);
        e.hp--;
        sfxEnemyHit();
        explode(e.x, e.y, "#fc6", 8);
        if (e.hp <= 0) {
          state.score += e.tier === 2 ? 35 : 15;
          explode(e.x, e.y, "#f66", 16);
          state.enemies.splice(i, 1);
          syncHud();
        }
        break;
      }
    }

    for (let i = state.particles.length - 1; i >= 0; i--) {
      const q = state.particles[i];
      q.x += q.vx;
      q.y += q.vy;
      q.vy += 0.08;
      q.life--;
      if (q.life <= 0) state.particles.splice(i, 1);
    }

    if (state.shake > 0) state.shake *= 0.88;
  }

  function drawPlayer() {
    const p = state.player;
    const flash = p.invuln > 0 && Math.floor(state.frame / 4) % 2 === 0;
    const top = p.y - playerDrawH * PLAYER_TORSO_Y;
    const wag = Math.sin(state.frame * 0.06) * 0.022;

    ctx.save();
    if (flash) ctx.globalAlpha = 0.45;

    const sheet = playerSheet;
    if (sheet || (playerImg.complete && playerImg.naturalWidth > 0)) {
      const src = sheet || playerImg;
      ctx.translate(p.x, top + playerDrawH * 0.52);
      ctx.rotate(wag);
      ctx.drawImage(
        src,
        -playerDrawW / 2,
        -playerDrawH * 0.52,
        playerDrawW,
        playerDrawH
      );
    } else {
      ctx.translate(p.x, p.y);
      ctx.fillStyle = "#4ec8ff";
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
    }

    ctx.restore();
  }

  function drawBackground() {
    if (bgImg.complete && bgImg.naturalWidth > 0) {
      const iw = bgImg.naturalWidth;
      const ih = bgImg.naturalHeight;
      const scale = Math.max(W / iw, H / ih);
      const dw = iw * scale;
      const dh = ih * scale;
      const dx = (W - dw) / 2;
      const dy = (H - dh) / 2;
      ctx.drawImage(bgImg, dx, dy, dw, dh);
    } else {
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, "#0d1530");
      g.addColorStop(1, "#060a14");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.fillStyle = "rgba(6, 10, 26, 0.28)";
    ctx.fillRect(0, 0, W, H);
  }

  function starPath(cx, cy, spikes, outerR, innerR, rotation) {
    ctx.beginPath();
    const step = Math.PI / spikes;
    for (let i = 0; i < spikes * 2; i++) {
      const r = i % 2 === 0 ? outerR : innerR;
      const a = rotation + i * step - Math.PI / 2;
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }

  function drawEnemy(e) {
    const outer = Math.min(e.w, e.h) * 0.48;
    const inner = outer * 0.42;
    const pulse = 1 + Math.sin(state.frame * 0.12 + e.x * 0.05) * 0.06;

    ctx.save();
    ctx.translate(e.x, e.y);
    ctx.rotate(e.rot);

    if (e.tier === 2) {
      ctx.shadowColor = "rgba(255, 200, 90, 0.65)";
      ctx.shadowBlur = 14;
      const g = ctx.createRadialGradient(0, 0, 2, 0, 0, outer * 1.2);
      g.addColorStop(0, "#fff6c8");
      g.addColorStop(0.45, "#ffc94a");
      g.addColorStop(1, "#d97800");
      ctx.fillStyle = g;
      starPath(0, 0, 5, outer * pulse, inner * pulse, 0);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = "rgba(120, 60, 0, 0.55)";
      ctx.lineWidth = 2;
      starPath(0, 0, 5, outer * pulse, inner * pulse, 0);
      ctx.stroke();
    } else {
      const g = ctx.createRadialGradient(0, 0, 2, 0, 0, outer);
      g.addColorStop(0, "#fff9dd");
      g.addColorStop(0.55, "#ffe566");
      g.addColorStop(1, "#e8a020");
      ctx.fillStyle = g;
      starPath(0, 0, 5, outer * pulse, inner * pulse, 0);
      ctx.fill();
      ctx.strokeStyle = "rgba(180, 100, 20, 0.45)";
      ctx.lineWidth = 1.5;
      starPath(0, 0, 5, outer * pulse, inner * pulse, 0);
      ctx.stroke();
    }

    ctx.restore();
  }

  function draw() {
    ctx.save();
    if (state.shake > 0.5) {
      const s = state.shake * 0.35;
      ctx.translate(rand(-s, s), rand(-s, s));
    }

    drawBackground();

    ctx.fillStyle = "rgba(200, 230, 255, 0.35)";
    for (const s of state.stars) {
      ctx.globalAlpha = 0.08 + s.s * 0.06;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.s * 0.45, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    if (state.phase === "play") {
      for (const e of state.enemies) drawEnemy(e);

      ctx.shadowColor = "rgba(140, 240, 255, 0.95)";
      ctx.shadowBlur = 14;
      ctx.fillStyle = "#d8fbff";
      for (const b of state.bullets) {
        ctx.fillRect(b.x - b.w / 2, b.y - b.h / 2, b.w, b.h);
      }
      ctx.shadowBlur = 0;

      ctx.fillStyle = "#f66";
      for (const b of state.enemyBullets) {
        ctx.shadowColor = "#f44";
        ctx.shadowBlur = 8;
        ctx.fillRect(b.x - b.w / 2, b.y - b.h / 2, b.w, b.h);
      }
      ctx.shadowBlur = 0;

      drawPlayer();

      for (const q of state.particles) {
        const t = q.life / q.maxLife;
        ctx.globalAlpha = clamp(t, 0, 1);
        ctx.fillStyle = q.color;
        ctx.fillRect(q.x - 2, q.y - 2, 4, 4);
      }
      ctx.globalAlpha = 1;

      if (state.paused) {
        ctx.fillStyle = "rgba(0,0,0,0.45)";
        ctx.fillRect(0, 0, W, H);
        ctx.fillStyle = "#fff";
        ctx.font = "bold 28px system-ui,sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("暂停 · 按 P 继续", W / 2, H / 2);
      }
    }

    ctx.restore();
  }

  let last = performance.now();
  function loop(now) {
    const dt = Math.min(32, now - last);
    last = now;
    update(dt);
    draw();
    requestAnimationFrame(loop);
  }

  function shouldPreventGameKeys(e) {
    if (state.phase !== "play" || state.paused) return false;
    return (
      ["ArrowLeft", "ArrowRight", "KeyA", "KeyD"].includes(e.code) &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey
    );
  }

  window.addEventListener(
    "keydown",
    (e) => {
      keysDown.add(e.code);
      if (e.code === "KeyP" && state.phase === "play") {
        state.paused = !state.paused;
        e.preventDefault();
      }
      if (shouldPreventGameKeys(e)) e.preventDefault();
    },
    true
  );

  window.addEventListener(
    "keyup",
    (e) => {
      keysDown.delete(e.code);
      if (shouldPreventGameKeys(e)) e.preventDefault();
    },
    true
  );

  window.addEventListener("blur", () => keysDown.clear());

  btnStart.addEventListener("click", resetGame);
  btnAgain.addEventListener("click", resetGame);

  canvas.addEventListener(
    "touchstart",
    (e) => {
      if (state.phase !== "play") return;
      focusGameCanvas();
      touchActive = true;
      const t = e.targetTouches[0] || e.touches[0];
      if (!t) return;
      const p = clientToCanvas(t.clientX, t.clientY);
      touchCanvasX = p.x;
      touchCanvasY = p.y;
    },
    { passive: true }
  );

  canvas.addEventListener(
    "touchmove",
    (e) => {
      if (!touchActive || state.phase !== "play") return;
      const t = e.targetTouches[0] || e.touches[0];
      if (!t) return;
      const p = clientToCanvas(t.clientX, t.clientY);
      touchCanvasX = p.x;
      touchCanvasY = p.y;
      e.preventDefault();
    },
    { passive: false }
  );

  canvas.addEventListener(
    "touchend",
    (e) => {
      if (e.touches.length === 0) touchActive = false;
    },
    { passive: true }
  );

  canvas.addEventListener("touchcancel", () => {
    touchActive = false;
  });

  canvas.addEventListener("mousedown", () => {
    if (state.phase === "play") focusGameCanvas();
  });

  document.addEventListener("visibilitychange", () => {
    if (!bgmEl) return;
    if (document.hidden) bgmEl.pause();
    else if (state.phase === "play" && !state.paused) bgmEl.play().catch(() => {});
  });

  initStars();
  draw();
  requestAnimationFrame(loop);
})();
