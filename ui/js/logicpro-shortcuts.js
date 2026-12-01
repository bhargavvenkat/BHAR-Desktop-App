/* /Users/bhargav/Documents/Websites/BHAR Music/js/logicpro-shortcuts.js */
(() => {
  const UI_STRINGS = {
    en: {
      appTitle: "Logic Pro 13 Key Command Studio",
      lcdTotal: "COMMANDS",
      lcdMastered: "MASTERED",
      lcdStreak: "STREAK",
      modeExplore: "Explore",
      modeFlashcards: "Flashcards",
      modeQuiz: "Speed Drill",
      kbTitle: "MACBOOK KEYBOARD VISUALIZER — Click any card or press keys",
      hideKb: "Hide Keyboard",
      showKb: "Show Keyboard",
      searchPlaceholder: "Search function, key (e.g. Command-U, Marker, Solo)...",
      modFilter: "Modifiers:",
      hideMastered: "Hide Mastered",
      showingCount: "Showing {n} shortcuts",
      allCategories: "All Commands",
      fcTapHint: "Click or press Space to reveal key command",
      btnPrev: "← Previous",
      btnMastered: "✓ Mark Mastered",
      btnUnmastered: "★ Mastered",
      btnShuffle: "⇄ Shuffle",
      btnNext: "Next →",
      quizTag: "STUDIO REFLEX DRILL",
      quizScore: "Score:",
      quizCorrect: "Spot on! Loading next command...",
      quizWrong: "Not quite — correct key command highlighted above."
    },
    ta: {
      appTitle: "லாஜிக் புரோ 13 விசைப்பலகை குறுக்குவழிகள்",
      lcdTotal: "கட்டளைகள்",
      lcdMastered: "கற்றவை",
      lcdStreak: "தொடர் வெற்றி",
      modeExplore: "ஆராய்க",
      modeFlashcards: "நினைவு அட்டை",
      modeQuiz: "வேகப் பயிற்சி",
      kbTitle: "மேக்புக் விசைப்பலகை காட்டி — அட்டையைத் தட்டவும்",
      hideKb: "விசைப்பலகை மறை",
      showKb: "விசைப்பலகை காட்டு",
      searchPlaceholder: "செயல்பாடு அல்லது விசையைத் தேடுங்கள் (எ.கா. Record, Marker)...",
      modFilter: "துணை விசைகள்:",
      hideMastered: "கற்றவற்றை மறை",
      showingCount: "{n} குறுக்குவழிகள் காட்டப்படுகின்றன",
      allCategories: "அனைத்து கட்டளைகள்",
      fcTapHint: "விசைக் கட்டளையைப் பார்க்க அட்டையைத் தட்டவும்",
      btnPrev: "← முந்தையது",
      btnMastered: "✓ கற்றதாகக் குறி",
      btnUnmastered: "★ கற்றாயிற்று",
      btnShuffle: "⇄ கலைத்துப் போடு",
      btnNext: "அடுத்தது →",
      quizTag: "விரைவு நினைவாற்றல் பயிற்சி",
      quizScore: "மதிப்பெண்:",
      quizCorrect: "மிகச் சரி! அடுத்த கட்டளை வருகிறது...",
      quizWrong: "தவறான விடை — சரியான விசை மேலே காட்டப்பட்டுள்ளது."
    }
  };

  const CATEGORIES_TA = {
    "Transport & Recording": "இயக்கம் & ஒலிப்பதிவு",
    "Navigation & Locators": "நகர்வு & லொக்கேட்டர்கள்",
    "Markers": "குறிப்பான்கள் (Markers)",
    "Windows & Editors": "சாளரங்கள் & எடிட்டர்கள்",
    "Automation & Groups": "ஆட்டோமேஷன் & குழுக்கள்",
    "Project & File": "திட்டம் & கோப்புகள்",
    "Channel Strip & Mixing": "மிக்சர் & சேனல் ஸ்ட்ரிப்",
    "Nudge & Live Loops": "நுணுக்க நகர்வு & லைவ் லூப்ஸ்"
  };

  let shortcuts = [];
  let currentLang = localStorage.getItem("bhar_lp13_lang") || "en";
  let masteredIds = new Set(JSON.parse(localStorage.getItem("bhar_lp13_mastered") || "[]"));
  let activeCategory = "ALL";
  let activeMods = new Set();
  let searchQuery = "";
  let hideMastered = false;
  let selectedShortcutId = null;
  let isKbVisible = true;

  // Flashcard & Quiz State
  let fcDeck = [];
  let fcIndex = 0;
  let quizScore = 0;
  let quizStreak = 0;
  let currentQuizItem = null;

  // Authentic MacBook Built-in Keyboard Orientation (6 Rows)
  const MACBOOK_ROWS = [
    {
      className: "row-fn",
      keys: [
        { label: "esc", key: "esc", fn: true, w: "fn-row-key esc-key" },
        { label: "F1", key: "f1", fn: true, w: "fn-row-key" },
        { label: "F2", key: "f2", fn: true, w: "fn-row-key" },
        { label: "F3", key: "f3", fn: true, w: "fn-row-key" },
        { label: "F4", key: "f4", fn: true, w: "fn-row-key" },
        { label: "F5", key: "f5", fn: true, w: "fn-row-key" },
        { label: "F6", key: "f6", fn: true, w: "fn-row-key" },
        { label: "F7", key: "f7", fn: true, w: "fn-row-key" },
        { label: "F8", key: "f8", fn: true, w: "fn-row-key" },
        { label: "F9", key: "f9", fn: true, w: "fn-row-key" },
        { label: "F10", key: "f10", fn: true, w: "fn-row-key" },
        { label: "F11", key: "f11", fn: true, w: "fn-row-key" },
        { label: "F12", key: "f12", fn: true, w: "fn-row-key" },
        { label: "", key: "touchid", touchId: true }
      ]
    },
    {
      className: "row-numbers",
      keys: [
        { sub: "~", main: "`", key: "`" },
        { sub: "!", main: "1", key: "1" }, { sub: "@", main: "2", key: "2" },
        { sub: "#", main: "3", key: "3" }, { sub: "$", main: "4", key: "4" },
        { sub: "%", main: "5", key: "5" }, { sub: "^", main: "6", key: "6" },
        { sub: "&", main: "7", key: "7" }, { sub: "*", main: "8", key: "8" },
        { sub: "(", main: "9", key: "9" }, { sub: ")", main: "0", key: "0" },
        { sub: "_", main: "-", key: "-" }, { sub: "+", main: "=", key: "=" },
        { label: "delete", key: "delete", w: "w-tab" }
      ]
    },
    {
      className: "row-qwerty",
      keys: [
        { label: "tab", key: "tab", w: "w-tab" },
        { label: "Q", key: "q" }, { label: "W", key: "w" }, { label: "E", key: "e" },
        { label: "R", key: "r" }, { label: "T", key: "t" }, { label: "Y", key: "y" },
        { label: "U", key: "u" }, { label: "I", key: "i" }, { label: "O", key: "o" },
        { label: "P", key: "p" }, { sub: "{", main: "[", key: "[" },
        { sub: "}", main: "]", key: "]" }, { sub: "|", main: "\\", key: "\\", w: "w-slash" }
      ]
    },
    {
      className: "row-home",
      keys: [
        { label: "caps lock", key: "caps", w: "w-caps" },
        { label: "A", key: "a" }, { label: "S", key: "s" }, { label: "D", key: "d" },
        { label: "F", key: "f" }, { label: "G", key: "g" }, { label: "H", key: "h" },
        { label: "J", key: "j" }, { label: "K", key: "k" }, { label: "L", key: "l" },
        { sub: ":", main: ";", key: ";" }, { sub: "\"", main: "'", key: "'" },
        { label: "return", key: "return", w: "w-return" }
      ]
    },
    {
      className: "row-bottom",
      keys: [
        { label: "shift", key: "shift", mod: true, w: "w-shift-l" },
        { label: "Z", key: "z" }, { label: "X", key: "x" }, { label: "C", key: "c" },
        { label: "V", key: "v" }, { label: "B", key: "b" }, { label: "N", key: "n" },
        { label: "M", key: "m" }, { sub: "<", main: ",", key: "," },
        { sub: ">", main: ".", key: "." }, { sub: "?", main: "/", key: "/" },
        { label: "shift", key: "shift", mod: true, w: "w-shift-r" }
      ]
    },
    {
      className: "row-modifiers",
      keys: [
        { sym: "fn", label: "🌐", key: "fn", mod: true, w: "w-mod" },
        { sym: "⌃", label: "control", key: "control", mod: true, w: "w-mod" },
        { sym: "⌥", label: "option", key: "option", mod: true, w: "w-mod" },
        { sym: "⌘", label: "command", key: "command", mod: true, w: "w-cmd" },
        { label: "", key: "space bar", w: "space-key" },
        { sym: "⌘", label: "command", key: "command", mod: true, w: "w-cmd" },
        { sym: "⌥", label: "option", key: "option", mod: true, w: "w-mod" },
        { type: "arrows" }
      ]
    }
  ];

  // Strips numpad glyph and cleans key strings (e.g. "𝍖 1" -> "1")
  function normalizeKeyString(keyStr) {
    if (!keyStr) return "";
    return keyStr
      .replace(/𝍖/g, "")
      .replace(/\s+-\s+/g, "-")
      .replace(/^-+|-+$/g, "")
      .trim();
  }

  async function init() {
    renderKeyboard();
    bindEvents();
    applyLanguage(currentLang);
    runIntroAnimations();

    try {
      const res = await fetch("../json/logicpro-shortcuts.json");
      const rawData = await res.json();
      shortcuts = rawData.map((item) => ({
        ...item,
        keys: normalizeKeyString(item.keys)
      }));
    } catch (err) {
      console.error("Failed to load shortcuts JSON:", err);
      shortcuts = [];
    }

    buildCategoryPills();
    updateCounters();
    renderExploreGrid(true);
    initFlashcards();
    nextQuizQuestion();
  }

  function runIntroAnimations() {
    if (typeof gsap === "undefined") return;

    gsap.to(".orb-1", { x: 40, y: 30, duration: 8, repeat: -1, yoyo: true, ease: "sine.inOut" });
    gsap.to(".orb-2", { x: -35, y: 45, duration: 10, repeat: -1, yoyo: true, ease: "sine.inOut" });
    gsap.to(".orb-3", { x: 30, y: -35, duration: 9, repeat: -1, yoyo: true, ease: "sine.inOut" });

    gsap.from(".transport-bar, .keyboard-rack, .filter-bar", {
      y: 18,
      opacity: 0,
      duration: 0.65,
      stagger: 0.1,
      ease: "power3.out"
    });
  }

  function createKeyElement(item, idx) {
    const k = document.createElement("div");
    k.className = "kb-key";
    if (item.w) {
      item.w.split(" ").forEach((cls) => k.classList.add(cls));
    }
    if (item.touchId) {
      k.classList.add("touch-id-key");
      k.innerHTML = `<span class="touch-id-ring"></span>`;
      return k;
    }
    k.dataset.key = item.key;
    if (item.mod) {
      k.dataset.side = idx > 3 ? "right" : "left";
    }
    if (item.sym && item.label) {
      k.innerHTML = `<span class="mod-sym">${item.sym}</span><span class="mod-txt">${item.label}</span>`;
    } else if (item.sub && item.main) {
      k.classList.add("has-sub");
      k.innerHTML = `<span class="key-sub">${item.sub}</span><span class="key-main">${item.main}</span>`;
    } else {
      k.textContent = item.label;
    }
    return k;
  }

  function renderKeyboard() {
    const kb = document.getElementById("mac-keyboard");
    kb.innerHTML = "";

    MACBOOK_ROWS.forEach((rowData) => {
      const rDiv = document.createElement("div");
      rDiv.className = `kb-row ${rowData.className}`;

      rowData.keys.forEach((item, idx) => {
        if (item.type === "arrows") {
          const cluster = document.createElement("div");
          cluster.className = "arrow-cluster";

          const leftArrow = document.createElement("div");
          leftArrow.className = "kb-key arrow-key";
          leftArrow.dataset.key = "←";
          leftArrow.textContent = "◀";

          const upArrow = document.createElement("div");
          upArrow.className = "kb-key arrow-half";
          upArrow.dataset.key = "↑";
          upArrow.textContent = "▲";

          const downArrow = document.createElement("div");
          downArrow.className = "kb-key arrow-half";
          downArrow.dataset.key = "↓";
          downArrow.textContent = "▼";

          const rightArrow = document.createElement("div");
          rightArrow.className = "kb-key arrow-key";
          rightArrow.dataset.key = "→";
          rightArrow.textContent = "▶";

          cluster.appendChild(leftArrow);
          cluster.appendChild(upArrow);
          cluster.appendChild(downArrow);
          cluster.appendChild(rightArrow);
          rDiv.appendChild(cluster);
        } else {
          rDiv.appendChild(createKeyElement(item, idx));
        }
      });

      kb.appendChild(rDiv);
    });
  }

  function scrollToKeyboard() {
    if (!isKbVisible) return;
    const kbRack = document.querySelector(".keyboard-rack");
    if (!kbRack) return;

    const rect = kbRack.getBoundingClientRect();
    const isAlreadyVisible = rect.top >= 12 && rect.bottom <= window.innerHeight;
    if (!isAlreadyVisible) {
      kbRack.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }

  function highlightShortcutOnKeyboard(keyStr) {
    document.querySelectorAll(".kb-key").forEach((el) => {
      el.classList.remove("lit");
    });

    const cleaned = normalizeKeyString(keyStr);
    if (!cleaned || cleaned.includes("Unassigned")) return;

    // Highlight only left modifier key to avoid misleading duplicate highlights
    const modifiers = ["Command", "Option", "Control", "Shift"];
    modifiers.forEach((mod) => {
      if (cleaned.includes(mod)) {
        const modKeyEl = document.querySelector(`.kb-key[data-key="${mod.toLowerCase()}"][data-side="left"]`);
        if (modKeyEl) modKeyEl.classList.add("lit");
      }
    });

    let basePart = cleaned;
    modifiers.forEach((mod) => {
      basePart = basePart.replace(mod + "-", "").replace(mod, "");
    });
    basePart = basePart.trim();

    const symbolMatch = basePart.match(/\(([^)]+)\)/);
    let targetKey = symbolMatch ? symbolMatch[1] : basePart;

    const aliasMap = {
      "Space bar": "space bar",
      "Grave Accent": "`",
      "Up Arrow": "↑",
      "Down Arrow": "↓",
      "Left Arrow": "←",
      "Right Arrow": "→",
      "Asterisk": "*",
      "Equal Sign": "=",
      "Hyphen": "-",
      "Period": ".",
      "Comma": ",",
      "Slash": "/",
      "Apostrophe": "'",
      "Right Bracket": "]",
      "Left Bracket": "[",
      "⌅": "return",
      "↩": "return",
      "⌫": "delete",
      "⇥": "tab",
      "↖": "1",
      "↘": "0"
    };

    if (aliasMap[targetKey]) targetKey = aliasMap[targetKey];
    Object.keys(aliasMap).forEach((word) => {
      if (basePart.startsWith(word)) targetKey = aliasMap[word];
    });

    const normalized = targetKey.toLowerCase();
    const targetEl = document.querySelector(`.kb-key[data-key="${normalized}"]`);

    if (targetEl) {
      targetEl.classList.add("lit");
      targetEl.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
      if (typeof gsap !== "undefined") {
        gsap.fromTo(targetEl, { scale: 1.12 }, { scale: 1, duration: 0.25, ease: "back.out(2)" });
      }
    }
  }

  function buildCategoryPills() {
    const container = document.getElementById("category-pills");
    const fcSelect = document.getElementById("fc-category-select");
    container.innerHTML = "";
    fcSelect.innerHTML = "";

    const categories = ["ALL", ...new Set(shortcuts.map((s) => s.category))];

    categories.forEach((cat) => {
      const label = cat === "ALL"
        ? UI_STRINGS[currentLang].allCategories
        : currentLang === "ta" ? (CATEGORIES_TA[cat] || cat) : cat;

      const btn = document.createElement("button");
      btn.className = `cat-pill ${activeCategory === cat ? "active" : ""}`;
      btn.textContent = label;
      btn.addEventListener("click", () => {
        activeCategory = cat;
        buildCategoryPills();
        renderExploreGrid(true);
      });
      container.appendChild(btn);

      const opt = document.createElement("option");
      opt.value = cat;
      opt.textContent = label;
      fcSelect.appendChild(opt);
    });
  }

  function formatKeyBadges(keyStr) {
    const cleaned = normalizeKeyString(keyStr);
    if (!cleaned || cleaned.includes("Unassigned")) {
      return `<span class="keycap unassigned">${currentLang === "ta" ? "ஒதுக்கப்படவில்லை" : "Unassigned"}</span>`;
    }

    const parts = cleaned.split("-");
    const prettyMap = {
      Command: "⌘ Command",
      Option: "⌥ Option",
      Control: "⌃ Control",
      Shift: "⇧ Shift"
    };

    return parts
      .map((part) => {
        const p = part.trim();
        return `<span class="keycap">${prettyMap[p] || p}</span>`;
      })
      .join("");
  }

  function getFilteredShortcuts() {
    return shortcuts.filter((item) => {
      if (activeCategory !== "ALL" && item.category !== activeCategory) return false;
      if (hideMastered && masteredIds.has(item.id)) return false;

      if (activeMods.size > 0) {
        for (const mod of activeMods) {
          if (!item.keys.includes(mod)) return false;
        }
      }

      if (searchQuery) {
        const q = searchQuery.toLowerCase();
        const matchEn = item.title_en.toLowerCase().includes(q) || item.desc_en.toLowerCase().includes(q);
        const matchTa = item.title_ta.toLowerCase().includes(q) || item.desc_ta.toLowerCase().includes(q);
        const matchKey = item.keys.toLowerCase().includes(q);
        return matchEn || matchTa || matchKey;
      }
      return true;
    });
  }

  function renderExploreGrid(animate = false) {
    const grid = document.getElementById("shortcuts-grid");
    const filtered = getFilteredShortcuts();
    const countLabel = UI_STRINGS[currentLang].showingCount.replace("{n}", filtered.length);
    document.getElementById("results-counter").textContent = countLabel;

    grid.innerHTML = filtered.map((item) => {
      const isMastered = masteredIds.has(item.id);
      const isSelected = selectedShortcutId === item.id;
      const title = currentLang === "ta" ? item.title_ta : item.title_en;
      const desc = currentLang === "ta" ? item.desc_ta : item.desc_en;
      const cat = currentLang === "ta" ? (CATEGORIES_TA[item.category] || item.category) : item.category;

      return `
        <article class="shortcut-card ${isMastered ? "mastered" : ""} ${isSelected ? "selected" : ""}" data-id="${item.id}">
          <div class="card-top">
            <span class="card-category">${cat}</span>
            <button class="master-check" type="button" data-master-id="${item.id}" title="Toggle Mastered">
              ${isMastered ? "✓" : "○"}
            </button>
          </div>
          <h3 class="card-title">${title}</h3>
          <div class="card-keys">${formatKeyBadges(item.keys)}</div>
          <p class="card-desc">${desc}</p>
        </article>
      `;
    }).join("");

    if (animate && typeof gsap !== "undefined") {
      gsap.fromTo(
        grid.querySelectorAll(".shortcut-card"),
        { opacity: 0, y: 14 },
        { opacity: 1, y: 0, duration: 0.35, stagger: { amount: 0.25, from: "start" }, ease: "power2.out", clearProps: "transform" }
      );
    }

    grid.querySelectorAll(".shortcut-card").forEach((card) => {
      card.addEventListener("click", (e) => {
        if (e.target.closest(".master-check")) return;
        const id = Number(card.dataset.id);
        selectedShortcutId = id;
        const item = shortcuts.find((s) => s.id === id);
        if (item) {
          highlightShortcutOnKeyboard(item.keys);
          scrollToKeyboard();
        }
        grid.querySelectorAll(".shortcut-card").forEach((c) => c.classList.remove("selected"));
        card.classList.add("selected");
      });
    });

    grid.querySelectorAll(".master-check").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleMastered(Number(btn.dataset.masterId));
      });
    });
  }

  function toggleMastered(id) {
    if (masteredIds.has(id)) {
      masteredIds.delete(id);
    } else {
      masteredIds.add(id);
    }
    localStorage.setItem("bhar_lp13_mastered", JSON.stringify([...masteredIds]));
    updateCounters();
    renderExploreGrid(false);
    updateFlashcardUI();
  }

  function updateCounters() {
    document.getElementById("lcd-total-count").textContent = String(shortcuts.length).padStart(3, "0");
    document.getElementById("lcd-mastered-count").textContent = String(masteredIds.size).padStart(3, "0");
    document.getElementById("lcd-streak-count").textContent = String(quizStreak).padStart(2, "0");
  }

  /* Flashcards Mode */
  function initFlashcards() {
    const selCat = document.getElementById("fc-category-select").value || "ALL";
    fcDeck = selCat === "ALL" ? [...shortcuts] : shortcuts.filter((s) => s.category === selCat);
    fcIndex = 0;
    updateFlashcardUI();
  }

  function updateFlashcardUI() {
    if (!fcDeck.length) return;
    const cardEl = document.getElementById("flashcard");
    cardEl.classList.remove("flipped");
    const item = fcDeck[fcIndex];

    document.getElementById("fc-progress").textContent = `Card ${fcIndex + 1} / ${fcDeck.length}`;
    document.getElementById("fc-cat-badge").textContent =
      currentLang === "ta" ? (CATEGORIES_TA[item.category] || item.category) : item.category;
    document.getElementById("fc-question").textContent =
      currentLang === "ta" ? item.title_ta : item.title_en;
    document.getElementById("fc-answer-keys").innerHTML = formatKeyBadges(item.keys);
    document.getElementById("fc-answer-desc").textContent =
      currentLang === "ta" ? item.desc_ta : item.desc_en;

    const mBtn = document.getElementById("fc-mark-mastered");
    mBtn.textContent = masteredIds.has(item.id)
      ? UI_STRINGS[currentLang].btnUnmastered
      : UI_STRINGS[currentLang].btnMastered;

    highlightShortcutOnKeyboard(item.keys);

    if (typeof gsap !== "undefined") {
      gsap.fromTo(cardEl, { scale: 0.96, opacity: 0.8 }, { scale: 1, opacity: 1, duration: 0.25, ease: "power2.out" });
    }
  }

  /* Speed Drill Quiz Mode */
  function nextQuizQuestion() {
    const validPool = shortcuts.filter((s) => s.keys && !s.keys.includes("Unassigned"));
    if (validPool.length < 4) return;

    const target = validPool[Math.floor(Math.random() * validPool.length)];
    currentQuizItem = target;

    const distractors = [];
    while (distractors.length < 3) {
      const candidate = validPool[Math.floor(Math.random() * validPool.length)];
      if (candidate.keys !== target.keys && !distractors.some((d) => d.keys === candidate.keys)) {
        distractors.push(candidate);
      }
    }

    const choices = [target, ...distractors].sort(() => Math.random() - 0.5);

    document.getElementById("quiz-category").textContent =
      currentLang === "ta" ? (CATEGORIES_TA[target.category] || target.category) : target.category;
    document.getElementById("quiz-question").textContent =
      currentLang === "ta" ? target.title_ta : target.title_en;
    document.getElementById("quiz-explanation").textContent =
      currentLang === "ta" ? target.desc_ta : target.desc_en;
    document.getElementById("quiz-feedback").textContent = "";

    const optsContainer = document.getElementById("quiz-options");
    optsContainer.innerHTML = choices.map((c) => `
      <button class="quiz-opt-btn" type="button" data-keys="${c.keys}">
        ${c.keys}
      </button>
    `).join("");

    if (typeof gsap !== "undefined") {
      gsap.fromTo(".quiz-prompt-card, .quiz-opt-btn", { y: 10, opacity: 0 }, { y: 0, opacity: 1, duration: 0.3, stagger: 0.05 });
    }

    optsContainer.querySelectorAll(".quiz-opt-btn").forEach((btn) => {
      btn.addEventListener("click", () => handleQuizAnswer(btn));
    });
  }

  function handleQuizAnswer(selectedBtn) {
    const allBtns = document.querySelectorAll(".quiz-opt-btn");
    allBtns.forEach((b) => (b.disabled = true));

    const chosenKey = selectedBtn.dataset.keys;
    const isCorrect = chosenKey === currentQuizItem.keys;
    const feedback = document.getElementById("quiz-feedback");

    if (isCorrect) {
      selectedBtn.classList.add("correct");
      quizScore += 10;
      quizStreak += 1;
      feedback.textContent = UI_STRINGS[currentLang].quizCorrect;
      if (typeof gsap !== "undefined") {
        gsap.fromTo(selectedBtn, { scale: 1.03 }, { scale: 1, duration: 0.25 });
      }
    } else {
      selectedBtn.classList.add("wrong");
      quizStreak = 0;
      allBtns.forEach((b) => {
        if (b.dataset.keys === currentQuizItem.keys) b.classList.add("correct");
      });
      feedback.textContent = UI_STRINGS[currentLang].quizWrong;
      if (typeof gsap !== "undefined") {
        gsap.fromTo(selectedBtn, { x: -6 }, { x: 0, duration: 0.3, ease: "elastic.out(1, 0.3)" });
      }
    }

    highlightShortcutOnKeyboard(currentQuizItem.keys);
    document.getElementById("quiz-score").textContent = quizScore;
    updateCounters();

    setTimeout(() => {
      nextQuizQuestion();
    }, 1500);
  }

  /* Uniform Language Switch */
  function applyLanguage(lang) {
    currentLang = lang;
    localStorage.setItem("bhar_lp13_lang", lang);
    document.body.classList.toggle("lang-ta", lang === "ta");

    const toggleBtn = document.getElementById("lang-toggle");
    toggleBtn.classList.toggle("is-tamil", lang === "ta");
    toggleBtn.querySelectorAll(".lang-opt").forEach((opt) => {
      opt.classList.toggle("active", opt.dataset.lang === lang);
    });

    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.dataset.i18n;
      if (key === "hideKb") {
        el.textContent = isKbVisible ? UI_STRINGS[lang].hideKb : UI_STRINGS[lang].showKb;
      } else if (UI_STRINGS[lang][key]) {
        el.textContent = UI_STRINGS[lang][key];
      }
    });

    document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
      const key = el.dataset.i18nPlaceholder;
      if (UI_STRINGS[lang][key]) el.placeholder = UI_STRINGS[lang][key];
    });

    if (shortcuts.length) {
      buildCategoryPills();
      renderExploreGrid(false);
      updateFlashcardUI();
      if (currentQuizItem) {
        document.getElementById("quiz-category").textContent =
          lang === "ta" ? (CATEGORIES_TA[currentQuizItem.category] || currentQuizItem.category) : currentQuizItem.category;
        document.getElementById("quiz-question").textContent =
          lang === "ta" ? currentQuizItem.title_ta : currentQuizItem.title_en;
        document.getElementById("quiz-explanation").textContent =
          lang === "ta" ? currentQuizItem.desc_ta : currentQuizItem.desc_en;
      }
    }
  }

  function bindEvents() {
    document.getElementById("lang-toggle").addEventListener("click", () => {
      applyLanguage(currentLang === "en" ? "ta" : "en");
    });

    // Show/Hide Keyboard toggle
    const kbToggleBtn = document.getElementById("toggle-kb-btn");
    const kbViewport = document.getElementById("keyboard-viewport");
    kbToggleBtn.addEventListener("click", () => {
      isKbVisible = !isKbVisible;
      kbViewport.classList.toggle("hidden", !isKbVisible);
      kbToggleBtn.textContent = isKbVisible ? UI_STRINGS[currentLang].hideKb : UI_STRINGS[currentLang].showKb;
    });

    // Mode tabs
    document.querySelectorAll(".mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".mode-btn").forEach((b) => {
          b.classList.remove("active");
          b.setAttribute("aria-selected", "false");
        });
        btn.classList.add("active");
        btn.setAttribute("aria-selected", "true");

        const mode = btn.dataset.mode;
        document.getElementById("explore-controls").classList.toggle("hidden", mode !== "explore");
        document.getElementById("view-explore").classList.toggle("hidden", mode !== "explore");
        document.getElementById("view-flashcards").classList.toggle("hidden", mode !== "flashcards");
        document.getElementById("view-quiz").classList.toggle("hidden", mode !== "quiz");

        if (mode === "flashcards") updateFlashcardUI();
        if (mode === "quiz") nextQuizQuestion();
      });
    });

    // Search input
    const searchInput = document.getElementById("search-input");
    const clearBtn = document.getElementById("clear-search");
    searchInput.addEventListener("input", (e) => {
      searchQuery = e.target.value.trim();
      clearBtn.classList.toggle("hidden", !searchQuery);
      renderExploreGrid(false);
    });

    clearBtn.addEventListener("click", () => {
      searchQuery = "";
      searchInput.value = "";
      clearBtn.classList.add("hidden");
      renderExploreGrid(false);
    });

    // Modifier pills
    document.querySelectorAll(".mod-pill").forEach((pill) => {
      pill.addEventListener("click", () => {
        const mod = pill.dataset.mod;
        if (activeMods.has(mod)) {
          activeMods.delete(mod);
          pill.classList.remove("active");
        } else {
          activeMods.add(mod);
          pill.classList.add("active");
        }
        renderExploreGrid(true);
      });
    });

    document.getElementById("hide-mastered-chk").addEventListener("change", (e) => {
      hideMastered = e.target.checked;
      renderExploreGrid(true);
    });

    // Flashcard interactions
    const flashcard = document.getElementById("flashcard");
    flashcard.addEventListener("click", () => flashcard.classList.toggle("flipped"));
    flashcard.addEventListener("keydown", (e) => {
      if (e.code === "Space" || e.code === "Enter") {
        e.preventDefault();
        flashcard.classList.toggle("flipped");
      }
    });

    document.getElementById("fc-category-select").addEventListener("change", initFlashcards);
    document.getElementById("fc-prev").addEventListener("click", () => {
      fcIndex = (fcIndex - 1 + fcDeck.length) % fcDeck.length;
      updateFlashcardUI();
    });
    document.getElementById("fc-next").addEventListener("click", () => {
      fcIndex = (fcIndex + 1) % fcDeck.length;
      updateFlashcardUI();
    });
    document.getElementById("fc-shuffle").addEventListener("click", () => {
      fcDeck.sort(() => Math.random() - 0.5);
      fcIndex = 0;
      updateFlashcardUI();
    });
    document.getElementById("fc-mark-mastered").addEventListener("click", () => {
      if (fcDeck[fcIndex]) toggleMastered(fcDeck[fcIndex].id);
    });

    // Live physical keyboard press listener (lights left or right modifier based on e.location)
    const resolvePhysicalKeySelector = (e) => {
      const keyMap = {
        Meta: "command",
        Alt: "option",
        Control: "control",
        Shift: "shift",
        " ": "space bar",
        ArrowUp: "↑",
        ArrowDown: "↓",
        ArrowLeft: "←",
        ArrowRight: "→"
      };
      const mapped = (keyMap[e.key] || e.key).toLowerCase();
      if (["command", "option", "control", "shift"].includes(mapped)) {
        const side = e.location === 2 ? "right" : "left";
        return `.kb-key[data-key="${mapped}"][data-side="${side}"]`;
      }
      return `.kb-key[data-key="${mapped}"]`;
    };

    window.addEventListener("keydown", (e) => {
      if (document.activeElement === searchInput) return;
      document.querySelectorAll(resolvePhysicalKeySelector(e)).forEach((el) => el.classList.add("lit"));
    });

    window.addEventListener("keyup", (e) => {
      if (document.activeElement === searchInput) return;
      document.querySelectorAll(resolvePhysicalKeySelector(e)).forEach((el) => el.classList.remove("lit"));
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();