(() => {
  const RELEASE_BASE = "https://github.com/saim-x/asset-deck/releases/latest/download";
  const PLATFORMS = {
    windows: {
      heroLabel: "Download for Windows",
      btnLabel: "Download Windows v1.0.0",
      href: `${RELEASE_BASE}/asset-deck-v1.0.0-windows.zip`,
      step1Title: "Download",
      step1Html: "<code>asset-deck-v1.0.0-windows.zip</code>",
      step2Title: "Run installer",
      step2Html: "<code>install.bat</code>",
      step3Title: "Open in Premiere Pro",
      step3Html: "Window → Extensions → Asset Deck",
      cmd: "powershell -ExecutionPolicy Bypass -File install.ps1"
    },
    macos: {
      heroLabel: "Download for macOS",
      btnLabel: "Download macOS v1.0.0",
      href: `${RELEASE_BASE}/asset-deck-v1.0.0-macos.zip`,
      step1Title: "Download",
      step1Html: "<code>asset-deck-v1.0.0-macos.zip</code>",
      step2Title: "Run installer",
      step2Html: "<code>install.sh</code>",
      step3Title: "Open in Premiere Pro",
      step3Html: "Window → Extensions → Asset Deck",
      cmd: "chmod +x install.sh && ./install.sh"
    },
    zxp: {
      heroLabel: "Download ZXP",
      btnLabel: "Download .zxp v1.0.0",
      href: `${RELEASE_BASE}/asset-deck-v1.0.0.zxp`,
      step1Title: "Download",
      step1Html: "<code>asset-deck-v1.0.0.zxp</code>",
      step2Title: "Drop into ZXPInstaller",
      step2Html: "Enable CEP <code>PlayerDebugMode</code>",
      step3Title: "Open in Premiere Pro",
      step3Html: "Window → Extensions → Asset Deck",
      cmd: "asset-deck-v1.0.0.zxp"
    }
  };

  // --- Synthesized Studio SFX Buffers & Real Waveform Peaks (zero network requests) ---
  const SAMPLE_RATE = 44100;
  const CLIPS = {
    boom: { name: "Sub Bass Boom", duration: 1.2, widthPct: 16 },
    whoosh: { name: "Air Whoosh 04", duration: 0.9, widthPct: 13 },
    click: { name: "Shutter Click", duration: 0.38, widthPct: 8 }
  };

  function synthClipSamples(id) {
    const dur = CLIPS[id].duration;
    const len = Math.floor(SAMPLE_RATE * dur);
    const data = new Float32Array(len);

    if (id === "boom") {
      let phase = 0;
      for (let i = 0; i < len; i++) {
        const t = i / SAMPLE_RATE;
        const freq = 38 + 115 * Math.exp(-t * 9.5);
        phase += (2 * Math.PI * freq) / SAMPLE_RATE;
        const attack = Math.min(1, t / 0.008);
        const env = attack * Math.exp(-t * 3.1);
        const hit = Math.exp(-t * 48) * (Math.random() * 2 - 1) * 0.45;
        data[i] = Math.tanh((Math.sin(phase) * 0.88 + Math.sin(phase * 2) * 0.16 + hit) * env * 1.15);
      }
    } else if (id === "whoosh") {
      let lp1 = 0;
      let lp2 = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const env = Math.pow(Math.sin(Math.PI * t), 1.65);
        const cutoff = 0.04 + 0.24 * Math.sin(Math.PI * t);
        const white = Math.random() * 2 - 1;
        lp1 += cutoff * (white - lp1);
        lp2 += cutoff * 0.65 * (lp1 - lp2);
        const air = (lp1 - lp2) * 2.8;
        data[i] = Math.max(-0.95, Math.min(0.95, air * env * 1.35));
      }
    } else {
      for (let i = 0; i < len; i++) {
        const t = i / SAMPLE_RATE;
        const c1 = Math.exp(-t * 140) * Math.sin(2 * Math.PI * 1900 * t);
        const n1 = Math.exp(-t * 190) * (Math.random() * 2 - 1) * 0.85;
        const t2 = Math.max(0, t - 0.058);
        const c2 = t > 0.058 ? Math.exp(-t2 * 165) * Math.sin(2 * Math.PI * 1450 * t2) * 0.72 : 0;
        const n2 = t > 0.058 ? Math.exp(-t2 * 210) * (Math.random() * 2 - 1) * 0.55 : 0;
        data[i] = Math.max(-0.95, Math.min(0.95, (c1 + n1 + c2 + n2) * 0.9));
      }
    }
    return data;
  }

  function extractPeaks(samples, bins) {
    const out = new Array(bins);
    const block = samples.length / bins;
    let maxV = 0.001;
    const raw = new Float32Array(bins);
    for (let b = 0; b < bins; b++) {
      const s = Math.floor(b * block);
      const e = Math.min(samples.length, Math.max(s + 1, Math.floor((b + 1) * block)));
      let peak = 0;
      for (let i = s; i < e; i += 2) {
        const v = Math.abs(samples[i]);
        if (v > peak) peak = v;
      }
      raw[b] = peak;
      if (peak > maxV) maxV = peak;
    }
    for (let b = 0; b < bins; b++) {
      out[b] = Math.max(0.08, Math.pow(raw[b] / maxV, 0.78));
    }
    return out;
  }

  function drawBars(canvas, peaks, progress, active) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(80, Math.round(rect.width || canvas.width));
    const h = Math.max(24, Math.round(rect.height || canvas.height));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const n = peaks.length;
    const step = w / n;
    const barW = Math.max(1.5, Math.min(3, step * 0.56));
    const mid = h / 2;

    for (let i = 0; i < n; i++) {
      const frac = i / n;
      const barH = Math.max(3, peaks[i] * (h - 6));
      const x = i * step + (step - barW) / 2;
      const y = mid - barH / 2;
      if (progress >= 0 && frac <= progress) {
        ctx.fillStyle = "#4cb26d";
      } else {
        ctx.fillStyle = active ? "rgba(242, 242, 244, 0.62)" : "rgba(242, 242, 244, 0.34)";
      }
      ctx.beginPath();
      ctx.roundRect(x, y, barW, barH, barW / 2);
      ctx.fill();
    }
  }

  const clipSamples = {
    boom: synthClipSamples("boom"),
    whoosh: synthClipSamples("whoosh"),
    click: synthClipSamples("click")
  };
  const clipPeaksCard = {
    boom: extractPeaks(clipSamples.boom, 34),
    whoosh: extractPeaks(clipSamples.whoosh, 34),
    click: extractPeaks(clipSamples.click, 34)
  };
  const clipPeaksDock = {
    boom: extractPeaks(clipSamples.boom, 76),
    whoosh: extractPeaks(clipSamples.whoosh, 76),
    click: extractPeaks(clipSamples.click, 76)
  };

  let activeClip = "boom";
  let pitchSt = 0;
  let reversed = false;
  let audioCtx = null;
  let activeSrc = null;
  let playRaf = 0;
  let playheadPct = 24;

  const clipButtons = document.querySelectorAll(".deck-clip[data-clip]");
  const dockWave = document.getElementById("demoDockWave");
  const demoScrubber = document.getElementById("demoScrubber");
  const demoPlayBtn = document.getElementById("demoPlayBtn");
  const demoPitch = document.getElementById("demoPitch");
  const demoPitchVal = document.getElementById("demoPitchVal");
  const demoRevBtn = document.getElementById("demoRevBtn");
  const demoInsertBtn = document.getElementById("demoInsertBtn");
  const tlPlayhead = document.getElementById("tlPlayhead");
  const tlDropLane = document.getElementById("tlDropLane");

  function renderAllWaves(progress = -1) {
    clipButtons.forEach((btn) => {
      const id = btn.dataset.clip;
      const canvas = btn.querySelector(".clip-wave");
      if (canvas && clipPeaksCard[id]) {
        drawBars(canvas, clipPeaksCard[id], id === activeClip ? progress : -1, id === activeClip);
      }
    });
    if (dockWave) {
      const peaks = reversed ? clipPeaksDock[activeClip].slice().reverse() : clipPeaksDock[activeClip];
      drawBars(dockWave, peaks, progress, true);
    }
  }

  function stopPlayback() {
    cancelAnimationFrame(playRaf);
    if (activeSrc) {
      try {
        activeSrc.onended = null;
        activeSrc.stop();
        activeSrc.disconnect();
      } catch {
        // ignore
      }
      activeSrc = null;
    }
    renderAllWaves(-1);
  }

  function playActive(startFrac = 0) {
    stopPlayback();
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});

    const raw = clipSamples[activeClip];
    const buf = audioCtx.createBuffer(1, raw.length, SAMPLE_RATE);
    const ch = buf.getChannelData(0);
    if (reversed) {
      for (let i = 0; i < raw.length; i++) ch[i] = raw[raw.length - 1 - i];
    } else {
      ch.set(raw);
    }

    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    const rate = Math.pow(2, pitchSt / 12);
    src.playbackRate.value = rate;

    const gain = audioCtx.createGain();
    const now = audioCtx.currentTime;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.75, now + 0.005);

    src.connect(gain);
    gain.connect(audioCtx.destination);

    const offsetSec = Math.max(0, Math.min(buf.duration - 0.02, buf.duration * startFrac));
    const startedAt = now;
    activeSrc = src;

    src.onended = () => {
      if (activeSrc === src) {
        activeSrc = null;
        cancelAnimationFrame(playRaf);
        renderAllWaves(-1);
      }
    };
    src.start(now, offsetSec);

    const tick = () => {
      if (activeSrc !== src) return;
      const elapsed = (audioCtx.currentTime - startedAt) * rate;
      const frac = Math.min(1, (offsetSec + elapsed) / buf.duration);
      renderAllWaves(frac);
      playRaf = requestAnimationFrame(tick);
    };
    tick();
  }

  function insertClipOnTimeline() {
    if (!tlDropLane || !tlPlayhead) return;
    const meta = CLIPS[activeClip];
    const widthPct = Math.max(6, Math.round(meta.widthPct / Math.pow(2, pitchSt / 12)));

    if (playheadPct + widthPct > 96) {
      tlDropLane.innerHTML = "";
      playheadPct = 10;
    }

    const tags = [];
    if (pitchSt !== 0) tags.push((pitchSt > 0 ? "+" : "") + pitchSt + "st");
    if (reversed) tags.push("Rev");

    const clipEl = document.createElement("span");
    clipEl.className = "tl-clip tl-dropped";
    clipEl.style.left = playheadPct + "%";
    clipEl.style.width = widthPct + "%";
    clipEl.textContent = tags.length > 0 ? `${meta.name} (${tags.join(" · ")})` : meta.name;
    tlDropLane.appendChild(clipEl);

    playheadPct = Math.min(92, playheadPct + widthPct + 1.5);
    tlPlayhead.style.left = playheadPct + "%";
  }

  clipButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      activeClip = btn.dataset.clip || "boom";
      clipButtons.forEach((b) => {
        const on = b === btn;
        b.classList.toggle("active", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
      });
      playActive(0);
    });
  });

  if (demoPlayBtn) {
    demoPlayBtn.addEventListener("click", () => playActive(0));
  }

  if (demoScrubber) {
    demoScrubber.addEventListener("pointerdown", (e) => {
      const rect = demoScrubber.getBoundingClientRect();
      if (rect.width <= 0) return;
      const frac = Math.max(0, Math.min(0.95, (e.clientX - rect.left) / rect.width));
      playActive(frac);
    });
  }

  if (demoPitch && demoPitchVal) {
    demoPitch.addEventListener("input", () => {
      pitchSt = parseInt(demoPitch.value, 10) || 0;
      demoPitchVal.textContent = pitchSt > 0 ? "+" + pitchSt : String(pitchSt);
    });
    demoPitch.addEventListener("change", () => playActive(0));
  }

  if (demoRevBtn) {
    demoRevBtn.addEventListener("click", () => {
      reversed = !reversed;
      demoRevBtn.classList.toggle("active", reversed);
      demoRevBtn.setAttribute("aria-pressed", reversed ? "true" : "false");
      renderAllWaves(-1);
      playActive(0);
    });
  }

  if (demoInsertBtn) {
    demoInsertBtn.addEventListener("click", () => {
      insertClipOnTimeline();
      playActive(0);
    });
  }

  // Seed one dropped clip on initial paint so the timeline immediately shows the workflow visually
  if (tlDropLane && tlPlayhead) {
    const seed = document.createElement("span");
    seed.className = "tl-clip tl-dropped";
    seed.style.left = "8%";
    seed.style.width = "15%";
    seed.textContent = "Sub Bass Boom";
    tlDropLane.appendChild(seed);
    tlPlayhead.style.left = playheadPct + "%";
  }

  renderAllWaves(-1);
  window.addEventListener("resize", () => renderAllWaves(-1), { passive: true });

  // --- Install Platform Switcher ---
  const osTabs = document.querySelectorAll(".os-tab[data-os]");
  const heroDownloadBtn = document.getElementById("heroDownloadBtn");
  const releaseDownloadBtn = document.getElementById("releaseDownloadBtn");
  const step1Title = document.getElementById("step1Title");
  const step1Body = document.getElementById("step1Body");
  const step2Title = document.getElementById("step2Title");
  const step2Body = document.getElementById("step2Body");
  const step3Title = document.getElementById("step3Title");
  const step3Body = document.getElementById("step3Body");
  const installCmd = document.getElementById("installCmd");
  const copyCmdBtn = document.getElementById("copyCmdBtn");
  const modKey = document.getElementById("modKey");

  function selectOs(osKey, updateHero) {
    const spec = PLATFORMS[osKey];
    if (!spec) return;
    osTabs.forEach((tab) => {
      const on = tab.dataset.os === osKey;
      tab.classList.toggle("active", on);
      tab.setAttribute("aria-selected", on ? "true" : "false");
    });
    if (step1Title) step1Title.textContent = spec.step1Title;
    if (step1Body) step1Body.innerHTML = spec.step1Html;
    if (step2Title) step2Title.textContent = spec.step2Title;
    if (step2Body) step2Body.innerHTML = spec.step2Html;
    if (step3Title) step3Title.textContent = spec.step3Title;
    if (step3Body) step3Body.innerHTML = spec.step3Html;
    if (installCmd) installCmd.textContent = spec.cmd;
    if (releaseDownloadBtn) {
      releaseDownloadBtn.textContent = spec.btnLabel;
      releaseDownloadBtn.href = spec.href;
    }
    if (updateHero && heroDownloadBtn && (osKey === "windows" || osKey === "macos")) {
      heroDownloadBtn.textContent = spec.heroLabel;
    }
  }

  osTabs.forEach((tab) => {
    tab.addEventListener("click", () => selectOs(tab.dataset.os, false));
  });

  const isMac = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || "");
  if (isMac) {
    selectOs("macos", true);
    if (modKey) modKey.textContent = "⌘";
  }

  if (copyCmdBtn && installCmd) {
    let copyTimer = 0;
    copyCmdBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(installCmd.textContent || "");
        copyCmdBtn.textContent = "Copied";
      } catch {
        copyCmdBtn.textContent = "Copy";
      }
      clearTimeout(copyTimer);
      copyTimer = window.setTimeout(() => {
        copyCmdBtn.textContent = "Copy";
      }, 1600);
    });
  }

  // --- Mobile Menu ---
  const menuToggle = document.getElementById("menuToggle");
  const mobileMenu = document.getElementById("mobileMenu");

  function setMenuOpen(open) {
    if (!menuToggle || !mobileMenu) return;
    mobileMenu.hidden = !open;
    menuToggle.setAttribute("aria-expanded", open ? "true" : "false");
    menuToggle.setAttribute("aria-label", open ? "Close navigation menu" : "Open navigation menu");
    document.body.style.overflow = open ? "hidden" : "";
  }

  if (menuToggle && mobileMenu) {
    menuToggle.addEventListener("click", () => setMenuOpen(mobileMenu.hidden));
    mobileMenu.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => setMenuOpen(false));
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !mobileMenu.hidden) setMenuOpen(false);
    });
  }
})();
