import { searchBreakdown } from "@/shared/local-summary";
import {
  COVERAGE_BANDS,
  RANK_BANDS,
  coverageMarker,
  rankMarker,
  rankLegendStates,
} from "@/shared/rank-map-presentation";
import type { LocalSummary } from "./localSummary";

const styles = `
*{box-sizing:border-box}
body{max-width:1024px;margin:auto;padding:clamp(14px,4vw,48px);background:white;color:#182735;font:15px/1.5 system-ui,sans-serif;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
header{border-top:5px solid #156459;padding:22px 0 8px}
h1,h2,h3,p,figure,dl,dd{margin:0}
h1{font-size:clamp(25px,4vw,40px);line-height:1.15;letter-spacing:-.03em}
h2{font-size:21px;margin:32px 0 8px;border-top:1px solid #dae1e2;padding-top:16px}
h3{font-size:14px;line-height:1.35}
header p:first-child{color:#106055;letter-spacing:.08em;text-transform:uppercase;font-size:12px;font-weight:700;margin-bottom:12px}
p,li{margin:8px 0}
dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(125px,1fr));gap:10px;margin:18px 0}
dl div{padding:14px;background:#eff6f5;border-radius:10px}
dt,figcaption,small,th{font-size:13px;color:#425560}
dd{font-size:24px;font-weight:650}
table{width:100%;border-collapse:collapse;font-size:14px}
th,td{border-bottom:1px solid #e0e6ea;text-align:right;padding:8px 5px}
th:first-child,td:first-child{text-align:left}
figure>svg:not(.osw-fallback){display:block}figure>svg{width:min(100%,360px);margin:8px auto}
.grids{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,184px),1fr));gap:14px;margin:16px 0}
.grids article{padding:12px;border:1px solid #dae1e2;border-radius:8px}
.grids svg{width:100%;display:block}
.key{display:inline-block;margin:4px 10px 4px 0;white-space:nowrap}
.key i{display:inline-block;width:12px;height:12px;margin-right:5px;border-radius:50%}
@media(max-width:480px){th,td{font-size:12px;padding:7px 3px} .grids{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media print{body{padding:0;font-size:11pt}article,tr,figure,dl{break-inside:avoid}h2,h3{break-after:avoid}.positions{break-before:page;margin-top:0}.grids{grid-template-columns:repeat(3,minmax(0,1fr))}*{print-color-adjust:exact;-webkit-print-color-adjust:exact}}
`;

function text(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function number(value: number | null) {
  return value?.toLocaleString("es-ES") ?? "—";
}
function percent(value: number | null) {
  return value === null ? "—" : number(value) + " %";
}
function date(value: string) {
  return new Date(value).toLocaleDateString("es-ES", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Europe/Madrid",
  });
}

function legend(bands: { fill: string; label: string }[]) {
  return bands
    .map(
      ({ fill, label }) =>
        `<span class="key"><i style="background:${fill}"></i>${text(label)}</span>`,
    )
    .join("");
}

function grid(data: LocalSummary, keywordId?: string) {
  const size =
    48 * (1 + Math.max(...data.points.map((p) => Math.max(p.row, p.col))));
  const cells = data.points
    .map((point) => {
      const kw =
        keywordId && point.keywords.find((k) => k.keywordId === keywordId);
      const pct = point.summary.top3Percent;
      const { fill, ink, label } = kw
        ? rankMarker(kw)
        : keywordId
          ? rankMarker({ rank: null })
          : coverageMarker(pct);
      const x = 24 + 48 * point.col;
      const y = 24 + 48 * point.row;
      return `<circle cx="${x}" cy="${y}" r="21" fill="${fill}"/><text x="${x}" y="${y + 5}" fill="${ink}">${text(label)}</text>`;
    })
    .join("");
  return `<svg role="img" aria-label="${keywordId ? "Posiciones" : "Cobertura en el top 3"} por punto" viewBox="0 0 ${size} ${size}" text-anchor="middle" font-size="13" font-weight="700">${cells}</svg>`;
}

function map(data: LocalSummary) {
  // Only public observations, never internal IDs, costs, notes or credentials.
  const config = {
    version: 1,
    metric: "coverage",
    spacingKm: data.config?.spacingKm,
    keywords: data.keywords.map(({ keywordId, keyword }) => ({
      keyword,
      points: data.points.flatMap((point) => {
        const observation = point.keywords.find(
          (k) => k.keywordId === keywordId,
        );
        if (!observation) return [];
        const { rank, status, resultsCount } = observation;
        return [
          {
            row: point.row,
            col: point.col,
            lat: point.latitude,
            lng: point.longitude,
            rank,
            status,
            resultsCount,
          },
        ];
      }),
    })),
  };
  const json = JSON.stringify(config).replaceAll("<", "\\u003c");
  return `<figure data-widget="rank-grid"><script type="application/json">${json}</script>
    ${grid(data)}
    <figcaption>Porcentaje de palabras clave en el top 3 por punto. Norte arriba.<br>${legend(COVERAGE_BANDS)}</figcaption></figure>`;
}

function evolution(data: LocalSummary) {
  const c = data.comparison;
  if (!c)
    return "<p>Esta medición sirve de referencia para futuras comparaciones.</p>";
  return `<p>Del ${date(c.createdAt)} al ${date(data.check.createdAt)}, con ${c.commonKeywords} palabras clave comunes y la misma zona de búsqueda.</p>
    <table><thead><tr><th>Fecha</th><th>Top 3</th><th>Top 10</th><th>Top 20</th></tr></thead><tbody>
    ${[c.before, c.after].map((s, i) => `<tr><td>${date(i ? data.check.createdAt : c.createdAt)}</td><td>${percent(s.top3Percent)}</td><td>${percent(s.top10Percent)}</td><td>${percent(s.visibilityPercent)}</td></tr>`).join("")}</tbody></table>
    ${c.delta === null ? "" : `<p>Variación en el top 3: ${c.delta.toLocaleString("es-ES", { signDisplay: "exceptZero" })} puntos porcentuales.</p>`}`;
}

export function localReportDocument(data: LocalSummary) {
  const { office, profile, keywords, summary: s, activity, rivals } = data;
  const breakdown = searchBreakdown(s);
  const states = rankLegendStates(
    data.points.flatMap((point) => point.keywords),
  );
  const name = office.alias || office.title;
  const day = date(data.check.createdAt);
  const title = `SEO local · ${name} · ${day}`;
  const summary = `La ficha apareció en ${s.found} de ${s.completed} búsquedas completadas. Ocupó uno de los tres primeros puestos en ${s.top3} búsquedas (${percent(s.top3Percent)}).`;
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${text(title)}</title><style>${styles}</style></head>
  <body><header><p>SEO local · Google Maps · ${day}</p><h1>${text(name)}</h1><p>${text(office.address ?? "")}</p></header>
  <h2>Resumen ejecutivo</h2><p>${summary}</p>
  <dl>${[
    ["Top 3", percent(s.top3Percent)],
    ["Top 10", percent(s.top10Percent)],
    ["Top 20", percent(s.visibilityPercent)],
    ["Posición media", number(s.averageRank)],
  ]
    .map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`)
    .join("")}</dl>
  <h3>Detalle de las búsquedas · Cobertura técnica ${percent(breakdown.coverage)}</h3>
  <p>${breakdown.rows.map(([label, count]) => text(label) + " (" + count + ")").join(" · ")}</p>
  <h2>Ficha de Google Maps</h2>
  ${profile?.status === "completed" ? `<p>${text(profile.category ?? "")} · Valoración: ${number(profile.rating)} · Reseñas: ${number(profile.reviews)} · Fotografías: ${number(profile.photos)}</p>` : "<p>No hay datos de la ficha para esta fecha.</p>"}
  <h2>Mapa de cobertura</h2>${map(data)}
  <h2>Evolución</h2>${evolution(data)}
  <h2>Palabras clave</h2><table><thead><tr><th>Palabra clave</th><th>Top 3</th><th>Top 10</th><th>Top 20</th><th>Posición media</th></tr></thead><tbody>
  ${keywords.map(({ keyword, summary: k }) => `<tr><td>${text(keyword)}</td><td>${percent(k.top3Percent)}</td><td>${percent(k.top10Percent)}</td><td>${percent(k.visibilityPercent)}</td><td>${number(k.averageRank)}</td></tr>`).join("")}</tbody></table>
  <h2>Competidores</h2>${
    rivals.length
      ? `<table><thead><tr><th>Negocio</th><th>Apariciones en el top 3</th><th>Cobertura</th></tr></thead><tbody>${rivals
          .slice(0, 10)
          .map(
            (r) =>
              `<tr><td>${text(r.title)}</td><td>${r.top3}</td><td>${percent(r.top3Percent)}</td></tr>`,
          )
          .join("")}</tbody></table>`
      : "<p>No se detectaron competidores en los tres primeros puestos.</p>"
  }
  <h2>Actuaciones recientes</h2>${
    activity.length
      ? `<ul>${activity
          .slice(0, 10)
          .map(
            (a) =>
              `<li><strong>${date(a.occurredOn)} · ${text(a.category)}</strong> · ${text(a.description)}</li>`,
          )
          .join("")}</ul>`
      : "<p>Sin actuaciones compartidas hasta esta fecha.</p>"
  }
  <h2>Metodología</h2><p>${keywords.length === 1 ? "Se analizó 1 palabra clave" : `Se analizaron ${keywords.length} palabras clave`} en ${data.points.length} puntos. La cobertura indica en qué porcentaje de búsquedas completadas aparece la ficha entre los primeros 3, 10 o 20 resultados. La posición media solo incluye apariciones. Las búsquedas fallidas y pendientes quedan fuera de los porcentajes.</p>
  <h2 class="positions">Posiciones por punto</h2><small>${legend(RANK_BANDS)}<br>${states.map((state) => text(state.label + " " + state.description)).join(" · ")}</small>
  <div class="grids">${keywords.map((k) => `<article><h3>${text(k.keyword)}</h3>${grid(data, k.keywordId)}</article>`).join("")}</div></body></html>`;
  return { title, summary, html };
}
