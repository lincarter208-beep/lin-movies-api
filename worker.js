
const GITHUB_URL =
  "https://lincarter208-beep.github.io/Pr-stamo/contenido.js";

const TMDB_BASE = "https://api.themoviedb.org/3";
const TMDB_IMAGE = "https://image.tmdb.org/t/p";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

// Caché temporal de metadatos TMDB.
const tmdbCache = new Map();
const tmdbPending = new Map();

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
  source = source.replace(/backdr\s+op\s*:/g, "backdrop:");

  const match = source.match(
    /(?:window\.)?LIN_CONTENIDO\s*=\s*(\[[\s\S]*\])\s*;?\s*$/
  );

  if (!match) {
    throw new Error("No se encontró el array LIN_CONTENIDO");
  }

  let text = match[1];

  text = text.replace(
    /([{,]\s*)([A-Za-z_$À-ÿ][\w$À-ÿ]*)\s*:/gu,
    '$1"$2":'
  );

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

// Recuperar URL MP4 temporal desde el administrador.
async function getTemporaryVideo(videoId, env) {
  if (!env.ADMIN_API) {
    throw new Error("Falta configurar ADMIN_API");
  }

  // Acepta únicamente identificadores UUID.
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(videoId)
  ) {
    return json({
      ok: false,
      error: "Identificador de video inválido"
    }, 400);
  }

  const response = await env.ADMIN_API.fetch(
    "https://lin-admin-api/api/play/" +
    encodeURIComponent(videoId)
  );

  let data;

  try {
    data = await response.json();
  } catch (error) {
    throw new Error("El administrador devolvió una respuesta inválida");
  }

  if (!response.ok || !data.ok) {
    return json({
      ok: false,
      error: data.error || "No se pudo recuperar el video",
      detalle: data.detalle || undefined
    }, response.status >= 400 ? response.status : 502);
  }

  if (!data.url) {
    return json({
      ok: false,
      error: "El administrador no entregó una URL de reproducción"
    }, 502);
  }

  let videoURL;

  try {
    videoURL = new URL(data.url);

    if (!["http:", "https:"].includes(videoURL.protocol)) {
      throw new Error("Protocolo inválido");
    }
  } catch (error) {
    return json({
      ok: false,
      error: "La URL de reproducción no es válida"
    }, 502);
  }

  return json({
    ok: true,
    url: videoURL.href,
    expiresAt: data.expiresAt || data.expires_at || null
  });
}

// Consulta metadatos de películas en TMDB.
async function getTMDBMovie(id, env) {
  const apiKey = env.TMDB_API_KEY;

  if (!apiKey) return null;

  const movieId = String(id || "");

  if (!/^\d+$/.test(movieId) || movieId === "0") {
    return null;
  }

  const cached = tmdbCache.get(movieId);

  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  if (tmdbPending.has(movieId)) {
    return tmdbPending.get(movieId);
  }

  const requestPromise = (async () => {
    try {
      const endpoint = new URL(
        `${TMDB_BASE}/movie/${movieId}`
      );

      endpoint.searchParams.set("api_key", apiKey);
      endpoint.searchParams.set("language", "es-ES");

      const response = await fetch(endpoint.toString());

      if (!response.ok) return null;

      const data = await response.json();

      const metadata = {
        poster: data.poster_path
          ? `${TMDB_IMAGE}/w500${data.poster_path}`
          : "",

        backdrop: data.backdrop_path
          ? `${TMDB_IMAGE}/original${data.backdrop_path}`
          : "",

        overview: data.overview || ""
      };

      tmdbCache.set(movieId, {
        data: metadata,
        expiresAt: Date.now() + 24 * 60 * 60 * 1000
      });

      return metadata;

    } catch (error) {
      return null;
    } finally {
      tmdbPending.delete(movieId);
    }
  })();

  tmdbPending.set(movieId, requestPromise);

  return requestPromise;
}

// Completa únicamente los metadatos faltantes.
async function enrichMovie(movie, env) {
  const poster = movie.poster || movie.póster || "";
  const backdrop = movie.backdrop || movie.fondo || "";
  const overview = movie.overview || movie.Overview || "";

  if (poster && backdrop && overview) {
    return movie;
  }

  const metadata = await getTMDBMovie(movie.id, env);

  if (!metadata) return movie;

  return {
    ...movie,
    poster: poster || metadata.poster,
    backdrop: backdrop || metadata.backdrop,
    overview: overview || metadata.overview
  };
}

// Enriquece listas con concurrencia limitada.
async function enrichMovies(movies, env) {
  const result = new Array(movies.length);
  let index = 0;

  const worker = async () => {
    while (true) {
      const current = index++;

      if (current >= movies.length) return;

      result[current] = await enrichMovie(
        movies[current],
        env
      );
    }
  };

  const workers = Array.from(
    { length: Math.min(8, movies.length) },
    () => worker()
  );

  await Promise.all(workers);

  return result;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: CORS });
    }

    if (request.method !== "GET") {
      return json({
        ok: false,
        error: "Método no permitido"
      }, 405);
    }

    if (path === "/") {
      return json({
        ok: true,
        name: "L!N MOVIES PUBLIC API",
        version: "3.1",
        tmdb: "integrado",
        reproduccion: "enlaces temporales",
        endpoints: [
          "/v1/movies",
          "/v1/search?q=nombre",
          "/v1/stats",
          "/v1/movies/ID",
          "/v1/play/VIDEO_ID"
        ]
      });
    }

    try {
      // NUEVO: recuperar enlace temporal MP4.
      // Se ejecuta antes de cargar el catálogo.
      const playMatch = path.match(
        /^\/v1\/play\/([^/]+)$/
      );

      if (playMatch) {
        const videoId = decodeURIComponent(playMatch[1]);

        return await getTemporaryVideo(videoId, env);
      }

      // Estadísticas.
      if (path === "/v1/stats") {
        const movies = await getMovies(env);

        return json({
          ok: true,
          total: movies.length,
          peliculas: movies.length,
          series: 0,
          fuentes: ["GitHub", "Administrador"],
          metadatos: "TMDB"
        });
      }

      const movies = await getMovies(env);

      // Catálogo.
      if (path === "/v1/movies") {
        const q = (
          url.searchParams.get("q") || ""
        ).trim().toLowerCase();

        const page = Math.max(
          1,
          Number(url.searchParams.get("page")) || 1
        );

        const limit = Math.min(
          500,
          Math.max(
            1,
            Number(url.searchParams.get("limit")) || 100
          )
        );

        const filtered = movies.filter(item =>
          !q || String(item.title || "")
            .toLowerCase()
            .includes(q)
        );

        const start = (page - 1) * limit;

        const selected = filtered.slice(
          start,
          start + limit
        );

        const enriched = await enrichMovies(selected, env);

        return json({
          ok: true,
          total: filtered.length,
          page,
          limit,
          peliculas: enriched
        });
      }

      // Búsqueda.
      if (path === "/v1/search") {
        const q = (
          url.searchParams.get("q") || ""
        ).trim().toLowerCase();

        if (!q) {
          return json({
            ok: false,
            error: "Escribe un título para buscar"
          }, 400);
        }

        const resultados = movies.filter(item =>
          String(item.title || "")
            .toLowerCase()
            .includes(q)
        );

        const enriched = await enrichMovies(
          resultados,
          env
        );

        return json({
          ok: true,
          total: enriched.length,
          resultados: enriched
        });
      }

      // Película individual.
      const match = path.match(
        /^\/v1\/movies\/([^/]+)$/
      );

      if (match) {
        const id = decodeURIComponent(match[1]);

        const movie = movies.find(
          item => String(item.id) === id
        );

        if (!movie) {
          return json({
            ok: false,
            error: "Película no encontrada"
          }, 404);
        }

        const enriched = await enrichMovie(movie, env);

        return json({
          ok: true,
          pelicula: enriched
        });
      }

      return json({
        ok: false,
        error: "Ruta no encontrada"
      }, 404);

    } catch (error) {
      return json({
        ok: false,
        error: "No se pudo obtener el catálogo",
        detalle: error.message
      }, 502);
    }
  }
};
