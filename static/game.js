(() => {
  const BEST_SCORE_KEY = "aves_flight_best_score";
  const LOCK_DURATION_SEC = 1.2;

  const canvasWrap = document.getElementById("gameCanvasWrap");
  const canvas = document.getElementById("flightCanvas");
  const startOverlay = document.getElementById("gameStartOverlay");
  const gameOverOverlay = document.getElementById("gameOverOverlay");
  const startBtn = document.getElementById("gameStartBtn");
  const restartBtn = document.getElementById("gameRestartBtn");

  const hudScore = document.getElementById("hudScore");
  const hudLocks = document.getElementById("hudLocks");
  const hudHull = document.getElementById("hudHull");
  const hudBest = document.getElementById("hudBest");
  const goScore = document.getElementById("goScore");
  const goLocks = document.getElementById("goLocks");
  const goBest = document.getElementById("goBest");

  if (!canvas || !canvasWrap) return;
  const ctx = canvas.getContext("2d");

  let width = 360;
  let height = 520;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);

  const game = {
    activeTab: false,
    running: false,
    rafId: null,
    lastTime: 0,
    elapsed: 0,
    gridOffset: 0,
    score: 0,
    bestScore: parseInt(localStorage.getItem(BEST_SCORE_KEY) || "0", 10) || 0,
    locks: 0,
    hull: 100,
    dangerFlash: 0,
    penaltyTimer: 0,
    player: {
      x: 180,
      y: 380,
      targetX: 180,
      targetY: 380,
      vx: 0,
      bank: 0,
      trail: [],
    },
    pointerActive: false,
    keys: { left: false, right: false, up: false, down: false },
    rivals: [],
    zones: [],
    qrTargets: [],
    pulses: [],
    floatTexts: [],
    rivalSpawnTimer: 0.6,
    zoneSpawnTimer: 2.4,
    qrSpawnTimer: 5.5,
  };

  hudBest.textContent = String(game.bestScore);

  function resizeCanvas() {
    const rect = canvasWrap.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    width = rect.width;
    height = rect.height;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (!game.running) {
      game.player.x = width * 0.5;
      game.player.y = height * 0.74;
      game.player.targetX = game.player.x;
      game.player.targetY = game.player.y;
      renderFrame();
    } else {
      game.player.x = clamp(game.player.x, 26, width - 26);
      game.player.y = clamp(game.player.y, 48, height - 34);
      game.player.targetX = clamp(game.player.targetX, 26, width - 26);
      game.player.targetY = clamp(game.player.targetY, 48, height - 34);
    }
  }

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function updateHud() {
    hudScore.textContent = String(Math.max(0, Math.floor(game.score)));
    hudLocks.textContent = String(game.locks);
    const hullInt = Math.max(0, Math.ceil(game.hull));
    hudHull.textContent = `${hullInt}%`;
    hudHull.classList.toggle("danger", hullInt <= 35);
    hudBest.textContent = String(game.bestScore);
  }

  function resetState() {
    game.elapsed = 0;
    game.gridOffset = 0;
    game.score = 0;
    game.locks = 0;
    game.hull = 100;
    game.dangerFlash = 0;
    game.penaltyTimer = 0;
    game.player.x = width * 0.5;
    game.player.y = height * 0.75;
    game.player.targetX = game.player.x;
    game.player.targetY = game.player.y;
    game.player.vx = 0;
    game.player.bank = 0;
    game.player.trail = [];
    game.rivals = [];
    game.zones = [];
    game.qrTargets = [];
    game.pulses = [];
    game.floatTexts = [];
    game.rivalSpawnTimer = 0.4;
    game.zoneSpawnTimer = 2.6;
    game.qrSpawnTimer = 5.0;
    updateHud();
  }

  function startGame() {
    resizeCanvas();
    resetState();
    startOverlay.classList.add("hidden");
    gameOverOverlay.classList.add("hidden");
    game.running = true;
    game.lastTime = performance.now();
    scheduleNextFrame();
  }

  function stopLoop() {
    if (game.rafId !== null) {
      cancelAnimationFrame(game.rafId);
      game.rafId = null;
    }
  }

  function endGame() {
    game.running = false;
    stopLoop();
    const finalScore = Math.max(0, Math.floor(game.score));
    if (finalScore > game.bestScore) {
      game.bestScore = finalScore;
      localStorage.setItem(BEST_SCORE_KEY, String(game.bestScore));
    }
    updateHud();
    goScore.textContent = String(finalScore);
    goLocks.textContent = String(game.locks);
    goBest.textContent = String(game.bestScore);
    gameOverOverlay.classList.remove("hidden");
    renderFrame();
  }

  function scheduleNextFrame() {
    if (!game.running || !game.activeTab || document.hidden) {
      stopLoop();
      return;
    }
    game.rafId = requestAnimationFrame(tick);
  }

  function difficultyFactor() {
    return 1 + Math.min(game.score / 2200, 1.8);
  }

  // --- Spawners ---
  function spawnRival() {
    const diff = difficultyFactor();
    const margin = 38;
    const baseX = margin + Math.random() * Math.max(40, width - margin * 2);
    game.rivals.push({
      x: baseX,
      baseX,
      y: -30,
      vy: 72 + Math.random() * 38 * diff,
      amp: 24 + Math.random() * 36 * Math.min(diff, 1.5),
      freq: 1.1 + Math.random() * 1.1 * Math.min(diff, 1.4),
      phase: Math.random() * Math.PI * 2,
      lockProgress: 0,
      locked: false,
    });
  }

  function spawnZone() {
    const diff = difficultyFactor();
    const radius = 44 + Math.random() * 24;
    const x = radius + Math.random() * Math.max(30, width - radius * 2);
    const y = Math.max(radius + 20, Math.min(height * 0.62, radius + Math.random() * (height * 0.48)));
    game.zones.push({
      x,
      y,
      radius,
      vy: 30 + Math.random() * 22 * diff,
      vx: (Math.random() - 0.5) * 26 * diff,
      warnTime: 1.0,
      age: 0,
      active: false,
      life: 5.5 + Math.random() * 2.5,
    });
  }

  function spawnQrTarget() {
    const margin = 42;
    const x = margin + Math.random() * Math.max(40, width - margin * 2);
    game.qrTargets.push({
      x,
      y: -32,
      vy: 96 + difficultyFactor() * 18,
      size: 28,
      pulse: 0,
      collected: false,
    });
  }

  function addPulse(x, y, maxR, color) {
    game.pulses.push({ x, y, r: 8, maxR, color, alpha: 0.9 });
  }

  function addFloatText(x, y, text, color) {
    game.floatTexts.push({ x, y, text, color, life: 1.0, vy: -38 });
  }

  // --- Update Loop ---
  function tick(now) {
    if (!game.running || !game.activeTab || document.hidden) {
      stopLoop();
      return;
    }

    const dt = Math.min((now - game.lastTime) / 1000, 0.05);
    game.lastTime = now;

    update(dt);
    renderFrame();

    if (game.running) {
      scheduleNextFrame();
    }
  }

  function update(dt) {
    const diff = difficultyFactor();
    game.elapsed += dt;
    game.gridOffset = (game.gridOffset + (115 * diff) * dt) % 44;
    game.score += 12 * dt; // Passive survival flight points

    if (game.dangerFlash > 0) {
      game.dangerFlash = Math.max(0, game.dangerFlash - dt * 2.4);
    }

    // Keyboard movement
    const keySpeed = 340;
    if (game.keys.left) game.player.targetX -= keySpeed * dt;
    if (game.keys.right) game.player.targetX += keySpeed * dt;
    if (game.keys.up) game.player.targetY -= keySpeed * dt;
    if (game.keys.down) game.player.targetY += keySpeed * dt;

    game.player.targetX = clamp(game.player.targetX, 26, width - 26);
    game.player.targetY = clamp(game.player.targetY, 54, height - 34);

    // Smooth easing toward target
    const prevX = game.player.x;
    const smooth = 1 - Math.exp(-15 * dt);
    game.player.x += (game.player.targetX - game.player.x) * smooth;
    game.player.y += (game.player.targetY - game.player.y) * smooth;
    game.player.vx = (game.player.x - prevX) / Math.max(dt, 0.001);
    const targetBank = clamp(game.player.vx / 480, -0.35, 0.35);
    game.player.bank += (targetBank - game.player.bank) * Math.min(1, dt * 12);

    // Contrail
    game.player.trail.push({ x: game.player.x, y: game.player.y + 14, alpha: 0.55 });
    for (let i = game.player.trail.length - 1; i >= 0; i--) {
      game.player.trail[i].y += 120 * dt;
      game.player.trail[i].alpha -= dt * 1.4;
      if (game.player.trail[i].alpha <= 0) game.player.trail.splice(i, 1);
    }

    // Spawn timers
    game.rivalSpawnTimer -= dt;
    if (game.rivalSpawnTimer <= 0 && game.rivals.length < 4) {
      spawnRival();
      game.rivalSpawnTimer = Math.max(1.05, 2.3 / diff);
    }

    game.zoneSpawnTimer -= dt;
    if (game.zoneSpawnTimer <= 0 && game.zones.length < 3) {
      spawnZone();
      game.zoneSpawnTimer = Math.max(2.1, 4.4 / diff);
    }

    game.qrSpawnTimer -= dt;
    if (game.qrSpawnTimer <= 0 && game.qrTargets.length < 1) {
      spawnQrTarget();
      game.qrSpawnTimer = 6.5 + Math.random() * 3.5;
    }

    // Forward targeting reticle center
    const reticleX = game.player.x;
    const reticleY = game.player.y - 118;
    const reticleRadius = 52;

    // Update Rivals & Lock-On
    for (let i = game.rivals.length - 1; i >= 0; i--) {
      const r = game.rivals[i];
      r.y += r.vy * dt;
      r.x = clamp(r.baseX + Math.sin(game.elapsed * r.freq + r.phase) * r.amp, 24, width - 24);

      // Check lock-on cone/reticle
      const dxR = r.x - reticleX;
      const dyR = r.y - reticleY;
      const inReticle = Math.hypot(dxR, dyR) <= reticleRadius;
      // Also allow closer forward corridor tracking
      const inCorridor =
        Math.abs(r.x - game.player.x) <= 38 &&
        r.y < game.player.y - 26 &&
        r.y > game.player.y - 175;

      if (inReticle || inCorridor) {
        r.lockProgress += dt / LOCK_DURATION_SEC;
        if (r.lockProgress >= 1) {
          r.locked = true;
          game.score += 500;
          game.locks += 1;
          addPulse(r.x, r.y, 64, "#059669");
          addFloatText(r.x, r.y - 14, "+500 KİLİTLENME", "#059669");
          game.rivals.splice(i, 1);
          continue;
        }
      } else {
        r.lockProgress = Math.max(0, r.lockProgress - dt * 0.65);
      }

      // Direct collision with rival UAV
      const distPlayer = Math.hypot(r.x - game.player.x, r.y - game.player.y);
      if (distPlayer < 24) {
        game.hull -= 34;
        game.dangerFlash = 1;
        addPulse(r.x, r.y, 46, "#DC2626");
        addFloatText(game.player.x, game.player.y - 20, "ÇARPIŞMA", "#DC2626");
        game.rivals.splice(i, 1);
        continue;
      }

      if (r.y > height + 40) {
        game.rivals.splice(i, 1);
      }
    }

    // Update Air Defense Red Zones
    let insideRedZone = false;
    for (let i = game.zones.length - 1; i >= 0; i--) {
      const z = game.zones[i];
      z.age += dt;
      if (z.age >= z.warnTime) {
        z.active = true;
        z.y += z.vy * dt;
        z.x += z.vx * dt;
        if (z.x < z.radius + 8 || z.x > width - z.radius - 8) {
          z.vx *= -1;
        }
      }

      if (z.active) {
        const d = Math.hypot(z.x - game.player.x, z.y - game.player.y);
        if (d < z.radius + 10) {
          insideRedZone = true;
        }
      }

      if (z.age >= z.life || z.y - z.radius > height + 30) {
        game.zones.splice(i, 1);
      }
    }

    if (insideRedZone) {
      game.hull -= 38 * dt;
      game.dangerFlash = Math.max(game.dangerFlash, 0.75);
      game.penaltyTimer -= dt;
      if (game.penaltyTimer <= 0) {
        game.score = Math.max(0, game.score - 5);
        addFloatText(game.player.x, game.player.y - 22, "-5 İHLAL", "#DC2626");
        game.penaltyTimer = 0.35;
      }
    } else {
      game.penaltyTimer = 0;
    }

    // Update Kamikaze QR Targets
    for (let i = game.qrTargets.length - 1; i >= 0; i--) {
      const q = game.qrTargets[i];
      q.y += q.vy * dt;
      q.pulse += dt * 4;

      const d = Math.hypot(q.x - game.player.x, q.y - game.player.y);
      if (d < q.size * 0.9 + 14) {
        game.score += 300;
        addPulse(q.x, q.y, 56, "#00B4D8");
        addFloatText(q.x, q.y - 12, "+300 QR", "#0052CC");
        game.qrTargets.splice(i, 1);
        continue;
      }

      if (q.y > height + 40) {
        game.qrTargets.splice(i, 1);
      }
    }

    // Update Visual Pulses
    for (let i = game.pulses.length - 1; i >= 0; i--) {
      const p = game.pulses[i];
      p.r += (p.maxR - p.r) * Math.min(1, dt * 8) + 28 * dt;
      p.alpha -= dt * 2.1;
      if (p.alpha <= 0) game.pulses.splice(i, 1);
    }

    // Update Floating Texts
    for (let i = game.floatTexts.length - 1; i >= 0; i--) {
      const ft = game.floatTexts[i];
      ft.y += ft.vy * dt;
      ft.life -= dt * 1.15;
      if (ft.life <= 0) game.floatTexts.splice(i, 1);
    }

    // Best score live tracking
    if (Math.floor(game.score) > game.bestScore) {
      game.bestScore = Math.floor(game.score);
    }

    updateHud();

    if (game.hull <= 0) {
      endGame();
    }
  }

  // --- Rendering ---
  function renderFrame() {
    ctx.clearRect(0, 0, width, height);

    // Clean light aviation background
    ctx.fillStyle = "#F8FAFC";
    ctx.fillRect(0, 0, width, height);

    // Subtle tactical scrolling grid
    ctx.strokeStyle = "rgba(0, 82, 204, 0.065)";
    ctx.lineWidth = 1;
    const step = 44;
    ctx.beginPath();
    for (let x = step; x < width; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    for (let y = game.gridOffset - step; y < height; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();

    // Draw Kamikaze QR Targets (ground layer)
    for (const q of game.qrTargets) {
      drawQrTarget(q);
    }

    // Draw Air Defense No-Fly Zones
    for (const z of game.zones) {
      drawZone(z);
    }

    // Draw Forward Targeting Cone & Reticle
    drawTargetingCone();

    // Draw Contrail
    for (let i = 1; i < game.player.trail.length; i++) {
      const a = game.player.trail[i - 1];
      const b = game.player.trail[i];
      ctx.strokeStyle = `rgba(0, 180, 216, ${Math.max(0, b.alpha * 0.55)})`;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    // Draw Rival UAVs & Lock Rings
    for (const r of game.rivals) {
      drawRival(r);
    }

    // Draw AVES Player UAV
    drawPlayerUav(game.player.x, game.player.y, game.player.bank);

    // Draw Pulses
    for (const p of game.pulses) {
      ctx.save();
      ctx.strokeStyle = p.color;
      ctx.globalAlpha = Math.max(0, p.alpha);
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Draw Floating Texts
    for (const ft of game.floatTexts) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, ft.life);
      ctx.fillStyle = ft.color;
      ctx.font = "700 12px Inter, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(ft.text, ft.x, ft.y);
      ctx.restore();
    }

    // Danger flash border when inside red zone or hit
    if (game.dangerFlash > 0) {
      ctx.save();
      ctx.strokeStyle = `rgba(220, 38, 38, ${game.dangerFlash * 0.7})`;
      ctx.lineWidth = 8;
      ctx.strokeRect(4, 4, width - 8, height - 8);
      ctx.restore();
    }
  }

  function drawTargetingCone() {
    const px = game.player.x;
    const py = game.player.y - 16;
    const rx = px;
    const ry = game.player.y - 118;

    const isLocking = game.rivals.some((r) => r.lockProgress > 0.05);
    const coneColor = isLocking ? "rgba(5, 150, 105, 0.14)" : "rgba(0, 82, 204, 0.07)";
    const lineColor = isLocking ? "rgba(5, 150, 105, 0.55)" : "rgba(0, 82, 204, 0.25)";

    ctx.save();
    ctx.fillStyle = coneColor;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(rx - 44, ry - 18);
    ctx.lineTo(rx + 44, ry - 18);
    ctx.closePath();
    ctx.fill();

    // Reticle ring
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.arc(rx, ry, 26, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Reticle crosshair ticks
    ctx.beginPath();
    ctx.moveTo(rx - 32, ry);
    ctx.lineTo(rx - 22, ry);
    ctx.moveTo(rx + 22, ry);
    ctx.lineTo(rx + 32, ry);
    ctx.moveTo(rx, ry - 32);
    ctx.lineTo(rx, ry - 22);
    ctx.moveTo(rx, ry + 22);
    ctx.lineTo(rx, ry + 32);
    ctx.stroke();
    ctx.restore();
  }

  function drawPlayerUav(x, y, bank) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(bank);

    // Subtle shadow
    ctx.fillStyle = "rgba(15, 23, 42, 0.12)";
    ctx.beginPath();
    ctx.moveTo(0, -18 + 5);
    ctx.lineTo(22, 6 + 5);
    ctx.lineTo(20, 10 + 5);
    ctx.lineTo(4, 5 + 5);
    ctx.lineTo(3, 16 + 5);
    ctx.lineTo(10, 20 + 5);
    ctx.lineTo(0, 17 + 5);
    ctx.lineTo(-10, 20 + 5);
    ctx.lineTo(-3, 16 + 5);
    ctx.lineTo(-4, 5 + 5);
    ctx.lineTo(-20, 10 + 5);
    ctx.lineTo(-22, 6 + 5);
    ctx.closePath();
    ctx.fill();

    // Main swept fixed-wing body (AVES Aviation Blue)
    ctx.fillStyle = "#0052CC";
    ctx.beginPath();
    ctx.moveTo(0, -21);
    ctx.lineTo(4, -5);
    ctx.lineTo(23, 6);
    ctx.lineTo(21, 10);
    ctx.lineTo(4, 4);
    ctx.lineTo(3, 15);
    ctx.lineTo(10, 19);
    ctx.lineTo(9, 21);
    ctx.lineTo(0, 17);
    ctx.lineTo(-9, 21);
    ctx.lineTo(-10, 19);
    ctx.lineTo(-3, 15);
    ctx.lineTo(-4, 4);
    ctx.lineTo(-21, 10);
    ctx.lineTo(-23, 6);
    ctx.lineTo(-4, -5);
    ctx.closePath();
    ctx.fill();

    // Nose & spine highlight
    ctx.fillStyle = "#00B4D8";
    ctx.beginPath();
    ctx.moveTo(0, -19);
    ctx.lineTo(2.4, -4);
    ctx.lineTo(0, 12);
    ctx.lineTo(-2.4, -4);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }

  function drawRival(r) {
    ctx.save();
    ctx.translate(r.x, r.y);

    // Rival fixed-wing silhouette (flying downward)
    ctx.fillStyle = "#334155";
    ctx.beginPath();
    ctx.moveTo(0, 15);
    ctx.lineTo(3.5, 2);
    ctx.lineTo(17, -5);
    ctx.lineTo(15, -9);
    ctx.lineTo(3, -3);
    ctx.lineTo(2.5, -13);
    ctx.lineTo(7, -16);
    ctx.lineTo(0, -13);
    ctx.lineTo(-7, -16);
    ctx.lineTo(-2.5, -13);
    ctx.lineTo(-3, -3);
    ctx.lineTo(-15, -9);
    ctx.lineTo(-17, -5);
    ctx.lineTo(-3.5, 2);
    ctx.closePath();
    ctx.fill();

    // Lock-on ring around rival
    if (r.lockProgress > 0.01) {
      const pct = clamp(r.lockProgress, 0, 1);
      ctx.strokeStyle = "rgba(0, 180, 216, 0.25)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, 23, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = pct > 0.7 ? "#059669" : "#00B4D8";
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.arc(0, 0, 23, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * pct);
      ctx.stroke();
    }

    ctx.restore();
  }

  function drawZone(z) {
    ctx.save();
    if (!z.active) {
      const warnPct = clamp(z.age / z.warnTime, 0, 1);
      ctx.strokeStyle = "rgba(220, 38, 38, 0.65)";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.arc(z.x, z.y, z.radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Inner expanding warning fill
      ctx.fillStyle = "rgba(220, 38, 38, 0.08)";
      ctx.beginPath();
      ctx.arc(z.x, z.y, z.radius * warnPct, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = "#DC2626";
      ctx.font = "700 10px Inter, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("HSS UYARI", z.x, z.y + 3);
    } else {
      ctx.fillStyle = "rgba(220, 38, 38, 0.16)";
      ctx.beginPath();
      ctx.arc(z.x, z.y, z.radius, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = "#DC2626";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(z.x, z.y, z.radius, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = "#B91C1C";
      ctx.font = "700 10px Inter, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("YASAKLI BÖLGE", z.x, z.y + 3);
    }
    ctx.restore();
  }

  function drawQrTarget(q) {
    const s = q.size;
    const half = s / 2;
    ctx.save();
    ctx.translate(q.x, q.y);

    // Outer cyan pulse ring
    const ringR = half + 6 + Math.sin(q.pulse) * 2.5;
    ctx.strokeStyle = "rgba(0, 180, 216, 0.55)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(0, 0, ringR, 0, Math.PI * 2);
    ctx.stroke();

    // Crisp white square with blue border
    ctx.fillStyle = "#FFFFFF";
    ctx.strokeStyle = "#0052CC";
    ctx.lineWidth = 1.8;
    ctx.fillRect(-half, -half, s, s);
    ctx.strokeRect(-half, -half, s, s);

    // Geometric QR finder squares
    ctx.fillStyle = "#0052CC";
    ctx.fillRect(-half + 4, -half + 4, 7, 7);
    ctx.fillRect(half - 11, -half + 4, 7, 7);
    ctx.fillRect(-half + 4, half - 11, 7, 7);
    ctx.fillStyle = "#00B4D8";
    ctx.fillRect(1, 1, 5, 5);
    ctx.fillRect(7, 7, 4, 4);

    ctx.restore();
  }

  // --- Input Handlers (Touch + Mouse + Keyboard) ---
  function setPointerTarget(clientX, clientY, isTouch) {
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top - (isTouch ? 40 : 0);
    game.player.targetX = clamp(x, 26, width - 26);
    game.player.targetY = clamp(y, 54, height - 34);
  }

  canvas.addEventListener("pointerdown", (e) => {
    if (!game.running) return;
    e.preventDefault();
    game.pointerActive = true;
    setPointerTarget(e.clientX, e.clientY, e.pointerType === "touch");
  });

  canvas.addEventListener("pointermove", (e) => {
    if (!game.running) return;
    if (e.pointerType === "touch") {
      e.preventDefault();
      if (game.pointerActive) {
        setPointerTarget(e.clientX, e.clientY, true);
      }
    } else {
      // Desktop mouse smoothly steers UAV
      setPointerTarget(e.clientX, e.clientY, false);
    }
  });

  window.addEventListener("pointerup", () => {
    game.pointerActive = false;
  });

  window.addEventListener("keydown", (e) => {
    if (!game.activeTab || !game.running) return;
    if (e.key === "ArrowLeft" || e.key === "a" || e.key === "A") {
      game.keys.left = true;
      e.preventDefault();
    } else if (e.key === "ArrowRight" || e.key === "d" || e.key === "D") {
      game.keys.right = true;
      e.preventDefault();
    } else if (e.key === "ArrowUp" || e.key === "w" || e.key === "W") {
      game.keys.up = true;
      e.preventDefault();
    } else if (e.key === "ArrowDown" || e.key === "s" || e.key === "S") {
      game.keys.down = true;
      e.preventDefault();
    }
  });

  window.addEventListener("keyup", (e) => {
    if (e.key === "ArrowLeft" || e.key === "a" || e.key === "A") game.keys.left = false;
    if (e.key === "ArrowRight" || e.key === "d" || e.key === "D") game.keys.right = false;
    if (e.key === "ArrowUp" || e.key === "w" || e.key === "W") game.keys.up = false;
    if (e.key === "ArrowDown" || e.key === "s" || e.key === "S") game.keys.down = false;
  });

  startBtn.addEventListener("click", startGame);
  restartBtn.addEventListener("click", startGame);

  // Pause/resume cleanly on tab switches or backgrounding
  window.addEventListener("aves:tab-change", (e) => {
    const isGame = e.detail?.tab === "game";
    game.activeTab = isGame;
    if (isGame) {
      requestAnimationFrame(() => {
        resizeCanvas();
        if (game.running) {
          game.lastTime = performance.now();
          scheduleNextFrame();
        }
      });
    } else {
      stopLoop();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stopLoop();
    } else if (game.activeTab && game.running) {
      game.lastTime = performance.now();
      scheduleNextFrame();
    }
  });

  window.addEventListener("resize", () => {
    if (game.activeTab) resizeCanvas();
  });
})();
