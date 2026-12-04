(() => {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const fine = window.matchMedia("(pointer: fine)").matches;

  document.getElementById("year").textContent = new Date().getFullYear();

  /* ---------- nav state ---------- */
  const nav = document.getElementById("nav");
  const onScroll = () => nav.classList.toggle("scrolled", window.scrollY > 30);
  onScroll();
  window.addEventListener("scroll", onScroll, { passive: true });

  /* ---------- cursor glow + magnetic buttons ---------- */
  const glow = document.querySelector(".cursor-glow");
  if (fine && !reduced) {
    let gx = -999, gy = -999, tx = -999, ty = -999;
    window.addEventListener("pointermove", (e) => { tx = e.clientX; ty = e.clientY; }, { passive: true });
    const loop = () => {
      gx += (tx - gx) * 0.12;
      gy += (ty - gy) * 0.12;
      glow.style.transform = `translate3d(${gx}px, ${gy}px, 0)`;
      requestAnimationFrame(loop);
    };
    loop();

    document.querySelectorAll(".magnetic").forEach((el) => {
      el.addEventListener("pointermove", (e) => {
        const r = el.getBoundingClientRect();
        const x = e.clientX - r.left - r.width / 2;
        const y = e.clientY - r.top - r.height / 2;
        el.style.transform = `translate(${x * 0.22}px, ${y * 0.3}px)`;
      });
      el.addEventListener("pointerleave", () => { el.style.transform = ""; });
    });
  } else {
    glow.style.display = "none";
  }

  /* ---------- card spotlight ---------- */
  document.querySelectorAll(".card").forEach((card) => {
    card.addEventListener("pointermove", (e) => {
      const r = card.getBoundingClientRect();
      card.style.setProperty("--mx", `${e.clientX - r.left}px`);
      card.style.setProperty("--my", `${e.clientY - r.top}px`);
    });
  });

  /* ---------- scroll reveals + counters ---------- */
  const animateCount = (el) => {
    const to = +el.dataset.to;
    if (reduced || to === 0) { el.textContent = to; return; }
    const dur = 1600;
    const start = performance.now();
    const tick = (now) => {
      const p = Math.min((now - start) / dur, 1);
      el.textContent = Math.round(to * (1 - Math.pow(1 - p, 4)));
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };

  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add("in");
        entry.target.querySelectorAll(".count").forEach(animateCount);
        io.unobserve(entry.target);
      });
    },
    { threshold: 0.15, rootMargin: "0px 0px -8% 0px" }
  );
  document.querySelectorAll("main .reveal:not(.hero .reveal)").forEach((el) => io.observe(el));

  /* ---------- statement: word-by-word light-up on scroll ---------- */
  const statement = document.getElementById("statement");
  const words = statement.textContent.trim().split(/\s+/);
  statement.innerHTML = words.map((w) => `<span class="w">${w}</span>`).join(" ");
  const wordEls = [...statement.querySelectorAll(".w")];

  /* ---------- how it works: scroll-driven stages ---------- */
  const doc = document.getElementById("doc");
  const shardHost = doc.querySelector(".doc-shards");
  const stageLabel = document.getElementById("stageLabel");
  const labels = ["01 / FRAGMENT", "02 / SCATTER", "03 / REASSEMBLE"];
  const cols = 10, rows = 14;
  const sw = 210 / cols, sh = 280 / rows;
  const shards = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const s = document.createElement("span");
      s.className = "shard";
      s.style.left = `${c * sw + 1}px`;
      s.style.top = `${r * sh + 1}px`;
      s.style.width = `${sw - 2}px`;
      s.style.height = `${sh - 2}px`;
      const ang = Math.random() * Math.PI * 2;
      const dist = 90 + Math.random() * 200;
      s.dataset.t = `translate(${Math.cos(ang) * dist}px, ${Math.sin(ang) * dist * 0.75}px) rotate(${(Math.random() - 0.5) * 180}deg) scale(${0.35 + Math.random() * 0.4})`;
      s.style.transitionDelay = `${Math.random() * 0.25}s`;
      shardHost.appendChild(s);
      shards.push(s);
    }
  }

  const setStage = (n) => {
    if (doc.dataset.stage === String(n)) return;
    doc.dataset.stage = n;
    stageLabel.textContent = labels[n];
    shards.forEach((s) => { s.style.transform = n === 1 ? s.dataset.t : ""; });
  };
  setStage(0);

  const steps = [...document.querySelectorAll(".step")];
  const stepIO = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        steps.forEach((s) => s.classList.toggle("active", s === entry.target));
        setStage(+entry.target.dataset.stage);
      });
    },
    { rootMargin: "-45% 0px -45% 0px" }
  );
  steps.forEach((s) => stepIO.observe(s));
  steps[0].classList.add("active");

  /* ---------- scroll-linked updates ---------- */
  let ticking = false;
  const onScrollFrame = () => {
    const r = statement.getBoundingClientRect();
    const vh = window.innerHeight;
    const p = Math.min(Math.max((vh * 0.85 - r.top) / (r.height + vh * 0.4), 0), 1);
    const lit = Math.round(p * wordEls.length);
    wordEls.forEach((w, i) => w.classList.toggle("lit", i < lit));
    ticking = false;
  };
  window.addEventListener("scroll", () => {
    if (!ticking) { ticking = true; requestAnimationFrame(onScrollFrame); }
  }, { passive: true });
  onScrollFrame();

  /* ---------- CTA form (client-side only) ---------- */
  const form = document.getElementById("ctaForm");
  const note = document.getElementById("formNote");
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const email = form.email.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      note.textContent = "Please enter a valid work email.";
      note.classList.add("error");
      return;
    }
    note.classList.remove("error");
    note.textContent = "You're on the list. We'll be in touch soon.";
    form.reset();
  });

  /* ---------- hero field: packets travelling a fragmented mesh ---------- */
  const canvas = document.getElementById("field");
  const ctx = canvas.getContext("2d");
  let W, H, DPR, nodes = [], links = [], packets = [];
  let mouse = { x: -9999, y: -9999 };
  const colors = ["124,242,255", "139,123,255", "255,139,209"];

  const build = () => {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = canvas.clientWidth;
    H = canvas.clientHeight;
    canvas.width = W * DPR;
    canvas.height = H * DPR;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);

    const count = Math.round(Math.min(90, (W * H) / 16000));
    nodes = Array.from({ length: count }, () => ({
      x: Math.random() * W,
      y: Math.random() * H,
      vx: (Math.random() - 0.5) * 0.15,
      vy: (Math.random() - 0.5) * 0.15,
    }));
    packets = [];
  };

  const relink = () => {
    links = [];
    const max = Math.min(W, H) * 0.2;
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const dx = nodes[i].x - nodes[j].x, dy = nodes[i].y - nodes[j].y;
        const d = Math.hypot(dx, dy);
        if (d < max) links.push([i, j, 1 - d / max]);
      }
    }
  };

  const spawn = () => {
    if (!links.length) return;
    const l = links[(Math.random() * links.length) | 0];
    packets.push({ a: l[0], b: l[1], t: 0, s: 0.006 + Math.random() * 0.012, c: colors[(Math.random() * 3) | 0] });
  };

  const draw = () => {
    ctx.clearRect(0, 0, W, H);
    for (const n of nodes) {
      n.x += n.vx; n.y += n.vy;
      if (n.x < 0 || n.x > W) n.vx *= -1;
      if (n.y < 0 || n.y > H) n.vy *= -1;
      const dx = n.x - mouse.x, dy = n.y - mouse.y, d = Math.hypot(dx, dy);
      if (d < 140) { n.x += (dx / d) * 0.8; n.y += (dy / d) * 0.8; }
    }
    relink();

    ctx.lineWidth = 1;
    for (const [i, j, k] of links) {
      ctx.strokeStyle = `rgba(160,170,210,${k * 0.16})`;
      ctx.beginPath();
      ctx.moveTo(nodes[i].x, nodes[i].y);
      ctx.lineTo(nodes[j].x, nodes[j].y);
      ctx.stroke();
    }
    for (const n of nodes) {
      ctx.fillStyle = "rgba(220,225,245,.55)";
      ctx.fillRect(n.x - 1, n.y - 1, 2, 2);
    }

    if (Math.random() < 0.35) spawn();
    packets = packets.filter((p) => p.t <= 1);
    for (const p of packets) {
      p.t += p.s;
      const a = nodes[p.a], b = nodes[p.b];
      const x = a.x + (b.x - a.x) * p.t, y = a.y + (b.y - a.y) * p.t;
      const tx = a.x + (b.x - a.x) * Math.max(p.t - 0.18, 0), ty = a.y + (b.y - a.y) * Math.max(p.t - 0.18, 0);
      const g = ctx.createLinearGradient(tx, ty, x, y);
      g.addColorStop(0, `rgba(${p.c},0)`);
      g.addColorStop(1, `rgba(${p.c},.9)`);
      ctx.strokeStyle = g;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(x, y);
      ctx.stroke();
      ctx.fillStyle = `rgba(${p.c},1)`;
      ctx.beginPath();
      ctx.arc(x, y, 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  let running = true;
  const frame = () => {
    if (running) draw();
    if (!reduced) requestAnimationFrame(frame);
  };

  build();
  if (reduced) { relink(); draw(); } else frame();

  new IntersectionObserver(([e]) => { running = e.isIntersecting; }).observe(canvas);
  canvas.parentElement.addEventListener("pointermove", (e) => {
    const r = canvas.getBoundingClientRect();
    mouse = { x: e.clientX - r.left, y: e.clientY - r.top };
  });
  canvas.parentElement.addEventListener("pointerleave", () => { mouse = { x: -9999, y: -9999 }; });

  let rt;
  window.addEventListener("resize", () => {
    clearTimeout(rt);
    rt = setTimeout(() => { build(); if (reduced) { relink(); draw(); } }, 150);
  });
})();
