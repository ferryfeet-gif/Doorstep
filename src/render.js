// Renders the entrance dashboard as a 600x800 8-bit grayscale PNG.
// CLI:  node src/render.js [out.png]      (default: out/dashboard.png)
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadData } from "./data.js";
import { encodeGrayPng } from "./png.js";
import { drawIcon, iconKind, describe, isWet, isSnow, isThunder } from "./icons.js";

export const WIDTH = 600;
export const HEIGHT = 800;
const M = 28; // side margin

const FAMILY =
  ["Segoe UI", "DejaVu Sans", "Liberation Sans", "Arial", "Helvetica"].find((f) =>
    GlobalFonts.has(f)
  ) || "sans-serif";
const font = (size, weight = 400) => `${weight} ${size}px "${FAMILY}"`;

export async function loadConfig() {
  const path = fileURLToPath(new URL("../config.json", import.meta.url));
  return JSON.parse(await readFile(path, "utf8"));
}

// ---------- small helpers ----------
const deg = (t) => (t == null || Number.isNaN(t) ? "—" : `${Math.round(t) === 0 ? 0 : Math.round(t)}°`.replace("-", "−"));
const hhmm = (iso) => (iso ? iso.slice(11, 16) : "—");

function localParts(date, tz) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      weekday: "long",
      day: "numeric",
      month: "long",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .map((x) => [x.type, x.value])
  );
  return { weekday: p.weekday, day: p.day, month: p.month, hour: +p.hour, time: `${p.hour}:${p.minute}` };
}

function nextRefresh(hours, currentHour) {
  const sorted = [...hours].sort((a, b) => a - b);
  const h = sorted.find((x) => x > currentHour) ?? sorted[0];
  return `${String(h).padStart(2, "0")}:00`;
}

function fitText(ctx, text, maxWidth, size, weight) {
  let s = size;
  ctx.font = font(s, weight);
  while (s > 10 && ctx.measureText(text).width > maxWidth) ctx.font = font(--s, weight);
  return s;
}

function text(ctx, str, x, y, size, { weight = 400, align = "left", color = "#000", base = "alphabetic", max } = {}) {
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = base;
  if (max) fitText(ctx, str, max, size, weight);
  else ctx.font = font(size, weight);
  ctx.fillText(str, x, y);
  return ctx.measureText(str).width;
}

function hline(ctx, y, x1 = M, x2 = WIDTH - M, w = 3) {
  ctx.fillStyle = "#000";
  ctx.fillRect(x1, y, x2 - x1, w);
}

// ---------- "will my washing dry?" advice for the next ~12 hours ----------
export function advice(w, startIdx) {
  const h = w.hourly;
  const end = Math.min(startIdx + 12, h.time.length);
  const dryHours = [];
  let maxPop = 0, rainAt = null, maxWindMph = 0, minHumidity = 100;

  for (let i = startIdx; i < end; i++) {
    const pop = h.precipitation_probability[i] ?? 0;
    const code = h.weather_code[i];
    const temp = h.temperature_2m[i] ?? 10;
    const dew = h.dew_point_2m?.[i] ?? temp - 4;
    const hum = h.relative_humidity_2m?.[i] ?? 75;
    const windMph = (h.wind_speed_10m?.[i] ?? 0) * 0.621371;
    const spread = temp - dew;

    if (pop > maxPop) { maxPop = pop; rainAt = h.time[i]; }
    maxWindMph = Math.max(maxWindMph, windMph);
    minHumidity = Math.min(minHumidity, hum);

    const wetHour = isWet(code) || isSnow(code) || isThunder(code) || pop >= 35;
    if (!wetHour && hum <= 85 && spread >= 2.0) {
      dryHours.push({ idx: i, time: h.time[i], temp, hum, windMph, spread });
    }
  }

  let bestRun = [], curRun = [];
  for (const item of dryHours) {
    if (!curRun.length || item.idx === curRun[curRun.length - 1].idx + 1) {
      curRun.push(item);
    } else {
      if (curRun.length > bestRun.length) bestRun = curRun;
      curRun = [item];
    }
  }
  if (curRun.length > bestRun.length) bestRun = curRun;

  if (bestRun.length < 2) {
    const reason = maxPop >= 35 && rainAt
      ? `${maxPop}% rain risk around ${hhmm(rainAt)}`
      : `High humidity (${Math.round(minHumidity)}%+), slow evaporation`;
    return { title: "Keep washing indoors", detail: reason };
  }

  const startStr = hhmm(bestRun[0].time);
  const endHour = (Number(bestRun[bestRun.length - 1].time.slice(11, 13)) + 1) % 24;
  const endStr = `${String(endHour).padStart(2, "0")}:00`;
  const avgWind = Math.round(bestRun.reduce((s, x) => s + x.windMph, 0) / bestRun.length);
  const avgHum = Math.round(bestRun.reduce((s, x) => s + x.hum, 0) / bestRun.length);

  let title = "Decent drying window";
  if (bestRun.length >= 5 && avgHum <= 70 && avgWind >= 8) title = "Great drying weather";
  else if (bestRun.length >= 4 && avgHum <= 78) title = "Good drying outside";
  else if (maxPop >= 35 && rainAt) title = "Short drying window";

  const detail = `Best ${startStr}–${endStr} · ${avgHum}% humidity · ${avgWind} mph wind`;
  return { title, detail };
}

// ---------- sections ----------
function drawHeader(ctx, now, cfg, data) {
  const p = localParts(now, cfg.timezone);
  text(ctx, p.weekday, M, 58, 46, { weight: 700 });
  text(ctx, `${p.day} ${p.month}`, M, 94, 28);
  const place = data.weather?.location || cfg.city || "";
  text(ctx, place, WIDTH - M, 52, 24, { align: "right", weight: 700, max: 220 });
  text(ctx, `Updated ${p.time}`, WIDTH - M, 78, 19, { align: "right", color: "#333" });
  const soon = localParts(new Date(now.getTime() + 30 * 60 * 1000), cfg.timezone);
  text(ctx, `Next ${nextRefresh(cfg.refreshHours, soon.hour)}`, WIDTH - M, 100, 19, { align: "right", color: "#333" });
  hline(ctx, 112);
}

function currentIndex(w) {
  const prefix = w.current.time.slice(0, 13);
  const i = w.hourly.time.findIndex((t) => t.startsWith(prefix));
  return i < 0 ? 0 : i;
}

function drawSmoothCurve(ctx, coords) {
  for (let i = 0; i < coords.length - 1; i++) {
    const p0 = coords[i === 0 ? i : i - 1];
    const p1 = coords[i];
    const p2 = coords[i + 1];
    const p3 = coords[i + 2 < coords.length ? i + 2 : i + 1];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2.x, p2.y);
  }
}

function drawWeather(ctx, w, top) {
  if (!w) {
    text(ctx, "Weather unavailable", WIDTH / 2, top + 120, 34, { align: "center", weight: 700 });
    return top + 430;
  }
  const c = w.current;
  const d = w.daily;
  const idx = currentIndex(w);

  // Hero: icon on left, big temp in middle, details stacked on the right
  drawIcon(ctx, iconKind(c.weather_code, c.is_day), M + 66, top + 68, 126);
  const tx = M + 150;
  const tempStr = deg(c.temperature_2m);
  const tempW = text(ctx, tempStr, tx, top + 104, 102, { weight: 700 });

  const dx = tx + tempW + 16;
  const dMax = WIDTH - M - dx;
  text(ctx, describe(c.weather_code), dx, top + 46, 25, { weight: 700, max: dMax });
  text(ctx, `Feels ${deg(c.apparent_temperature)} · ${Math.round(c.wind_speed_10m * 0.621371)} mph`, dx, top + 76, 19, {
    color: "#222", max: dMax,
  });
  text(
    ctx,
    `H ${deg(d.temperature_2m_max[0])} · L ${deg(d.temperature_2m_min[0])} · Rain ${d.precipitation_probability_max[0] ?? 0}%`,
    dx, top + 102, 19, { color: "#222", max: dMax }
  );

  // Slimmer clothes-drying banner moved higher up
  const a = advice(w, idx);
  const by = top + 124;
  ctx.fillStyle = "#000";
  ctx.beginPath();
  ctx.roundRect(M, by, WIDTH - 2 * M, 58, 10);
  ctx.fill();
  text(ctx, a.title, WIDTH / 2, by + 28, 25, { weight: 700, align: "center", color: "#fff", max: WIDTH - 2 * M - 26 });
  text(ctx, a.detail, WIDTH / 2, by + 48, 16, { align: "center", color: "#fff", max: WIDTH - 2 * M - 26 });

  // Full-width smooth shaded 12h graph (temp curve + mm rain bars)
  const sy = by + 72;
  const gx = M + 32;
  const gw = WIDTH - M - gx - 6;
  const gy = sy + 26;
  const gh = 146;

  const hoursCount = 12;
  const pts = [];
  for (let k = 0; k < hoursCount; k++) {
    const i = Math.min(idx + k, w.hourly.time.length - 1);
    pts.push({
      time: hhmm(w.hourly.time[i]),
      temp: w.hourly.temperature_2m[i] ?? 0,
      rain: w.hourly.precipitation?.[i] ?? 0,
    });
  }

  const rawMin = Math.min(...pts.map((p) => p.temp));
  const rawMax = Math.max(...pts.map((p) => p.temp));
  const tMin = Math.floor(rawMin) - 1;
  const tMax = Math.max(Math.ceil(rawMax) + 1, tMin + 2);
  const rMax = Math.max(2, Math.ceil(Math.max(...pts.map((p) => p.rain))));

  // Top label + subtle horizontal gridlines
  text(ctx, "Next 12 hours · Temperature & Rainfall (mm)", gx, sy + 14, 16, { weight: 700, color: "#222" });
  ctx.fillStyle = "#e0e0e0";
  ctx.fillRect(gx, gy, gw, 1);
  ctx.fillRect(gx, gy + gh / 2, gw, 1);
  ctx.fillStyle = "#000";
  ctx.fillRect(gx, gy + gh, gw, 2);

  // Y-axis scales (temp left, rain right)
  text(ctx, `${tMax}°`, gx - 6, gy + 10, 14, { align: "right", color: "#333" });
  text(ctx, `${tMin}°`, gx - 6, gy + gh, 14, { align: "right", color: "#333" });
  text(ctx, `Max ${rMax}mm`, gx + gw, gy + 14, 14, { align: "right", color: "#444" });

  const stepX = gw / (hoursCount - 1);
  const coords = pts.map((p, k) => ({
    x: gx + k * stepX,
    y: gy + gh - ((p.temp - tMin) / (tMax - tMin)) * (gh - 22) - 6,
    ...p,
  }));

  // Smooth shaded area under temperature curve
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(coords[0].x, gy + gh);
  ctx.lineTo(coords[0].x, coords[0].y);
  drawSmoothCurve(ctx, coords);
  ctx.lineTo(coords[coords.length - 1].x, gy + gh);
  ctx.closePath();
  ctx.fillStyle = "#dcdcdc";
  ctx.fill();
  ctx.restore();


  // Rainfall bars in mm along the bottom
  const barW = Math.max(10, stepX * 0.42);
  for (let k = 0; k < hoursCount; k++) {
    const r = coords[k].rain;
    if (r > 0) {
      const bh = Math.max(4, (r / rMax) * (gh - 18));
      ctx.fillStyle = "#777";
      ctx.fillRect(coords[k].x - barW / 2, gy + gh - bh, barW, bh);
    }
  }

  // Smooth temperature line on top
  ctx.beginPath();
  ctx.moveTo(coords[0].x, coords[0].y);
  drawSmoothCurve(ctx, coords);
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 3;
  ctx.stroke();


  // Temperature labels & timestamps every 2 hours
  coords.forEach((p, k) => {
    if (k % 2 === 0) {
      ctx.fillStyle = "#000";
      ctx.beginPath();
      ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2);
      ctx.fill();
      text(ctx, deg(p.temp), p.x, p.y - 8, 15, { align: "center", weight: 700 });
      text(ctx, p.time, p.x, gy + gh + 19, 15, { align: "center", weight: 700 });
    }
  });

  return gy + gh + 32;
}

function drawSevenDay(ctx, w, top) {
  hline(ctx, top, M, WIDTH - M, 2);
  const y = top + 10;
  text(ctx, "5-DAY FORECAST", M, y + 14, 15, { weight: 700, color: "#333" });

  if (!w || !w.daily || !w.daily.time || w.daily.time.length < 2) {
    text(ctx, "5-day forecast unavailable", M, y + 50, 20, { color: "#333" });
    return y + 110;
  }

  const d = w.daily;
  const daysAvailable = Math.min(5, d.time.length - 1);
  const colW = (WIDTH - 2 * M) / daysAvailable;
  const rowY = y + 24;

  for (let k = 0; k < daysAvailable; k++) {
    const idx = k + 1;
    const cx = M + colW * k + colW / 2;
    const dt = new Date(`${d.time[idx]}T12:00:00Z`);
    const dayName = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" }).format(dt);

    text(ctx, dayName, cx, rowY + 14, 17, { align: "center", weight: 700 });
    drawIcon(ctx, iconKind(d.weather_code[idx], 1), cx, rowY + 46, 38);
    text(ctx, `${deg(d.temperature_2m_max[idx])}/${deg(d.temperature_2m_min[idx])}`, cx, rowY + 86, 16, {
      align: "center", weight: 700, max: colW - 4,
    });
    text(ctx, `${d.precipitation_probability_max[idx] ?? 0}%`, cx, rowY + 104, 14, {
      align: "center", color: "#333",
    });

    if (k < daysAvailable - 1) {
      ctx.fillStyle = "#d8d8d8";
      ctx.fillRect(M + colW * (k + 1), rowY + 4, 1, 102);
    }
  }

  return rowY + 114;
}

function drawVerse(ctx, v, top) {
  hline(ctx, top, M, WIDTH - M, 2);
  const maxWidth = WIDTH - 2 * M;
  const footerTop = HEIGHT - 50;
  const availH = footerTop - top - 8;

  if (!v) {
    text(ctx, "Verse of the day unavailable", M, top + 34, 18, { color: "#444" });
    return;
  }

  let fontSize = 18;
  let lineHeight = 23;
  let lines = [];
  while (fontSize >= 13) {
    lineHeight = Math.round(fontSize * 1.28);
    ctx.font = font(fontSize, 400);
    const words = `“${v.text}”`.split(/\s+/);
    lines = [];
    let line = "";
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width <= maxWidth) line = test;
      else { if (line) lines.push(line); line = word; }
    }
    if (line) lines.push(line);
    if (lines.length * lineHeight + 24 <= availH) break;
    fontSize--;
  }

  const maxLines = Math.max(1, Math.floor((availH - 22) / lineHeight));
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines);
    lines[maxLines - 1] = `${lines[maxLines - 1].replace(/[.,;:"”]+$/, "")}…”`;
  }

  let y = top + 12 + fontSize;
  for (const line of lines) {
    text(ctx, line, M, y, fontSize, { color: "#111" });
    y += lineHeight;
  }

  const refLabel = v.version ? `— ${v.reference} (${v.version})` : `— ${v.reference}`;
  text(ctx, refLabel, WIDTH - M, footerTop - 10, 15, { align: "right", weight: 700, color: "#333", max: maxWidth });
}

function drawFooter(ctx, data, cfg) {
  const w = data.weather;
  const y = HEIGHT - 20;
  hline(ctx, HEIGHT - 48, M, WIDTH - M, 2);
  let left = w ? `Sunrise ${hhmm(w.daily.sunrise[0])}  ·  Sunset ${hhmm(w.daily.sunset[0])}` : "";
  text(ctx, left, M, y, 19, { color: "#222" });
  const stale = [];
  for (const k of ["weather", "verse"]) {
    const at = data[`${k}StaleSince`];
    if (at) stale.push(`${k} from ${localParts(new Date(at), cfg.timezone).time}`);
    else if (data.errors.includes(k)) stale.push(`${k} offline`);
  }
  if (stale.length) text(ctx, `Offline: ${stale.join(", ")}`, WIDTH - M, y, 16, { align: "right", weight: 700, max: 250 });
}

export async function renderDashboard(cfg, now = new Date(), data = null) {
  data ??= await loadData(cfg);
  const canvas = createCanvas(WIDTH, HEIGHT);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

function getMoonPhase(date) {
  const synodic = 29.53058867;
  const knownNewMoon = Date.UTC(2000, 0, 6, 18, 14, 0);
  const daysSince = (date.getTime() - knownNewMoon) / 86400000;
  const phase = (((daysSince % synodic) + synodic) % synodic) / synodic;

  let name = "New Moon";
  if (phase < 0.03 || phase >= 0.97) name = "New Moon";
  else if (phase < 0.22) name = "Waxing Crescent";
  else if (phase < 0.28) name = "First Quarter";
  else if (phase < 0.47) name = "Waxing Gibbous";
  else if (phase < 0.53) name = "Full Moon";
  else if (phase < 0.72) name = "Waning Gibbous";
  else if (phase < 0.78) name = "Last Quarter";
  else name = "Waning Crescent";

  return { phase, name };
}

function drawMoonIcon(ctx, cx, cy, r, phase) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = "#222";
  ctx.fill();

  const waxing = phase <= 0.5;
  const k = Math.cos(phase * 2 * Math.PI);
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(cx, cy, r - 1.2, -Math.PI / 2, Math.PI / 2, !waxing);
  ctx.ellipse(cx, cy, Math.abs(k) * (r - 1.2), r - 1.2, 0, Math.PI / 2, -Math.PI / 2, waxing ? k > 0 : k < 0);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 1.8;
  ctx.stroke();
  ctx.restore();
}

function drawFooter(ctx, data, cfg, now = new Date()) {
  const w = data.weather;
  const y = HEIGHT - 20;
  hline(ctx, HEIGHT - 48, M, WIDTH - M, 2);
  let left = w ? `Sunrise ${hhmm(w.daily.sunrise[0])}  ·  Sunset ${hhmm(w.daily.sunset[0])}` : "";
  text(ctx, left, M, y, 19, { color: "#222" });

  const moon = getMoonPhase(now);
  const r = 10;
  const mx = WIDTH - M - r;
  drawMoonIcon(ctx, mx, y - 6, r, moon.phase);
  text(ctx, moon.name, mx - r - 8, y, 17, { align: "right", color: "#222" });
}

export async function renderDashboard(cfg, now = new Date(), data = null) {
  data ??= await loadData(cfg);
  const canvas = createCanvas(WIDTH, HEIGHT);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  drawHeader(ctx, now, cfg, data);
  const afterWeather = drawWeather(ctx, data.weather, 114);
  const afterSeven = drawSevenDay(ctx, data.weather, afterWeather + 4);
  drawVerse(ctx, data.verse, afterSeven + 4);
  drawFooter(ctx, data, cfg, now);

  const { data: rgba } = ctx.getImageData(0, 0, WIDTH, HEIGHT);
  return encodeGrayPng(rgba, WIDTH, HEIGHT);

}

// CLI entry point
if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const out = resolve(process.argv[2] || "out/dashboard.png");
  const cfg = await loadConfig();
  const png = await renderDashboard(cfg);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, png);
  console.log(`Wrote ${out} (${png.length} bytes, font: ${FAMILY})`);
}
