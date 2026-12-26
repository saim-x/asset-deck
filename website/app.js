(() => {
  const VIEWS = {
    compact: {
      src: "/assets/ui/hero-compact.webp",
      alt: "Asset Deck compact audio waveform view inside Premiere Pro",
      desc: "Compact waveforms and live folder watching across thousands of local audio and video packs.",
      narrow: false
    },
    grid: {
      src: "/assets/ui/grid-view.webp",
      alt: "Asset Deck video grid showing real clip thumbnails and duration badges",
      desc: "Visual 16:9 grid with horizontal hover scrubbing across .mp4, .mov, .wmv, .avi, and .mxf clips.",
      narrow: false
    },
    palette: {
      src: "/assets/ui/command-palette.webp",
      alt: "Asset Deck command palette opened with Ctrl+K for instant folder jump",
      desc: "Press Ctrl+K or ⌘K to jump between folders, collections, recent clips, and actions without touching the mouse.",
      narrow: false
    },
    storage: {
      src: "/assets/ui/settings-storage.webp",
      alt: "Asset Deck storage settings pointing cache to a secondary drive",
      desc: "Keep your OS drive light by storing thumbnails, waveforms, and baked WAV renders on any secondary SSD with an LRU cap.",
      narrow: false
    },
    dock: {
      src: "/assets/ui/narrow-dock.webp",
      alt: "Asset Deck docked in a 360px narrow Premiere Pro side column",
      desc: "Scales cleanly down to a 340 px side column beside your Premiere Pro timeline with full waveform and dock access.",
      narrow: true
    }
  };

  const PLATFORMS = {
    windows: {
      heroLabel: "Download for Windows",
      btnLabel: "Download Windows release",
      step1Title: "Download the Windows package",
      step1Html: "Grab <code>asset-deck-v1.0.0-windows.zip</code> (87.6 KB) from GitHub Releases and extract it anywhere.",
      step2Title: "Run the installer",
      step2Html: "Double-click <code>install.bat</code> to copy the extension into Adobe CEP and enable local debug mode cleanly.",
      step3Title: "Open inside Premiere Pro",
      step3Html: "Restart Premiere Pro, open <strong>Window → Extensions → Asset Deck</strong>, and drop any folder onto the panel.",
      cmd: "powershell -ExecutionPolicy Bypass -File install.ps1"
    },
    macos: {
      heroLabel: "Download for macOS",
      btnLabel: "Download macOS release",
      step1Title: "Download the macOS package",
      step1Html: "Grab <code>asset-deck-v1.0.0-macos.zip</code> (87.1 KB) from GitHub Releases and extract the folder.",
      step2Title: "Run the installer script",
      step2Html: "Open Terminal inside the extracted folder and run <code>install.sh</code> to install into Adobe CEP and set debug mode.",
      step3Title: "Open inside Premiere Pro",
      step3Html: "Restart Premiere Pro, open <strong>Window → Extensions → Asset Deck</strong>, and drag any Finder folder into the panel.",
      cmd: "chmod +x install.sh && ./install.sh"
    },
    zxp: {
      heroLabel: "Download ZXP package",
      btnLabel: "Download .zxp release",
      step1Title: "Download the ZXP archive",
      step1Html: "Grab <code>asset-deck-v1.0.0.zxp</code> (85.4 KB) from GitHub Releases.",
      step2Title: "Install with a ZXP manager",
      step2Html: "Drop the archive into ZXPInstaller or Anastasiy's Extension Manager and ensure CEP <code>PlayerDebugMode</code> is enabled.",
      step3Title: "Open inside Premiere Pro",
      step3Html: "Restart Premiere Pro, open <strong>Window → Extensions → Asset Deck</strong>, and link your local asset folders.",
      cmd: "asset-deck-v1.0.0.zxp"
    }
  };

  // Preload secondary showcase frames quietly after first paint
  window.addEventListener("load", () => {
    Object.values(VIEWS).forEach((v) => {
      const img = new Image();
      img.src = v.src;
    });
  });

  // Panel View Switcher
  const viewTabs = document.querySelectorAll(".seg-tab[data-view]");
  const showcaseImg = document.getElementById("showcaseImg");
  const panelDesc = document.getElementById("panelDesc");
  let swapTimer = 0;

  function selectView(key) {
    const spec = VIEWS[key];
    if (!spec || !showcaseImg || !panelDesc) return;

    viewTabs.forEach((tab) => {
      const isActive = tab.dataset.view === key;
      tab.classList.toggle("active", isActive);
      tab.setAttribute("aria-selected", isActive ? "true" : "false");
    });

    panelDesc.textContent = spec.desc;
    clearTimeout(swapTimer);
    showcaseImg.classList.add("is-swapping");

    swapTimer = window.setTimeout(() => {
      showcaseImg.src = spec.src;
      showcaseImg.alt = spec.alt;
      showcaseImg.classList.toggle("is-narrow", spec.narrow);
      requestAnimationFrame(() => {
        showcaseImg.classList.remove("is-swapping");
      });
    }, 110);
  }

  viewTabs.forEach((tab) => {
    tab.addEventListener("click", () => selectView(tab.dataset.view));
  });

  // Install Platform Switcher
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

  function selectOs(osKey, updateHero) {
    const spec = PLATFORMS[osKey];
    if (!spec) return;

    osTabs.forEach((tab) => {
      const isActive = tab.dataset.os === osKey;
      tab.classList.toggle("active", isActive);
      tab.setAttribute("aria-selected", isActive ? "true" : "false");
    });

    if (step1Title) step1Title.textContent = spec.step1Title;
    if (step1Body) step1Body.innerHTML = spec.step1Html;
    if (step2Title) step2Title.textContent = spec.step2Title;
    if (step2Body) step2Body.innerHTML = spec.step2Html;
    if (step3Title) step3Title.textContent = spec.step3Title;
    if (step3Body) step3Body.innerHTML = spec.step3Html;
    if (installCmd) installCmd.textContent = spec.cmd;
    if (releaseDownloadBtn) releaseDownloadBtn.textContent = spec.btnLabel;
    if (updateHero && heroDownloadBtn && (osKey === "windows" || osKey === "macos")) {
      heroDownloadBtn.textContent = spec.heroLabel;
    }
  }

  osTabs.forEach((tab) => {
    tab.addEventListener("click", () => selectOs(tab.dataset.os, false));
  });

  // Default to macOS on Apple machines, Windows otherwise
  const isMac = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || "");
  if (isMac) {
    selectOs("macos", true);
    document.querySelectorAll(".spec-keys kbd").forEach((k) => {
      if (k.textContent === "Ctrl") k.textContent = "⌘";
    });
  }

  // Copy command helper
  if (copyCmdBtn && installCmd) {
    let copyTimer = 0;
    copyCmdBtn.addEventListener("click", async () => {
      const text = installCmd.textContent || "";
      try {
        await navigator.clipboard.writeText(text);
        copyCmdBtn.textContent = "Copied";
      } catch {
        copyCmdBtn.textContent = "Select to copy";
      }
      clearTimeout(copyTimer);
      copyTimer = window.setTimeout(() => {
        copyCmdBtn.textContent = "Copy command";
      }, 1800);
    });
  }

  // Mobile Menu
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
