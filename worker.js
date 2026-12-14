
const GITHUB_URL =
  "https://lincarter208-beep.github.io/Pr-stamo/contenido.js";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      ...CORS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}


function onlyMovies(items) {
  return items
    .filter(item => {
      if (!item) return false;

      const type = String(item.type || item.tipo || "")
        .trim()
        .toLowerCase();

      return ["movie", "película", "pelicula"].includes(type);
    })
    .map(item => ({
      ...item,
      type: "movie",
      title: item.title || item.título || item.Título || item.titulo || "",
      poster: item.poster || item.póster || "",
      backdrop: item.backdrop || item.fondo || "",
      overview: item.overview || item.Overview || ""
    }));
}

function parseGitHubCatalog(source) {
  // Corrige el error de escritura del catálogo.
  source = source.replace(/backdr\s+op\s*:/g, "backdrop:");

  const match = source.match(
    /(?:window\.)?LIN_CONTENIDO\s*=\s*(\[[\s\S]*\])\s*;?\s*$/
  );

  if (!match) {
    throw new Error("No se encontró el array LIN_CONTENIDO");
  }

  let text = match[1];

  // Convierte las propiedades JavaScript sin comillas
  // en propiedades compatibles con JSON.
  text = text.replace(
    /([{,]\s*)([A-Za-z_$À-ÿ][\w$À-ÿ]*)\s*:/gu,
    '$1"$2":'
  );

  // Elimina comas finales.
  text = text.replace(/,\s*([}\]])/g, "$1");

  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error("Error leyendo contenido.js: " + error.message);
  }
}

async function getGitHubMovies() {
  const response = await fetch(GITHUB_URL, {
    headers: { Accept: "text/plain" }
  });

  if (!response.ok) {
    throw new Error("GitHub HTTP " + response.status);
  }

  const source = await response.text();
  return onlyMovies(parseGitHubCatalog(source));
}

// Lee el catálogo administrador mediante Service Binding.
async function getAdminMovies(env) {
  if (!env.ADMIN_API) {
    throw new Error("Falta configurar el Service Binding ADMIN_API");
  }

  const response = await env.ADMIN_API.fetch(
    "https://lin-admin-api/api/catalogo"
  );

  if (!response.ok) {
    throw new Error("Administrador HTTP " + response.status);
  }

  const data = await response.json();

  const catalogo = Array.isArray(data)
    ? data
    : data.catalogo;

  if (!Array.isArray(catalogo)) {
    throw new Error("Catálogo administrador inválido");
  }

  return onlyMovies(catalogo);
}

// Combina las dos fuentes. El administrador tiene prioridad.
function combineMovies(github, admin) {
  const movies = new Map();

  for (const item of github) {
    const key = item.id != null
      ? String(item.id)
      : String(item.title || "").toLowerCase();

    movies.set(key, item);
  }

  for (const item of admin) {
    const key = item.id != null
      ? String(item.id)
      : String(item.title || "").toLowerCase();

    movies.set(key, {
      ...movies.get(key),
      ...item
    });
  }

  return [...movies.values()];
}

async function getMovies(env) {
  const [github, admin] = await Promise.all([
    getGitHubMovies(),
    getAdminMovies(env)
  ]);

  return combineMovies(github, admin);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: CORS });
    }

    if (request.method !== "GET") {
      return json({ ok: false, error: "Método no permitido" }, 405);
    }

    if (path === "/") {
      return json({
        ok: true,
        name: "L!N MOVIES PUBLIC API",
        version: "2.0",
        endpoints: [
          "/v1/movies",
          "/v1/search?q=nombre",
          "/v1/stats",
          "/v1/movies/ID"
        ]
      });
    }

    try {
      const movies = await getMovies(env);

      if (path === "/v1/movies") {
        const q = (url.searchParams.get("q") || "").toLowerCase();
        const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
        const limit = Math.min(
          500,
          Math.max(1, Number(url.searchParams.get("limit")) || 100)
        );

        const filtered = movies.filter(item =>
          !q || String(item.title || "").toLowerCase().includes(q)
        );

        const start = (page - 1) * limit;

        return json({
          ok: true,
          total: filtered.length,
          page,
          limit,
          peliculas: filtered.slice(start, start + limit)
        });
      }

      if (path === "/v1/search") {
        const q = (url.searchParams.get("q") || "").trim().toLowerCase();

        if (!q) {
          return json({
            ok: false,
            error: "Escribe un título para buscar"
          }, 400);
        }

        const resultados = movies.filter(item =>
          String(item.title || "").toLowerCase().includes(q)
        );

        return json({
          ok: true,
          total: resultados.length,
          resultados
        });
      }

      if (path === "/v1/stats") {
        return json({
          ok: true,
          total: movies.length,
          peliculas: movies.length,
          series: 0,
          fuentes: ["GitHub", "Administrador"]
        });
      }

      const match = path.match(/^\/v1\/movies\/([^/]+)$/);

      if (match) {
        const id = decodeURIComponent(match[1]);
        const movie = movies.find(item => String(item.id) === id);

        if (!movie) {
          return json({
            ok: false,
            error: "Película no encontrada"
          }, 404);
        }

        return json({ ok: true, pelicula: movie });
      }

      return json({ ok: false, error: "Ruta no encontrada" }, 404);

    } catch (error) {
      return json({
        ok: false,
        error: "No se pudo obtener el catálogo",
        detalle: error.message
      }, 502);
    }
  }
};
