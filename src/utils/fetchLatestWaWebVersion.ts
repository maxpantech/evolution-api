import axios, { AxiosRequestConfig } from 'axios';
import { fetchLatestBaileysVersion, WAVersion } from 'baileys';

// A versão era buscada no web.whatsapp.com a cada conexão e a cada GET / (o health check). Em 30/11/2026, com
// centenas de instâncias reconectando, o WhatsApp passou a responder 429 para o IP de prod; a Evolution caiu na
// versão publicada pelo Baileys, já desatualizada, e toda conexão era recusada com 405. Agora a versão fica em
// cache, uma busca só por vez, e na falha vale a última versão boa (ou a de reserva).
const CACHE_TTL_MS = 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;
const RETRY_AFTER_FAILURE_MS = 10 * 60 * 1000;

let cached: { version: WAVersion; fetchedAt: number } | null = null;
let inFlight: Promise<{ version: WAVersion; isLatest: boolean; error?: any }> | null = null;

// CONFIG_SESSION_PHONE_VERSION (ex.: 2.3000.1056633114) é a versão de reserva: só vale quando a busca falha e
// ainda não há versão em cache (um restart com o IP bloqueado, por exemplo). Sem ela, a reserva é a do Baileys.
const fallbackVersion = (): WAVersion | null => {
  const raw = process.env?.CONFIG_SESSION_PHONE_VERSION;
  if (!raw) {
    return null;
  }

  const parts = raw.split('.').map(Number);
  return parts.length === 3 && parts.every(Number.isFinite) ? (parts as WAVersion) : null;
};

const fetchFromWhatsappWeb = async (options: AxiosRequestConfig<{}>) => {
  try {
    const { data } = await axios.get('https://web.whatsapp.com/sw.js', {
      timeout: FETCH_TIMEOUT_MS,
      ...options,
      responseType: 'json',
    });

    const regex = /\\?"client_revision\\?":\s*(\d+)/;
    const match = data.match(regex);

    if (!match?.[1]) {
      throw new Error('Could not find client revision in the fetched content');
    }

    const version = [2, 3000, +match[1]] as WAVersion;
    cached = { version, fetchedAt: Date.now() };

    return { version, isLatest: true };
  } catch (error) {
    const version = cached?.version ?? fallbackVersion() ?? ((await fetchLatestBaileysVersion()).version as WAVersion);

    // Com o IP bloqueado, repetir a busca a cada conexão só prolonga o bloqueio: a versão usada vale por
    // RETRY_AFTER_FAILURE_MS antes de uma nova tentativa.
    cached = { version, fetchedAt: Date.now() - CACHE_TTL_MS + RETRY_AFTER_FAILURE_MS };

    return { version, isLatest: false, error };
  }
};

export const fetchLatestWaWebVersion = async (options: AxiosRequestConfig<{}>) => {
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return { version: cached.version, isLatest: true };
  }

  if (!inFlight) {
    inFlight = fetchFromWhatsappWeb(options).finally(() => {
      inFlight = null;
    });
  }

  return inFlight;
};
