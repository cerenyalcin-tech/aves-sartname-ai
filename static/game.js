(() => {
  const BEST_SCORE_KEY = "aves_flight_best_score";
  const BEST_USER_KEY = "aves_flight_best_user";
  const PILOT_NAME_KEY = "aves_pilot_name";
  const LOCK_DURATION_SEC = 0.95;
  const MAX_HSS_VIOLATION_SEC = 7.0;
  const BOUNDARY_GRACE_SEC = 2.0;
  const BOUNDARY_COOLDOWN_SEC = 2.8;
  const CRASH_DURATION_SEC = 0.95;

  const RIVAL_TEAMS = [
    "İTÜ ATA",
    "YTÜ LAGARİ",
    "KTÜ CREATINY",
    "ODTÜ KUZGUN",
    "SAÜ SAİTEM",
    "GTÜ AR-GE",
    "GAZİ İHA",
    "EGE İHA",
    "SELÇUK İHA",
    "KOCAELİ İHA",
    "ULUDAĞ İHA",
    "HACETTEPE İHA",
    "DEÜ İHA",
    "ESTÜ İHA",
    "ÇUKUROVA İHA",
    "ANKARA İHA",
  ];

  const canvasWrap = document.getElementById("gameCanvasWrap");
  const canvas = document.getElementById("flightCanvas");
  const startOverlay = document.getElementById("gameStartOverlay");
  const gameOverOverlay = document.getElementById("gameOverOverlay");
  const startBtn = document.getElementById("gameStartBtn");
  const restartBtn = document.getElementById("gameRestartBtn");
  const pilotInput = document.getElementById("gamePilotInput");
  const pilotHint = document.getElementById("gamePilotHint");

  const hudScore = document.getElementById("hudScore");
  const hudLocks = document.getElementById("hudLocks");
  const hudPenalty = document.getElementById("hudPenalty");
  const hudBest = document.getElementById("hudBest");

  const goNewRecord = document.getElementById("goNewRecord");
  const goCause = document.getElementById("goCause");
  const goScore = document.getElementById("goScore");
  const goLocks = document.getElementById("goLocks");
  const goPenalty = document.getElementById("goPenalty");
  const goBest = document.getElementById("goBest");

  if (!canvas || !canvasWrap) return;
  const ctx = canvas.getContext("2d");

  let width = 360;
  let height = 520;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);

  const ARENA_INSET = 22;

  const game = {
    activeTab: false,
    phase: "idle", // "idle" | "playing" | "crashing" | "gameover"
    rafId: null,
    lastTime: 0,
    elapsed: 0,
    fieldOffset: 0,
    cloudOffset: 0,
    pilotName: "",
    score: 0,
    totalPenalty: 0,
    bestScore: parseInt(localStorage.getItem(BEST_SCORE_KEY) || "0", 10) || 0,
    bestUser: localStorage.getItem(BEST_USER_KEY) || "",
    locks: 0,
    hssViolationTime: 0,
    hssTickTimer: 0,
    outsideArenaTime: 0,
    boundaryCooldown: 0,
    dangerFlash: 0,
    shakeTime: 0,
    crashTimer: 0,
    crashCause: "",
    hudToast: null, // { text, color, life }
    player: {
      x: 180,
      y: 380,
      targetX: 180,
      targetY: 380,
      vx: 0,
      vy: 0,
      bank: 0,
      angle: 0,
      spinRate: 0,
      scale: 1,
      trail: [],
    },
    crashedRival: null,
    pointerActive: false,
    keys: { left: false, right: false, up: false, down: false },
    rivals: [],
    zones: [],
    qrTargets: [],
    pulses: [],
    particles: [],
    floatTexts: [],
    rivalSpawnTimer: 0.5,
    zoneSpawnTimer: 2.5,
    qrSpawnTimer: 5.2,
  };

  function clearPilotError() {
    if (pilotHint) pilotHint.classList.add("hidden");
    if (pilotInput) pilotInput.classList.remove("input-error");
  }

  function showPilotError() {
    if (pilotHint) pilotHint.classList.remove("hidden");
    if (pilotInput) {
      pilotInput.classList.add("input-error");
      pilotInput.focus();
    }
  }

  function resolvePilotName() {
    const fromInput = pilotInput ? pilotInput.value.trim() : "";
    if (fromInput) {
      game.pilotName = fromInput;
      localStorage.setItem(PILOT_NAME_KEY, fromInput);
      return fromInput;
    }
    if (game.pilotName) {
      return game.pilotName;
    }
    const saved = (localStorage.getItem(PILOT_NAME_KEY) || localStorage.getItem("aves_username") || "").trim();
    if (saved) {
      game.pilotName = saved;
      return saved;
    }
    return "";
  }

  function syncPilotInput() {
    if (!pilotInput) return;
    if (!pilotInput.value.trim()) {
      const preferred = (localStorage.getItem(PILOT_NAME_KEY) || localStorage.getItem("aves_username") || "").trim();
      if (preferred) {
        pilotInput.value = preferred;
        game.pilotName = preferred;
      }
    }
  }

  if (pilotInput) {
    pilotInput.addEventListener("input", clearPilotError);
    pilotInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        startGame();
      }
    });
  }

  function formatBestDisplay(score, user) {
    if (!score || score <= 0) return "0";
    return user ? `${score} (${user})` : String(score);
  }

  async function fetchGlobalHighScore() {
    try {
      const res = await fetch("/api/game/highscore", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (typeof data.score === "number" && data.score >= game.bestScore) {
        game.bestScore = data.score;
        game.bestUser = data.username || "";
        localStorage.setItem(BEST_SCORE_KEY, String(game.bestScore));
        if (game.bestUser) localStorage.setItem(BEST_USER_KEY, game.bestUser);
        updateHud();
      }
    } catch (_err) {}
  }

  async function submitGlobalHighScore(finalScore, locks, pilotName) {
    const cleanName = (pilotName || resolvePilotName()).trim();
    if (!cleanName) return null;
    try {
      const res = await fetch("/api/game/highscore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          username: cleanName,
          score: finalScore,
          lock_ons: locks,
        }),
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (typeof data.score === "number") {
        game.bestScore = data.score;
        game.bestUser = data.username || "";
        localStorage.setItem(BEST_SCORE_KEY, String(game.bestScore));
        if (game.bestUser) localStorage.setItem(BEST_USER_KEY, game.bestUser);
      }
      return data;
    } catch (_err) {
      return null;
    }
  }

  syncPilotInput();
  hudBest.textContent = formatBestDisplay(game.bestScore, game.bestUser);
  fetchGlobalHighScore();

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function resizeCanvas() {
    const rect = canvasWrap.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    width = rect.width;
    height = rect.height;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (game.phase === "idle" || game.phase === "gameover") {
      game.player.x = width * 0.5;
      game.player.y = height * 0.74;
      game.player.targetX = game.player.x;
      game.player.targetY = game.player.y;
      renderFrame();
    } else {
      game.player.x = clamp(game.player.x, 10, width - 10);
      game.player.y = clamp(game.player.y, 14, height - 14);
      game.player.targetX = clamp(game.player.targetX, 10, width - 10);
      game.player.targetY = clamp(game.player.targetY, 14, height - 14);
    }
  }

  function updateHud() {
    hudScore.textContent = String(Math.max(0, Math.floor(game.score)));
    hudLocks.textContent = String(game.locks);
    if (game.totalPenalty > 0) {
      hudPenalty.textContent = `-${game.totalPenalty}`;
      hudPenalty.classList.add("danger");
    } else {
      hudPenalty.textContent = "0";
      hudPenalty.classList.remove("danger");
    }
    hudBest.textContent = formatBestDisplay(game.bestScore, game.bestUser);
  }

  function resetState() {
    game.elapsed = 0;
    game.fieldOffset = 0;
    game.cloudOffset = 0;
    game.score = 0;
    game.totalPenalty = 0;
    game.locks = 0;
    game.hssViolationTime = 0;
    game.hssTickTimer = 0;
    game.outsideArenaTime = 0;
    game.boundaryCooldown = 0;
    game.dangerFlash = 0;
    game.shakeTime = 0;
    game.crashTimer = 0;
    game.crashCause = "";
    game.hudToast = null;

    game.player.x = width * 0.5;
    game.player.y = height * 0.75;
    game.player.targetX = game.player.x;
    game.player.targetY = game.player.y;
    game.player.vx = 0;
    game.player.vy = 0;
    game.player.bank = 0;
    game.player.angle = 0;
    game.player.spinRate = 0;
    game.player.scale = 1;
    game.player.trail = [];

    game.crashedRival = null;
    game.rivals = [];
    game.zones = [];
    game.qrTargets = [];
    game.pulses = [];
    game.particles = [];
    game.floatTexts = [];
    game.rivalSpawnTimer = 0.45;
    game.zoneSpawnTimer = 2.6;
    game.qrSpawnTimer = 5.0;
    updateHud();
  }

  function startGame() {
    const enteredName = pilotInput ? pilotInput.value.trim() : resolvePilotName();
    if (!enteredName) {
      showPilotError();
      return;
    }
    clearPilotError();
    game.pilotName = enteredName;
    localStorage.setItem(PILOT_NAME_KEY, enteredName);

    resizeCanvas();
    resetState();
    startOverlay.classList.add("hidden");
    gameOverOverlay.classList.add("hidden");
    if (goNewRecord) goNewRecord.classList.add("hidden");
    game.phase = "playing";
    game.lastTime = performance.now();
    scheduleNextFrame();
  }

  function stopLoop() {
    if (game.rafId !== null) {
      cancelAnimationFrame(game.rafId);
      game.rafId = null;
    }
  }

  function finishGameOver(causeText) {
    game.phase = "gameover";
    stopLoop();
    const finalScore = Math.max(0, Math.floor(game.score));
    const pilotName = resolvePilotName();
    const beatLocal = finalScore > game.bestScore;

    if (beatLocal) {
      game.bestScore = finalScore;
      game.bestUser = pilotName;
      localStorage.setItem(BEST_SCORE_KEY, String(game.bestScore));
      localStorage.setItem(BEST_USER_KEY, pilotName);
    }

    updateHud();
    goCause.textContent = causeText || "Uçuş sonlandı";
    goScore.textContent = String(finalScore);
    goLocks.textContent = String(game.locks);
    goPenalty.textContent = game.totalPenalty > 0 ? `-${game.totalPenalty}` : "0";
    goPenalty.classList.toggle("danger", game.totalPenalty > 0);
    goBest.textContent = formatBestDisplay(game.bestScore, game.bestUser);

    if (goNewRecord) {
      if (beatLocal && finalScore > 0) {
        goNewRecord.textContent = `YENİ REKOR: ${pilotName}`;
        goNewRecord.classList.remove("hidden");
      } else {
        goNewRecord.classList.add("hidden");
      }
    }

    gameOverOverlay.classList.remove("hidden");
    renderFrame();

    if (finalScore > 0 && pilotName) {
      submitGlobalHighScore(finalScore, game.locks, pilotName).then((res) => {
        if (!res) return;
        updateHud();
        goBest.textContent = formatBestDisplay(game.bestScore, game.bestUser);
        if (goNewRecord && res.is_new_record) {
          goNewRecord.textContent = `YENİ REKOR: ${res.username}`;
          goNewRecord.classList.remove("hidden");
        }
      });
    }
  }

  function triggerCrashSequence(rival) {
    game.phase = "crashing";
    game.crashTimer = 0;
    game.shakeTime = 0.22;
    game.dangerFlash = 1.0;
    game.crashCause = `KAZA KIRIM: ${rival.teamName} ile havada çarpışma`;

    const ix = (game.player.x + rival.x) * 0.5;
    const iy = (game.player.y + rival.y) * 0.5;

    // Shockwave + flash ring
    addPulse(ix, iy, 74, "#DC2626");
    addPulse(ix, iy, 46, "#F97316");
    addFloatText(ix, iy - 18, "KAZA KIRIM", "#DC2626");

    // 22 vector sparks, debris shards, and smoke puffs
    const sparkColors = ["#F97316", "#DC2626", "#0052CC", "#334155", "#64748B"];
    for (let i = 0; i < 22; i++) {
      const ang = (Math.PI * 2 * i) / 22 + (Math.random() - 0.5) * 0.35;
      const spd = 65 + Math.random() * 160;
      const isSmoke = i >= 15;
      game.particles.push({
        x: ix,
        y: iy,
        vx: Math.cos(ang) * (isSmoke ? spd * 0.32 : spd),
        vy: Math.sin(ang) * (isSmoke ? spd * 0.32 : spd) - (isSmoke ? 18 : 0),
        size: isSmoke ? 7 + Math.random() * 6 : 2.5 + Math.random() * 3.5,
        rot: Math.random() * Math.PI * 2,
        rotSpd: (Math.random() - 0.5) * 12,
        color: isSmoke ? "#64748B" : sparkColors[i % sparkColors.length],
        kind: isSmoke ? "smoke" : i % 2 === 0 ? "shard" : "spark",
        life: isSmoke ? 0.85 + Math.random() * 0.25 : 0.55 + Math.random() * 0.35,
        maxLife: 1.0,
      });
    }

    // Initialize spiraling fall for player & collided rival
    game.player.vx = (game.player.x >= rival.x ? 1 : -1) * (35 + Math.random() * 25);
    game.player.vy = 95;
    game.player.angle = game.player.bank;
    game.player.spinRate = (game.player.x >= rival.x ? 1 : -1) * 7.5;
    game.player.scale = 1.0;

    game.crashedRival = {
      x: rival.x,
      y: rival.y,
      vx: -game.player.vx * 0.9,
      vy: 110,
      angle: 0,
      spinRate: -game.player.spinRate * 1.05,
      scale: 1.0,
      teamName: rival.teamName,
    };
  }

  function scheduleNextFrame() {
    if ((game.phase !== "playing" && game.phase !== "crashing") || !game.activeTab || document.hidden) {
      stopLoop();
      return;
    }
    game.rafId = requestAnimationFrame(tick);
  }

  function difficultyFactor() {
    // Smoother, fairer ramp for mobile touchscreens (~20% gentler)
    const timeFactor = Math.min(game.elapsed / 90, 0.45);
    const scoreFactor = Math.min(game.score / 3200, 1.0);
    return 1 + timeFactor + scoreFactor;
  }

  function pickUniqueTeamName() {
    const activeNames = new Set(game.rivals.map((r) => r.teamName));
    const available = RIVAL_TEAMS.filter((name) => !activeNames.has(name));
    const pool = available.length > 0 ? available : RIVAL_TEAMS;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  // --- Spawners ---
  function spawnRival() {
    const diff = difficultyFactor();
    const margin = ARENA_INSET + 22;
    const baseX = margin + Math.random() * Math.max(40, width - margin * 2);
    game.rivals.push({
      teamName: pickUniqueTeamName(),
      x: baseX,
      baseX,
      y: -30,
      vy: 54 + Math.random() * 26 * diff,
      amp: 18 + Math.random() * 26 * Math.min(diff, 1.3),
      freq: 0.9 + Math.random() * 0.85 * Math.min(diff, 1.25),
      phase: Math.random() * Math.PI * 2,
      lockProgress: 0,
      wasLocking: false,
      locked: false,
    });
  }

  function spawnZone() {
    const diff = difficultyFactor();
    const radius = 38 + Math.random() * 20;
    const minX = ARENA_INSET + radius;
    const maxX = Math.max(minX + 10, width - ARENA_INSET - radius);
    const x = minX + Math.random() * (maxX - minX);
    const y = Math.max(ARENA_INSET + radius + 14, Math.min(height * 0.56, radius + Math.random() * (height * 0.44)));
    game.zones.push({
      x,
      y,
      radius,
      vy: 24 + Math.random() * 16 * diff,
      vx: (Math.random() - 0.5) * 20 * diff,
      warnTime: 1.5,
      age: 0,
      active: false,
      life: 5.8 + Math.random() * 2.2,
    });
  }

  function spawnQrTarget() {
    const margin = ARENA_INSET + 26;
    const x = margin + Math.random() * Math.max(40, width - margin * 2);
    game.qrTargets.push({
      x,
      y: -32,
      vy: 92 + difficultyFactor() * 16,
      size: 28,
      pulse: 0,
    });
  }

  function addPulse(x, y, maxR, color) {
    game.pulses.push({ x, y, r: 8, maxR, color, alpha: 0.9 });
  }

  function addFloatText(x, y, text, color) {
    game.floatTexts.push({ x: clamp(x, 62, width - 62), y, text, color, life: 1.1, vy: -36 });
  }

  function setHudToast(text, color) {
    game.hudToast = { text, color, life: 1.8 };
  }

  function applyPenalty(points, x, y, label) {
    game.score = Math.max(0, game.score - points);
    game.totalPenalty += points;
    game.dangerFlash = Math.max(game.dangerFlash, 0.72);
    addFloatText(x, y, label, "#DC2626");
  }

  // --- Update Loop ---
  function tick(now) {
    if ((game.phase !== "playing" && game.phase !== "crashing") || !game.activeTab || document.hidden) {
      stopLoop();
      return;
    }

    const dt = Math.min((now - game.lastTime) / 1000, 0.05);
    game.lastTime = now;

    if (game.phase === "playing") {
      updatePlaying(dt);
    } else if (game.phase === "crashing") {
      updateCrashing(dt);
    }

    renderFrame();

    if (game.phase === "playing" || game.phase === "crashing") {
      scheduleNextFrame();
    }
  }

  function updateParticlesAndEffects(dt) {
    for (let i = game.pulses.length - 1; i >= 0; i--) {
      const p = game.pulses[i];
      p.r += (p.maxR - p.r) * Math.min(1, dt * 8) + 28 * dt;
      p.alpha -= dt * 2.0;
      if (p.alpha <= 0) game.pulses.splice(i, 1);
    }

    for (let i = game.particles.length - 1; i >= 0; i--) {
      const pt = game.particles[i];
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      if (pt.kind === "smoke") {
        pt.size += 12 * dt;
        pt.vx *= 0.96;
      } else {
        pt.vy += 90 * dt;
        pt.rot += pt.rotSpd * dt;
      }
      pt.life -= dt;
      if (pt.life <= 0) game.particles.splice(i, 1);
    }

    for (let i = game.floatTexts.length - 1; i >= 0; i--) {
      const ft = game.floatTexts[i];
      ft.y += ft.vy * dt;
      ft.life -= dt * 1.05;
      if (ft.life <= 0) game.floatTexts.splice(i, 1);
    }

    if (game.hudToast) {
      game.hudToast.life -= dt;
      if (game.hudToast.life <= 0) game.hudToast = null;
    }

    if (game.dangerFlash > 0) {
      game.dangerFlash = Math.max(0, game.dangerFlash - dt * 2.2);
    }
    if (game.shakeTime > 0) {
      game.shakeTime = Math.max(0, game.shakeTime - dt);
    }
  }

  function updateCrashing(dt) {
    game.crashTimer += dt;
    game.fieldOffset = (game.fieldOffset + 65 * dt) % 560;
    game.cloudOffset = (game.cloudOffset + 84 * dt) % 720;

    // Spiraling fall for AVES UAV
    game.player.x += game.player.vx * dt;
    game.player.y += game.player.vy * dt;
    game.player.vy += 75 * dt;
    game.player.angle += game.player.spinRate * dt;
    game.player.scale = Math.max(0.52, 1.0 - (game.crashTimer / CRASH_DURATION_SEC) * 0.45);

    // Emit dark smoke trail from falling player UAV
    if (Math.random() < 0.75) {
      game.particles.push({
        x: game.player.x + (Math.random() - 0.5) * 6,
        y: game.player.y + (Math.random() - 0.5) * 6,
        vx: (Math.random() - 0.5) * 18,
        vy: -16 - Math.random() * 14,
        size: 5 + Math.random() * 4,
        rot: 0,
        rotSpd: 0,
        color: "#475569",
        kind: "smoke",
        life: 0.55,
        maxLife: 0.55,
      });
    }

    // Spiraling fall for collided rival UAV
    if (game.crashedRival) {
      const cr = game.crashedRival;
      cr.x += cr.vx * dt;
      cr.y += cr.vy * dt;
      cr.vy += 85 * dt;
      cr.angle += cr.spinRate * dt;
      cr.scale = Math.max(0.5, 1.0 - (game.crashTimer / CRASH_DURATION_SEC) * 0.48);

      if (Math.random() < 0.65) {
        game.particles.push({
          x: cr.x + (Math.random() - 0.5) * 6,
          y: cr.y + (Math.random() - 0.5) * 6,
          vx: (Math.random() - 0.5) * 16,
          vy: -14 - Math.random() * 14,
          size: 4.5 + Math.random() * 4,
          rot: 0,
          rotSpd: 0,
          color: "#64748B",
          kind: "smoke",
          life: 0.5,
          maxLife: 0.5,
        });
      }
    }

    updateParticlesAndEffects(dt);

    if (game.crashTimer >= CRASH_DURATION_SEC) {
      finishGameOver(game.crashCause);
    }
  }

  function updatePlaying(dt) {
    const diff = difficultyFactor();
    game.elapsed += dt;
    const scrollSpd = 110 * diff;
    game.fieldOffset = (game.fieldOffset + scrollSpd * dt) % 560;
    game.cloudOffset = (game.cloudOffset + scrollSpd * 1.28 * dt) % 720;

    // Keyboard steering
    const keySpeed = 340;
    if (game.keys.left) game.player.targetX -= keySpeed * dt;
    if (game.keys.right) game.player.targetX += keySpeed * dt;
    if (game.keys.up) game.player.targetY -= keySpeed * dt;
    if (game.keys.down) game.player.targetY += keySpeed * dt;

    // Allow player to cross the inset flight boundary (up to 8px from canvas edge)
    game.player.targetX = clamp(game.player.targetX, 8, width - 8);
    game.player.targetY = clamp(game.player.targetY, 12, height - 12);

    const prevX = game.player.x;
    const smooth = 1 - Math.exp(-15 * dt);
    game.player.x += (game.player.targetX - game.player.x) * smooth;
    game.player.y += (game.player.targetY - game.player.y) * smooth;
    game.player.vx = (game.player.x - prevX) / Math.max(dt, 0.001);
    const targetBank = clamp(game.player.vx / 480, -0.35, 0.35);
    game.player.bank += (targetBank - game.player.bank) * Math.min(1, dt * 12);
    game.player.angle = game.player.bank;

    // Flight Arena Boundary Check (-200 penalty after >1.5s outside)
    if (game.boundaryCooldown > 0) {
      game.boundaryCooldown = Math.max(0, game.boundaryCooldown - dt);
    }
    const isOutsideArena =
      game.player.x < ARENA_INSET ||
      game.player.x > width - ARENA_INSET ||
      game.player.y < ARENA_INSET ||
      game.player.y > height - ARENA_INSET;

    if (isOutsideArena) {
      game.outsideArenaTime += dt;
      if (game.outsideArenaTime >= BOUNDARY_GRACE_SEC && game.boundaryCooldown <= 0) {
        applyPenalty(200, game.player.x, game.player.y - 26, "SINIR İHLALİ -200");
        setHudToast("UÇUŞ SINIRI İHLALİ (-200)", "#DC2626");
        game.outsideArenaTime = 0;
        game.boundaryCooldown = BOUNDARY_COOLDOWN_SEC;
      }
    } else {
      game.outsideArenaTime = 0;
    }

    // Contrail
    game.player.trail.push({ x: game.player.x, y: game.player.y + 14, alpha: 0.55 });
    for (let i = game.player.trail.length - 1; i >= 0; i--) {
      game.player.trail[i].y += 120 * dt;
      game.player.trail[i].alpha -= dt * 1.45;
      if (game.player.trail[i].alpha <= 0) game.player.trail.splice(i, 1);
    }

    // Spawn timers (gentler density in early flight)
    const maxRivals = game.elapsed < 60 ? 3 : 4;
    game.rivalSpawnTimer -= dt;
    if (game.rivalSpawnTimer <= 0 && game.rivals.length < maxRivals) {
      spawnRival();
      game.rivalSpawnTimer = Math.max(1.35, 2.75 / diff);
    }

    game.zoneSpawnTimer -= dt;
    if (game.zoneSpawnTimer <= 0 && game.zones.length < 3) {
      spawnZone();
      game.zoneSpawnTimer = Math.max(2.6, 5.0 / diff);
    }

    game.qrSpawnTimer -= dt;
    if (game.qrSpawnTimer <= 0 && game.qrTargets.length < 1) {
      spawnQrTarget();
      game.qrSpawnTimer = 6.0 + Math.random() * 3.0;
    }

    // Forward targeting cone / reticle (+20% wider & longer for crisp mobile lock-ons)
    const reticleX = game.player.x;
    const reticleY = game.player.y - 128;
    const reticleRadius = 64;

    // Update Rivals & Lock-On / False-Lock Penalty / Mid-Air Collision
    for (let i = game.rivals.length - 1; i >= 0; i--) {
      const r = game.rivals[i];
      r.y += r.vy * dt;
      r.x = clamp(
        r.baseX + Math.sin(game.elapsed * r.freq + r.phase) * r.amp,
        ARENA_INSET + 14,
        width - ARENA_INSET - 14
      );

      // Forgiving hitbox slightly smaller than visual wingspan so near-misses feel rewarding
      const distPlayer = Math.hypot(r.x - game.player.x, r.y - game.player.y);
      if (distPlayer < 17) {
        const collided = game.rivals.splice(i, 1)[0];
        triggerCrashSequence(collided);
        updateHud();
        return;
      }

      // Lock-on check (cannot lock onto same UAV twice — locked rivals are muted "VURULDU")
      if (!r.locked) {
        const inReticle = Math.hypot(r.x - reticleX, r.y - reticleY) <= reticleRadius;
        const inCorridor =
          Math.abs(r.x - game.player.x) <= 48 &&
          r.y < game.player.y - 24 &&
          r.y > game.player.y - 205;

        if (inReticle || inCorridor) {
          r.lockProgress += dt / LOCK_DURATION_SEC;
          if (r.lockProgress > 0.35) {
            r.wasLocking = true;
          }
          if (r.lockProgress >= 1) {
            r.locked = true;
            r.wasLocking = false;
            r.lockProgress = 1;
            game.score += 500;
            game.locks += 1;
            addPulse(r.x, r.y, 64, "#059669");
            addFloatText(r.x, r.y - 16, "+500", "#059669");
            setHudToast(`KİLİTLENDİ: ${r.teamName} (+500)`, "#059669");
          }
        } else {
          // Lost target after >35% lock progress -> Hatalı Kilitlenme (-30)
          if (r.wasLocking && r.lockProgress < 1) {
            r.wasLocking = false;
            r.lockProgress = 0;
            applyPenalty(30, r.x, r.y - 14, "HATALI KİLİTLENME -30");
          } else {
            r.lockProgress = Math.max(0, r.lockProgress - dt * 0.8);
          }
        }
      }

      if (r.y > height + 40) {
        game.rivals.splice(i, 1);
      }
    }

    // Update Air Defense Red Zones (-5 / second, 5.0s cumulative -> İHRAÇ)
    let insideRedZone = false;
    for (let i = game.zones.length - 1; i >= 0; i--) {
      const z = game.zones[i];
      z.age += dt;
      if (z.age >= z.warnTime) {
        z.active = true;
        z.y += z.vy * dt;
        z.x += z.vx * dt;
        if (z.x < ARENA_INSET + z.radius || z.x > width - ARENA_INSET - z.radius) {
          z.vx *= -1;
        }
      }

      if (z.active) {
        const d = Math.hypot(z.x - game.player.x, z.y - game.player.y);
        if (d < z.radius + 8) {
          insideRedZone = true;
        }
      }

      if (z.age >= z.life || z.y - z.radius > height + 30) {
        game.zones.splice(i, 1);
      }
    }

    if (insideRedZone) {
      game.hssViolationTime += dt;
      game.hssTickTimer += dt;
      game.dangerFlash = Math.max(game.dangerFlash, 0.72);
      if (game.hssTickTimer >= 1.0) {
        game.hssTickTimer -= 1.0;
        applyPenalty(5, game.player.x, game.player.y - 24, "HSS İHLALİ -5");
      }
      if (game.hssViolationTime >= MAX_HSS_VIOLATION_SEC) {
        updateHud();
        finishGameOver("İHRAÇ — HSS İHLALİ (Yasaklı bölge süresi aşıldı)");
        return;
      }
    } else {
      game.hssTickTimer = 0;
    }

    // Update Kamikaze QR Targets (+300)
    for (let i = game.qrTargets.length - 1; i >= 0; i--) {
      const q = game.qrTargets[i];
      q.y += q.vy * dt;
      q.pulse += dt * 4;

      const d = Math.hypot(q.x - game.player.x, q.y - game.player.y);
      if (d < q.size * 0.9 + 14) {
        game.score += 300;
        addPulse(q.x, q.y, 58, "#00B4D8");
        addFloatText(q.x, q.y - 14, "KAMİKAZE +300", "#0052CC");
        setHudToast("KAMİKAZE QR GÖREVİ (+300)", "#0052CC");
        game.qrTargets.splice(i, 1);
        continue;
      }

      if (q.y > height + 40) {
        game.qrTargets.splice(i, 1);
      }
    }

    updateParticlesAndEffects(dt);

    if (Math.floor(game.score) > game.bestScore) {
      game.bestScore = Math.floor(game.score);
      game.bestUser = resolvePilotName();
    }
    updateHud();
  }

  // --- Rendering ---
  function renderFrame() {
    ctx.save();

    // Micro screen shake on mid-air collision
    if (game.shakeTime > 0) {
      const intensity = (game.shakeTime / 0.22) * 7;
      ctx.translate((Math.random() - 0.5) * intensity * 2, (Math.random() - 0.5) * intensity * 2);
    }

    ctx.clearRect(-12, -12, width + 24, height + 24);

    // Soft-colored top-down TEKNOFEST UAV Competition Airfield background
    drawAirfieldBackground();

    // Flight Arena Boundary (Uçuş Sahası Sınırı)
    drawArenaBoundary();

    // Ground Kamikaze QR targets
    for (const q of game.qrTargets) {
      drawQrTarget(q);
    }

    // Air Defense No-Fly Zones
    for (const z of game.zones) {
      drawZone(z);
    }

    // Soft translucent parallax clouds drifting smoothly above ground, below aircraft
    drawParallaxClouds();

    // Forward Targeting Cone (only while actively flying)
    if (game.phase === "playing" || game.phase === "idle") {
      drawTargetingCone();
    }

    // Contrail
    for (let i = 1; i < game.player.trail.length; i++) {
      const a = game.player.trail[i - 1];
      const b = game.player.trail[i];
      ctx.strokeStyle = `rgba(0, 180, 216, ${Math.max(0, b.alpha * 0.55)})`;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    // Rival UAVs
    for (const r of game.rivals) {
      drawRival(r);
    }

    // Crashing rival (if mid-air collision active)
    if (game.crashedRival) {
      drawCrashedRival(game.crashedRival);
    }

    // AVES Player UAV
    drawPlayerUav(game.player.x, game.player.y, game.player.angle, game.player.scale);

    // Impact & Lock Pulses
    for (const p of game.pulses) {
      ctx.save();
      ctx.strokeStyle = p.color;
      ctx.globalAlpha = Math.max(0, p.alpha);
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Crash Particles (sparks, debris shards, smoke puffs)
    for (const pt of game.particles) {
      ctx.save();
      ctx.globalAlpha = clamp(pt.life / pt.maxLife, 0, 1);
      ctx.translate(pt.x, pt.y);
      if (pt.kind === "smoke") {
        ctx.fillStyle = pt.color;
        ctx.beginPath();
        ctx.arc(0, 0, pt.size, 0, Math.PI * 2);
        ctx.fill();
      } else if (pt.kind === "shard") {
        ctx.rotate(pt.rot);
        ctx.fillStyle = pt.color;
        ctx.fillRect(-pt.size, -pt.size * 0.45, pt.size * 2, pt.size * 0.9);
      } else {
        ctx.fillStyle = pt.color;
        ctx.beginPath();
        ctx.arc(0, 0, pt.size * 0.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Floating Score / Penalty Popups
    for (const ft of game.floatTexts) {
      ctx.save();
      ctx.globalAlpha = clamp(ft.life, 0, 1);
      ctx.fillStyle = ft.color;
      ctx.font = "700 12px Inter, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(ft.text, ft.x, ft.y);
      ctx.restore();
    }

    // Top In-Canvas Status Bars (HSS cumulative warning + Lock/Penalty Toast)
    drawTopOverlays();

    // Red warning border flash
    if (game.dangerFlash > 0) {
      ctx.save();
      ctx.strokeStyle = `rgba(220, 38, 38, ${game.dangerFlash * 0.72})`;
      ctx.lineWidth = 8;
      ctx.strokeRect(4, 4, width - 8, height - 8);
      ctx.restore();
    }

    ctx.restore();
  }

  function drawAirfieldBackground() {
    const TILE_H = 560;

    // 1. Soft pastel airfield grass base
    ctx.fillStyle = "#E8F3E8";
    ctx.fillRect(0, 0, width, height);

    // 2. Gentle mowed-turf horizontal stripes scrolling smoothly
    const stripeH = 56;
    const stripeOffset = game.fieldOffset % (stripeH * 2);
    ctx.fillStyle = "#DFEFE0";
    for (let y = stripeOffset - stripeH * 2; y < height + stripeH; y += stripeH * 2) {
      ctx.fillRect(0, y, width, stripeH);
    }

    // 3. Light-slate asphalt UAV Runway (Pist) running cleanly down the field
    const runwayW = Math.min(96, Math.max(68, width * 0.24));
    const runwayX = width * 0.5 - runwayW * 0.5;

    // Subtle gravel/apron shoulder
    ctx.fillStyle = "#DDE6DD";
    ctx.fillRect(runwayX - 6, 0, runwayW + 12, height);

    // Asphalt surface
    ctx.fillStyle = "#CBD5E1";
    ctx.fillRect(runwayX, 0, runwayW, height);

    // Crisp subtle runway edge lines
    ctx.fillStyle = "rgba(255, 255, 255, 0.65)";
    ctx.fillRect(runwayX + 3, 0, 2, height);
    ctx.fillRect(runwayX + runwayW - 5, 0, 2, height);

    // Dashed white centerline scrolling smoothly
    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
    ctx.lineWidth = 2.2;
    ctx.setLineDash([18, 22]);
    ctx.lineDashOffset = -game.fieldOffset;
    ctx.beginPath();
    ctx.moveTo(width * 0.5, -40);
    ctx.lineTo(width * 0.5, height + 40);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // 4. Repeating tiled airfield details (runway threshold stripes, AVES 27 marking, pit tents, VTOL pad)
    for (let tileTop = game.fieldOffset - TILE_H; tileTop < height + TILE_H; tileTop += TILE_H) {
      // Runway threshold zebra stripes
      const threshY = tileTop + 120;
      const barCount = 5;
      const barW = 5;
      const gap = (runwayW - 22 - barCount * barW) / (barCount - 1);
      ctx.fillStyle = "rgba(255, 255, 255, 0.72)";
      for (let b = 0; b < barCount; b++) {
        ctx.fillRect(runwayX + 11 + b * (barW + gap), threshY, barW, 20);
      }

      // Subtle "AVES 27" tarmac marking on runway
      ctx.save();
      ctx.fillStyle = "rgba(255, 255, 255, 0.58)";
      ctx.font = "700 11px Outfit, Inter, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("AVES 27", width * 0.5, tileTop + 162);
      ctx.restore();

      // Left-edge competition pit tents / canopies (low-contrast, outside main flight lane)
      if (runwayX > 46) {
        const tentX = Math.max(8, runwayX * 0.32 - 12);
        const tentYs = [tileTop + 80, tileTop + 122, tileTop + 370];
        for (const ty of tentYs) {
          // Soft shadow
          ctx.fillStyle = "rgba(15, 23, 42, 0.07)";
          ctx.fillRect(tentX + 3, ty + 3, 24, 24);
          // White canopy roof
          ctx.fillStyle = "rgba(255, 255, 255, 0.88)";
          ctx.strokeStyle = "rgba(148, 163, 184, 0.55)";
          ctx.lineWidth = 1;
          ctx.fillRect(tentX, ty, 24, 24);
          ctx.strokeRect(tentX, ty, 24, 24);
          // Subtle AVES blue canopy trim
          ctx.fillStyle = "rgba(0, 82, 204, 0.35)";
          ctx.fillRect(tentX, ty, 24, 4);
        }
      }

      // Right-edge minimal VTOL / heli pad circle
      const rightSpace = width - (runwayX + runwayW);
      if (rightSpace > 48) {
        const padX = runwayX + runwayW + rightSpace * 0.56;
        const padY = tileTop + 290;
        const padR = 17;
        ctx.save();
        ctx.fillStyle = "rgba(203, 213, 225, 0.78)";
        ctx.strokeStyle = "rgba(255, 255, 255, 0.8)";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(padX, padY, padR, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
        ctx.font = "700 12px Outfit, Inter, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("H", padX, padY + 0.5);
        ctx.restore();
      }
    }
  }

  function drawParallaxClouds() {
    const CLOUD_TILE = 720;
    const clouds = [
      { rx: 0.18, y: 110, r: 26 },
      { rx: 0.82, y: 340, r: 30 },
      { rx: 0.25, y: 560, r: 22 },
    ];
    ctx.save();
    ctx.fillStyle = "rgba(255, 255, 255, 0.24)";
    for (let base = game.cloudOffset - CLOUD_TILE; base < height + CLOUD_TILE; base += CLOUD_TILE) {
      for (const c of clouds) {
        const cx = width * c.rx;
        const cy = base + c.y;
        if (cy < -60 || cy > height + 60) continue;
        ctx.beginPath();
        ctx.arc(cx, cy, c.r, 0, Math.PI * 2);
        ctx.arc(cx + c.r * 0.75, cy + 4, c.r * 0.72, 0, Math.PI * 2);
        ctx.arc(cx - c.r * 0.7, cy + 5, c.r * 0.68, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  function drawPillLabel(x, y, text, textColor, bgColor, borderColor) {
    ctx.save();
    ctx.font = "700 10px Inter, sans-serif";
    const metrics = ctx.measureText(text);
    const padX = 6;
    const w = metrics.width + padX * 2;
    const h = 16;
    const rx = x - w / 2;
    const ry = y - h / 2;
    const r = 8;

    ctx.fillStyle = bgColor;
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(rx + r, ry);
    ctx.lineTo(rx + w - r, ry);
    ctx.quadraticCurveTo(rx + w, ry, rx + w, ry + r);
    ctx.lineTo(rx + w, ry + h - r);
    ctx.quadraticCurveTo(rx + w, ry + h, rx + w - r, ry + h);
    ctx.lineTo(rx + r, ry + h);
    ctx.quadraticCurveTo(rx, ry + h, rx, ry + h - r);
    ctx.lineTo(rx, ry + r);
    ctx.quadraticCurveTo(rx, ry, rx + r, ry);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = textColor;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, x, y + 0.5);
    ctx.restore();
  }

  function drawArenaBoundary() {
    const outside = game.outsideArenaTime > 0;
    ctx.save();
    ctx.strokeStyle = outside ? "rgba(220, 38, 38, 0.75)" : "rgba(0, 82, 204, 0.28)";
    ctx.lineWidth = outside ? 2 : 1.4;
    ctx.setLineDash([7, 6]);
    ctx.strokeRect(ARENA_INSET, ARENA_INSET, width - ARENA_INSET * 2, height - ARENA_INSET * 2);
    ctx.setLineDash([]);

    ctx.fillStyle = outside ? "#DC2626" : "rgba(71, 85, 105, 0.55)";
    ctx.font = "700 9px Inter, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(
      outside ? `SINIR DIŞI (${game.outsideArenaTime.toFixed(1)}s)` : "UÇUŞ SAHASI SINIRI",
      ARENA_INSET + 6,
      ARENA_INSET - 6
    );
    ctx.restore();
  }

  function drawTopOverlays() {
    let topY = ARENA_INSET + 14;

    // HSS Cumulative Violation Warning Bar
    if (game.hssViolationTime > 0.05) {
      const barW = Math.min(200, width - 64);
      const barX = (width - barW) / 2;
      const pct = clamp(game.hssViolationTime / MAX_HSS_VIOLATION_SEC, 0, 1);

      ctx.save();
      ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
      ctx.strokeStyle = "#FECACA";
      ctx.lineWidth = 1;
      ctx.fillRect(barX - 8, topY - 8, barW + 16, 26);
      ctx.strokeRect(barX - 8, topY - 8, barW + 16, 26);

      ctx.fillStyle = "#B91C1C";
      ctx.font = "700 9.5px Inter, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(
        `HSS İHLALİ: ${game.hssViolationTime.toFixed(1)}s / ${MAX_HSS_VIOLATION_SEC.toFixed(1)}s`,
        width / 2,
        topY + 2
      );

      ctx.fillStyle = "#FEE2E2";
      ctx.fillRect(barX, topY + 7, barW, 6);
      ctx.fillStyle = "#DC2626";
      ctx.fillRect(barX, topY + 7, barW * pct, 6);
      ctx.restore();

      topY += 32;
    }

    // Floating HUD Toast (e.g. KİLİTLENDİ: İTÜ ATA (+500))
    if (game.hudToast) {
      ctx.save();
      ctx.globalAlpha = clamp(game.hudToast.life, 0, 1);
      const isDanger = game.hudToast.color === "#DC2626";
      drawPillLabel(
        width / 2,
        topY + 6,
        game.hudToast.text,
        game.hudToast.color,
        isDanger ? "rgba(254, 242, 242, 0.96)" : "rgba(255, 255, 255, 0.96)",
        isDanger ? "#FECACA" : "rgba(0, 82, 204, 0.3)"
      );
      ctx.restore();
    }
  }

  function drawTargetingCone() {
    const px = game.player.x;
    const py = game.player.y - 16;
    const rx = px;
    const ry = game.player.y - 128;

    const isLocking = game.rivals.some((r) => !r.locked && r.lockProgress > 0.05);
    const coneColor = isLocking ? "rgba(5, 150, 105, 0.14)" : "rgba(0, 82, 204, 0.07)";
    const lineColor = isLocking ? "rgba(5, 150, 105, 0.55)" : "rgba(0, 82, 204, 0.25)";

    ctx.save();
    ctx.fillStyle = coneColor;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(rx - 54, ry - 22);
    ctx.lineTo(rx + 54, ry - 22);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.arc(rx, ry, 31, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.beginPath();
    ctx.moveTo(rx - 38, ry);
    ctx.lineTo(rx - 26, ry);
    ctx.moveTo(rx + 26, ry);
    ctx.lineTo(rx + 38, ry);
    ctx.moveTo(rx, ry - 38);
    ctx.lineTo(rx, ry - 26);
    ctx.moveTo(rx, ry + 26);
    ctx.lineTo(rx, ry + 38);
    ctx.stroke();
    ctx.restore();
  }

  function drawPlayerUav(x, y, angle, scale) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    ctx.rotate(angle);

    // Subtle shadow
    ctx.fillStyle = "rgba(15, 23, 42, 0.12)";
    ctx.beginPath();
    ctx.moveTo(0, -16);
    ctx.lineTo(22, 11);
    ctx.lineTo(20, 15);
    ctx.lineTo(4, 10);
    ctx.lineTo(3, 21);
    ctx.lineTo(10, 25);
    ctx.lineTo(0, 22);
    ctx.lineTo(-10, 25);
    ctx.lineTo(-3, 21);
    ctx.lineTo(-4, 10);
    ctx.lineTo(-20, 15);
    ctx.lineTo(-22, 11);
    ctx.closePath();
    ctx.fill();

    // Main swept fixed-wing AVES body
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

    // Fuselage highlight
    ctx.fillStyle = "#00B4D8";
    ctx.beginPath();
    ctx.moveTo(0, -19);
    ctx.lineTo(2.4, -4);
    ctx.lineTo(0, 12);
    ctx.lineTo(-2.4, -4);
    ctx.closePath();
    ctx.fill();

    ctx.restore();

    // Crisp AVES label floating cleanly above the player UAV
    if (game.phase !== "crashing") {
      drawPillLabel(x, y - 31, "AVES", "#0052CC", "rgba(255, 255, 255, 0.92)", "rgba(0, 82, 204, 0.35)");
    }
  }

  function drawRival(r) {
    ctx.save();
    ctx.translate(r.x, r.y);

    // Muted gray if already locked ("VURULDU"), dark slate otherwise
    ctx.fillStyle = r.locked ? "#94A3B8" : "#1E293B";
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

    // Lock-on ring while tracking
    if (!r.locked && r.lockProgress > 0.01) {
      const pct = clamp(r.lockProgress, 0, 1);
      ctx.strokeStyle = "rgba(0, 180, 216, 0.25)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, 22, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = pct > 0.7 ? "#059669" : "#00B4D8";
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.arc(0, 0, 22, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * pct);
      ctx.stroke();
    }

    ctx.restore();

    // Rival team name or "VURULDU" badge cleanly above the aircraft
    if (r.locked) {
      drawPillLabel(r.x, r.y - 26, "VURULDU", "#64748B", "rgba(241, 245, 249, 0.92)", "#CBD5E1");
    } else {
      drawPillLabel(r.x, r.y - 26, r.teamName, "#0F172A", "rgba(255, 255, 255, 0.88)", "#CBD5E1");
    }
  }

  function drawCrashedRival(cr) {
    ctx.save();
    ctx.translate(cr.x, cr.y);
    ctx.scale(cr.scale, cr.scale);
    ctx.rotate(cr.angle);
    ctx.fillStyle = "#475569";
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
      ctx.fillText("HSS BÖLGESİ", z.x, z.y + 3);
    }
    ctx.restore();
  }

  function drawQrTarget(q) {
    const s = q.size;
    const half = s / 2;
    ctx.save();
    ctx.translate(q.x, q.y);

    const ringR = half + 6 + Math.sin(q.pulse) * 2.5;
    ctx.strokeStyle = "rgba(0, 180, 216, 0.55)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(0, 0, ringR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = "#FFFFFF";
    ctx.strokeStyle = "#0052CC";
    ctx.lineWidth = 1.8;
    ctx.fillRect(-half, -half, s, s);
    ctx.strokeRect(-half, -half, s, s);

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
    game.player.targetX = clamp(x, 8, width - 8);
    game.player.targetY = clamp(y, 12, height - 12);
  }

  canvas.addEventListener("pointerdown", (e) => {
    if (game.phase !== "playing") return;
    e.preventDefault();
    game.pointerActive = true;
    setPointerTarget(e.clientX, e.clientY, e.pointerType === "touch");
  });

  canvas.addEventListener("pointermove", (e) => {
    if (game.phase !== "playing") return;
    if (e.pointerType === "touch") {
      e.preventDefault();
      if (game.pointerActive) {
        setPointerTarget(e.clientX, e.clientY, true);
      }
    } else {
      setPointerTarget(e.clientX, e.clientY, false);
    }
  });

  window.addEventListener("pointerup", () => {
    game.pointerActive = false;
  });

  window.addEventListener("keydown", (e) => {
    if (!game.activeTab || game.phase !== "playing") return;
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
      syncPilotInput();
      fetchGlobalHighScore();
      requestAnimationFrame(() => {
        resizeCanvas();
        if (game.phase === "playing" || game.phase === "crashing") {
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
    } else if (game.activeTab && (game.phase === "playing" || game.phase === "crashing")) {
      game.lastTime = performance.now();
      scheduleNextFrame();
    }
  });

  window.addEventListener("resize", () => {
    if (game.activeTab) resizeCanvas();
  });
})();
